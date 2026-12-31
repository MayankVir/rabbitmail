/**
 * Webhook delivery, built in-house so it runs on AWS credits. Wire format follows the Standard
 * Webhooks spec that Svix uses (webhook-id / webhook-timestamp / webhook-signature, plus svix-*
 * aliases), so receivers can verify with the Svix or standardwebhooks libraries.
 *
 * Retries match AgentMail: immediately, then 5s, 5m, 30m, 2h, 5h, 10h, 10h (8 attempts, ~27.5h).
 * An endpoint that has failed continuously for 5 days is disabled.
 */
import { createHmac } from "node:crypto";
import type { EventRecord, Services } from "../lib/services";
import { type Auth, requireNoInboxScope } from "./auth";
import { badRequest, notFound } from "../lib/errors";
import { isUuid, newWebhookSecret } from "../lib/ids";
import { clientId, parse, z } from "../lib/validate";
import { DELIVERABLE_EVENT_TYPES } from "./events";

export const RETRY_DELAYS_SEC = [5, 300, 1800, 7200, 18000, 36000, 36000];
export const MAX_ATTEMPTS = RETRY_DELAYS_SEC.length + 1;
const DISABLE_AFTER_MS = 5 * 24 * 3600 * 1000;

const eventTypes = z.array(z.enum(DELIVERABLE_EVENT_TYPES)).min(1);

const CreateWebhook = z.object({
  url: z.string().url().max(2000),
  event_types: eventTypes,
  pod_ids: z.array(z.string()).max(10).optional(),
  inbox_ids: z.array(z.string()).max(10).optional(),
  client_id: clientId,
});

const UpdateWebhook = z.object({
  url: z.string().url().max(2000).optional(),
  event_types: eventTypes.optional(),
  enabled: z.boolean().optional(),
  add_inbox_ids: z.array(z.string()).max(10).optional(),
  remove_inbox_ids: z.array(z.string()).max(10).optional(),
  add_pod_ids: z.array(z.string()).max(10).optional(),
  remove_pod_ids: z.array(z.string()).max(10).optional(),
});

async function serialize(s: Services, w: any) {
  const inboxes = w.inbox_ids?.length
    ? await s.db.query<{ address: string }>("SELECT address FROM inboxes WHERE id = ANY($1::uuid[]) ORDER BY address", [w.inbox_ids])
    : [];
  return {
    webhook_id: w.id,
    url: w.url,
    event_types: w.event_types,
    pod_ids: w.pod_ids,
    inbox_ids: inboxes.map((i) => i.address),
    enabled: w.enabled,
    secret: w.secret,
    client_id: w.client_id,
    disabled_reason: w.disabled_reason,
    created_at: w.created_at,
    updated_at: w.updated_at,
  };
}

function checkUrl(s: Services, url: string) {
  const u = new URL(url);
  const local = ["localhost", "127.0.0.1", "0.0.0.0", "[::1]", "169.254.169.254"].includes(u.hostname);
  if (s.config.requireHttpsWebhooks && (u.protocol !== "https:" || local)) {
    throw badRequest("Webhook url must be a public https URL");
  }
  if (!["http:", "https:"].includes(u.protocol)) throw badRequest("Webhook url must be http(s)");
}

/** Resolve inbox addresses/pod ids to ids, enforcing the caller's scope. */
async function resolveFilters(s: Services, a: Auth, inboxes: string[] = [], pods: string[] = []) {
  const inboxIds: string[] = [];
  for (const key of inboxes) {
    const row = await s.db.one<{ id: string }>(
      "SELECT id FROM inboxes WHERE address = $1 AND org_id = $2::uuid AND ($3::uuid IS NULL OR pod_id = $3::uuid)",
      [key.toLowerCase(), a.orgId, a.podId],
    );
    if (!row) throw notFound(`Inbox ${key}`);
    inboxIds.push(row.id);
  }
  for (const p of pods) {
    if (!isUuid(p) || (a.podId && p !== a.podId)) throw notFound(`Pod ${p}`);
    if (!(await s.db.one("SELECT 1 AS ok FROM pods WHERE id = $1::uuid AND org_id = $2::uuid", [p, a.orgId]))) throw notFound(`Pod ${p}`);
  }
  return { inboxIds, podIds: pods };
}

async function findWebhook(s: Services, a: Auth, id: string) {
  if (!isUuid(id)) throw notFound("Webhook");
  const w = await s.db.one<any>("SELECT * FROM webhooks WHERE id = $1::uuid AND org_id = $2::uuid", [id, a.orgId]);
  if (!w) throw notFound("Webhook");
  // Pod-scoped keys only see webhooks restricted to their pod.
  if (a.podId && !(w.pod_ids.length === 1 && w.pod_ids[0] === a.podId)) throw notFound("Webhook");
  return w;
}

