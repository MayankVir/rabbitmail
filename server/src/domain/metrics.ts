/**
 * Analytics, matching AgentMail's three endpoints. All are served from the `events` table
 * (plus hourly usage snapshots), scoped to an org, a pod or an inbox.
 *
 *  GET /metrics/events  counts per event type, bucketed by `period` seconds (or raw events)
 *  GET /metrics/rates   rolling bounce/complaint rate: at each grid point, events in the
 *                       preceding `window` divided by messages sent in that window
 *  GET /metrics/usage   cumulative totals (storage, messages, threads, inboxes, pods, domains)
 */
import type { Services } from "../lib/services";
import type { Auth } from "./auth";
import { badRequest, notFound } from "../lib/errors";
import { isUuid } from "../lib/ids";
import { METRIC_EVENT_TYPES } from "./events";
import { findInbox } from "./inboxes";
import { cached, orgReadKey } from "../lib/cache";

const DAY = 86400;
const MAX_LOOKBACK_DAYS = 90;
const MAX_BUCKETS = 1000;

export type MetricsScope = { type: "org"; id: string } | { type: "pod"; id: string } | { type: "inbox"; id: string };

/** Resolve the scope from the route, constrained by the key's own scope. */
export async function resolveScope(s: Services, a: Auth, route: { podId?: string; inbox?: string }): Promise<MetricsScope> {
  if (route.inbox) return { type: "inbox", id: (await findInbox(s, a, route.inbox)).id };
  if (a.inboxId) return { type: "inbox", id: a.inboxId };
  if (route.podId) {
    if (!isUuid(route.podId) || (a.podId && a.podId !== route.podId)) throw notFound("Pod");
    if (!(await s.db.one("SELECT 1 AS ok FROM pods WHERE id = $1::uuid AND org_id = $2::uuid", [route.podId, a.orgId]))) throw notFound("Pod");
    return { type: "pod", id: route.podId };
  }
  if (a.podId) return { type: "pod", id: a.podId };
  return { type: "org", id: a.orgId };
}

const scopeCol = (sc: MetricsScope) => (sc.type === "org" ? "org_id" : sc.type === "pod" ? "pod_id" : "inbox_id");

interface Range {
  start: Date;
  end: Date;
}

function range(s: Services, start?: Date, end?: Date): Range {
  // A default (or future) end means "now, inclusive" so events stamped this instant count.
  const now = s.now();
  const nowInclusive = new Date(now.getTime() + 1);
  const e = end && end < nowInclusive ? end : nowInclusive;
  const st = start ?? new Date(e.getTime() - DAY * 1000);
  if (st >= e) throw badRequest("start must be before end");
  if (now.getTime() - st.getTime() > MAX_LOOKBACK_DAYS * DAY * 1000) throw badRequest(`start must be within the last ${MAX_LOOKBACK_DAYS} days`);
  return { start: st, end: e };
}

function checkPeriod(period: number | undefined, min: number, name = "period") {
  if (period === undefined) return;
  if (!Number.isInteger(period) || period < min || period > DAY) throw badRequest(`${name} must be a whole number of seconds between ${min} and ${DAY}`);
}

/* ------------------------------- events ------------------------------- */

