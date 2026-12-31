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
  it("caps sends in progress per org and frees the slot when a send ends", () => {
    const releases = [admitSend(h.s, "org-a", 2), admitSend(h.s, "org-a", 2)];
    expect(() => admitSend(h.s, "org-a", 2)).toThrowError(expect.objectContaining({ status: 429, code: "too_many_concurrent_sends" }));
    // Another org is not affected.
    admitSend(h.s, "org-b", 2)();
    releases[0]();
    releases[0](); // releasing twice frees one slot only
    const again = admitSend(h.s, "org-a", 2);
    expect(() => admitSend(h.s, "org-a", 2)).toThrowError(expect.objectContaining({ code: "too_many_concurrent_sends" }));
    again();
    releases[1]();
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
