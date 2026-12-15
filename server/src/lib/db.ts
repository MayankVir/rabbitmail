/**
 * Database access. All SQL is written with positional params ($1, $2 ...).
 *
 * Rules that keep one SQL dialect working on both drivers:
 *  - Cast every non-text parameter in SQL: $1::uuid, $2::timestamptz, $3::text[], $4::jsonb, $5::int.
 *    (The RDS Data API sends strings as varchar, so an uncast uuid comparison fails there.)
 *  - Arrays are passed as JS arrays; the driver encodes them as Postgres array literals.
 *  - Objects are JSON-encoded (cast them with ::jsonb). For a JSON *array*, wrap it with json(). Dates are ISO strings (cast ::timestamptz).
 *  - query() wraps the statement as `WITH q AS (...) SELECT json_agg(q)`, so rows come back as
 *    plain JSON on every driver. DML that returns rows must therefore not start with its own WITH.
 */
import {
  RDSDataClient,
  ExecuteStatementCommand,
  BeginTransactionCommand,
  CommitTransactionCommand,
  RollbackTransactionCommand,
  type SqlParameter,
} from "@aws-sdk/client-rds-data";

export type Param = string | number | boolean | null | undefined | Date | unknown[] | Record<string, unknown>;

export interface Db {
  /** Run a statement that returns rows (SELECT, or INSERT/UPDATE/DELETE ... RETURNING). */
  query<T = any>(sql: string, params?: Param[]): Promise<T[]>;
  /** Run a statement that returns at most one row. */
  one<T = any>(sql: string, params?: Param[]): Promise<T | null>;
  /** Run a statement and return the number of affected rows. */
  exec(sql: string, params?: Param[]): Promise<number>;
  /** Run fn inside a transaction. Nested calls reuse the outer transaction. */
  tx<T>(fn: (db: Db) => Promise<T>): Promise<T>;
}

/** Encode a JS value as a Postgres text-format literal value (not quoted for SQL, quoted for arrays). */
/** Mark a value for a jsonb column. Needed for arrays, which otherwise encode as Postgres arrays. */
export const json = (v: unknown): string => JSON.stringify(v);

export function encodeParam(v: Param): string | number | boolean | null {
  if (v === undefined || v === null) return null;
  if (v instanceof Date) return v.toISOString();
  if (Array.isArray(v)) return encodePgArray(v);
  if (typeof v === "object") return JSON.stringify(v);
  return v as string | number | boolean;
}

export function encodePgArray(arr: unknown[]): string {
  const items = arr.map((x) => {
    if (x === null || x === undefined) return "NULL";
    const s = String(x);
    return '"' + s.replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
  });
  return "{" + items.join(",") + "}";
}

function wrapRows(sql: string): string {
  const trimmed = sql.trim().replace(/;\s*$/, "");
  return `WITH q AS (${trimmed}) SELECT coalesce(json_agg(q), '[]'::json)::text AS j FROM q`;
}

function parseRows<T>(j: unknown): T[] {
  if (j === null || j === undefined) return [];
  return (typeof j === "string" ? JSON.parse(j) : j) as T[];
}

/* -------------------------------------------------------------------------- */
/* pg-protocol driver (PGlite in tests/local, node-postgres for a real server) */
/* -------------------------------------------------------------------------- */

interface PgLike {
  query(sql: string, params?: unknown[]): Promise<{ rows: any[]; affectedRows?: number; rowCount?: number | null }>;
}

/**
 * strict=true types every parameter the way the Data API does (string → varchar, int → bigint ...),
 * so a missing ::uuid / ::timestamptz cast fails in tests instead of in production.
 */