export async function queryEvents(
  s: Services,
  sc: MetricsScope,
  q: { event_types: string[]; start?: Date; end?: Date; period?: number; limit?: number; descending?: boolean },
) {
  const types = q.event_types.length ? q.event_types : [...METRIC_EVENT_TYPES];
  for (const t of types) if (!(METRIC_EVENT_TYPES as readonly string[]).includes(t)) throw badRequest(`Unknown event type: ${t}`);
  checkPeriod(q.period, 1);
  const r = range(s, q.start, q.end);
  const limit = Math.min(q.limit ?? MAX_BUCKETS, 10000);
  const out: Record<string, { timestamp: string; count: number }[]> = Object.fromEntries(types.map((t) => [t, []]));

  if (!q.period) {
    const rows = await s.db.query<{ event_type: string; created_at: string; count: number }>(
      `SELECT event_type, created_at, count FROM events
        WHERE ${scopeCol(sc)} = $1::uuid AND event_type = ANY($2::text[]) AND created_at >= $3::timestamptz AND created_at < $4::timestamptz
        ORDER BY created_at ${q.descending ? "DESC" : "ASC"} LIMIT $5::int`,
      [sc.id, types, r.start, r.end, limit],
    );
    for (const row of rows) out[row.event_type].push({ timestamp: new Date(row.created_at).toISOString(), count: row.count });
    return out;
  }

  const buckets = Math.ceil((r.end.getTime() - r.start.getTime()) / 1000 / q.period);
  if (buckets > 10000) throw badRequest("Too many buckets: increase period or narrow the range");
  const rows = await bucketSums(s, sc, types, r.start, r.end, q.period);
  for (const t of types) {
    const series = [];
    for (let i = 0; i < buckets; i++) {
      const ts = new Date(r.start.getTime() + i * q.period * 1000);
      series.push({ timestamp: ts.toISOString(), count: rows.get(`${t}|${ts.getTime()}`) ?? 0 });
    }
    if (q.descending) series.reverse();
    out[t] = series.slice(0, limit);
  }
  return out;
}

/**
 * Totals for one date range: a count per event type, plus bounce and complaint rates. The bounce
 * rate counts hard bounces only, the same rule that suspends a domain. For the console's date filter.
 */
export async function querySummary(s: Services, orgId: string, sc: MetricsScope, q: { start?: Date; end?: Date }) {
  const r = range(s, q.start, q.end);
  // A range that ended over a minute ago can't change; one running to "now" is cached briefly.
  const closed = s.now().getTime() - r.end.getTime() > 60_000;
  const key = orgReadKey(orgId, "summary", sc, q.start?.toISOString() ?? null, q.end?.toISOString() ?? null);
  return cached(s, key, closed ? 5 * 60_000 : 30_000, () => loadSummary(s, sc, r));
}

async function loadSummary(s: Services, sc: MetricsScope, r: Range) {
  const rows = await s.db.query<{ event_type: string; n: number; hard: number }>(
    `SELECT event_type, sum(count)::int AS n,
            (sum(count) FILTER (WHERE event_type = 'message.bounced' AND payload->'bounce'->>'type' = 'Permanent'))::int AS hard
       FROM events
      WHERE ${scopeCol(sc)} = $1::uuid AND event_type = ANY($2::text[])
        AND created_at >= $3::timestamptz AND created_at < $4::timestamptz
      GROUP BY 1`,
    [sc.id, [...METRIC_EVENT_TYPES], r.start, r.end],
  );
  const counts: Record<string, number> = Object.fromEntries(METRIC_EVENT_TYPES.map((t) => [t, 0]));
  let hard = 0;
  for (const row of rows) {
    counts[row.event_type] = row.n;
    if (row.event_type === "message.bounced") hard = row.hard ?? 0;
  }
  const sent = counts["message.sent"] ?? 0;
  return {
    start: r.start.toISOString(),
    end: r.end.toISOString(),
    counts,
    hard_bounces: hard,
    bounce_rate: sent ? hard / sent : null,
    complaint_rate: sent ? (counts["message.complained"] ?? 0) / sent : null,
  };
}

/* ------------------------------ breakdown ----------------------------- */

const BREAKDOWN_TYPES = ["message.sent", "message.delivered", "message.received", "message.bounced", "message.complained", "message.opened"];
const MAX_BREAKDOWN_DAYS = 31;

/**
 * Totals per inbox for one date range, for the console's domain and inbox tables. Inboxes with no
 * events in the range are left out; the console fills them in from the inbox list. Domains are
 * the sum of their inboxes, so the console groups these rows itself.
 */
