import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN, harness, type Harness } from "./helpers";
import { callerFrames, dbActivity, dbFailingForMs, noteDbResult, normalizeSql, recordConnectWait, recordStatement, recordTransaction, runExclusive, trackJob } from "../src/lib/dbstats";
import { ensureIndexes, INDEXES } from "../src/lib/indexes";

describe("database activity monitor", () => {
  it("keeps the slowest run of each statement and lists slow ones newest first", async () => {
    const sql = "SELECT id\n  FROM dbstats_test_a WHERE id = $1::uuid";
    recordStatement(sql, 12);
    recordStatement(sql, 1500, undefined, 3);
    recordStatement(sql, 40);
    const r: any = await dbActivity({ top: 500 });
    const shape = r.slowest_statements.find((x: any) => x.sql === normalizeSql(sql));
    expect(shape).toMatchObject({ count: 3, max_ms: 1500, slow: 1, errors: 0, mean_ms: 517 });
    expect(r.recent_slow[0]).toMatchObject({ kind: "query", ms: 1500, sql: "SELECT id FROM dbstats_test_a WHERE id = $1::uuid", waiting_at_start: 3 });
  });

  it("records failed statements, pool timeouts and slow transactions with who opened them", async () => {
    recordStatement("UPDATE dbstats_test_b SET x = 1", 5, new Error("canceling statement due to lock timeout"));
    recordConnectWait(10_000, true, 7, "login");
    recordTransaction(2500, "SELECT 1 FROM dbstats_test_c FOR UPDATE", 4, callerFrames());
    const r: any = await dbActivity();
    const [tx, wait, err] = r.recent_slow;
    expect(err).toMatchObject({ kind: "error", sql: "UPDATE dbstats_test_b SET x = 1", error: "canceling statement due to lock timeout" });
    expect(wait).toMatchObject({ kind: "connect_timeout", ms: 10_000, waiting_at_start: 7, caller: "login" });
    expect(tx).toMatchObject({ kind: "transaction", ms: 2500, statements: 4, first_sql: "SELECT 1 FROM dbstats_test_c FOR UPDATE" });
    expect(tx.caller).toContain("dbstats.test");
  });

  it("notices a background job that is still running when the next run starts", async () => {
    let release!: () => void;
    const first = trackJob("dbstats_test_job", () => new Promise<void>((r) => (release = r)));
    const second = trackJob("dbstats_test_job", async () => {
      recordStatement("SELECT pg_sleep_dbstats_test()", 1200);
    });
    await second;
    release();
    await first;
    const r: any = await dbActivity();
    expect(r.jobs.dbstats_test_job).toMatchObject({ runs: 2, running: 0, overlaps: 1, errors: 0 });
    expect(r.recent_slow.find((e: any) => e.sql === "SELECT pg_sleep_dbstats_test()")?.job).toBe("dbstats_test_job");
  });
});

describe("GET /admin/db/activity", () => {
  let h: Harness;
  beforeEach(async () => {
    h = await harness();
  });
  afterEach(async () => {
    await h.close();
  });

  it("is admin only and works without a Postgres pool", async () => {
    const { key } = await h.newOrg();
    expect((await h.call("GET", "/admin/db/activity", { key })).status).toBe(401);
    const r = await h.call("GET", "/admin/db/activity", { headers: { authorization: `Bearer ${ADMIN}` } });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ slow_ms: 1000, pool: null });
    expect(Array.isArray(r.body.recent_slow)).toBe(true);
    expect((await h.call("POST", "/admin/db/query-stats", { headers: { authorization: `Bearer ${ADMIN}` } })).body).toMatchObject({ enabled: false });
  });
});

describe("staying up when the database struggles", () => {
  let h: Harness;
  beforeEach(async () => {
    h = await harness();
  });
  afterEach(async () => {
    noteDbResult(true);
    await h.close();
  });

  it("skips a scheduled job while its previous run is still going", async () => {
    let release!: () => void;
    let runs = 0;
    const first = runExclusive("dbstats_test_exclusive", () => new Promise<void>((r) => ((runs++), (release = r))));
    await runExclusive("dbstats_test_exclusive", async () => void runs++);
    release();
    await first;
    await runExclusive("dbstats_test_exclusive", async () => void runs++);
    expect(runs).toBe(2);
    expect(((await dbActivity()) as any).jobs.dbstats_test_exclusive).toMatchObject({ runs: 2, skipped: 1, overlaps: 0 });
  });

  it("answers 503 with Retry-After, not 500, when the database is busy", async () => {
    const { key } = await h.newOrg();
    const orig = h.s.db.query;
    h.s.db.query = async () => {
      throw Object.assign(new Error("canceling statement due to statement timeout"), { code: "57014" });
    };
    try {
      const r = await h.call("GET", "/v0/inboxes", { key });
      expect(r.status).toBe(503);
      expect(r.headers["retry-after"]).toBe("5");
      expect(r.body).toMatchObject({ name: "ServiceUnavailableError", code: "service_unavailable" });
    } finally {
      h.s.db.query = orig;
    }
  });

  it("fails the health check only after the database has failed every query for 90s", async () => {
    expect((await h.call("GET", "/health")).status).toBe(200);
    const t0 = Date.now();
    vi.useFakeTimers({ now: t0, toFake: ["Date"] });
    try {
      noteDbResult(false);
      vi.setSystemTime(t0 + 60_000);
      expect(dbFailingForMs()).toBe(60_000);
      expect((await h.call("GET", "/health")).status).toBe(200);
      vi.setSystemTime(t0 + 91_000);
      const down = await h.call("GET", "/health");
      expect(down.status).toBe(503);
      expect(down.body).toMatchObject({ ok: false, database: "unavailable" });
      noteDbResult(true);
      expect((await h.call("GET", "/health")).status).toBe(200);
    } finally {
      vi.useRealTimers();
    }
  });

  it("creates the indexes the busy queries need, once", async () => {
    expect(await ensureIndexes(h.s, () => undefined)).toEqual(INDEXES.map((i) => i.name));
    expect(await ensureIndexes(h.s, () => undefined)).toEqual([]);
  });
});
