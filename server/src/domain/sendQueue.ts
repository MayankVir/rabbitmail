/**
 * The outbound send queue. Every send goes through it; nothing calls SES straight from a request.
 *
 *   API      validate → build the MIME → store it → one transaction: thread + message ('queued')
 *            + a send_queue row → answer 202 queued. Console sends are sent at once by the API
 *            itself (sendNow) and answer 200 sent, so the dashboard behaves as before.
 *   Sender   (the worker; the API when no worker is deployed) claims due rows, highest priority
 *            first, at most RM_SEND_RATE recipients a second overall and each org's sendPerSecond,
 *            sends them, marks the message 'sent' and emits message.sent.
 *   Failure  temporary errors (SES throttling, network, database) retry with growing waits;
 *            permanent ones (SES rejects the message, a suspended domain) and the last failed retry
 *            move the row to send_dead_letters, mark the message 'failed' and emit message.failed.
 *            Dead letters can be replayed into the queue.
 *
 * Everything lives in Postgres and the blob store, so it survives restarts and deploys: a claimed
 * row carries a lease (locked_until), and if its sender dies the next one takes it over. Before
 * sending, a sender checks the message was not already sent, so a send is repeated only if a
 * process dies in the moment between SES accepting it and the database recording that.
 */
import type { Services } from "../lib/services";
import type { Db } from "../lib/db";
import { json } from "../lib/db";
import { ApiError, badRequest } from "../lib/errors";
import { isUuid } from "../lib/ids";
import { uniqueAddresses } from "../lib/addresses";
import { cached } from "../lib/cache";
import { withEvents } from "./events";
import { sendDomain } from "./policy";
import { planOf } from "./orgs";
import { tenantName } from "./domains";
import { MSG_COLS, serializeMessage, type MessageRow } from "./messages";

/** Recipients per second across every organization (keep under the SES account's sending rate). */
export const sendRate = () => Math.max(1, Number(process.env.RM_SEND_RATE ?? 10));
/** How long a claimed row stays with its sender before another may take it. */
const LEASE_MS = 2 * 60_000;
/** Waits between attempts: 9 attempts in all, about 55 minutes from the first to the last. */
const RETRY_DELAYS_S = [5, 15, 30, 60, 120, 300, 900, 1800];
export const MAX_ATTEMPTS = RETRY_DELAYS_S.length + 1;
/** Sends one sender runs at the same time. */
const MAX_CONCURRENT = 20;

export const PRIORITY_IMMEDIATE = 0;
export const PRIORITY_BULK = 1;

export interface Envelope {
  from: string;
  to: string[];
  cc: string[];
  bcc: string[];
  configurationSet?: string;
  tags: Record<string, string>;
  /** Distinct recipients: what SES counts against its rate, and what quotas count. */
  recipients: number;
  raw_key: string;
  inbox: { id: string; org_id: string; domain_id: string | null; address: string };
}

interface QueueRow {
  message_id: string;
  org_id: string;
  priority: number;
  envelope: Envelope;
  attempts: number;
  errors: { at: string; code: string; message: string }[];
  /** From the message, read in the same statement that claims the row. */
  ses_message_id: string | null;
  current_rfc: string;
}

/* ------------------------------------------------------------------ enqueue */

/** Add a message to the queue, inside the transaction that saves it as 'queued'. */
export async function enqueueSend(s: Services, db: Db, q: { messageId: string; orgId: string; priority: number; envelope: Envelope }) {
  const now = s.now();
  await db.exec(
    `INSERT INTO send_queue (message_id, org_id, priority, envelope, next_attempt_at, created_at)
     VALUES ($1::uuid, $2::uuid, $3::smallint, $4::jsonb, $5::timestamptz, $5::timestamptz)`,
    [q.messageId, q.orgId, q.priority, json(q.envelope), now],
  );
}

/**
 * Immediate unless this organization already has mail waiting: a one-off send then never waits
 * behind another organization's bulk, while a big batch still queues as bulk after its first few.
 */
