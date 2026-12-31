/**
 * Events are written to the `events` table inside the same transaction as the state change
 * (transactional outbox), then published to the bus after commit. A sweeper republishes
 * anything left unpublished, so a crash between commit and publish never loses an event.
 */
import type { Db } from "../lib/db";
import type { EventRecord, Services } from "../lib/services";
import { eventId } from "../lib/ids";
import { defer } from "../lib/background";

export const DELIVERABLE_EVENT_TYPES = [
  "message.received",
  "message.sent",
  "message.failed",
  "message.delivered",
  "message.bounced",
  "message.complained",
  "message.rejected",
  "message.opened",
  "domain.verified",
  "domain.reputation_alert",
  "domain.suspended",
] as const;

export const METRIC_EVENT_TYPES = [
  "message.received",
  "message.received.spam",
  "message.received.blocked",
  "message.received.unauthenticated",
  "message.sent",
  "message.failed",
  "message.delivered",
  "message.bounced",
  "message.complained",
  "message.rejected",
  "message.opened",
  "domain.verified",
  "domain.reputation_alert",
  "domain.suspended",
] as const;

export interface NewEvent {
  /** Deterministic id makes the insert idempotent (duplicate SQS deliveries of one SES event). */
  id?: string;
  org_id: string;
  pod_id?: string | null;
  inbox_id?: string | null;
  event_type: string;
  message_id?: string | null;
  count?: number;
  /** false = recorded for metrics only, never delivered to webhooks/websockets. */
  deliver?: boolean;
  data?: Record<string, unknown>;
}

export type Emit = (e: NewEvent) => Promise<EventRecord | null>;

export async function insertEvent(db: Db, e: NewEvent, now: Date): Promise<EventRecord | null> {
  const id = e.id ?? eventId();
  const payload = { event_type: e.event_type, event_id: id, timestamp: now.toISOString(), pod_id: e.pod_id ?? null, ...(e.data ?? {}) };
  const row = await db.one<EventRecord>(
    `INSERT INTO events (id, org_id, pod_id, inbox_id, event_type, message_id, count, deliver, payload, created_at)
     VALUES ($1, $2::uuid, $3::uuid, $4::uuid, $5, $6::uuid, $7::int, $8::boolean, $9::jsonb, $10::timestamptz)
     ON CONFLICT (id) DO NOTHING
     RETURNING id, org_id, pod_id, inbox_id, event_type, payload, created_at`,
    [
      id,
      e.org_id,
      e.pod_id ?? null,
      e.inbox_id ?? null,
      e.event_type,
      e.message_id ?? null,
      e.count ?? 1,
      e.deliver ?? true,
      payload,
      now,
    ],
  );
  return row;
}

/**
 * Run fn in a transaction with an emit() helper. The emitted events are published after commit, in
 * the background: the caller (a send, an SES notification, inbound mail) does not wait for webhooks.
 */
export async function withEvents<T>(s: Services, fn: (db: Db, emit: Emit) => Promise<T>): Promise<T> {
  const emitted: EventRecord[] = [];
  const out = await s.db.tx(async (db) => {
    const emit: Emit = async (e) => {
      const rec = await insertEvent(db, e, s.now());
      if (rec && e.deliver !== false) emitted.push(rec);
      return rec;
    };
    return fn(db, emit);
  });
  publishLater(s, emitted);
  return out;
}

/** Publish after the current request returns. If this process dies first, the sweeper publishes them. */
export function publishLater(s: Services, events: EventRecord[]) {
  if (events.length) defer(s, "publish", () => publish(s, events));
}

export async function publish(s: Services, events: EventRecord[]) {
  if (!events.length) return;
  try {
    await s.bus.publish(events);
    await s.db.exec("UPDATE events SET published_at = now() WHERE id = ANY($1::text[])", [events.map((e) => e.id)]);
  } catch (err) {
    s.log("warn", "event publish failed; sweeper will retry", { error: String(err), count: events.length });
  }
}

/** Republish events that were committed but never published (older than 30s). */
export async function sweepUnpublished(s: Services, limit = 500): Promise<number> {
  const rows = await s.db.query<EventRecord>(
    `SELECT id, org_id, pod_id, inbox_id, event_type, payload, created_at FROM events
      WHERE published_at IS NULL AND deliver AND created_at < now() - interval '30 seconds'
      ORDER BY created_at LIMIT $1::int`,
    [limit],
  );
  await publish(s, rows);
  return rows.length;
}
