import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { harness, type Harness } from "./helpers";
import { admitSend } from "../src/lib/admission";
import { dbPressure, recordConnectWait } from "../src/lib/dbstats";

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

  it("refuses sends with 429 and Retry-After while the database is timing out, before touching SES", async () => {
    const { key } = await h.newOrg("Acme", "startup");
    const inbox = (await h.call("POST", "/v0/inboxes", { key, body: { username: "amy" } })).body.inbox_id as string;
    const sentBefore = h.mailer.sent.length;

    recordConnectWait(10_000, true, 3);
    expect(dbPressure()).toBe("connection_timeouts");
    const r = await h.call("POST", `/v0/inboxes/${inbox}/messages/send`, { key, body: { to: "lead@x.com", subject: "Hi", text: "hello" } });
    expect(r.status).toBe(429);
    expect(r.body.code).toBe("server_busy");
    expect(r.headers["retry-after"]).toBe("2");
    expect(h.mailer.sent.length).toBe(sentBefore);

    // The signal covers the last 10 seconds only.
    expect(dbPressure(Date.now() + 11_000)).toBeNull();
  });
});
