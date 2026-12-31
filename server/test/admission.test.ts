import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { harness, type Harness } from "./helpers";
import { admitSend } from "../src/lib/admission";
import { dbPressure, noteDbResult, recordConnectWait } from "../src/lib/dbstats";

let h: Harness;
beforeEach(async () => {
  h = await harness();
});
afterEach(async () => {
  await h.close();
});

describe("send admission", () => {
  it("makes extra sends wait for a slot (first come, first served), and refuses only after the wait", async () => {
    const a1 = await admitSend(h.s, "org-a", 2);
    const a2 = await admitSend(h.s, "org-a", 2);
    const order: string[] = [];
    const w1 = admitSend(h.s, "org-a", 2, 5_000).then((r) => (order.push("w1"), r));
    const w2 = admitSend(h.s, "org-a", 2, 5_000).then((r) => (order.push("w2"), r));
    // Another org is not affected.
    (await admitSend(h.s, "org-b", 2))();
    a1();
    a1(); // releasing twice frees one slot only
    const r1 = await w1;
    expect(order).toEqual(["w1"]);
    a2();
    const r2 = await w2;
    expect(order).toEqual(["w1", "w2"]);
    // Both slots are taken again: a third waits, then gives up.
    await expect(admitSend(h.s, "org-a", 2, 50)).rejects.toMatchObject({ status: 429, code: "too_many_concurrent_sends" });
    r1();
    r2();
    (await admitSend(h.s, "org-a", 2, 0))();
  });

  it("waits out a busy database, and refuses with 429 only when it does not recover in time", async () => {
    // Recovers within the wait: admitted.
    noteDbResult(false);
    await new Promise((r) => setTimeout(r, 5));
    expect(dbPressure()).toBe("database_unavailable");
    setTimeout(() => noteDbResult(true), 300);
    const t0 = Date.now();
    (await admitSend(h.s, "org-a", 10, 5_000))();
    expect(Date.now() - t0).toBeGreaterThanOrEqual(250);

    // Does not recover: refused after the wait, never before.
    recordConnectWait(10_000, true, 3);
    expect(dbPressure()).toBe("connection_timeouts");
    const t1 = Date.now();
    await expect(admitSend(h.s, "org-a", 10, 400)).rejects.toMatchObject({ status: 429, code: "server_busy", extra: { retry_after_sec: 2 } });
    expect(Date.now() - t1).toBeGreaterThanOrEqual(350);

    // The signal covers the last 10 seconds only.
    expect(dbPressure(Date.now() + 11_000)).toBeNull();
  });
});
