/** Framework-free HTTP router shared by the Lambda handler and the local dev server. */
import { timingSafeEqual } from "node:crypto";
import { afterWrite } from "../lib/cache";
import type { Services } from "../lib/services";
import { ApiError, badRequest, unauthorized, isDbUnavailableError, serviceUnavailable } from "../lib/errors";
import { authenticate, type Auth } from "../domain/auth";
import { planOf } from "../domain/orgs";
import { SESSION_PREFIX, userForSession } from "../domain/users";

export interface HttpRequest {
  method: string;
  path: string;
  query: Record<string, string | undefined>;
  headers: Record<string, string | undefined>; // lowercase keys
  body?: string;
}

export interface HttpResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export interface Ctx {
  s: Services;
  req: HttpRequest;
  params: Record<string, string>;
  query: Record<string, string | undefined>;
  json: unknown;
  auth: Auth;
}

export type Result = { status: number; body?: unknown; headers?: Record<string, string> } | unknown;
type Handler = (c: Ctx) => Promise<Result>;

interface Route {
  method: string;
  segments: string[];
  handler: Handler;
  kind: "api" | "admin" | "public";
}

export class Router {
  private routes: Route[] = [];
  private add(kind: Route["kind"], method: string, pattern: string, handler: Handler) {
    this.routes.push({ method, segments: pattern.split("/").filter(Boolean), handler, kind });
  }
  get = (p: string, h: Handler) => this.add("api", "GET", p, h);
  post = (p: string, h: Handler) => this.add("api", "POST", p, h);
  patch = (p: string, h: Handler) => this.add("api", "PATCH", p, h);
  delete = (p: string, h: Handler) => this.add("api", "DELETE", p, h);
  admin = (method: string, p: string, h: Handler) => this.add("admin", method, p, h);
  public = (method: string, p: string, h: Handler) => this.add("public", method, p, h);

  /** Run `check` before an already-registered route's handler. Throws if the route does not exist. */
  guard(method: string, pattern: string, check: (c: Ctx) => void) {
    const want = pattern.split("/").filter(Boolean).join("/");
    const route = this.routes.find((r) => r.method === method && r.segments.join("/") === want);
    if (!route) throw new Error(`guard: no route ${method} ${pattern}`);
    const inner = route.handler;
    route.handler = async (c) => {
      check(c);
      return inner(c);
    };
  }