export async function priorityFor(s: Services, orgId: string, consoleUser: boolean) {
  if (consoleUser) return PRIORITY_IMMEDIATE;
  const r = await s.db.one<{ n: number }>("SELECT count(*)::int AS n FROM (SELECT 1 FROM send_queue WHERE org_id = $1::uuid LIMIT 3) x", [orgId]);
  return (r?.n ?? 0) < 3 ? PRIORITY_IMMEDIATE : PRIORITY_BULK;
}

/** Priorities for n sends of one batch: the first few are immediate while the org's queue is short. */
export async function batchPriorities(s: Services, orgId: string, n: number): Promise<number[]> {
  if (!n) return [];
  const r = await s.db.one<{ n: number }>("SELECT count(*)::int AS n FROM (SELECT 1 FROM send_queue WHERE org_id = $1::uuid LIMIT 3) x", [orgId]);
  const waiting = r?.n ?? 0;
  return Array.from({ length: n }, (_, i) => (waiting + i < 3 ? PRIORITY_IMMEDIATE : PRIORITY_BULK));
}

/** Recipients waiting in the queue: counted with sent mail against daily and monthly quotas. */
export async function queuedRecipients(s: Services, orgId: string) {
  const r = await s.db.one<{ n: number }>(
    "SELECT coalesce(sum((envelope->>'recipients')::int), 0)::int AS n FROM send_queue WHERE org_id = $1::uuid",
    [orgId],
  );
  return r?.n ?? 0;
}

/* ---------------------------------------------------------- one attempt */

type Outcome = { outcome: "sent"; rfcMessageId: string } | { outcome: "retry"; error: Failure } | { outcome: "failed"; error: Failure };

interface Failure {
  code: string;
  message: string;
  permanent: boolean;
}

/** What an error means for the queue: worth another try, or final. */
export function classify(e: any): Failure {
  const name = String(e?.name ?? "");
  const message = String(e?.message ?? e).slice(0, 1000);
  if (e instanceof ApiError) return { code: e.code, message: e.message, permanent: e.status < 500 && e.status !== 429 };
  if (name === "MessageRejected" || name === "BadRequestException") {
    return { code: /not verified/i.test(message) ? "domain_not_verified" : "message_rejected", message, permanent: true };
  }
  if (name === "MailFromDomainNotVerifiedException") return { code: "domain_not_verified", message, permanent: true };
  if (name === "NoSuchKey" || /no such key|not found in blob/i.test(message)) return { code: "message_content_missing", message, permanent: true };
  if (name === "TooManyRequestsException" || name === "LimitExceededException" || name === "Throttling") return { code: "ses_throttled", message, permanent: false };
  if (name === "AccountSuspendedException" || name === "SendingPausedException") return { code: "sending_paused", message, permanent: false };
  return { code: "send_error", message, permanent: false };
}

/** The error a console send answers with when its message failed for good. */
function failureError(f: Failure): ApiError {
  switch (f.code) {
    case "domain_not_verified":
      return new ApiError(422, f.code, `Sending identity not verified: ${f.message}`, "Verify the inbox's domain.");
    case "message_rejected":
      return new ApiError(400, f.code, `Message rejected: ${f.message}`);
    case "account_suspended":
    case "domain_suspended":
    case "inbox_suspended":
      return new ApiError(403, f.code, f.message);
    default:
      return new ApiError(502, f.code, `The message could not be sent: ${f.message}`);
  }
}

const orgRow = (s: Services, orgId: string) =>
  cached(s, `sender-org:${orgId}`, 60_000, () => s.db.one<any>("SELECT * FROM organizations WHERE id = $1::uuid", [orgId]));

/** The SES tenant for a send: the domain's own tenant, or the org's tenant when tenants are on globally. */
export async function sendingTenant(s: Services, inbox: { org_id: string; domain_id: string | null }) {
  if (inbox.domain_id) {
    const d = await sendDomain(s, inbox.domain_id);
    if (d?.ses_tenant) return d.ses_tenant;
  }
  return s.config.sesTenantsEnabled ? tenantName(inbox.org_id) : undefined;
}

