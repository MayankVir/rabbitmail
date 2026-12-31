/**
 * What the database connections are doing, kept in memory and read through GET /admin/db/activity.
 *
 * Written to find out why the pool once filled up (every request waited 10s for a connection and
 * failed) before choosing query time limits. It records:
 *  - every SQL statement's count and slowest run, per statement text (params are not recorded),
 *  - statements and transactions slower than RM_DB_SLOW_MS (default 1000), newest first,
 *  - how long callers waited for a free connection, and every time a wait gave up,
 *  - the pool's size over the last 6 hours, sampled every 30s,
 *  - background jobs: whether one is still running when the next run starts.
 * Nothing here changes how queries run. It all resets when the server restarts.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { backgroundStats } from "./background";
import { admissionStats } from "./admission";

const SLOW_MS = Number(process.env.RM_DB_SLOW_MS ?? 1000);
const LOG_MS = Number(process.env.RM_DB_LOG_MS ?? 5000);
const MAX_EVENTS = 300;
const MAX_SHAPES = 2000;
const MAX_SAMPLES = 720;

export interface PoolSample {
  at: string;
  total: number;
  idle: number;
  waiting: number;
}

interface SlowEvent {
  at: string;
  kind: "query" | "transaction" | "connect_wait" | "connect_timeout" | "error";
  ms: number;
  sql?: string;
  first_sql?: string;
  statements?: number;
  caller?: string;
  job?: string;
  waiting_at_start?: number;
  error?: string;
}

interface Shape {
  sql: string;
  count: number;
  total_ms: number;
  max_ms: number;
  max_at: string;
  slow: number;
  errors: number;
}

interface Job {
  runs: number;
  running: number;
  overlaps: number;
  skipped: number;
  started_at: string | null;
  last_ms: number | null;
  max_ms: number;
  max_at: string | null;
  errors: number;
}

/** Lets the endpoint ask Postgres directly, on a connection kept apart from the main pool. */
export interface DbInspector {
  pool(): { total: number; idle: number; waiting: number; max: number; jobs?: { total: number; idle: number; waiting: number; max: number } };
  query(sql: string): Promise<any[]>;
}

const startedAt = new Date().toISOString();
const events: SlowEvent[] = [];
const shapes = new Map<string, Shape>();
let otherShapes = 0;
const samples: PoolSample[] = [];
const jobs = new Map<string, Job>();
const currentJob = new AsyncLocalStorage<string>();
let connectTimeouts = 0;
let maxWaiting = 0;
let maxWaitMs = 0;
let inspector: DbInspector | null = null;
let sampler: NodeJS.Timeout | null = null;

function push(e: SlowEvent) {
  const job = currentJob.getStore();
  if (job) e.job = job;
  events.unshift(e);
  if (events.length > MAX_EVENTS) events.length = MAX_EVENTS;
  if (e.ms >= LOG_MS || e.kind === "connect_timeout") console.warn(JSON.stringify({ level: "warn", msg: "db slow", ...e }));
}

/** One line, whitespace collapsed, cut to 600 chars. SQL here uses $n params, so it holds no values. */
export function normalizeSql(sql: string): string {
  const s = sql.replace(/\s+/g, " ").trim();
  return s.length > 600 ? s.slice(0, 600) + "…" : s;
}