export async function queryBreakdown(s: Services, orgId: string, sc: MetricsScope, q: { start?: Date; end?: Date }) {
  const r = range(s, q.start, q.end);
  if (r.end.getTime() - r.start.getTime() > MAX_BREAKDOWN_DAYS * DAY * 1000) throw badRequest(`The range must be at most ${MAX_BREAKDOWN_DAYS} days`);
  const closed = s.now().getTime() - r.end.getTime() > 60_000;
  const key = orgReadKey(orgId, "breakdown", sc, q.start?.toISOString() ?? null, q.end?.toISOString() ?? null);
  return cached(s, key, closed ? 5 * 60_000 : 60_000, async () => {
    const rows = await s.db.query<{ inbox_id: string; address: string; event_type: string; n: number; hard: number | null; last_at: string }>(
      `SELECT e.inbox_id, i.address, e.event_type, sum(e.count)::int AS n,
              (sum(e.count) FILTER (WHERE e.event_type = 'message.bounced' AND e.payload->'bounce'->>'type' = 'Permanent'))::int AS hard,
              max(e.created_at) AS last_at
         FROM events e JOIN inboxes i ON i.id = e.inbox_id
        WHERE e.${scopeCol(sc)} = $1::uuid AND e.event_type = ANY($2::text[]) AND e.inbox_id IS NOT NULL
          AND e.created_at >= $3::timestamptz AND e.created_at < $4::timestamptz
        GROUP BY 1, 2, 3`,
      [sc.id, BREAKDOWN_TYPES, r.start, r.end],
    );
    const by = new Map<string, { inbox_id: string; counts: Record<string, number>; hard_bounces: number; last_event_at: string }>();
    for (const row of rows) {
      let x = by.get(row.address);
      if (!x) by.set(row.address, (x = { inbox_id: row.address, counts: Object.fromEntries(BREAKDOWN_TYPES.map((t) => [t, 0])), hard_bounces: 0, last_event_at: new Date(row.last_at).toISOString() }));
      x.counts[row.event_type] = row.n;
      if (row.event_type === "message.bounced") x.hard_bounces = row.hard ?? 0;
      const at = new Date(row.last_at).toISOString();
      if (at > x.last_event_at) x.last_event_at = at;
    }
    const inboxes = [...by.values()].map((x) => {
      const sent = x.counts["message.sent"];
      return { ...x, bounce_rate: sent ? x.hard_bounces / sent : null, complaint_rate: sent ? x.counts["message.complained"] / sent : null };
    });
    inboxes.sort((a, b) => b.counts["message.sent"] - a.counts["message.sent"] || b.counts["message.received"] - a.counts["message.received"]);
    return { start: r.start.toISOString(), end: r.end.toISOString(), inboxes };
  });
}

/* ------------------------------- heatmap ------------------------------ */

/**
 * When mail goes out (or comes in): counts by weekday and hour over the last `days` days, in the
 * viewer's time zone. days[0] is Monday; each row has 24 hourly counts.
 */
export async function queryHeatmap(s: Services, orgId: string, sc: MetricsScope, q: { event_type?: string; days?: number; tz?: string }) {
  const type = q.event_type ?? "message.sent";
  if (!(METRIC_EVENT_TYPES as readonly string[]).includes(type)) throw badRequest(`Unknown event type: ${type}`);
  const days = q.days ?? 28;
  if (!Number.isInteger(days) || days < 1 || days > MAX_LOOKBACK_DAYS) throw badRequest(`days must be between 1 and ${MAX_LOOKBACK_DAYS}`);
  const tz = q.tz ?? "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
  } catch {
    throw badRequest("tz must be an IANA time zone, like Europe/London");
  }
  const key = orgReadKey(orgId, "heatmap", sc, type, String(days), tz);
  return cached(s, key, 5 * 60_000, async () => {
    const end = s.now();
    const start = new Date(end.getTime() - days * DAY * 1000);
    const rows = await s.db.query<{ dow: number; hour: number; n: number }>(
      `SELECT extract(isodow FROM created_at AT TIME ZONE $5)::int AS dow, extract(hour FROM created_at AT TIME ZONE $5)::int AS hour, sum(count)::int AS n
         FROM events
        WHERE ${scopeCol(sc)} = $1::uuid AND event_type = $2 AND created_at >= $3::timestamptz AND created_at < $4::timestamptz
        GROUP BY 1, 2`,
      [sc.id, type, start, end, tz],
    );
    const grid = Array.from({ length: 7 }, () => Array<number>(24).fill(0));
    for (const row of rows) grid[row.dow - 1][row.hour] = row.n;
    return { event_type: type, start: start.toISOString(), end: end.toISOString(), tz, days: grid };
  });
}