export function pgDriver(client: PgLike & { transaction?: any }, opts: { strict?: boolean } = {}): Db {
  const prep = (sql: string, params: Param[] = []) => {
    const values = params.map(encodeParam);
    let text = sql;
    if (opts.strict) {
      text = sql.replace(/\$(\d+)(?!\d)/g, (m, n) => {
        const v = values[Number(n) - 1];
        if (v === null) return m;
        if (typeof v === "boolean") return `${m}::boolean`;
        if (typeof v === "number") return Number.isInteger(v) ? `${m}::bigint` : `${m}::float8`;
        return `${m}::varchar`;
      });
    }
    return { text, values };
  };

  const make = (c: PgLike, inTx: boolean): Db => {
    const db: Db = {
      async query<T>(sql: string, params?: Param[]) {
        const { text, values } = prep(wrapRows(sql), params);
        const r = await c.query(text, values);
        return parseRows<T>(r.rows[0]?.j);
      },
      async one<T>(sql: string, params?: Param[]) {
        const rows = await db.query<T>(sql, params);
        return rows[0] ?? null;
      },
      async exec(sql: string, params?: Param[]) {
        const { text, values } = prep(sql, params);
        const r = await c.query(text, values);
        return (r.affectedRows ?? r.rowCount ?? 0) as number;
      },
      async tx<T>(fn: (db: Db) => Promise<T>) {
        if (inTx) return fn(db);
        if (typeof (client as any).transaction === "function") {
          return (client as any).transaction((t: PgLike) => fn(make(t, true)));
        }
        await c.query("BEGIN");
        try {
          const out = await fn(make(c, true));
          await c.query("COMMIT");
          return out;
        } catch (e) {
          await c.query("ROLLBACK");
          throw e;
        }
      },
    };
    return db;
  };
  return make(client, false);
}

/** Serialize access so concurrent callers don't interleave inside a PGlite transaction. */
export function serialized(db: Db): Db {
  let chain: Promise<unknown> = Promise.resolve();
  const run = <T>(f: () => Promise<T>): Promise<T> => {
    const p = chain.then(f, f);
    chain = p.catch(() => undefined);
    return p;
  };
  let depth = 0;
  const wrap = <T>(f: () => Promise<T>) => (depth > 0 ? f() : run(f));
  return {
    query: (s, p) => wrap(() => db.query(s, p)),
    one: (s, p) => wrap(() => db.one(s, p)),
    exec: (s, p) => wrap(() => db.exec(s, p)),
    tx: (fn) =>
      wrap(() =>
        db.tx(async (inner) => {
          depth++;
          try {
            return await fn(inner);
          } finally {
            depth--;
          }
        }),
      ),
  };
}

/* -------------------------------------------------------------------------- */
/* RDS Data API driver (Aurora PostgreSQL in AWS; no VPC needed for Lambdas)   */
/* -------------------------------------------------------------------------- */

export interface DataApiConfig {
  resourceArn: string;
  secretArn: string;
  database: string;
  client?: RDSDataClient;
}