/** Send one claimed row and record what happened. Never throws. */
async function attempt(s: Services, row: QueueRow): Promise<Outcome> {
  const env = row.envelope;
  try {
    if (row.ses_message_id) {
      // An earlier sender got it out and stopped before tidying up.
      await s.db.exec("DELETE FROM send_queue WHERE message_id = $1::uuid", [row.message_id]);
      return { outcome: "sent", rfcMessageId: row.current_rfc };
    }

    // Suspensions that came after the message was accepted stop it here.
    const org = await orgRow(s, row.org_id);
    if (org?.suspended_at) throw new ApiError(403, "account_suspended", "This organization's sending has been suspended");
    if (env.inbox.domain_id) {
      const d = await sendDomain(s, env.inbox.domain_id);
      if (d?.suspended_at) throw new ApiError(403, "domain_suspended", `Sending from ${d.name} has been suspended`);
    }

    const raw = await s.blob.get(env.raw_key);
    const tenant = await sendingTenant(s, env.inbox);
    const send = (t: string | undefined) =>
      s.mailer.sendRaw({ from: env.from, to: env.to, cc: env.cc, bcc: env.bcc, raw, configurationSet: env.configurationSet, tags: env.tags, tenant: t });
    let sesMessageId: string;
    try {
      sesMessageId = (await send(tenant)).sesMessageId;
    } catch (e: any) {
      // A tenant problem (missing, not associated, paused by SES) must not stop the org's mail:
      // send once more without it and leave a trace for the operator.
      if (!tenant || !/tenant/i.test(`${e?.name ?? ""} ${e?.message ?? ""}`)) throw e;
      s.log("warn", "tenant send failed; sent without tenant", { tenant, error: String(e?.message ?? e) });
      sesMessageId = (await send(undefined)).sesMessageId;
    }
    const rfcMessageId = `<${sesMessageId}@${s.config.sesMessageIdDomain}>`;
    await recordSent(s, row, sesMessageId, rfcMessageId);
    return { outcome: "sent", rfcMessageId };
  } catch (e) {
    const f = classify(e);
    try {
      return await recordFailure(s, row, f);
    } catch (e2) {
      // The database is not answering: the lease runs out and another attempt picks the row up.
      s.log("error", "send failure not recorded", { message_id: row.message_id, error: String((e2 as Error)?.message ?? e2), cause: f.message });
      return { outcome: "retry", error: f };
    }
  }
}


async function recordSent(s: Services, row: QueueRow, sesMessageId: string, rfcMessageId: string) {
  const now = s.now();
  const env = row.envelope;
  const write = () =>
    withEvents(s, async (db, emit) => {
      // One statement updates the message and returns it (with its inbox address) for the event.
      const m = await db.one<MessageRow>(
        `UPDATE messages m SET status = 'sent', ses_message_id = $2, rfc_message_id = $3, sent_at = $4::timestamptz
           FROM inboxes i WHERE i.id = m.inbox_id AND m.id = $1::uuid RETURNING ${MSG_COLS}`,
        [row.message_id, sesMessageId, rfcMessageId, now],
      );
      await db.exec("DELETE FROM send_queue WHERE message_id = $1::uuid", [row.message_id]);
      if (!m) return;
      const recipients = uniqueAddresses([...env.to, ...env.cc, ...env.bcc]);
      await emit({
        org_id: m.org_id,
        pod_id: m.pod_id,
        inbox_id: m.inbox_id,
        event_type: "message.sent",
        message_id: m.id,
        count: recipients.length,
        data: {
          message: serializeMessage(m),
          send: { inbox_id: m.inbox_address, thread_id: m.thread_id, message_id: m.id, timestamp: now.toISOString(), recipients },
        },
      });
    });
  // SES has the message now: try hard to record it, so the row is not sent a second time.
  for (let i = 0; ; i++) {
    try {
      return await write();
    } catch (e) {
      if (i >= 4) {
        s.log("error", "sent message not recorded", { message_id: row.message_id, ses_message_id: sesMessageId, error: String((e as Error)?.message ?? e) });
        throw e;
      }
      await new Promise((r) => setTimeout(r, 500 * 2 ** i));
    }
  }
}

