/**
 * Keeps the operational tables from growing without bound. Runs hourly in the process that runs
 * scheduled jobs. Customer data (messages, threads, attachments) is never touched here; this only
 * clears bookkeeping that has served its purpose:
 *
 * - idempotency keys older than 24 hours (a retry with the same key after that is a new request);
 * - send dead letters older than 30 days (the message itself stays, marked failed);
 * - webhook delivery records older than 30 days (retries end after about 27 hours);
 * - event payloads older than 14 days are slimmed: the full message (headers, body text) and thread
 *   are replaced by the fields the activity feed shows. The event row, its type and count stay, so
 *   metrics, billing counts and reputation are unchanged.
 *
 * Every step works in batches and stops after a few, so one run never holds locks for long or
 * floods the database; a backlog clears over successive runs.
 */
import type { Param } from "../lib/db";
import type { Services } from "../lib/services";

export const RETENTION = {
  idempotencyHours: 24,
  deadLetterDays: 30,
  webhookDeliveryDays: 30,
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

/**
 * Slim message events older than the cutoff, oldest first, resuming from the stored marker. Uses the
 * index on events(created_at).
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
        `UPDATE events SET payload = (payload - 'thread') || jsonb_build_object(
            'message', jsonb_strip_nulls(jsonb_build_object(
              'message_id', payload->'message'->'message_id',
              'inbox_id',   payload->'message'->'inbox_id',
              'thread_id',  payload->'message'->'thread_id',
              'from',       payload->'message'->'from',
              'to',         payload->'message'->'to',
              'subject',    payload->'message'->'subject',
              'timestamp',  payload->'message'->'timestamp')),
            'trimmed', true)
          WHERE id = ANY($1::text[]) AND payload ? 'message' AND NOT payload ? 'trimmed'`,
        [rows.map((r) => r.id)],
      );
    }
    // Next batch starts at the newest row seen (rows sharing that timestamp are skipped by the
    // 'trimmed' check). A full batch of one timestamp would never advance, so step past it.
    const last = rows.length ? new Date(rows[rows.length - 1].created_at) : cutoff;
    from = rows.length < opts.batch ? cutoff : last.getTime() > from.getTime() ? last : new Date(from.getTime() + 1);
  }
  await s.db.exec(
    `INSERT INTO maintenance_state (key, value, updated_at) VALUES ($1, $2, now())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [TRIM_KEY, from.toISOString()],
  );
  return total;
}

export interface RetentionResult {
  idempotency_keys: number;
  dead_letters: number;
  webhook_deliveries: number;
  events_trimmed: number;
}

export async function runRetention(s: Services, opts = RETENTION): Promise<RetentionResult> {
  const now = s.now().getTime();
  const result: RetentionResult = {
    idempotency_keys: await deleteInBatches(s, "idempotency_keys", "created_at < $1::timestamptz", [new Date(now - opts.idempotencyHours * 3_600_000)], opts),
    dead_letters: await deleteInBatches(s, "send_dead_letters", "failed_at < $1::timestamptz", [new Date(now - opts.deadLetterDays * DAY_MS)], opts),
    webhook_deliveries: await deleteInBatches(
      s,
      "webhook_deliveries",
      "updated_at < $1::timestamptz",
      [new Date(now - opts.webhookDeliveryDays * DAY_MS)],
      opts,
    ),
    events_trimmed: await trimEventPayloads(s, new Date(now - opts.eventPayloadDays * DAY_MS), opts),
  };
  if (Object.values(result).some((n) => n > 0)) s.log("info", "retention", { ...result });
  return result;
}