/** Events for the operator console, newest first. Summaries only — payloads can hold full messages. */
export async function listActivity(s: Services, sc: MetricsScope, q: { event_type?: string; limit: number; start?: Date; end?: Date }) {
  if (q.event_type && !(METRIC_EVENT_TYPES as readonly string[]).includes(q.event_type)) {
    throw badRequest(`Unknown event type: ${q.event_type}`);
  }
  // Without a range: the last 7 days. With one: anything in the last 90.
  const { start, end } = range(s, q.start ?? (q.end ? undefined : new Date(s.now().getTime() + 1 - 7 * DAY * 1000)), q.end);
  const rows = await s.db.query<{ id: string; event_type: string; count: number; payload: Record<string, unknown>; created_at: string }>(
    `SELECT id, event_type, count, payload, created_at FROM events
      WHERE ${scopeCol(sc)} = $1::uuid
        AND ($2::text IS NULL OR event_type = $2)
        AND created_at >= $3::timestamptz AND created_at < $4::timestamptz
      ORDER BY created_at DESC
      LIMIT $5::int`,
    [sc.id, q.event_type ?? null, start, end, q.limit],
  );
  return {
    count: rows.length,
    events: rows.map((row) => ({
      event_id: row.id,
      event_type: row.event_type,
      count: row.count,
      created_at: new Date(row.created_at).toISOString(),
      summary: activitySummary(row.payload),
    })),
  };
}

function activitySummary(payload: Record<string, unknown>): string {
  const domainObj = payload.domain as { domain?: string } | string | undefined;
  const domain = typeof domainObj === "string" ? domainObj : domainObj?.domain;
  const message = payload.message as { inbox_id?: string; subject?: string; to?: string[] } | undefined;
  const bounce = payload.bounce as { type?: string } | undefined;
  const bits = [domain, message?.inbox_id, message?.subject, message?.to?.[0], bounce?.type].filter((x): x is string => typeof x === "string" && x.length > 0);
  return bits.join(" · ");
}

/** Sum of `count` per (event_type, bucket start). Bounces only count Permanent ones when asked. */
async function bucketSums(s: Services, sc: MetricsScope, types: string[], start: Date, end: Date, period: number, permanentBouncesOnly = false) {
  const rows = await s.db.query<{ event_type: string; bucket: string; n: number }>(
    `SELECT event_type, date_bin(make_interval(secs => $5::int), created_at, $3::timestamptz) AS bucket, sum(count)::int AS n
       FROM events
      WHERE ${scopeCol(sc)} = $1::uuid AND event_type = ANY($2::text[])
        AND created_at >= $3::timestamptz AND created_at < $4::timestamptz
        ${permanentBouncesOnly ? "AND (event_type <> 'message.bounced' OR payload->'bounce'->>'type' = 'Permanent')" : ""}
      GROUP BY 1, 2`,
    [sc.id, types, start, end, period],
  );
  return new Map(rows.map((r) => [`${r.event_type}|${new Date(r.bucket).getTime()}`, r.n]));
}

/* ------------------------------- rates -------------------------------- */

/**
 * Because `window` is a whole multiple of `period`, we sum events into period-sized buckets once
 * and slide a window of window/period buckets across them.
 */
