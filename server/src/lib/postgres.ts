/**
 * Postgres reached by a connection string. Supabase is this: paste the Session pooler
 * string (port 5432) into RM_DATABASE_URL. The transaction pooler (port 6543) is rejected
 * because it cannot run the parameterized queries this app uses.
 *
 * Availability rules, learned from outages where every connection got stuck and each request
 * then waited 10s for a free one and failed:
 *  - Two pools. API requests use one; scheduled jobs (inside dbstats.trackJob) use a smaller one,
 *    so a slow job can never take the connections login and the API need.
 *  - Time limits on every connection: a statement is cancelled after 25s (API) or 120s (jobs), a lock
 *    wait after 15s, and a transaction left idle is ended after 60s. A stuck query frees its
 *    connection instead of holding it forever. Code that legitimately runs longer (applying an
 *    import) raises its own limit with SET LOCAL inside its transaction.
 *  - TCP keepalive, plus a client-side backstop a little past the statement limit, so a connection
 *    to a database that went away is noticed and replaced.
 *  - Transactions really are transactions: BEGIN, then COMMIT, or ROLLBACK on any error.
 */
import { readFileSync } from "node:fs";
import pg from "pg";
import { pgDriver, type Db } from "./db";
import { callerFrames, inBackgroundJob, noteDbResult, recordConnectWait, recordStatement, recordTransaction, setDbInspector } from "./dbstats";
import { isDbUnavailableError } from "./errors";
import { setMaintenanceRunner } from "./maintenance";

const WRAP_HEAD = "WITH q AS (";
const WRAP_TAIL = ") SELECT coalesce(json_agg(q), '[]'::json)::text AS j FROM q";
/** query() wraps each SELECT for JSON rows (see db.ts); record the statement the code wrote. */
const unwrap = (sql: string) => (sql.startsWith(WRAP_HEAD) && sql.endsWith(WRAP_TAIL) ? sql.slice(WRAP_HEAD.length, -WRAP_TAIL.length) : sql);
const isConnectTimeout = (e: unknown) => /timeout exceeded when trying to connect/i.test(String((e as any)?.message ?? ""));
/** The limit set by `SET LOCAL statement_timeout = '10min'` (ms, 0 = none), or null for any other statement. */
export function localStatementTimeoutMs(sql: string): number | null {
  const m = sql.match(/^\s*SET\s+LOCAL\s+statement_timeout\s*(?:=|TO)\s*'?\s*(\d+)\s*(ms|s|min|h)?\s*'?\s*;?\s*$/i);
  if (!m) return null;
  const unit = (m[2] ?? "ms").toLowerCase();
  return Number(m[1]) * ({ ms: 1, s: 1000, min: 60_000, h: 3_600_000 } as Record<string, number>)[unit];
}
const num = (v: string | undefined, d: number) => (v && Number.isFinite(Number(v)) ? Number(v) : d);

