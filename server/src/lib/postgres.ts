/**
 * Postgres reached by a connection string. Supabase is this: paste the Session pooler
 * string (port 5432) into RM_DATABASE_URL. The transaction pooler (port 6543) is rejected
 * because it cannot run the parameterized queries this app uses.
 */
import { readFileSync } from "node:fs";
import pg from "pg";
import { pgDriver, type Db } from "./db";
import { callerFrames, recordConnectWait, recordStatement, recordTransaction, setDbInspector } from "./dbstats";

const WRAP_HEAD = "WITH q AS (";
const WRAP_TAIL = ") SELECT coalesce(json_agg(q), '[]'::json)::text AS j FROM q";
/** query() wraps each SELECT for JSON rows (see db.ts); record the statement the code wrote. */
const unwrap = (sql: string) => (sql.startsWith(WRAP_HEAD) && sql.endsWith(WRAP_TAIL) ? sql.slice(WRAP_HEAD.length, -WRAP_TAIL.length) : sql);
const isConnectTimeout = (e: unknown) => /timeout exceeded when trying to connect/i.test(String((e as any)?.message ?? ""));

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
  const pool = new pg.Pool({
    connectionString,
    max: Number(process.env.RM_DB_POOL_MAX ?? (process.env.AWS_LAMBDA_FUNCTION_NAME ? 1 : 10)),
    connectionTimeoutMillis: 10_000,
    idleTimeoutMillis: 20_000,
    // Supabase's pooler certificate does not match what Node verifies by default.
    // RDS: set RM_DB_CA_FILE to the RDS CA bundle and the server certificate is verified.
    ssl: process.env.RM_DB_CA_FILE
      ? { ca: readFileSync(process.env.RM_DB_CA_FILE, "utf8") }
      : supabase
        ? { rejectUnauthorized: false }
        : undefined,
    // Names our connections in pg_stat_activity, so GET /admin/db/activity can tell them apart.
    application_name: "rabbitmail-api",
  });
  // One connection kept apart from the pool, only for GET /admin/db/activity: it still works when the
  // pool is full. Opened on first use; its queries stop after 10s.
  let adminPool: pg.Pool | null = null;
  setDbInspector({
    pool: () => ({ total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount, max: pool.options.max ?? 10 }),
    query: async (sql) => {
      adminPool ??= new pg.Pool({
        connectionString,
        max: 1,
        connectionTimeoutMillis: 5_000,
        idleTimeoutMillis: 60_000,
        statement_timeout: 10_000,
        application_name: "rabbitmail-admin",
        ssl: (pool.options as pg.PoolConfig).ssl,
      });
      return (await adminPool.query(sql)).rows;
    },
  });
  // A transaction must stay on one connection. The pool hands a fresh connection to each query,
  // so checkout a client for the duration of tx() and let pgDriver issue BEGIN/COMMIT on it.
  // Each statement and transaction is timed for dbstats; nothing else about them changes.
  const client = {
    query: async (sql: string, params?: unknown[]) => {
      const waiting = pool.waitingCount;
      const t0 = performance.now();
      try {
        const r = await pool.query(sql, params);
        recordStatement(unwrap(sql), performance.now() - t0, undefined, waiting);
        return r;
      } catch (e) {
        if (isConnectTimeout(e)) recordConnectWait(performance.now() - t0, true, waiting, unwrap(sql).slice(0, 200));
        else recordStatement(unwrap(sql), performance.now() - t0, e, waiting);
        throw e;
      }
    },
    transaction: async (fn: (c: pg.PoolClient) => Promise<unknown>) => {
      const caller = callerFrames();
      const waiting = pool.waitingCount;
      const t0 = performance.now();
      let held: pg.PoolClient;
      try {
        held = await pool.connect();
      } catch (e) {
        if (isConnectTimeout(e)) recordConnectWait(performance.now() - t0, true, waiting, caller);
        throw e;
      }
      const t1 = performance.now();
      recordConnectWait(t1 - t0, false, waiting, caller);
      let first: string | undefined;
      let statements = 0;
      const timed = {
        query: async (sql: string, params?: unknown[]) => {
          const text = unwrap(sql);
          if (!/^(BEGIN|COMMIT|ROLLBACK)$/i.test(text)) {
            statements++;
            first ??= text;
          }
          const q0 = performance.now();
          try {
            const r = await held.query(sql, params);
            recordStatement(text, performance.now() - q0);
            return r;
          } catch (e) {
            recordStatement(text, performance.now() - q0, e);
            throw e;
          }
        },
      } as unknown as pg.PoolClient;
      try {
        return await fn(timed);
      } finally {
        held.release();
        recordTransaction(performance.now() - t1, first, statements, caller);
      }
    },
  };
  return pgDriver(client);
}