export async function queryRates(
  s: Services,
  sc: MetricsScope,
  q: { rate_types: string[]; start?: Date; end?: Date; period?: number; window?: number; limit?: number; descending?: boolean },
) {
  const types = q.rate_types.length ? q.rate_types : ["bounce", "complaint"];
  for (const t of types) if (t !== "bounce" && t !== "complaint") throw badRequest(`Unknown rate type: ${t}`);
  const period = q.period ?? 3600;
  checkPeriod(period, 60);
  const window = q.window ?? DAY;
  if (!Number.isInteger(window) || window % period !== 0 || window > 30 * DAY) {
    throw badRequest("window must be a whole multiple of period and at most 30 days (2592000 seconds)");
  }
  const r = range(s, q.start, q.end);
  const points = Math.floor((r.end.getTime() - r.start.getTime()) / 1000 / period);
  if (points < 1) throw badRequest("The range must cover at least one period");
  const k = window / period;
  if (points + k > MAX_BUCKETS) throw badRequest(`(range + window) / period must not exceed ${MAX_BUCKETS} buckets`);

  // Windows are (t - window, t]: shift bucket edges by 1ms so an event exactly at t counts.
  const origin = new Date(r.start.getTime() - window * 1000 + 1);
  const lastPoint = new Date(r.start.getTime() + points * period * 1000 + 1);
  const sums = await bucketSums(s, sc, ["message.sent", "message.bounced", "message.complained"], origin, lastPoint, period, true);
  const at = (t: string, i: number) => sums.get(`${t}|${origin.getTime() + i * period * 1000}`) ?? 0;

  // Prefix sums over buckets 0..(k + points - 1); bucket i starts at origin + i*period.
  const total = k + points;
  const prefix = (t: string) => {
    const p = [0];
    for (let i = 0; i < total; i++) p.push(p[i] + at(t, i));
    return p;
  };
  const sent = prefix("message.sent");
  const num: Record<string, number[]> = { bounce: prefix("message.bounced"), complaint: prefix("message.complained") };

  const out: Record<string, { timestamp: string; sent: number; rate: number | null }[]> = {};
  for (const t of types) {
    const series = [];
    for (let j = 1; j <= points; j++) {
      // Point j covers buckets [j, j + k): the window that ends at start + j*period.
      const sentW = sent[j + k] - sent[j];
      const numW = num[t][j + k] - num[t][j];
      series.push({
        timestamp: new Date(r.start.getTime() + j * period * 1000).toISOString(),
        sent: sentW,
        rate: sentW ? numW / sentW : null,
      });
    }
    if (q.descending) series.reverse();
    out[t] = series.slice(0, q.limit ?? MAX_BUCKETS);
  }
  return out;
}

/* ------------------------------- usage -------------------------------- */

export const USAGE_TYPES = ["storage_bytes", "message_count", "thread_count", "inbox_count", "pod_count", "domain_count"] as const;

function usageTypesFor(sc: MetricsScope): string[] {
  if (sc.type === "inbox") return ["storage_bytes", "message_count", "thread_count"];
  if (sc.type === "pod") return ["storage_bytes", "message_count", "thread_count", "inbox_count", "domain_count"];
  return [...USAGE_TYPES];
}

export async function currentUsage(s: Services, sc: MetricsScope): Promise<Record<string, number>> {
  const col = scopeCol(sc);
  const valid = usageTypesFor(sc);
  const r = await s.db.one<Record<string, number>>(
    `SELECT
       (SELECT coalesce(sum(size_bytes), 0) FROM messages WHERE ${col} = $1::uuid)::bigint AS storage_bytes,
       (SELECT count(*) FROM messages WHERE ${col} = $1::uuid)::int AS message_count,
       (SELECT count(*) FROM threads WHERE ${col} = $1::uuid AND message_count > 0)::int AS thread_count
       ${sc.type !== "inbox" ? `, (SELECT count(*) FROM inboxes WHERE ${sc.type === "org" ? "org_id" : "pod_id"} = $1::uuid)::int AS inbox_count` : ""}
       ${sc.type !== "inbox" ? `, (SELECT count(*) FROM domains WHERE ${sc.type === "org" ? "org_id" : "pod_id"} = $1::uuid)::int AS domain_count` : ""}
       ${sc.type === "org" ? ", (SELECT count(*) FROM pods WHERE org_id = $1::uuid)::int AS pod_count" : ""}`,
    [sc.id],
  );
  return Object.fromEntries(valid.map((k) => [k, Number(r?.[k] ?? 0)]));
}

