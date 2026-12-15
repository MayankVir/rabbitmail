/**
 * WebSocket protocol (API Gateway WebSocket API):
 *   connect   wss://<ws-endpoint>?api_key=rm_...   (or an Authorization header)
 *   send      {"type":"subscribe","inbox_ids":["a@x.com"],"pod_ids":[],"event_types":["message.received"]}
 *   receive   {"type":"subscribed",...} then {"type":"event","event_type":"message.received",...}
 */
import type { Services } from "../lib/services";
import { authenticate } from "./auth";
import { ApiError } from "../lib/errors";
import { DELIVERABLE_EVENT_TYPES } from "./events";

export async function wsConnect(s: Services, connectionId: string, key: string | undefined) {
  try {
    const a = await authenticate(s, key?.startsWith("rm_") ? `Bearer ${key}` : key);
    await s.ws.save({
      connection_id: connectionId,
      org_id: a.orgId,
      pod_id: a.podId,
      inbox_id: a.inboxId,
      subscriptions: null,
      connected_at: s.now().toISOString(),
    });
    return { statusCode: 200 };
  } catch (e) {
    return { statusCode: e instanceof ApiError ? e.status : 500 };
  }
}

export async function wsDisconnect(s: Services, connectionId: string) {
  await s.ws.remove(connectionId);
  return { statusCode: 200 };
}

export async function wsMessage(s: Services, connectionId: string, raw: string | undefined) {
  const conn = await s.ws.get(connectionId);
  if (!conn) return { statusCode: 410 };
  let msg: any;
  try {
    msg = JSON.parse(raw ?? "{}");
  } catch {
    await s.ws.post(connectionId, { type: "error", message: "Messages must be JSON" });
    return { statusCode: 200 };
  }
  if (msg.type === "ping") {
    await s.ws.post(connectionId, { type: "pong" });
    return { statusCode: 200 };
  }
  if (msg.type !== "subscribe") {
    await s.ws.post(connectionId, { type: "error", message: `Unknown message type: ${msg.type}` });
    return { statusCode: 200 };
  }
  const eventTypes: string[] = (msg.event_types ?? []).filter((t: string) => (DELIVERABLE_EVENT_TYPES as readonly string[]).includes(t));
  const addresses: string[] = (msg.inbox_ids ?? []).map((x: string) => String(x).toLowerCase());
  const inboxes = addresses.length
    ? await s.db.query<{ id: string; address: string }>(
        `SELECT id, address FROM inboxes WHERE address = ANY($1::text[]) AND org_id = $2::uuid
           AND ($3::uuid IS NULL OR pod_id = $3::uuid) AND ($4::uuid IS NULL OR id = $4::uuid)`,
        [addresses, conn.org_id, conn.pod_id ?? null, conn.inbox_id ?? null],
      )
    : [];
  const missing = addresses.filter((a) => !inboxes.some((i) => i.address === a));
  if (missing.length) {
    await s.ws.post(connectionId, { type: "error", message: `Inboxes not found: ${missing.join(", ")}` });
    return { statusCode: 200 };
  }
  const podIds: string[] = (msg.pod_ids ?? []).filter((p: string) => !conn.pod_id || p === conn.pod_id);
  await s.ws.save({ ...conn, subscriptions: { inbox_ids: inboxes.map((i) => i.id), pod_ids: podIds, event_types: eventTypes } });
  await s.ws.post(connectionId, { type: "subscribed", inbox_ids: addresses, pod_ids: podIds, event_types: eventTypes });
  return { statusCode: 200 };
}