export async function createWebhook(s: Services, a: Auth, body: unknown) {
  requireNoInboxScope(a);
  const input = parse(CreateWebhook, body);
  checkUrl(s, input.url);
  if (input.client_id) {
    const existing = await s.db.one("SELECT * FROM webhooks WHERE org_id = $1::uuid AND client_id = $2", [a.orgId, input.client_id]);
    if (existing) return { status: 200, body: await serialize(s, existing) };
  }
  const f = await resolveFilters(s, a, input.inbox_ids, input.pod_ids);
  const podIds = a.podId ? [a.podId] : f.podIds;
  const w = await s.db.one(
    `INSERT INTO webhooks (org_id, url, secret, event_types, pod_ids, inbox_ids, client_id)
     VALUES ($1::uuid, $2, $3, $4::text[], $5::uuid[], $6::uuid[], $7) RETURNING *`,
    [a.orgId, input.url, newWebhookSecret(), input.event_types, podIds, f.inboxIds, input.client_id ?? null],
  );
  return { status: 201, body: await serialize(s, w) };
}

const DELIVERY_STATUSES = ["pending", "succeeded", "failed"] as const;

/** Recent webhook delivery attempts, including the last error when one failed. */
export async function listDeliveries(s: Services, a: Auth, q: { status?: string; limit: number; webhook_id?: string }) {
  requireNoInboxScope(a);
  if (q.status && !(DELIVERY_STATUSES as readonly string[]).includes(q.status)) {
    throw badRequest("status must be pending, succeeded or failed");
  }
  const rows = await s.db.query<any>(
    `SELECT d.id, d.status, d.attempt, d.last_status_code, d.last_error, d.updated_at, d.event_id,
            w.url, w.id AS webhook_id, e.event_type
       FROM webhook_deliveries d
       JOIN webhooks w ON w.id = d.webhook_id
       LEFT JOIN events e ON e.id = d.event_id
      WHERE w.org_id = $1::uuid
        AND ($2::uuid IS NULL OR cardinality(w.pod_ids) = 0 OR $2::uuid = ANY (w.pod_ids))
        AND ($3::text IS NULL OR d.status = $3)
        AND ($5::uuid IS NULL OR w.id = $5::uuid)
      ORDER BY d.updated_at DESC
      LIMIT $4::int`,
    [a.orgId, a.podId, q.status ?? null, q.limit, q.webhook_id && isUuid(q.webhook_id) ? q.webhook_id : null],
  );
  return {
    count: rows.length,
    deliveries: rows.map((r) => ({
      delivery_id: r.id,
      webhook_id: r.webhook_id,
      url: r.url,
      event_id: r.event_id,
      event_type: r.event_type,
      status: r.status,
      attempt: r.attempt,
      last_status_code: r.last_status_code,
      last_error: r.last_error,
      updated_at: r.updated_at,
    })),
  };
}

export async function listWebhooks(s: Services, a: Auth) {
  requireNoInboxScope(a);
  const rows = await s.db.query<any>(
    `SELECT * FROM webhooks WHERE org_id = $1::uuid AND ($2::uuid IS NULL OR pod_ids = ARRAY[$2::uuid]) ORDER BY created_at DESC`,
    [a.orgId, a.podId],
  );
  return { count: rows.length, webhooks: await Promise.all(rows.map((w) => serialize(s, w))) };
}

export async function getWebhook(s: Services, a: Auth, id: string) {
  requireNoInboxScope(a);
  return serialize(s, await findWebhook(s, a, id));
}

export async function updateWebhook(s: Services, a: Auth, id: string, body: unknown) {
  requireNoInboxScope(a);
  const w = await findWebhook(s, a, id);
  const input = parse(UpdateWebhook, body);
  if (input.url) checkUrl(s, input.url);
  const add = await resolveFilters(s, a, input.add_inbox_ids, a.podId ? [] : input.add_pod_ids);
  const remove = await resolveFilters(s, a, input.remove_inbox_ids ?? [], a.podId ? [] : input.remove_pod_ids);
  const inboxIds = [...new Set([...w.inbox_ids, ...add.inboxIds])].filter((x) => !remove.inboxIds.includes(x));
  const podIds = [...new Set([...w.pod_ids, ...add.podIds])].filter((x) => !remove.podIds.includes(x));
  if (inboxIds.length > 10 || podIds.length > 10) throw badRequest("A webhook can filter on at most 10 inboxes and 10 pods");
  const reenable = input.enabled === true && !w.enabled;
  const row = await s.db.one(
    `UPDATE webhooks SET url = $2, event_types = $3::text[], inbox_ids = $4::uuid[], pod_ids = $5::uuid[],
            enabled = $6::boolean, failing_since = CASE WHEN $7::boolean THEN NULL ELSE failing_since END,
            disabled_reason = CASE WHEN $6::boolean THEN NULL ELSE disabled_reason END, updated_at = now()
      WHERE id = $1::uuid RETURNING *`,
    [w.id, input.url ?? w.url, input.event_types ?? w.event_types, inboxIds, podIds, input.enabled ?? w.enabled, reenable],
  );
  return serialize(s, row);
}

