/**
 * Postgres reached by a connection string. Supabase is this: paste the Session pooler
 * string (port 5432) into RM_DATABASE_URL. The transaction pooler (port 6543) is rejected
 * because it cannot run the parameterized queries this app uses.
 */
import { readFileSync } from "node:fs";
import pg from "pg";
import { pgDriver, type Db } from "./db";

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
  });
  // A transaction must stay on one connection. The pool hands a fresh connection to each query,
  // so checkout a client for the duration of tx() and let pgDriver issue BEGIN/COMMIT on it.
  const client = {
    query: (sql: string, params?: unknown[]) => pool.query(sql, params),
    transaction: async (fn: (c: pg.PoolClient) => Promise<unknown>) => {
      const held = await pool.connect();
      try {
        return await fn(held);
      } finally {
        held.release();
      }
    },
  };
  return pgDriver(client);
}