/** The first app frames of the current stack, for naming who opened a transaction. */
export function callerFrames(): string {
  const stack = new Error().stack?.split("\n").slice(2) ?? [];
  return stack
    .map((l) => l.trim().replace(/^at /, ""))
    .filter((l) => !/node_modules|node:|<anonymous>|\/lib\/(db|dbstats|postgres)\./.test(l))
    .slice(0, 4)
    .map((l) => l.replace(/\(?\/.*?\/src\//, "(src/"))
    .join(" < ");
}

export function recordStatement(sql: string, ms: number, err?: unknown, waitingAtStart?: number) {
  const key = normalizeSql(sql);
  const now = new Date().toISOString();
  let sh = shapes.get(key);
  if (!sh) {
    if (shapes.size >= MAX_SHAPES) {
      otherShapes++;
    } else {
      sh = { sql: key, count: 0, total_ms: 0, max_ms: 0, max_at: now, slow: 0, errors: 0 };
      shapes.set(key, sh);
    }
  }
  if (sh) {
    sh.count++;
    sh.total_ms += ms;
    if (ms > sh.max_ms) {
      sh.max_ms = ms;
      sh.max_at = now;
    }
    if (ms >= SLOW_MS) sh.slow++;
    if (err) sh.errors++;
  }
  if (err) push({ at: now, kind: "error", ms, sql: key, error: String((err as any)?.message ?? err).slice(0, 300) });
  else if (ms >= SLOW_MS) push({ at: now, kind: "query", ms, sql: key, waiting_at_start: waitingAtStart });
}

export function recordTransaction(ms: number, firstSql: string | undefined, statements: number, caller: string) {
  if (ms < SLOW_MS) return;
  push({ at: new Date().toISOString(), kind: "transaction", ms, first_sql: firstSql && normalizeSql(firstSql), statements, caller });
}

/** How long a caller waited for a free connection. timedOut: the wait gave up (the 10s failure). */
export function recordConnectWait(ms: number, timedOut: boolean, waiting: number, caller?: string) {
  const now = Date.now();
  recentWaits.push({ at: now, ms });
  while (recentWaits.length && (recentWaits.length > 500 || now - recentWaits[0].at > PRESSURE_WINDOW_MS)) recentWaits.shift();
  if (timedOut) lastConnectTimeoutAt = now;
  if (ms > maxWaitMs) maxWaitMs = ms;
  if (timedOut) {
    connectTimeouts++;
    push({ at: new Date().toISOString(), kind: "connect_timeout", ms, waiting_at_start: waiting, caller });
  } else if (ms >= SLOW_MS) {
    push({ at: new Date().toISOString(), kind: "connect_wait", ms, waiting_at_start: waiting, caller });
  }
}

/* ---------------------------- database pressure ---------------------------- */
// Signals that the database is falling behind, read before a send touches it (lib/admission.ts).
const PRESSURE_WINDOW_MS = 10_000;
/** Requests queued for an API connection at or above this: busy. */
const BUSY_WAITING = Number(process.env.RM_BUSY_POOL_WAITING ?? 5);
/** Average wait for a connection over the last 10s at or above this: busy. */
const BUSY_ACQUIRE_MS = Number(process.env.RM_BUSY_ACQUIRE_MS ?? 1000);
const recentWaits: { at: number; ms: number }[] = [];
let lastConnectTimeoutAt = 0;

/**
 * Why the database is too busy to take more writes right now, or null. Based on the last 10 seconds
 * only, so it clears by itself once the database catches up.
 */
export function dbPressure(now = Date.now()): string | null {
  if (dbFailingForMs(now) > 0) return "database_unavailable";
  if (now - lastConnectTimeoutAt < PRESSURE_WINDOW_MS) return "connection_timeouts";
  const pool = inspector?.pool();
  if (pool && pool.waiting >= BUSY_WAITING) return "connection_queue";
  const recent = recentWaits.filter((w) => now - w.at < PRESSURE_WINDOW_MS);
  if (recent.length >= 3 && recent.reduce((n, w) => n + w.ms, 0) / recent.length >= BUSY_ACQUIRE_MS) return "slow_connections";
  return null;
}

/* ---------------------------- database health ---------------------------- */
// The first failure of the current run of failures; null while queries succeed.
let failingSince: number | null = null;
let lastOk = Date.now();

/** Called by the pool after every statement: did the database answer? */
export function noteDbResult(ok: boolean) {
  if (ok) {
    failingSince = null;
    lastOk = Date.now();
  } else if (failingSince === null) {
    failingSince = Date.now();
  }
}

/** How long the database has failed every query, in ms (0 while it is answering). */
export function dbFailingForMs(now = Date.now()): number {
  return failingSince === null ? 0 : now - failingSince;
}

let probing: Promise<void> | null = null;
let lastProbe = 0;
/** A cheap SELECT 1 on the separate admin connection, at most every 10s, without waiting for it. */
export function probeDb() {
  if (!inspector || probing || Date.now() - lastProbe < 10_000) return;
  lastProbe = Date.now();
  probing = inspector
    .query("SELECT 1")
    .then(
      () => noteDbResult(true),
      () => noteDbResult(false),
    )
    .finally(() => (probing = null));
}

export function dbHealth() {
  return { failing_for_ms: dbFailingForMs(), last_ok: new Date(lastOk).toISOString() };
}

export function setDbInspector(i: DbInspector) {
  inspector = i;
  if (sampler) return;
  sampler = setInterval(() => {
    if (!inspector) return;
    const p = inspector.pool();
    if (p.waiting > maxWaiting) maxWaiting = p.waiting;
    samples.push({ at: new Date().toISOString(), total: p.total, idle: p.idle, waiting: p.waiting });
    if (samples.length > MAX_SAMPLES) samples.shift();
  }, 30_000);
  sampler.unref();
}

/** True inside trackJob/runExclusive: the database layer sends these queries to the background pool. */
export function inBackgroundJob(): boolean {
  return currentJob.getStore() !== undefined;
}

function jobOf(name: string): Job {
  let j = jobs.get(name);
  if (!j) {
    j = { runs: 0, running: 0, overlaps: 0, skipped: 0, started_at: null, last_ms: null, max_ms: 0, max_at: null, errors: 0 };
    jobs.set(name, j);
  }
  return j;
}

/**
 * Run a scheduled job unless its previous run is still going. Overlapping runs stacked up slow
 * queries on a database that was already struggling; a skipped run just waits for the next tick.
 */
export async function runExclusive(name: string, fn: () => Promise<unknown>): Promise<void> {
  const j = jobOf(name);
  if (j.running > 0) {
    j.skipped++;
    return;
  }
  await trackJob(name, fn);
}

/** Run a background job and record how long it took, and whether the previous run was still going. */
export async function trackJob<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const j = jobOf(name);
  if (j.running > 0) j.overlaps++;
  j.running++;
  j.runs++;
  const t0 = Date.now();
  if (j.running === 1) j.started_at = new Date(t0).toISOString();
  try {
    return await currentJob.run(name, fn);
  } catch (e) {
    j.errors++;
    throw e;
  } finally {
    const ms = Date.now() - t0;
    j.running--;
    j.last_ms = ms;
    if (ms > j.max_ms) {
      j.max_ms = ms;
      j.max_at = new Date().toISOString();
    }
  }
}

const ACTIVITY_SQL = `
  SELECT pid, application_name, state, wait_event_type, wait_event, pg_blocking_pids(pid) AS blocked_by,
         extract(epoch FROM now() - query_start)::int AS query_s,
         extract(epoch FROM now() - xact_start)::int AS transaction_s,
         extract(epoch FROM now() - backend_start)::int AS connection_s,
         left(regexp_replace(query, '\\s+', ' ', 'g'), 600) AS query
    FROM pg_stat_activity
   WHERE datname = current_database() AND pid <> pg_backend_pid() AND backend_type = 'client backend'
   ORDER BY xact_start NULLS LAST, query_start NULLS LAST`;

const statementsSql = (order: string) => `
  SELECT calls, round(mean_exec_time)::int AS mean_ms, round(max_exec_time)::int AS max_ms,
         round(total_exec_time)::bigint AS total_ms, rows, shared_blks_hit + shared_blks_read AS blocks,
         shared_blks_read AS blocks_read, left(regexp_replace(query, '\\s+', ' ', 'g'), 600) AS query
    FROM pg_stat_statements
   WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
   ORDER BY ${order} DESC LIMIT 40`;

const TABLES_SQL = `
  SELECT relname AS table, n_live_tup AS rows, pg_total_relation_size(relid) AS bytes, seq_scan, seq_tup_read,
         idx_scan, n_dead_tup AS dead_rows, last_autovacuum, last_autoanalyze
    FROM pg_stat_user_tables ORDER BY pg_total_relation_size(relid) DESC LIMIT 25`;

async function tryQuery(sql: string): Promise<{ rows?: any[]; error?: string }> {
  try {
    return { rows: await inspector!.query(sql) };
  } catch (e: any) {
    return { error: String(e?.message ?? e) };
  }
}

/** The report behind GET /admin/db/activity. */
export async function dbActivity(opts: { top?: number } = {}) {
  const top = Math.max(1, Math.min(Number(opts.top) || 50, 500));
  const byMax = [...shapes.values()].sort((a, b) => b.max_ms - a.max_ms).slice(0, top);
  const report: Record<string, unknown> = {
    since: startedAt,
    slow_ms: SLOW_MS,
    health: dbHealth(),
    pool: inspector ? { ...inspector.pool(), max_waiting_seen: maxWaiting, max_wait_ms: maxWaitMs, connect_timeouts: connectTimeouts } : null,
    jobs: Object.fromEntries(jobs),
    slowest_statements: byMax.map((s) => ({ ...s, mean_ms: Math.round(s.total_ms / s.count), total_ms: Math.round(s.total_ms) })),
    // By number of runs: with a load test, the change in these counts per email sent is the cost of a send.
    busiest_statements: [...shapes.values()]
      .sort((a, b) => b.count - a.count)
      .slice(0, top)
      .map((s) => ({ sql: s.sql, count: s.count, mean_ms: Math.round(s.total_ms / s.count), errors: s.errors })),
    background: backgroundStats(),
    sends: admissionStats(),
    pressure: dbPressure(),
    statement_shapes: shapes.size,
    statements_not_tracked: otherShapes,
    recent_slow: events,
    pool_history: samples,
  };
  if (inspector) {
    const act = await tryQuery(ACTIVITY_SQL);
    report.postgres_connections = act.rows ?? { error: act.error };
    const st = await tryQuery(statementsSql("max_exec_time"));
    report.pg_stat_statements = st.rows ?? { error: st.error };
    const load = await tryQuery(statementsSql("total_exec_time"));
    report.pg_stat_statements_by_total = load.rows ?? { error: load.error };
    const tables = await tryQuery(TABLES_SQL);
    report.tables = tables.rows ?? { error: tables.error };
    const mc = await tryQuery(`SELECT current_setting('max_connections')::int AS max_connections`);
    report.postgres_max_connections = mc.rows?.[0]?.max_connections ?? null;
  }
  return report;
}

/** Turns on Postgres' own per-query timing (kept across our restarts). Needs the RDS master user. */
export async function enableStatementStats() {
  if (!inspector) return { enabled: false, error: "Not connected to Postgres." };
  const r = await tryQuery(`CREATE EXTENSION IF NOT EXISTS pg_stat_statements`);
  if (r.error) return { enabled: false, error: r.error };
  const check = await tryQuery(`SELECT count(*)::int AS n FROM pg_stat_statements`);
  return check.error ? { enabled: false, error: check.error } : { enabled: true };
}