export function postgresDb(connectionString: string): Db {
  const url = new URL(connectionString);
  if (url.port === "6543") {
    throw new Error(
      "RM_DATABASE_URL points at the Supabase transaction pooler (port 6543). Use the session pooler string (port 5432) from the Supabase Connect dialog.",
    );
  }
  // db.<project>.supabase.co publishes only an IPv6 address. Render has no IPv6 route, so the
  // connection fails with ENETUNREACH. The session pooler hostname is IPv4.
  if (process.env.RENDER && url.hostname.startsWith("db.") && url.hostname.endsWith(".supabase.co")) {
    throw new Error(
      "RM_DATABASE_URL uses the Supabase direct host, which is IPv6-only. Render cannot reach it. In Supabase open Connect, choose Session pooler, and set RM_DATABASE_URL to that URI (host pooler.supabase.com, port 5432).",
    );
  }
  const supabase = url.hostname.endsWith("supabase.com") || url.hostname.endsWith("supabase.co");
  // Supabase's pooler certificate does not match what Node verifies by default.
  // RDS: set RM_DB_CA_FILE to the RDS CA bundle and the server certificate is verified.
  const ssl = process.env.RM_DB_CA_FILE ? { ca: readFileSync(process.env.RM_DB_CA_FILE, "utf8") } : supabase ? { rejectUnauthorized: false } : undefined;
  const lambda = Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME);

  const makePool = (name: string, max: number, statementMs: number) =>
    new pg.Pool({
      connectionString,
      ssl,
      max,
      connectionTimeoutMillis: 10_000,
      idleTimeoutMillis: 20_000,
      keepAlive: true,
      keepAliveInitialDelayMillis: 10_000,
      statement_timeout: statementMs,
      lock_timeout: num(process.env.RM_DB_LOCK_TIMEOUT_MS, 15_000),
      idle_in_transaction_session_timeout: 60_000,
      // If the database stops answering altogether, give up a little after the server-side limit would have.
      query_timeout: statementMs + 15_000,
      // Names our connections in pg_stat_activity, so GET /admin/db/activity can tell them apart.
      application_name: name,
    });
  const apiPool = makePool("rabbitmail-api", num(process.env.RM_DB_POOL_MAX, lambda ? 1 : 15), num(process.env.RM_DB_STATEMENT_TIMEOUT_MS, 25_000));
  const jobPool = lambda ? apiPool : makePool("rabbitmail-jobs", num(process.env.RM_DB_JOB_POOL_MAX, 5), num(process.env.RM_DB_JOB_STATEMENT_TIMEOUT_MS, 120_000));
  // An idle connection that dies (database restart, network blip) must not crash the process.
  for (const p of new Set([apiPool, jobPool])) p.on("error", () => noteDbResult(false));
  const poolFor = () => (inBackgroundJob() ? jobPool : apiPool);

  // One connection kept apart from both pools, for GET /admin/db/activity and the health probe: it
  // still works when the pools are full. Opened on first use; its queries stop after 10s.
  let adminPool: pg.Pool | null = null;
  setDbInspector({
    pool: () => ({
      total: apiPool.totalCount,
      idle: apiPool.idleCount,
      waiting: apiPool.waitingCount,
      max: apiPool.options.max ?? 15,
      jobs: { total: jobPool.totalCount, idle: jobPool.idleCount, waiting: jobPool.waitingCount, max: jobPool.options.max ?? 5 },
    }),
    query: async (sql) => {
      if (!adminPool) {
        adminPool = new pg.Pool({
          connectionString,
          ssl,
          max: 1,
          connectionTimeoutMillis: 5_000,
          idleTimeoutMillis: 60_000,
          keepAlive: true,
          statement_timeout: 10_000,
          query_timeout: 15_000,
          application_name: "rabbitmail-admin",
        });
        adminPool.on("error", () => undefined);
      }
      return (await adminPool.query(sql)).rows;
    },
  });

  // CREATE INDEX CONCURRENTLY and the like: its own short-lived connection, no time limit, no transaction.
  setMaintenanceRunner(async (sql) => {
    const c = new pg.Client({ connectionString, ssl, keepAlive: true, application_name: "rabbitmail-maintenance", statement_timeout: 0, lock_timeout: 0 });
    c.on("error", () => undefined);
    await c.connect();
    try {
      await c.query(sql);
    } finally {
      await c.end().catch(() => undefined);
    }
  });

  const observe = (e: unknown) => noteDbResult(!isDbUnavailableError(e));

  // Each statement and transaction is timed for dbstats.
  const client = {
    query: async (sql: string, params?: unknown[]) => {
      const pool = poolFor();
      const waiting = pool.waitingCount;
      const t0 = performance.now();
      try {
        const r = await pool.query(sql, params);
        noteDbResult(true);
        recordStatement(unwrap(sql), performance.now() - t0, undefined, waiting);
        return r;
      } catch (e) {
        observe(e);
        if (isConnectTimeout(e)) recordConnectWait(performance.now() - t0, true, waiting, unwrap(sql).slice(0, 200));
        else recordStatement(unwrap(sql), performance.now() - t0, e, waiting);
        throw e;
      }
    },
    // A transaction must stay on one connection: check one out for the whole of tx().
    transaction: async (fn: (c: pg.PoolClient) => Promise<unknown>) => {
      const pool = poolFor();
      const caller = callerFrames();
      const waiting = pool.waitingCount;
      const t0 = performance.now();
      let held: pg.PoolClient;
      try {
        held = await pool.connect();
      } catch (e) {
        observe(e);
        if (isConnectTimeout(e)) recordConnectWait(performance.now() - t0, true, waiting, caller);
        throw e;
      }
      const t1 = performance.now();
      recordConnectWait(t1 - t0, false, waiting, caller);
      let first: string | undefined;
      let statements = 0;
      // After SET LOCAL statement_timeout, the client-side backstop follows the new limit for the rest
      // of this transaction (pg reads a per-query query_timeout; 0 there would mean "use the default").
      let backstopMs: number | undefined;
      const timed = {
        query: async (sql: string, params?: unknown[]) => {
          const text = unwrap(sql);
          statements++;
          first ??= text;
          const raised = localStatementTimeoutMs(text);
          if (raised !== null) backstopMs = raised === 0 ? 86_400_000 : raised + 15_000;
          const q0 = performance.now();
          try {
            const r = backstopMs ? await held.query({ text: sql, values: params, query_timeout: backstopMs } as pg.QueryConfig) : await held.query(sql, params);
            recordStatement(text, performance.now() - q0);
            return r;
          } catch (e) {
            observe(e);
            recordStatement(text, performance.now() - q0, e);
            throw e;
          }
        },
      } as unknown as pg.PoolClient;
      // A connection whose state we can't trust (failed BEGIN/COMMIT/ROLLBACK, client-side timeout)
      // is closed instead of going back to the pool.
      let broken: Error | undefined;
      try {
        await held.query("BEGIN");
        let out: unknown;
        try {
          out = await fn(timed);
        } catch (e) {
          await held.query("ROLLBACK").catch((re) => (broken = re));
          throw e;
        }
        try {
          await held.query("COMMIT");
        } catch (e) {
          broken = e as Error;
          observe(e);
          throw e;
        }
        noteDbResult(true);
        return out;
      } catch (e) {
        if (!broken && isDbUnavailableError(e)) broken = e as Error;
        throw e;
      } finally {
        held.release(broken);
        recordTransaction(performance.now() - t1, first, statements, caller);
      }
    },
  };
  return pgDriver(client);
}
