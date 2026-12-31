import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { harness, type Harness } from "./helpers";
import { drainBackground } from "../src/lib/background";
import { buildRouter } from "../src/api/routes";
import { ADMIN } from "./helpers";

let h: Harness;
beforeEach(async () => {
  h = await harness();
});
afterEach(async () => {
  await h.close();
});

const THREAD_COLS = "message_count, size_bytes, has_attachments, labels, senders, recipients, last_message_id, preview, subject";

describe("send pipeline", () => {
  it("keeps thread totals equal to a full recount after a send and replies", async () => {
    const { key } = await h.newOrg("Acme", "startup");
    const inbox = (await h.call("POST", "/v0/inboxes", { key, body: { username: "amy" } })).body.inbox_id as string;
    const first = await h.call("POST", `/v0/inboxes/${inbox}/messages/send`, {
      key,
      body: { to: "lead@x.com", cc: "boss@x.com", subject: "Quick question", text: "hi", labels: ["outreach"] },
    });
    expect(first.status).toBe(202);
    const t = first.body.thread_id as string;
    h.advance(1000);
    await h.call("POST", `/v0/inboxes/${inbox}/messages/send`, {
      key,
      body: { to: "lead@x.com", thread_id: t, text: "following up", labels: ["followup"], attachments: [{ filename: "a.txt", content: Buffer.from("x").toString("base64") }] },
    });
    h.advance(1000);
    await h.call("POST", `/v0/inboxes/${inbox}/messages/send`, { key, body: { to: "other@y.com", thread_id: t, text: "one more" } });

    const incremental = await h.s.db.one(`SELECT ${THREAD_COLS} FROM threads WHERE id = $1::uuid`, [t]);
    await h.s.db.exec("SELECT refresh_thread($1::uuid)", [t]);
    const recount = await h.s.db.one(`SELECT ${THREAD_COLS} FROM threads WHERE id = $1::uuid`, [t]);
    expect(incremental).toEqual(recount);
    expect(recount).toMatchObject({ message_count: 3, has_attachments: true, labels: ["followup", "outreach", "sent"] });
  });

  it("saves the message as queued with its queue row, then the queue marks it sent", async () => {
    const { key } = await h.newOrg("Acme", "startup");
    const inbox = (await h.call("POST", "/v0/inboxes", { key, body: { username: "amy" } })).body.inbox_id as string;
    h.autoSend = false;
    const ok = await h.call("POST", `/v0/inboxes/${inbox}/messages/send`, { key, body: { to: "lead@x.com", subject: "Hi", text: "hello" } });
    expect(ok.status).toBe(202);
    expect(ok.body).toMatchObject({ status: "queued", rfc_message_id: null });
    const queued = await h.s.db.one<any>("SELECT status, ses_message_id, rfc_message_id, alt_message_id FROM messages WHERE id = $1::uuid", [ok.body.message_id]);
    expect(queued).toMatchObject({ status: "queued", ses_message_id: null });
    expect(queued.rfc_message_id).toBe(queued.alt_message_id); // our own Message-ID until SES assigns one
    expect(await h.s.db.one("SELECT count(*)::int AS n FROM send_queue")).toEqual({ n: 1 });
    expect((await h.call("GET", `/v0/inboxes/${inbox}/messages/${ok.body.message_id}`, { key })).body.status).toBe("queued");
    expect(h.mailer.sent).toHaveLength(0);

    expect(await h.sendQueue()).toBe(1);
    const sent = await h.s.db.one<any>("SELECT status, ses_message_id, rfc_message_id, alt_message_id FROM messages WHERE id = $1::uuid", [ok.body.message_id]);
    expect(sent.status).toBe("sent");
    expect(sent.rfc_message_id).toBe(`<${h.mailer.sent[0].sesMessageId}@ap-south-1.amazonses.com>`);
    expect(sent.alt_message_id).toBe(queued.alt_message_id);
    expect(await h.s.db.one("SELECT count(*)::int AS n FROM send_queue")).toEqual({ n: 0 });
  });

  it("answers before webhooks are delivered; they follow in the background", async () => {
    const { key } = await h.newOrg("Acme", "startup");
    const inbox = (await h.call("POST", "/v0/inboxes", { key, body: { username: "amy" } })).body.inbox_id as string;
    await h.call("POST", "/v0/webhooks", { key, body: { url: "http://hooks.test/rm", event_types: ["message.sent"] } });
    h.webhookCalls.length = 0;

    // Straight to the router, without the harness draining the background queue.
    const res = await buildRouter().handle(
      h.s,
      { method: "POST", path: `/v0/inboxes/${inbox}/messages/send`, query: {}, headers: { authorization: `Bearer ${key}` }, body: JSON.stringify({ to: "lead@x.com", subject: "Hi", text: "hello" }) },
      ADMIN,
    );
    expect(res.status).toBe(202);
    expect(h.mailer.sent).toHaveLength(0);
    expect(h.webhookCalls).toHaveLength(0);
    await drainBackground(h.s);
    expect(h.webhookCalls).toHaveLength(0); // not sent yet: no message.sent
    await h.sendQueue();
    expect(h.mailer.sent).toHaveLength(1);
    expect(h.webhookCalls).toHaveLength(1);
    expect(JSON.parse(h.webhookCalls[0].body)).toMatchObject({ event_type: "message.sent" });
  });

  it("a deleted API key stops working at once, even right after it was used", async () => {
    const { key } = await h.newOrg("Acme", "startup");
    const made = await h.call("POST", "/v0/api-keys", { key, body: { name: "temp" } });
    const temp = made.body.api_key as string;
    expect((await h.call("GET", "/v0/inboxes", { key: temp })).status).toBe(200); // now cached
    expect((await h.call("DELETE", `/v0/api-keys/${made.body.api_key_id}`, { key })).status).toBe(204);
    expect((await h.call("GET", "/v0/inboxes", { key: temp })).status).toBe(401);
  });

  it("an organization suspended by the operator is refused at once, even with a cached key", async () => {
    const { key, orgId } = await h.newOrg("Acme", "startup");
    const inbox = (await h.call("POST", "/v0/inboxes", { key, body: { username: "amy" } })).body.inbox_id as string; // key now cached
    await h.call("POST", `/admin/organizations/${orgId}/suspend`, { headers: { authorization: `Bearer ${ADMIN}` }, body: { reason: "test" } });
    const r = await h.call("POST", `/v0/inboxes/${inbox}/messages/send`, { key, body: { to: "lead@x.com", subject: "Hi", text: "hello" } });
    expect(r.status).toBe(403);
    expect(r.body.code).toBe("account_suspended");
  });
});