export async function queryUsage(
  s: Services,
  sc: MetricsScope,
  q: { usage_types: string[]; start?: Date; end?: Date; period?: number; limit?: number; descending?: boolean },
) {
  const valid = usageTypesFor(sc);
  const types = q.usage_types.length ? q.usage_types : valid;
  for (const t of types) if (!valid.includes(t)) throw badRequest(`${t} is not available for a ${sc.type} scope`);
  const period = q.period ?? 3600;
  checkPeriod(period, 1);
  const r = range(s, q.start, q.end);
  const points = Math.ceil((r.end.getTime() - r.start.getTime()) / 1000 / period);
  if (points > MAX_BUCKETS) throw badRequest(`range / period must not exceed ${MAX_BUCKETS} buckets`);

  // Latest snapshot before the range, plus every snapshot inside it.
  const snaps = await s.db.query<{ metric: string; value: number; taken_at: string }>(
    `(SELECT DISTINCT ON (metric) metric, value, taken_at FROM usage_snapshots
       WHERE scope_type = $1 AND scope_id = $2::uuid AND metric = ANY($3::text[]) AND taken_at < $4::timestamptz
       ORDER BY metric, taken_at DESC)
     UNION ALL
     (SELECT metric, value, taken_at FROM usage_snapshots
       WHERE scope_type = $1 AND scope_id = $2::uuid AND metric = ANY($3::text[])
         AND taken_at >= $4::timestamptz AND taken_at <= $5::timestamptz)`,
    [sc.type, sc.id, types, r.start, r.end],
  );
  const live = await currentUsage(s, sc);
  const out: Record<string, { timestamp: string; value: number }[]> = {};
  for (const t of types) {
    const series = snaps
      .filter((x) => x.metric === t)
      .map((x) => ({ at: new Date(x.taken_at).getTime(), value: Number(x.value) }))
      .sort((a, b) => a.at - b.at);
    const pts = [];
    let idx = 0;
    let carry: number | null = null;
    for (let j = 1; j <= points; j++) {
      const ts = Math.min(r.start.getTime() + j * period * 1000, r.end.getTime());
      while (idx < series.length && series[idx].at <= ts) carry = series[idx++].value;
      const isLast = j === points;
      pts.push({ timestamp: new Date(ts).toISOString(), value: isLast ? live[t] : (carry ?? 0) });
    }
    if (q.descending) pts.reverse();
    out[t] = pts.slice(0, q.limit ?? MAX_BUCKETS);
  }
  return out;
}

/** Scheduled hourly: snapshot usage for every org and pod, and for inboxes active recently. */
export async function snapshotUsage(s: Services) {
  const now = s.now();
  const takenAt = new Date(Math.floor(now.getTime() / 3600_000) * 3600_000);
  const scopes: MetricsScope[] = [
    // Staging copies made while importing are not customers; their usage is never shown.
    ...(await s.db.query<{ id: string }>("SELECT id FROM organizations WHERE staging_for IS NULL")).map((r) => ({ type: "org" as const, id: r.id })),
    ...(await s.db.query<{ id: string }>("SELECT p.id FROM pods p JOIN organizations o ON o.id = p.org_id WHERE o.staging_for IS NULL")).map((r) => ({ type: "pod" as const, id: r.id })),
    ...(
      await s.db.query<{ id: string }>(
        "SELECT DISTINCT inbox_id AS id FROM events WHERE inbox_id IS NOT NULL AND created_at > $1::timestamptz - interval '2 hours'",
        [now],
      )
    ).map((r) => ({ type: "inbox" as const, id: r.id })),
  ];
  for (const sc of scopes) {
    const u = await currentUsage(s, sc);
    for (const [metric, value] of Object.entries(u)) {
      await s.db.exec(
        `INSERT INTO usage_snapshots (scope_type, scope_id, metric, value, taken_at) VALUES ($1, $2::uuid, $3, $4::bigint, $5::timestamptz)
         ON CONFLICT (scope_type, scope_id, metric, taken_at) DO UPDATE SET value = EXCLUDED.value`,
        [sc.type, sc.id, metric, value, takenAt],
      );
    }
  }
  return scopes.length;
}