async function recordFailure(s: Services, row: QueueRow, f: Failure): Promise<Outcome> {
  const now = s.now();
  const entry = { at: now.toISOString(), code: f.code, message: f.message };
  if (!f.permanent && row.attempts < MAX_ATTEMPTS) {
    const wait = RETRY_DELAYS_S[Math.min(row.attempts - 1, RETRY_DELAYS_S.length - 1)];
    await s.db.exec(
      `UPDATE send_queue SET locked_until = NULL, next_attempt_at = $2::timestamptz, last_error = $3, errors = errors || $4::jsonb
        WHERE message_id = $1::uuid`,
      [row.message_id, new Date(now.getTime() + wait * 1000), `${f.code}: ${f.message}`, json([entry])],
    );
    s.log("warn", "send failed; will retry", { message_id: row.message_id, attempt: row.attempts, code: f.code, retry_in_sec: wait });
    return { outcome: "retry", error: f };
  }
  await withEvents(s, async (db, emit) => {
    await db.exec(
      `INSERT INTO send_dead_letters (message_id, org_id, priority, envelope, attempts, error_code, error_message, errors, failed_at)
       VALUES ($1::uuid, $2::uuid, $3::smallint, $4::jsonb, $5::int, $6, $7, $8::jsonb, $9::timestamptz)`,
      [row.message_id, row.org_id, row.priority, json(row.envelope), row.attempts, f.code, f.message, json([...(row.errors ?? []), entry]), now],
    );
    await db.exec("DELETE FROM send_queue WHERE message_id = $1::uuid", [row.message_id]);
    const m = await db.one<MessageRow>(
      `UPDATE messages m SET status = 'failed' FROM inboxes i WHERE i.id = m.inbox_id AND m.id = $1::uuid RETURNING ${MSG_COLS}`,
      [row.message_id],
    );
    if (!m) return;
    await emit({
      org_id: m.org_id,
      pod_id: m.pod_id,
      inbox_id: m.inbox_id,
      event_type: "message.failed",
      message_id: m.id,
      count: row.envelope.recipients,
      data: {
        message: serializeMessage(m),
        failure: { inbox_id: m.inbox_address, thread_id: m.thread_id, message_id: m.id, timestamp: now.toISOString(), code: f.code, reason: f.message, attempts: row.attempts },
      },
    });
  });
  s.log("warn", "send failed for good", { message_id: row.message_id, attempts: row.attempts, code: f.code });
  return { outcome: "failed", error: f };
}

/* ------------------------------------------------------------- claiming */

/**
 * Claim rows by id; a row another sender holds (or already finished) is skipped. The same statement
 * reads whether the message already has an SES id, so a send needs no extra lookup.
 */
async function claim(s: Services, ids: string[]): Promise<QueueRow[]> {
  if (!ids.length) return [];
  const now = s.now();
  return s.db.query<QueueRow>(
    `UPDATE send_queue q SET locked_until = $2::timestamptz, attempts = q.attempts + 1
       FROM messages m
      WHERE q.message_id = ANY($1::uuid[]) AND m.id = q.message_id
        AND q.next_attempt_at <= $3::timestamptz AND (q.locked_until IS NULL OR q.locked_until <= $3::timestamptz)
      RETURNING q.message_id, q.org_id, q.priority, q.envelope, q.attempts, q.errors, m.ses_message_id, m.rfc_message_id AS current_rfc`,
    [ids, new Date(now.getTime() + LEASE_MS), now],
  );
}

/** Due rows in sending order (immediate first, then oldest). */
async function dueCandidates(s: Services, limit: number) {
  const now = s.now();
  return s.db.query<{ message_id: string; org_id: string; n: number }>(
    `SELECT message_id, org_id, (envelope->>'recipients')::int AS n FROM send_queue
      WHERE next_attempt_at <= $1::timestamptz AND (locked_until IS NULL OR locked_until <= $1::timestamptz)
      ORDER BY priority, next_attempt_at, created_at LIMIT $2::int`,
    [now, limit],
  );
}