  private match(method: string, path: string) {
    const parts = path.split("/").filter(Boolean);
    let methodMismatch = false;
    // Literal segments beat params: try routes with more literal matches first.
    let best: { route: Route; params: Record<string, string>; literals: number } | null = null;
    for (const r of this.routes) {
      if (r.segments.length !== parts.length) continue;
      const params: Record<string, string> = {};
      let literals = 0;
      let ok = true;
      for (let i = 0; i < parts.length; i++) {
        const seg = r.segments[i];
        if (seg.startsWith(":")) {
          try {
            params[seg.slice(1)] = decodeURIComponent(parts[i]);
          } catch {
            ok = false;
            break;
          }
        } else if (seg === parts[i]) literals++;
        else {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      if (r.method !== method) {
        methodMismatch = true;
        continue;
      }
      if (!best || literals > best.literals) best = { route: r, params, literals };
    }
    return { best, methodMismatch };
  }

  /**
   * Run an API route for an already-authenticated caller, without re-authenticating or counting
   * another rate-limit hit. Used by the MCP server to turn tool calls into API calls.
   * Throws ApiError exactly as the route would.
   */
  async invoke(
    s: Services,
    auth: Auth,
    call: { method: string; path: string; query?: Record<string, string | undefined>; json?: unknown; headers?: Record<string, string | undefined> },
  ): Promise<{ status: number; body: unknown }> {
    const { best, methodMismatch } = this.match(call.method, call.path);
    if (!best || best.route.kind !== "api") {
      throw methodMismatch ? new ApiError(405, "method_not_allowed", "Method not allowed") : new ApiError(404, "not_found", "Route not found");
    }
    const query = call.query ?? {};
    const req: HttpRequest = {
      method: call.method,
      path: call.path,
      query,
      headers: call.headers ?? {},
      body: call.json === undefined ? undefined : JSON.stringify(call.json),
    };
    const out = await best.route.handler({ s, req, params: best.params, query, json: call.json, auth });
    const res = isResult(out) ? out : { status: 200, body: out };
    afterWrite(s, call.method, call.path, auth.orgId);
    return { status: res.status, body: res.body };
  }

  async handle(s: Services, req: HttpRequest, adminToken?: string): Promise<HttpResponse> {
    const started = Date.now();
    const headers: Record<string, string> = {
      "content-type": "application/json",
      "access-control-allow-origin": "*",
      "access-control-allow-headers": "authorization,content-type,idempotency-key,x-org-id,mcp-protocol-version,mcp-session-id",
      "access-control-allow-methods": "GET,POST,PATCH,DELETE,OPTIONS",
      "access-control-expose-headers": "retry-after",
    };
    if (req.method === "OPTIONS") return { status: 204, headers, body: "" };
    try {
      const { best, methodMismatch } = this.match(req.method, req.path);
      if (!best) {
        throw methodMismatch ? new ApiError(405, "method_not_allowed", "Method not allowed") : new ApiError(404, "not_found", "Route not found");
      }
      let json: unknown = undefined;
      if (req.body) {
        try {
          json = JSON.parse(req.body);
        } catch {
          throw badRequest("Request body must be valid JSON");
        }
      }
      let auth = null as unknown as Auth;
      if (best.route.kind === "admin") {
        const given = (req.headers["authorization"] ?? "").replace(/^Bearer\s+/i, "");
        // A signed-in superadmin may use admin routes, as may the operator's admin token.
        if (given.startsWith(SESSION_PREFIX)) {
          const user = await userForSession(s, given);
          if (!user?.is_superadmin) throw unauthorized("Superadmin only");
        } else if (!adminToken || !given || given.length !== adminToken.length || !timingSafeEqual(Buffer.from(given), Buffer.from(adminToken))) {
          throw unauthorized("Invalid admin token");
        }
      } else if (best.route.kind === "api") {
        auth = await authenticate(s, req.headers["authorization"], req.headers["x-org-id"]);
        const plan = planOf(s, auth.org);
        const rl = await s.limiter.hit(`org:${auth.orgId}`, plan.apiRps, 1);
        if (!rl.allowed) {
          headers["retry-after"] = String(rl.retryAfterSec);
          throw new ApiError(429, "rate_limited", `Rate limit of ${plan.apiRps} requests/second exceeded`, "Wait for Retry-After seconds, then retry with backoff.");
        }
      }
      const out = await best.route.handler({ s, req, params: best.params, query: req.query, json, auth });
      const res = isResult(out) ? out : { status: 200, body: out };
      if (best.route.kind === "api") afterWrite(s, req.method, req.path, auth.orgId);
      Object.assign(headers, res.headers ?? {});
      if (res.body === undefined || res.status === 204) return { status: res.status === 200 && res.body === undefined ? 204 : res.status, headers, body: "" };
      if (typeof res.body === "string" && headers["content-type"] !== "application/json") return { status: res.status, headers, body: res.body };
      return { status: res.status, headers, body: JSON.stringify(res.body) };
    } catch (e: any) {
      if (e instanceof ApiError) {
        if (e.status === 429 && typeof e.extra?.retry_after_sec === "number") headers["retry-after"] = String(e.extra.retry_after_sec);
        return { status: e.status, headers, body: JSON.stringify(e.toJSON()) };
      }
      // The database was busy or unreachable: say so and ask for a retry, rather than a 500.
      if (isDbUnavailableError(e)) {
        s.log("warn", "database unavailable", { method: req.method, path: req.path, error: String(e?.message ?? e) });
        headers["retry-after"] = "5";
        return { status: 503, headers, body: JSON.stringify(serviceUnavailable().toJSON()) };
      }
      s.log("error", "unhandled error", { method: req.method, path: req.path, error: String(e?.stack ?? e) });
      return { status: 500, headers, body: JSON.stringify({ name: "ServerError", code: "internal_error", message: "Internal server error" }) };
    } finally {
      s.log("info", "request", { method: req.method, path: req.path, ms: Date.now() - started });
    }
  }
}

function isResult(x: unknown): x is { status: number; body?: unknown; headers?: Record<string, string> } {
  return !!x && typeof x === "object" && typeof (x as any).status === "number" && ("body" in (x as any) || (x as any).status === 204);
}
