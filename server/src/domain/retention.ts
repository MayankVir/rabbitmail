/**
 * Keeps the operational tables from growing without bound. Runs hourly in the process that runs
 * scheduled jobs. Customer data (messages, threads, attachments) is never touched, and neither is
 * anything metrics, analytics or telemetry read: no event row is ever deleted, and send dead
 * letters (the record of failed sends) are kept. What it clears:
 *
 * - idempotency keys older than 24 hours (a retry with the same key after that is a new request);
 * - webhook delivery records older than 90 days (retries end after about 27 hours; nothing reports
 *   on them past the 90-day metrics window);
 * - in events older than 14 days, the copy of the email's content inside the payload: body text and
 *   html, raw headers and the references list. That content is a duplicate of what the message
 *   itself keeps (messages table and storage). Every other field stays: type, count, timestamps,
 *   addresses, subject, campaign_id, lead_email, metadata, labels, status, the thread with its
 *   reply and follow-up figures, bounce/complaint/delivery/open details. The message gets
 *   `body_trimmed: true`.
 *
 * Every step works in batches and stops after a few, so one run never holds locks for long or
 * floods the database; a backlog clears over successive runs.
 */
import { json, type Param } from "../lib/db";
import type { Services } from "../lib/services";
import { MSG_COLS, serializeMessage, type MessageRow } from "./messages";
import { serializeThread } from "./threads";

export const RETENTION = {
  idempotencyHours: 24,
  webhookDeliveryDays: 90,
  eventPayloadDays: 14,
  batch: 5000,
  maxBatches: 10,
};

const DAY_MS = 86_400_000;

/** Delete rows matching `where` in batches of RETENTION.batch, at most maxBatches. Returns rows deleted. */
async function deleteInBatches(s: Services, table: string, where: string, params: Param[], opts = RETENTION): Promise<number> {
  let total = 0;
  for (let i = 0; i < opts.maxBatches; i++) {
    const n = await s.db.exec(
      `DELETE FROM ${table} WHERE ctid = ANY(ARRAY(SELECT ctid FROM ${table} WHERE ${where} LIMIT ${opts.batch}))`,
      params,
    );
    total += n;
    if (n < opts.batch) break;
  }
  return total;
}

const TRIM_KEY = "events_trimmed_through";

/** The parts of a message in an event payload that duplicate the stored email and take the space. */
const CONTENT_FIELDS = ["text", "html", "extracted_text", "extracted_html", "headers", "references"];

/**
 * Drop the email content from message events older than the cutoff, oldest first, resuming from the
 * stored marker. Uses the index on events(created_at).
 */
async function trimEventPayloads(s: Services, cutoff: Date, opts = RETENTION): Promise<number> {
  const state = await s.db.one<{ value: string }>("SELECT value FROM maintenance_state WHERE key = $1", [TRIM_KEY]);
  let from = state ? new Date(state.value) : new Date(0);
  let total = 0;
  for (let i = 0; i < opts.maxBatches && from < cutoff; i++) {
    const rows = await s.db.query<{ id: string; created_at: string }>(
      `SELECT id, created_at FROM events WHERE created_at >= $1::timestamptz AND created_at < $2::timestamptz
        ORDER BY created_at LIMIT $3::int`,
      [from, cutoff, opts.batch],
    );
    if (rows.length) {
      total += await s.db.exec(
        `UPDATE events
            SET payload = jsonb_set(payload, '{message}', ((payload->'message') - $2::text[]) || '{"body_trimmed": true}'::jsonb)
          WHERE id = ANY($1::text[]) AND jsonb_typeof(payload->'message') = 'object' AND (payload->'message') ?| $2::text[]`,
        [rows.map((r) => r.id), CONTENT_FIELDS],
      );
    }
    // Next batch starts at the newest row seen (rows sharing that timestamp have nothing left to
    // drop and are skipped). A full batch of one timestamp would never advance, so step past it.
    const last = rows.length ? new Date(rows[rows.length - 1].created_at) : cutoff;
    from = rows.length < opts.batch ? cutoff : last.getTime() > from.getTime() ? last : new Date(from.getTime() + 1);
  }
  await setState(s, TRIM_KEY, from.toISOString());
  return total;
}

const REPAIR_KEY = "events_repair_v1";

/**
 * One-time repair. The first version of this job (32e4531, live for a few minutes on 2026-12-31)
 * slimmed old message events down to seven fields, dropping campaign_id, lead_email, metadata,
 * labels, cc, status and the thread. Those events carry `trimmed: true`. Everything they lost is
 * still in the messages, threads and attachments tables, so rebuild it from there (without the
 * email content, as the trim now does). The fields the slim payload kept win over current values.
 */