export async function deleteWebhook(s: Services, a: Auth, id: string) {
  requireNoInboxScope(a);
  const w = await findWebhook(s, a, id);
  await s.db.exec("DELETE FROM webhooks WHERE id = $1::uuid", [w.id]);
}

/* ------------------------------------------------------------------ */
/* Signing and delivery                                                */
/* ------------------------------------------------------------------ */

export function sign(secret: string, msgId: string, timestampSec: number, body: string): string {
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const sig = createHmac("sha256", key).update(`${msgId}.${timestampSec}.${body}`).digest("base64");
  return `v1,${sig}`;
}

/** Verify a delivery (what a receiver does). Exported for tests and the SDK. */
export function verifySignature(secret: string, headers: Record<string, string>, body: string, toleranceSec = 300, nowSec = Math.floor(Date.now() / 1000)) {
  const id = headers["webhook-id"] ?? headers["svix-id"];
  const ts = Number(headers["webhook-timestamp"] ?? headers["svix-timestamp"]);
  const sigs = (headers["webhook-signature"] ?? headers["svix-signature"] ?? "").split(" ");
  if (!id || !ts || Math.abs(nowSec - ts) > toleranceSec) return false;
  const expected = sign(secret, id, ts, body);
  return sigs.includes(expected);
}

/** Add body_url for message events whose body was too large to inline, or was trimmed from an old event. */
async function finalizePayload(s: Services, ev: EventRecord) {
  const p = ev.payload;
  if ((p?.message?.body_omitted || p?.message?.body_trimmed) && p.message.message_id) {
    const m = await s.db.one<{ body_key: string | null }>("SELECT body_key FROM messages WHERE id = $1::uuid", [p.message.message_id]);
    if (m?.body_key) {
      return {
        ...p,
        message: {
          ...p.message,
          body_url: await s.blob.presign(m.body_key, 3600),
          body_expires_at: new Date(s.now().getTime() + 3600_000).toISOString(),
        },
      };
    }
  }
  return p;
}

async function attempt(s: Services, delivery: any, webhook: any, ev: EventRecord) {
  const body = JSON.stringify(await finalizePayload(s, ev));
  const ts = Math.floor(s.now().getTime() / 1000);
  // webhook-id is per webhook (stable across retries); event_id in the body is the dedupe key.
  const msgId = `msg_${delivery.id.replace(/-/g, "")}`;
  const signature = sign(webhook.secret, msgId, ts, body);
  let status: number | null = null;
  let error: string | null = null;
  try {
    const res = await s.fetch(webhook.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "user-agent": "RabbitMail-Webhooks/1.0",
        "webhook-id": msgId,
        "webhook-timestamp": String(ts),
        "webhook-signature": signature,
        "svix-id": msgId,
        "svix-timestamp": String(ts),
        "svix-signature": signature,
      },
      body,
      redirect: "manual",
      signal: AbortSignal.timeout(s.config.webhookTimeoutMs),
    });
    status = res.status;
    await res.body?.cancel().catch(() => undefined);
  } catch (e: any) {
    error = String(e?.message ?? e).slice(0, 500);
  }
  const ok = status !== null && status >= 200 && status < 300;
  const n = delivery.attempt + 1;
  const now = s.now();
  if (ok) {
    await s.db.exec(
      `UPDATE webhook_deliveries SET attempt = $2::int, status = 'succeeded', last_status_code = $3::int, last_error = NULL, updated_at = now() WHERE id = $1::uuid`,
      [delivery.id, n, status],
    );
    if (webhook.failing_since) await s.db.exec("UPDATE webhooks SET failing_since = NULL WHERE id = $1::uuid", [webhook.id]);
    return true;
  }
  const done = n >= MAX_ATTEMPTS;
  const next = done ? now : new Date(now.getTime() + RETRY_DELAYS_SEC[n - 1] * 1000);
  await s.db.exec(
    `UPDATE webhook_deliveries SET attempt = $2::int, status = $3, next_attempt_at = $4::timestamptz,
            last_status_code = $5::int, last_error = $6, updated_at = now() WHERE id = $1::uuid`,
    [delivery.id, n, done ? "failed" : "pending", next, status, error ?? (status ? `HTTP ${status}` : null)],
  );
  const failingSince = webhook.failing_since ? new Date(webhook.failing_since) : now;
  if (!webhook.failing_since) await s.db.exec("UPDATE webhooks SET failing_since = $2::timestamptz WHERE id = $1::uuid", [webhook.id, now]);
  else if (now.getTime() - failingSince.getTime() > DISABLE_AFTER_MS) {
    await s.db.exec("UPDATE webhooks SET enabled = false, disabled_reason = 'failing_for_5_days', updated_at = now() WHERE id = $1::uuid", [webhook.id]);
    s.log("warn", "webhook disabled after 5 days of failures", { webhookId: webhook.id });
  }
  return false;
}

