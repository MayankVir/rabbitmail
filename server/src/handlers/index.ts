/** Lambda entry points. Each is bundled separately by CDK (NodejsFunction). */
import type { APIGatewayProxyEventV2, APIGatewayProxyResultV2, SQSEvent, SQSBatchResponse } from "aws-lambda";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getAdminToken, getServices } from "./services";
import { buildRouter } from "../api/routes";
import { envelopeFromSesNotification, processInbound } from "../inbound/process";
import { handleSesEvent, unwrapSesEvent } from "../domain/sesEvents";
import { fanoutEvent, processDueDeliveries } from "../domain/webhooks";
import { sweepUnpublished } from "../domain/events";
import { sendDueDrafts } from "../domain/drafts";
import { checkPendingDomains } from "../domain/domains";
import { evaluateActiveDomains, evaluateActiveOrgs } from "../domain/reputation";
import { snapshotUsage } from "../domain/metrics";
import { purgeIdempotencyKeys } from "../domain/idempotency";
import { runImports } from "../domain/imports";
import { migrate } from "../lib/db";
import { wsConnect, wsDisconnect, wsMessage } from "../domain/websocket";
import { billingSweep } from "../domain/billing";

const router = buildRouter();

export async function api(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> {
  const s = getServices();
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(event.headers ?? {})) if (v !== undefined) headers[k.toLowerCase()] = v;
  const body = event.body ? (event.isBase64Encoded ? Buffer.from(event.body, "base64").toString("utf8") : event.body) : undefined;
  const res = await router.handle(
    s,
    { method: event.requestContext.http.method, path: event.rawPath, query: event.queryStringParameters ?? {}, headers, body },
    await getAdminToken(),
  );
  return { statusCode: res.status, headers: res.headers, body: res.body };
}

/** Runs each SQS record; failed records are returned so only they are retried. */
async function eachRecord(event: SQSEvent, fn: (body: any) => Promise<unknown>): Promise<SQSBatchResponse> {
  const s = getServices();
  const failures: { itemIdentifier: string }[] = [];
  for (const rec of event.Records) {
    try {
      await fn(JSON.parse(rec.body));
    } catch (e: any) {
      s.log("error", "record failed", { messageId: rec.messageId, error: String(e?.stack ?? e) });
      failures.push({ itemIdentifier: rec.messageId });
    }
  }
  return { batchItemFailures: failures };
}

export const inbound = (event: SQSEvent) =>
  eachRecord(event, async (body) => {
    const s = getServices();
    const env = envelopeFromSesNotification(body);
    if (!env) return s.log("warn", "ignored inbound notification", { type: body?.notificationType ?? body?.Type });
    const r = await processInbound(s, env);
    s.log("info", "inbound processed", { sesMessageId: env.sesMessageId, ...r });
  });

export const sesEvents = (event: SQSEvent) =>
  eachRecord(event, async (body) => {
    const s = getServices();
    const d = unwrapSesEvent(body);
    if (!d) return;
    const r = await handleSesEvent(s, d);
    s.log("info", "ses event", { type: d.eventType, sesMessageId: d.mail.messageId, result: r });
  });

export const fanout = (event: SQSEvent) =>
  eachRecord(event, async (body) => {
    const id = body?.detail?.event_id;
    if (id) await fanoutEvent(getServices(), id);
  });

export async function cron(event: { task?: string }) {
  const s = getServices();
  const out: Record<string, unknown> = {};
  const run = async (name: string, f: () => Promise<unknown>) => {
    try {
      out[name] = await f();
    } catch (e) {
      s.log("error", `cron ${name} failed`, { error: String(e) });
      out[name] = "error";
    }
  };
  if (event?.task === "hourly") {
    await run("usage", () => snapshotUsage(s));
    await run("idempotency", () => purgeIdempotencyKeys(s));
  } else {
    await run("outbox", () => sweepUnpublished(s));
    await run("webhooks", () => processDueDeliveries(s));
    await run("drafts", () => sendDueDrafts(s));
    await run("domains", () => checkPendingDomains(s));
    await run("reputation", () => evaluateActiveOrgs(s));
    await run("domainReputation", () => evaluateActiveDomains(s));
    await run("imports", () => runImports(s, { budgetMs: 30_000 }));
    await run("billing", () => billingSweep(s));
  }
  s.log("info", "cron", { task: event?.task ?? "minute", ...out });
  return out;
}

export async function ws(event: any) {
  const s = getServices();
  const { routeKey, connectionId } = event.requestContext;
  if (routeKey === "$connect") {
    const key = event.queryStringParameters?.api_key ?? event.headers?.Authorization ?? event.headers?.authorization;
    return wsConnect(s, connectionId, key);
  }
  if (routeKey === "$disconnect") return wsDisconnect(s, connectionId);
  return wsMessage(s, connectionId, event.body);
}

export async function migrateHandler() {
  const s = getServices();
  const dir = process.env.RM_MIGRATIONS_DIR ?? join(__dirname, "migrations");
  const files = readdirSync(dir).filter((f) => f.endsWith(".sql"));
  const applied = await migrate(s.db, files.map((f) => ({ name: f, sql: readFileSync(join(dir, f), "utf8") })));
  s.log("info", "migrations", { applied });
  return { applied };
}
