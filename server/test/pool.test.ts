import { beforeEach, describe, expect, it, vi } from "vitest";

/* A fake node-postgres: records every statement, which pool ran it, and how connections were released. */
const h = vi.hoisted(() => {
  const state = {
    pools: [] as any[],
    log: [] as { pool: string; sql: string; timeout?: number }[],
    releases: [] as { pool: string; err: unknown }[],
    failOn: null as null | { sql: RegExp; error: any },
  };
  const run = (pool: string, sql: any, values?: unknown) => {
    const text = typeof sql === "string" ? sql : sql.text;
    state.log.push({ pool, sql: text, ...(typeof sql === "object" && sql.query_timeout ? { timeout: sql.query_timeout } : {}) });
    void values;
    if (state.failOn && state.failOn.sql.test(text)) return Promise.reject(state.failOn.error);
    return Promise.resolve({ rows: [{ j: "[]" }], rowCount: 1 });
  };
  class Pool {
    options: any;
    totalCount = 0;
    idleCount = 0;
    waitingCount = 0;
    constructor(opts: any) {
      this.options = opts;
      state.pools.push(this);
    }
    get name() {
      return this.options.application_name as string;
    }
    on() {
      return this;
    }
    query(sql: any, values?: unknown) {
      return run(this.name, sql, values);
    }
    async connect() {
      const name = this.name;
      return { query: (sql: any, values?: unknown) => run(name, sql, values), release: (err?: unknown) => state.releases.push({ pool: name, err }) };
    }
  }
  class Client {
    constructor(public opts: any) {}
    on() {}
    async connect() {}
    query(sql: string) {
      return run("maintenance", sql);
    }
    async end() {}
  }
  return { state, Pool, Client };
});
vi.mock("pg", () => ({ default: { Pool: h.Pool, Client: h.Client } }));

import { localStatementTimeoutMs, postgresDb } from "../src/lib/postgres";
import { trackJob } from "../src/lib/dbstats";
import { isDbUnavailableError } from "../src/lib/errors";

const sqls = () => h.state.log.map((l) => l.sql.replace(/\s+/g, " ").trim());