/** Fan one event out: create a delivery per matching webhook, try each now, push to WebSockets. */
export async function fanoutEvent(s: Services, event: string | EventRecord) {
  // The publisher already holds the record; only a bare id needs reading back.
  const ev =
    typeof event === "string"
      ? await s.db.one<EventRecord>("SELECT id, org_id, pod_id, inbox_id, event_type, payload, created_at FROM events WHERE id = $1", [event])
      : event;
  if (!ev) return { webhooks: 0, sockets: 0 };
  const hooks = await s.db.query<any>(
    `SELECT * FROM webhooks
      WHERE org_id = $1::uuid AND enabled AND $2 = ANY(event_types)
        AND ((cardinality(pod_ids) = 0 AND cardinality(inbox_ids) = 0)
             OR ($3::uuid IS NOT NULL AND $3::uuid = ANY(pod_ids))
             OR ($4::uuid IS NOT NULL AND $4::uuid = ANY(inbox_ids)))`,
    [ev.org_id, ev.event_type, ev.pod_id, ev.inbox_id],
  );
  let delivered = 0;
  for (const w of hooks) {
    const d = await s.db.one<any>(
      `INSERT INTO webhook_deliveries (webhook_id, event_id) VALUES ($1::uuid, $2)
       ON CONFLICT (webhook_id, event_id) DO NOTHING RETURNING *`,
      [w.id, ev.id],
    );
    if (!d) continue; // already handled by a previous run of this event
    if (await attempt(s, d, w, ev)) delivered++;
  }
  const sockets = await pushToSockets(s, ev);
  return { webhooks: delivered, sockets };
}

/** Scheduled: retry deliveries whose next attempt is due. */
export async function processDueDeliveries(s: Services, limit = 100) {
  const due = await s.db.query<any>(
    `SELECT d.*, to_jsonb(w) AS webhook FROM webhook_deliveries d JOIN webhooks w ON w.id = d.webhook_id
      WHERE d.status = 'pending' AND d.attempt > 0 AND d.next_attempt_at <= $1::timestamptz AND w.enabled
      ORDER BY d.next_attempt_at LIMIT $2::int`,
    [s.now(), limit],
  );
  let ok = 0;
  for (const d of due) {
    const ev = await s.db.one<EventRecord>("SELECT id, org_id, pod_id, inbox_id, event_type, payload, created_at FROM events WHERE id = $1", [d.event_id]);
    if (!ev) continue;
    if (await attempt(s, d, d.webhook, ev)) ok++;
  }
  return { due: due.length, succeeded: ok };
}

async function pushToSockets(s: Services, ev: EventRecord) {
  const conns = await s.ws.listByOrg(ev.org_id);
  let sent = 0;
  for (const c of conns) {
    if (c.pod_id && c.pod_id !== ev.pod_id) continue;
    if (c.inbox_id && c.inbox_id !== ev.inbox_id) continue;
    const sub = c.subscriptions;
    if (!sub) continue; // must subscribe first
    if (sub.event_types?.length && !sub.event_types.includes(ev.event_type)) continue;
    const filtered = (sub.inbox_ids?.length ?? 0) > 0 || (sub.pod_ids?.length ?? 0) > 0;
    if (filtered && !(sub.inbox_ids ?? []).includes(ev.inbox_id ?? "") && !(sub.pod_ids ?? []).includes(ev.pod_id ?? "")) continue;
    const ok = await s.ws.post(c.connection_id, { type: "event", ...(await finalizePayload(s, ev)) }).catch(() => true);
    if (ok) sent++;
    else await s.ws.remove(c.connection_id);
  }
  return sent;
}