/**
 * Send one message straight away from the request that queued it (console sends). If another
 * sender holds it, or the attempt fails in a way worth retrying, it stays queued.
 */
export async function sendNow(s: Services, messageId: string): Promise<{ status: "sent"; rfc_message_id: string } | { status: "queued" }> {
  const [row] = await claim(s, [messageId]);
  if (!row) return { status: "queued" };
  const r = await attempt(s, row);
  if (r.outcome === "sent") return { status: "sent", rfc_message_id: r.rfcMessageId };
  if (r.outcome === "failed") throw failureError(r.error);
  return { status: "queued" };
}

/* --------------------------------------------------------------- pacing */

/** Token bucket: `rate` per second, at most one second's worth saved up. */
class Bucket {
  private tokens: number;
  private at: number;
  constructor(
    public rate: number,
    private now: () => number,
  ) {
    this.tokens = rate;
    this.at = now();
  }
  available() {
    const t = this.now();
    this.tokens = Math.min(this.rate, this.tokens + ((t - this.at) / 1000) * this.rate);
    this.at = t;
    return this.tokens;
  }
  /** A message with more recipients than one second's worth may go once the bucket is full (it then runs into debt). */
  fits(n: number, alreadyTaken = 0) {
    return this.available() - alreadyTaken >= Math.min(n, this.rate);
  }
  take(n: number) {
    this.available();
    this.tokens -= n;
  }
  /** Milliseconds until `n` tokens are available (at most a full bucket). */
  waitMs(n = 1) {
    const missing = Math.min(n, this.rate) - this.available();
    return missing <= 0 ? 0 : Math.ceil((missing / this.rate) * 1000);
  }
}

const stats = { running: false, sent: 0, retried: 0, failed: 0, inflight: 0, last_tick_at: null as string | null };
const wakers = new Set<() => void>();

/** Tell a sender in this process that new mail is waiting (no-op when none runs here). */
export function wakeSender() {
  for (const w of wakers) w();
}

export interface Sender {
  /** One round: claim what the rates allow right now and start sending it. Returns rows claimed. */
  tick(): Promise<number>;
  /** Wait for the sends in progress to finish. */
  settle(): Promise<void>;
  /** After a busy round: how long until the next one can send a useful batch. */
  waitMs(): number;
}

export function createSender(s: Services, opts: { rate?: number; maxConcurrent?: number; perOrgRates?: boolean } = {}): Sender {
  const clock = () => s.now().getTime();
  const global = new Bucket(opts.rate ?? sendRate(), clock);
  const orgs = new Map<string, Bucket>();
  const inflight = new Set<Promise<unknown>>();
  const maxConcurrent = opts.maxConcurrent ?? MAX_CONCURRENT;

  const orgBucket = async (orgId: string) => {
    let b = orgs.get(orgId);
    const org = await orgRow(s, orgId);
    const perSecond = org && opts.perOrgRates !== false ? planOf(s, org).sendPerSecond : null;
    const rate = Math.min(global.rate, perSecond ?? global.rate);
    if (!b || b.rate !== rate) orgs.set(orgId, (b = new Bucket(rate, clock)));
    return b;
  };

  return {
    async tick() {
      stats.last_tick_at = new Date().toISOString();
      const room = maxConcurrent - inflight.size;
      if (room <= 0 || global.available() < 1) return 0;
      const candidates = await dueCandidates(s, Math.min(200, Math.max(20, room * 2)));
      const picked: { message_id: string; org_id: string; n: number }[] = [];
      let takenGlobal = 0;
      const takenOrg = new Map<string, number>();
      for (const c of candidates) {
        if (picked.length >= room || !global.fits(c.n, takenGlobal)) break;
        const ob = await orgBucket(c.org_id);
        if (!ob.fits(c.n, takenOrg.get(c.org_id) ?? 0)) continue; // this org is at its rate; others may still go
        picked.push(c);
        takenGlobal += c.n;
        takenOrg.set(c.org_id, (takenOrg.get(c.org_id) ?? 0) + c.n);
      }
      const rows = await claim(s, picked.map((p) => p.message_id));
      for (const row of rows) {
        global.take(row.envelope.recipients);
        (await orgBucket(row.org_id)).take(row.envelope.recipients);
        stats.inflight++;
        const p = attempt(s, row)
          .then((r) => {
            if (r.outcome === "sent") stats.sent++;
            else if (r.outcome === "retry") stats.retried++;
            else if (r.outcome === "failed") stats.failed++;
          })
          .finally(() => {
            stats.inflight--;
            inflight.delete(p);
          });
        inflight.add(p);
      }
      return rows.length;
    },
    async settle() {
      await Promise.allSettled([...inflight]);
    },
    // Wait for a batch (up to 10 sends) rather than one token at a time: far fewer scheduling queries
    // under a backlog, the same throughput.
    waitMs: () => Math.min(1000, Math.max(100, global.waitMs(Math.min(global.rate, 10)))),
  };
}