export function dataApiDriver(cfg: DataApiConfig): Db {
  const client = cfg.client ?? new RDSDataClient({});
  const toNamed = (sql: string) => sql.replace(/\$(\d+)(?!\d)/g, (_m, n) => `:p${n}`);
  const toParams = (params: Param[] = []): SqlParameter[] =>
    params.map((raw, i) => {
      const v = encodeParam(raw);
      const name = `p${i + 1}`;
      if (v === null) return { name, value: { isNull: true } };
      if (typeof v === "boolean") return { name, value: { booleanValue: v } };
      if (typeof v === "number")
        return Number.isInteger(v) ? { name, value: { longValue: v } } : { name, value: { doubleValue: v } };
      return { name, value: { stringValue: v } };
    });

  const exec = async (sql: string, params: Param[] | undefined, transactionId?: string) => {
    return withRetry(() =>
      client.send(
        new ExecuteStatementCommand({
          resourceArn: cfg.resourceArn,
          secretArn: cfg.secretArn,
          database: cfg.database,
          sql: toNamed(sql),
          parameters: toParams(params),
          transactionId,
        }),
      ),
    );
  };

  const make = (transactionId?: string): Db => {
    const db: Db = {
      async query<T>(sql: string, params?: Param[]) {
        const r = await exec(wrapRows(sql), params, transactionId);
        const cell = r.records?.[0]?.[0];
        return parseRows<T>(cell?.stringValue ?? null);
      },
      async one<T>(sql: string, params?: Param[]) {
        const rows = await db.query<T>(sql, params);
        return rows[0] ?? null;
      },
      async exec(sql: string, params?: Param[]) {
        const r = await exec(sql, params, transactionId);
        return r.numberOfRecordsUpdated ?? 0;
      },
      async tx<T>(fn: (db: Db) => Promise<T>) {
        if (transactionId) return fn(db);
        const begin = await withRetry(() =>
          client.send(
            new BeginTransactionCommand({ resourceArn: cfg.resourceArn, secretArn: cfg.secretArn, database: cfg.database }),
          ),
        );
        const id = begin.transactionId!;
        try {
          const out = await fn(make(id));
          await client.send(new CommitTransactionCommand({ resourceArn: cfg.resourceArn, secretArn: cfg.secretArn, transactionId: id }));
          return out;
        } catch (e) {
          await client
            .send(new RollbackTransactionCommand({ resourceArn: cfg.resourceArn, secretArn: cfg.secretArn, transactionId: id }))
            .catch(() => undefined);
          throw e;
        }
      },
    };
    return db;
  };
  return make();
}

/** Aurora Serverless v2 can auto-pause; the first call after a pause fails while it resumes. */
async function withRetry<T>(fn: () => Promise<T>, attempts = 6): Promise<T> {
  let delay = 500;
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e: any) {
      const resuming =
        e?.name === "DatabaseResumingException" ||
        e?.name === "DatabaseNotFoundException" ||
        /resuming|is not available|Communications link failure/i.test(String(e?.message));
      if (!resuming || i >= attempts - 1) throw e;
      await new Promise((r) => setTimeout(r, delay));
      delay = Math.min(delay * 2, 8000);
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Migrations                                                                  */
/* -------------------------------------------------------------------------- */

/** Split a SQL file into statements, respecting quotes, $$ bodies and comments. */
export function splitSql(sql: string): string[] {
  const out: string[] = [];
  let cur = "";
  let i = 0;
  let dollar: string | null = null;
  let quote = false;
  while (i < sql.length) {
    const ch = sql[i];
    const rest = sql.slice(i);
    if (!dollar && !quote && rest.startsWith("--")) {
      const nl = sql.indexOf("\n", i);
      i = nl === -1 ? sql.length : nl + 1;
      cur += "\n";
      continue;
    }
    if (!quote) {
      const m = rest.match(/^\$[A-Za-z_]*\$/);
      if (m) {
        if (dollar === null) dollar = m[0];
        else if (dollar === m[0]) dollar = null;
        cur += m[0];
        i += m[0].length;
        continue;
      }
    }
    if (!dollar && ch === "'") quote = !quote;
    if (!dollar && !quote && ch === ";") {
      if (cur.trim()) out.push(cur.trim());
      cur = "";
      i++;
      continue;
    }
    cur += ch;
    i++;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

export async function migrate(db: Db, migrations: { name: string; sql: string }[]): Promise<string[]> {
  await db.exec(
    "CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())",
  );
  const done = new Set((await db.query<{ name: string }>("SELECT name FROM schema_migrations")).map((r) => r.name));
  const applied: string[] = [];
  for (const m of [...migrations].sort((a, b) => a.name.localeCompare(b.name))) {
    if (done.has(m.name)) continue;
    await db.tx(async (t) => {
      for (const stmt of splitSql(m.sql)) {
        if (/^CREATE TABLE schema_migrations/i.test(stmt)) continue;
        await t.exec(stmt);
      }
      await t.exec("INSERT INTO schema_migrations (name) VALUES ($1)", [m.name]);
    });
    applied.push(m.name);
  }
  return applied;
}
