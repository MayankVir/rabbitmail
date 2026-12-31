import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ADMIN, harness, type Harness } from "./helpers";
import { createSender, MAX_ATTEMPTS } from "../src/domain/sendQueue";

let h: Harness;
beforeEach(async () => {
  h = await harness();
});
afterEach(async () => {
  await h.close();
});

const admin = { authorization: `Bearer ${ADMIN}` };
const throttled = () => Object.assign(new Error("Maximum sending rate exceeded."), { name: "Throttling" });

async function orgWithInbox(name = "Acme", username = "amy") {
  const { key, orgId } = await h.newOrg(name, "startup");
  const inbox = (await h.call("POST", "/v0/inboxes", { key, body: { username } })).body.inbox_id as string;
  return { key, orgId, inbox };
}
const send = (key: string, inbox: string, to: string, extra: Record<string, unknown> = {}) =>
  h.call("POST", `/v0/inboxes/${inbox}/messages/send`, { key, body: { to, subject: "Hi", text: "hello", ...extra } });
const message = (id: string) => h.s.db.one<any>("SELECT status, ses_message_id FROM messages WHERE id = $1::uuid", [id]);

describe("send queue", () => {
  it("sends immediate mail first: a one-off send does not wait behind another org's bulk batch", async () => {
    const a = await orgWithInbox("Bulk Co", "bulk");
    const b = await orgWithInbox("Small Co", "one");
    h.autoSend = false;
    const bulk = [];
    for (let i = 0; i < 5; i++) bulk.push((await send(a.key, a.inbox, `a${i}@lead.test`)).body.message_id);
    const oneOff = (await send(b.key, b.inbox, "b@lead.test")).body.message_id;

    const rows = await h.s.db.query<any>("SELECT message_id, priority FROM send_queue ORDER BY created_at, message_id");
    const priority = Object.fromEntries(rows.map((r) => [r.message_id, r.priority]));
    expect(bulk.map((id) => priority[id])).toEqual([0, 0, 0, 1, 1]); // the first few of a batch, then bulk
    expect(priority[oneOff]).toBe(0);

    const sender = createSender(h.s, { rate: 1 });
    for (let i = 0; i < 6; i++) {
      await sender.tick();
      await sender.settle();
      h.advance(1000);
    }
    expect(h.mailer.sent.map((m) => m.to[0])).toEqual(["a0@lead.test", "a1@lead.test", "a2@lead.test", "b@lead.test", "a3@lead.test", "a4@lead.test"]);
  });

  it("sends console mail during the request and answers 200 with the outcome, even with a backlog", async () => {
    const signup = await h.call("POST", "/auth/signup", { body: { username: "dana", password: "correct horse", organization_name: "Dana Co" } });
    const token = signup.body.token as string;
    const inbox = (await h.call("POST", "/v0/inboxes", { key: token, body: { username: "dana" } })).body.inbox_id as string;
    const other = await orgWithInbox("Bulk Co", "bulk");
    h.autoSend = false;
    for (let i = 0; i < 5; i++) await send(other.key, other.inbox, `a${i}@lead.test`);

    const r = await send(token, inbox, "client@example.com");
    expect(r.status).toBe(200);
    expect(r.body.status).toBe("sent");
    expect(r.body.rfc_message_id).toBe(`<${h.mailer.sent[0].sesMessageId}@ap-south-1.amazonses.com>`);
    expect(h.mailer.sent).toHaveLength(1);
    expect((await message(r.body.message_id)).status).toBe("sent");

    // SES refusing a console send answers with the error at once.
    h.mailer.failNextSend = Object.assign(new Error("Message rejected: bad content"), { name: "MessageRejected" });
    const bad = await send(token, inbox, "client@example.com");
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe("message_rejected");
  });

  it("retries a temporary failure after a wait, then sends", async () => {
    const { key, inbox } = await orgWithInbox();
    h.autoSend = false;
    const id = (await send(key, inbox, "lead@x.com")).body.message_id;
    h.mailer.failNextSend = throttled();
    expect(await h.sendQueue()).toBe(1);
    expect((await message(id)).status).toBe("queued");
    expect(await h.s.db.one("SELECT attempts, last_error FROM send_queue")).toMatchObject({ attempts: 1, last_error: expect.stringContaining("ses_throttled") });
    expect(await h.sendQueue()).toBe(0); // not due yet
    h.advance(5_000);
    expect(await h.sendQueue()).toBe(1);
    expect((await message(id)).status).toBe("sent");
    expect(h.mailer.sent).toHaveLength(1);
  });

  it("dead-letters a send once every retry has failed, emits message.failed, and can replay it", async () => {
    const { key, inbox } = await orgWithInbox();
    await h.call("POST", "/v0/webhooks", { key, body: { url: "http://hooks.test/rm", event_types: ["message.failed", "message.sent"] } });
    h.autoSend = false;
    const id = (await send(key, inbox, "lead@x.com")).body.message_id;
    const orig = h.mailer.sendRaw.bind(h.mailer);
    h.mailer.sendRaw = async () => {
      throw throttled();
    };
    for (let i = 0; i < MAX_ATTEMPTS; i++) {
      expect(await h.sendQueue()).toBe(1);
      h.advance(31 * 60_000);
    }
    expect(await h.sendQueue()).toBe(0);
    expect((await message(id)).status).toBe("failed");
    expect(await h.s.db.one("SELECT count(*)::int AS n FROM send_queue")).toEqual({ n: 0 });

    const dead = await h.call("GET", "/admin/send-dead-letters", { headers: admin });
    expect(dead.body.dead_letters).toEqual([
      expect.objectContaining({ message_id: id, error_code: "ses_throttled", attempts: MAX_ATTEMPTS, to: ["lead@x.com"] }),
    ]);
    expect(dead.body.dead_letters[0].errors).toHaveLength(MAX_ATTEMPTS);
    const failedHook = h.webhookCalls.map((c) => JSON.parse(c.body)).find((e) => e.event_type === "message.failed");
    expect(failedHook).toMatchObject({ failure: { message_id: id, code: "ses_throttled", attempts: MAX_ATTEMPTS }, message: { status: "failed" } });
    const stats = await h.call("GET", "/admin/send-queue", { headers: admin });
    expect(stats.body.dead_letters_last_24h).toEqual([{ error_code: "ses_throttled", n: 1 }]);
    expect(stats.body.rate_per_second).toBe(10);

    // Fixed: replay it.
    h.mailer.sendRaw = orig;
    const replay = await h.call("POST", `/admin/send-dead-letters/${dead.body.dead_letters[0].dead_letter_id}/replay`, { headers: admin });
    expect(replay.body).toEqual({ replayed: 1 });
    expect((await message(id)).status).toBe("queued");
    expect(await h.sendQueue()).toBe(1);
    expect((await message(id)).status).toBe("sent");
    expect((await h.call("GET", "/admin/send-dead-letters", { headers: admin })).body.dead_letters).toEqual([]);
    expect((await h.call("POST", `/admin/send-dead-letters/${dead.body.dead_letters[0].dead_letter_id}/replay`, { headers: admin })).status).toBe(404);
  });

  it("takes over a row whose sender died, and never sends a message twice", async () => {
    const { key, inbox } = await orgWithInbox();
    h.autoSend = false;
    const id = (await send(key, inbox, "lead@x.com")).body.message_id;
    // A sender claimed it and died.
    await h.s.db.exec("UPDATE send_queue SET locked_until = $1::timestamptz, attempts = 1", [new Date(h.clock.t + 120_000)]);
    expect(await h.sendQueue()).toBe(0);
    h.advance(121_000);
    expect(await h.sendQueue()).toBe(1);
    expect(h.mailer.sent).toHaveLength(1);

    // A sender got it out but died before removing the row: the next one only tidies up.
    const id2 = (await send(key, inbox, "lead2@x.com")).body.message_id;
    await h.s.db.exec("UPDATE messages SET ses_message_id = 'already-out' WHERE id = $1::uuid", [id2]);
    expect(await h.sendQueue()).toBe(1);
    expect(h.mailer.sent).toHaveLength(1);
    expect(await h.s.db.one("SELECT count(*)::int AS n FROM send_queue")).toEqual({ n: 0 });
    expect((await message(id)).status).toBe("sent");
  });

  it("keeps all organizations together under the global rate", async () => {
    const a = await orgWithInbox("A", "a");
    const b = await orgWithInbox("B", "b");
    h.autoSend = false;
    for (let i = 0; i < 3; i++) {
      await send(a.key, a.inbox, `a${i}@lead.test`);
      await send(b.key, b.inbox, `b${i}@lead.test`);
    }
    const sender = createSender(h.s, { rate: 3 });
    await sender.tick();
    await sender.settle();
    expect(h.mailer.sent).toHaveLength(3);
    h.advance(1000);
    await sender.tick();
    await sender.settle();
    expect(h.mailer.sent).toHaveLength(6);
  });

  it("counts queued mail against the daily quota", async () => {
    await h.call("PATCH", "/admin/limits", { headers: admin, body: { plans: { startup: { dailySend: 3 } } } });
    const { key, inbox } = await orgWithInbox();
    h.autoSend = false;
    for (let i = 0; i < 3; i++) expect((await send(key, inbox, `l${i}@x.com`)).status).toBe(202);
    h.advance(61_000); // past the cached totals: they are read again, queued mail included
    const over = await send(key, inbox, "l3@x.com");
    expect(over.status).toBe(403);
    expect(over.body.code).toBe("send_limit_exceeded");
  });

  it("does not send mail queued before its organization was suspended", async () => {
    const { key, orgId, inbox } = await orgWithInbox();
    h.autoSend = false;
    const id = (await send(key, inbox, "lead@x.com")).body.message_id;
    await h.call("POST", `/admin/organizations/${orgId}/suspend`, { headers: admin, body: { reason: "abuse" } });
    h.advance(61_000);
    expect(await h.sendQueue()).toBe(1);
    expect(h.mailer.sent).toHaveLength(0);
    expect((await message(id)).status).toBe("failed");
    expect((await h.call("GET", "/admin/send-dead-letters", { headers: admin })).body.dead_letters[0]).toMatchObject({ error_code: "account_suspended", attempts: 1 });
  });

  it("rides out a database blip while accepting a send: saved exactly once, whether or not the first commit landed", async () => {
    const { key, inbox } = await orgWithInbox();
    h.autoSend = false;
    const orig = h.s.db.tx.bind(h.s.db);
    const lost = () => Object.assign(new Error("Connection terminated unexpectedly"), { code: "ECONNRESET" });
    for (const commitLands of [false, true]) {
      let failed = false;
      h.s.db.tx = (async (fn: any) => {
        if (failed) return orig(fn);
        failed = true;
        if (commitLands) await orig(fn); // committed, but the answer never came back
        throw lost();
      }) as typeof h.s.db.tx;
      try {
        const r = await send(key, inbox, `blip${commitLands}@lead.test`);
        expect(r.status).toBe(202);
        const rows = await h.s.db.query<any>("SELECT m.id, q.message_id AS queued FROM messages m LEFT JOIN send_queue q ON q.message_id = m.id WHERE $1 = ANY(m.to_addrs)", [`blip${commitLands}@lead.test`]);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ id: r.body.message_id, queued: r.body.message_id });
      } finally {
        h.s.db.tx = orig;
      }
    }
  });
});