/**
 * The sending loop for a long-running process. Polls once a second when idle (an indexed look at an
 * empty table), and is woken at once by sends queued in this process. stop() lets the sends in
 * progress finish.
 */
/** How often an idle sender looks for due rows (rows queued by another process wait at most this long). */
const IDLE_POLL_MS = Number(process.env.RM_SEND_POLL_MS ?? 1000);

export function startSender(s: Services, opts: { rate?: number } = {}) {
  const sender = createSender(s, opts);
  let stopping = false;
  let wake: (() => void) | null = null;
  const waker = () => wake?.();
  wakers.add(waker);
  stats.running = true;
  const nap = (ms: number) =>
    new Promise<void>((r) => {
      const t = setTimeout(() => ((wake = null), r()), ms);
      wake = () => (clearTimeout(t), (wake = null), r());
    });
  const done = (async () => {
    while (!stopping) {
      try {
        const n = await sender.tick();
        await nap(n === 0 ? IDLE_POLL_MS : sender.waitMs());
      } catch (e) {
        s.log("error", "send queue tick failed", { error: String((e as Error)?.message ?? e) });
        await nap(1000);
      }
    }
  })();
  return {
    async stop() {
      stopping = true;
      wake?.();
      await done;
      await sender.settle();
      wakers.delete(waker);
      stats.running = false;
    },
  };
}

/** Send everything due now, ignoring rates. For tests and one-off scripts. */
export async function drainSendQueue(s: Services) {
  const sender = createSender(s, { rate: 1_000_000, maxConcurrent: 1, perOrgRates: false });
  let total = 0;
  for (;;) {
    const n = await sender.tick();
    await sender.settle();
    if (!n) return total;
    total += n;
  }
}

/* ------------------------------------------------------- operator views */

export async function sendQueueStats(s: Services) {
  const now = s.now();
  const [queue, dead] = await Promise.all([
    s.db.query<any>(
      `SELECT priority, count(*)::int AS waiting, count(*) FILTER (WHERE attempts > 0)::int AS retrying,
              count(*) FILTER (WHERE locked_until > $1::timestamptz)::int AS sending, min(created_at) AS oldest
         FROM send_queue GROUP BY priority ORDER BY priority`,
      [now],
    ),
    s.db.query<any>(
      `SELECT error_code, count(*)::int AS n FROM send_dead_letters
        WHERE failed_at > $1::timestamptz - interval '1 day' AND replayed_at IS NULL GROUP BY 1 ORDER BY 2 DESC`,
      [now],
    ),
  ]);
  return {
    rate_per_second: sendRate(),
    sender: { ...stats },
    queue: queue.map((q) => ({
      priority: q.priority === PRIORITY_IMMEDIATE ? "immediate" : "bulk",
      waiting: q.waiting,
      retrying: q.retrying,
      sending: q.sending,
      oldest_age_sec: q.oldest ? Math.round((now.getTime() - new Date(q.oldest).getTime()) / 1000) : null,
    })),
    dead_letters_last_24h: dead,
  };
}

