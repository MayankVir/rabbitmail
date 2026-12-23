/** Dodo Payments REST client and webhook signature check (Standard Webhooks). */
import { createHmac, timingSafeEqual } from "node:crypto";
import type { Services } from "../../lib/services";
import { ApiError } from "../../lib/errors";

export type DodoMode = "test" | "live";

export interface DodoConfig {
  apiKey: string;
  mode: DodoMode;
  /** Where Dodo sends webhooks, e.g. https://api.rabbitmail.cc/webhooks/dodo */
  webhookUrl: string;
  /** Console origin customers come back to, e.g. https://rabbitmail.cc */
  consoleUrl: string;
}

/** Null when billing is not configured (no RM_DODO_API_KEY). */
export function dodoConfig(env: NodeJS.ProcessEnv = process.env): DodoConfig | null {
  const apiKey = env.RM_DODO_API_KEY?.trim();
  if (!apiKey) return null;
  const mode: DodoMode = env.RM_DODO_MODE === "live" || env.RM_DODO_MODE === "test" ? env.RM_DODO_MODE : apiKey.startsWith("dodo_live_") ? "live" : "test";
  const api = (env.RM_PUBLIC_API_URL ?? "https://api.rabbitmail.cc").replace(/\/$/, "");
  return {
    apiKey,
    mode,
    webhookUrl: `${api}/webhooks/dodo`,
    consoleUrl: (env.RM_CONSOLE_URL ?? "https://rabbitmail.cc").replace(/\/$/, ""),
  };
}

export const dodoBase = (mode: DodoMode) => (mode === "live" ? "https://live.dodopayments.com" : "https://test.dodopayments.com");

export class DodoError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

/** Call the Dodo API. Throws DodoError on a non-2xx answer. */
export async function dodo<T = any>(
  s: Services,
  cfg: DodoConfig,
  method: string,
  path: string,
  body?: unknown,
  opts: { idempotencyKey?: string } = {},
): Promise<T> {
  const headers: Record<string, string> = { authorization: `Bearer ${cfg.apiKey}`, accept: "application/json" };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (opts.idempotencyKey) headers["idempotency-key"] = opts.idempotencyKey;
  const res = await s.fetch(`${dodoBase(cfg.mode)}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* not JSON */
  }
  if (!res.ok) {
    const code = String(json?.code ?? json?.error_code ?? res.status);
    const message = String(json?.message ?? json?.error ?? (text.slice(0, 300) || res.statusText));
    s.log("warn", "dodo error", { method, path, status: res.status, code, message });
    throw new DodoError(res.status, code, message);
  }
  return json as T;
}

/** Turn a Dodo failure into an error the API can return. */
export function providerError(e: unknown): never {
  if (e instanceof ApiError) throw e;
  if (e instanceof DodoError) {
    if (e.status === 409) throw new ApiError(409, "billing_conflict", e.message, "A plan change is already waiting. Cancel it first, or try again shortly.");
    throw new ApiError(502, "billing_provider_error", `The payment provider refused the request: ${e.message}`, "Try again in a minute. If it keeps failing, contact support.");
  }
  throw e;
}

/**
 * Verify a Standard Webhooks signature. `secret` is "whsec_<base64>".
 * Signed content is "<webhook-id>.<webhook-timestamp>.<raw body>", HMAC-SHA256, base64.
 */
export function verifyWebhook(
  secret: string,
  headers: Record<string, string | undefined>,
  rawBody: string,
  now: Date,
  toleranceSec = 300,
): boolean {
  const id = headers["webhook-id"];
  const ts = headers["webhook-timestamp"];
  const sigs = headers["webhook-signature"];
  if (!id || !ts || !sigs) return false;
  const t = Number(ts);
  if (!Number.isFinite(t) || Math.abs(now.getTime() / 1000 - t) > toleranceSec) return false;
  const key = Buffer.from(secret.startsWith("whsec_") ? secret.slice(6) : secret, "base64");
  const expected = createHmac("sha256", key).update(`${id}.${ts}.${rawBody}`).digest();
  for (const part of sigs.split(" ")) {
    const [version, sig] = part.split(",");
    if (version !== "v1" || !sig) continue;
    const given = Buffer.from(sig, "base64");
    if (given.length === expected.length && timingSafeEqual(given, expected)) return true;
  }
  return false;
}

/** Sign like Dodo does. Used by tests. */
export function signWebhook(secret: string, id: string, ts: number, rawBody: string): string {
  const key = Buffer.from(secret.startsWith("whsec_") ? secret.slice(6) : secret, "base64");
  return `v1,${createHmac("sha256", key).update(`${id}.${ts}.${rawBody}`).digest("base64")}`;
}