describe("Postgres pools and transactions", () => {
  beforeEach(() => {
    h.state.pools.length = 0;
    h.state.log.length = 0;
    h.state.releases.length = 0;
    h.state.failOn = null;
  });

  it("gives every connection time limits, and jobs their own smaller pool with a longer limit", () => {
    postgresDb("postgresql://u:p@db.example.com:5432/app");
    const [api, jobs] = h.state.pools.map((p) => p.options);
    expect(api).toMatchObject({ application_name: "rabbitmail-api", max: 15, statement_timeout: 25_000, lock_timeout: 15_000, idle_in_transaction_session_timeout: 60_000, keepAlive: true, query_timeout: 40_000 });
    expect(jobs).toMatchObject({ application_name: "rabbitmail-jobs", max: 5, statement_timeout: 120_000, query_timeout: 135_000 });
  });

  it("wraps tx() in BEGIN and COMMIT on one connection", async () => {
    const db = postgresDb("postgresql://u:p@db.example.com:5432/app");
    await db.tx(async (t) => {
      await t.exec("UPDATE a SET x = 1");
      await t.exec("UPDATE b SET y = 2");
    });
    expect(sqls()).toEqual(["BEGIN", "UPDATE a SET x = 1", "UPDATE b SET y = 2", "COMMIT"]);
    expect(h.state.releases).toEqual([{ pool: "rabbitmail-api", err: undefined }]);
  });

  it("rolls back when the work throws, and keeps the connection", async () => {
    const db = postgresDb("postgresql://u:p@db.example.com:5432/app");
    await expect(
      db.tx(async (t) => {
        await t.exec("UPDATE a SET x = 1");
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(sqls()).toEqual(["BEGIN", "UPDATE a SET x = 1", "ROLLBACK"]);
    expect(h.state.releases[0].err).toBeUndefined();
  });

  it("closes a connection that timed out instead of returning it to the pool", async () => {
    const db = postgresDb("postgresql://u:p@db.example.com:5432/app");
    h.state.failOn = { sql: /^UPDATE/, error: Object.assign(new Error("canceling statement due to statement timeout"), { code: "57014" }) };
    await expect(db.tx((t) => t.exec("UPDATE a SET x = 1"))).rejects.toMatchObject({ code: "57014" });
    expect(sqls()).toEqual(["BEGIN", "UPDATE a SET x = 1", "ROLLBACK"]);
    expect(h.state.releases[0].err).toMatchObject({ code: "57014" });
  });

  it("closes the connection when COMMIT fails", async () => {
    const db = postgresDb("postgresql://u:p@db.example.com:5432/app");
    h.state.failOn = { sql: /^COMMIT$/, error: new Error("could not serialize access") };
    await expect(db.tx((t) => t.exec("UPDATE a SET x = 1"))).rejects.toThrow("serialize");
    expect(h.state.releases[0].err).toBeInstanceOf(Error);
  });

  it("sends queries made inside a scheduled job to the jobs pool", async () => {
    const db = postgresDb("postgresql://u:p@db.example.com:5432/app");
    await db.query("SELECT 1 AS api");
    await trackJob("pool-test", async () => {
      await db.query("SELECT 2 AS job");
      await db.tx((t) => t.exec("UPDATE c SET z = 3"));
    });
    expect(h.state.log.map((l) => l.pool)).toEqual(["rabbitmail-api", "rabbitmail-jobs", "rabbitmail-jobs", "rabbitmail-jobs", "rabbitmail-jobs"]);
    expect(h.state.releases).toEqual([{ pool: "rabbitmail-jobs", err: undefined }]);
  });

  it("lets a transaction raise its own limit, and the client-side backstop follows it", async () => {
    const db = postgresDb("postgresql://u:p@db.example.com:5432/app");
    await db.tx(async (t) => {
      await t.exec("UPDATE before SET x = 1");
      await t.exec("SET LOCAL statement_timeout = '30min'");
      await t.exec("UPDATE messages SET org_id = org_id");
    });
    const byText = Object.fromEntries(h.state.log.map((l) => [l.sql, l.timeout]));
    expect(byText["UPDATE before SET x = 1"]).toBeUndefined();
    expect(byText["UPDATE messages SET org_id = org_id"]).toBe(30 * 60_000 + 15_000);
    expect(localStatementTimeoutMs("SET LOCAL statement_timeout = '5min'")).toBe(300_000);
    expect(localStatementTimeoutMs("set local statement_timeout to 2500")).toBe(2500);
    expect(localStatementTimeoutMs("SET LOCAL statement_timeout = 0")).toBe(0);
    expect(localStatementTimeoutMs("SELECT 1")).toBeNull();
  });
});

describe("database-unavailable errors", () => {
  it("tells a busy or unreachable database apart from a bug", () => {
    expect(isDbUnavailableError(new Error("timeout exceeded when trying to connect"))).toBe(true);
    expect(isDbUnavailableError(Object.assign(new Error("x"), { code: "57014" }))).toBe(true);
    expect(isDbUnavailableError(Object.assign(new Error("x"), { code: "53300" }))).toBe(true);
    expect(isDbUnavailableError(Object.assign(new Error("x"), { code: "08006" }))).toBe(true);
    expect(isDbUnavailableError(Object.assign(new Error("x"), { code: "ECONNRESET" }))).toBe(true);
    expect(isDbUnavailableError(new Error("Connection terminated unexpectedly"))).toBe(true);
    expect(isDbUnavailableError(Object.assign(new Error("duplicate key"), { code: "23505" }))).toBe(false);
    expect(isDbUnavailableError(new TypeError("cannot read properties of undefined"))).toBe(false);
  });
});