export async function listDeadLetters(s: Services, q: { org_id?: string; error_code?: string; include_replayed?: boolean; limit?: number }) {
  if (q.org_id && !isUuid(q.org_id)) throw badRequest("org_id must be a UUID");
  const where = ["true"];
  const params: unknown[] = [];
  if (q.org_id) where.push(`d.org_id = $${params.push(q.org_id)}::uuid`);
  if (q.error_code) where.push(`d.error_code = $${params.push(q.error_code)}`);
  if (!q.include_replayed) where.push("d.replayed_at IS NULL");
  const limit = Math.min(Math.max(Math.floor(Number(q.limit) || 100), 1), 500);
  const rows = await s.db.query<any>(
    `SELECT d.id, d.message_id, d.org_id, o.name AS org_name, d.priority, d.attempts, d.error_code, d.error_message, d.errors,
            d.failed_at, d.replayed_at, d.envelope->>'from' AS from_addr, d.envelope->'to' AS to_addrs
       FROM send_dead_letters d JOIN organizations o ON o.id = d.org_id
      WHERE ${where.join(" AND ")} ORDER BY d.failed_at DESC LIMIT ${limit}`,
    params as any,
  );
  return {
    dead_letters: rows.map((r) => ({
      dead_letter_id: r.id,
      message_id: r.message_id,
      organization_id: r.org_id,
      organization_name: r.org_name,
      from: r.from_addr,
      to: r.to_addrs,
      priority: r.priority === PRIORITY_IMMEDIATE ? "immediate" : "bulk",
      attempts: r.attempts,
      error_code: r.error_code,
      error_message: r.error_message,
      errors: r.errors,
      failed_at: r.failed_at,
      replayed_at: r.replayed_at,
    })),
  };
}

/** Put dead letters back in the queue: one by id, or every unreplayed one matching the filters. */
export async function replayDeadLetters(s: Services, q: { id?: string; org_id?: string; error_code?: string }) {
  if ((q.id && !isUuid(q.id)) || (q.org_id && !isUuid(q.org_id))) throw badRequest("Ids must be UUIDs");
  const where = ["d.replayed_at IS NULL", "m.status = 'failed'"];
  const params: unknown[] = [];
  if (q.id) where.push(`d.id = $${params.push(q.id)}::uuid`);
  if (q.org_id) where.push(`d.org_id = $${params.push(q.org_id)}::uuid`);
  if (q.error_code) where.push(`d.error_code = $${params.push(q.error_code)}`);
  if (!q.id && !q.org_id && !q.error_code) throw badRequest("Give a dead letter id, org_id or error_code");
  const now = s.now();
  const replayed = await s.db.tx(async (db) => {
    const rows = await db.query<{ id: string; message_id: string; org_id: string; priority: number; envelope: Envelope }>(
      `SELECT d.id, d.message_id, d.org_id, d.priority, d.envelope FROM send_dead_letters d JOIN messages m ON m.id = d.message_id
        WHERE ${where.join(" AND ")} ORDER BY d.failed_at LIMIT 5000 FOR UPDATE OF d`,
      params as any,
    );
    for (const r of rows) {
      await db.exec(
        `INSERT INTO send_queue (message_id, org_id, priority, envelope, next_attempt_at, created_at)
         VALUES ($1::uuid, $2::uuid, $3::smallint, $4::jsonb, $5::timestamptz, $5::timestamptz) ON CONFLICT (message_id) DO NOTHING`,
        [r.message_id, r.org_id, r.priority, json(r.envelope), now],
      );
      await db.exec("UPDATE messages SET status = 'queued' WHERE id = $1::uuid", [r.message_id]);
      await db.exec("UPDATE send_dead_letters SET replayed_at = $2::timestamptz WHERE id = $1::uuid", [r.id, now]);
    }
    return rows.length;
  });
  if (q.id && !replayed) throw new ApiError(404, "not_found", "Dead letter not found, already replayed, or its message is no longer failed");
  if (replayed) wakeSender();
  return { replayed };
}