async function repairOverTrimmed(s: Services, opts = RETENTION): Promise<number> {
  const state = await s.db.one<{ value: string }>("SELECT value FROM maintenance_state WHERE key = $1", [REPAIR_KEY]);
  if (state?.value === "done") return 0;
  const trimmed = await s.db.one<{ value: string }>("SELECT value FROM maintenance_state WHERE key = $1", [TRIM_KEY]);
  const through = trimmed ? new Date(trimmed.value) : null;
  let from = state ? new Date(state.value) : new Date(0);
  const batch = Math.min(opts.batch, 1000);
  let total = 0;
  let done = !through;
  for (let i = 0; i < opts.maxBatches && !done; i++) {
    const rows = await s.db.query<{ id: string; event_type: string; message_id: string | null; payload: Record<string, any>; created_at: string }>(
      `SELECT id, event_type, message_id, payload, created_at FROM events
        WHERE created_at >= $1::timestamptz AND created_at < $2::timestamptz AND payload ? 'trimmed'
        ORDER BY created_at LIMIT $3::int`,
      [from, through, batch],
    );
    if (rows.length) {
      const ids = [...new Set(rows.map((r) => r.message_id ?? r.payload?.message?.message_id).filter((x): x is string => typeof x === "string"))];
      const msgs = new Map(
        (await s.db.query<MessageRow>(`SELECT ${MSG_COLS} FROM messages m JOIN inboxes i ON i.id = m.inbox_id WHERE m.id = ANY($1::uuid[])`, [ids])).map((m) => [m.id, m]),
      );
      const atts = new Map<string, any[]>();
      for (const a of await s.db.query<any>("SELECT * FROM attachments WHERE message_id = ANY($1::uuid[]) ORDER BY created_at, id", [ids])) {
        atts.set(a.message_id, [...(atts.get(a.message_id) ?? []), a]);
      }
      const threadIds = [...new Set([...msgs.values()].map((m) => m.thread_id))];
      const threads = new Map(
        (await s.db.query<any>("SELECT t.*, i.address AS inbox_address FROM threads t JOIN inboxes i ON i.id = t.inbox_id WHERE t.id = ANY($1::uuid[])", [threadIds])).map((t) => [
          t.id,
          t,
        ]),
      );
      const fixed = rows.map((r) => {
        const { trimmed: _t, ...rest } = r.payload;
        const slim = (rest.message ?? {}) as Record<string, unknown>;
        const m = msgs.get(r.message_id ?? (slim.message_id as string));
        const received = r.event_type === "message.received";
        const full: Record<string, unknown> = m ? { ...serializeMessage(m, received ? { attachments: atts.get(m.id) ?? [] } : {}) } : {};
        for (const f of CONTENT_FIELDS) delete full[f];
        const t = m && received ? threads.get(m.thread_id) : null;
        return { id: r.id, p: { ...rest, message: { ...full, ...slim, body_trimmed: true }, ...(t ? { thread: serializeThread(t) } : {}) } };
      });
      total += await s.db.exec(
        `UPDATE events e SET payload = v.p FROM jsonb_to_recordset($1::jsonb) AS v(id text, p jsonb) WHERE e.id = v.id`,
        [json(fixed)],
      );
      from = new Date(rows[rows.length - 1].created_at);
    }
    if (rows.length < batch) done = true;
  }
  await setState(s, REPAIR_KEY, done ? "done" : from.toISOString());
  return total;
}

export interface RetentionResult {
  idempotency_keys: number;
  webhook_deliveries: number;
  events_trimmed: number;
  events_repaired: number;
}

export async function runRetention(s: Services, opts = RETENTION): Promise<RetentionResult> {
  const now = s.now().getTime();
  const result: RetentionResult = {
    idempotency_keys: await deleteInBatches(s, "idempotency_keys", "created_at < $1::timestamptz", [new Date(now - opts.idempotencyHours * 3_600_000)], opts),
    webhook_deliveries: await deleteInBatches(
      s,
      "webhook_deliveries",
      "updated_at < $1::timestamptz",
      [new Date(now - opts.webhookDeliveryDays * DAY_MS)],
      opts,
    ),
    events_repaired: await repairOverTrimmed(s, opts),
    events_trimmed: await trimEventPayloads(s, new Date(now - opts.eventPayloadDays * DAY_MS), opts),
  };
  if (Object.values(result).some((n) => n > 0)) s.log("info", "retention", { ...result });
  await setState(s, "last_run", JSON.stringify({ at: new Date(now).toISOString(), ...result }));
  return result;
}

async function setState(s: Services, key: string, value: string) {
  await s.db.exec(
    `INSERT INTO maintenance_state (key, value, updated_at) VALUES ($1, $2, now())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [key, value],
  );
}

/** For GET /admin/retention: the rules, the last run, progress markers and what is left to repair. */
export async function retentionStatus(s: Services) {
  const rows = await s.db.query<{ key: string; value: string; updated_at: string }>("SELECT key, value, updated_at FROM maintenance_state ORDER BY key");
  const state = Object.fromEntries(rows.map((r) => [r.key, { value: r.key === "last_run" ? JSON.parse(r.value) : r.value, updated_at: r.updated_at }]));
  const through = rows.find((r) => r.key === TRIM_KEY)?.value;
  const left = through
    ? await s.db.one<{ n: number }>("SELECT count(*)::int AS n FROM events WHERE created_at < $1::timestamptz AND payload ? 'trimmed'", [new Date(through)])
    : null;
  return { rules: RETENTION, state, over_trimmed_events_left: left?.n ?? 0 };
}
