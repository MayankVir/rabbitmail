import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ADMIN, harness, sesEvent, SHARED, type Harness } from "./helpers";
import { verifySignature, processDueDeliveries } from "../src/domain/webhooks";
import { handleSesEvent, unwrapSesEvent } from "../src/domain/sesEvents";
import { sendDueDrafts } from "../src/domain/drafts";
import { checkPendingDomains } from "../src/domain/domains";
import { snapshotUsage } from "../src/domain/metrics";
import { wsConnect, wsMessage } from "../src/domain/websocket";

let h: Harness;
beforeEach(async () => {
  h = await harness();
});
afterEach(async () => {
  await h.close();
});

const admin = { authorization: `Bearer ${ADMIN}` };

async function setup() {
  const { key, orgId } = await h.newOrg();
  const inbox = await h.call("POST", "/v0/inboxes", { key, body: { username: "support", display_name: "Support Agent" } });
  expect(inbox.status).toBe(201);
  return { key, orgId, inboxId: inbox.body.inbox_id as string };
}

async function ses(type: string, index: number, extra: Record<string, unknown>) {
  const sent = h.mailer.sent[index];
  const d = unwrapSesEvent(sesEvent(type, sent, extra))!;
  return handleSesEvent(h.s, d);
}

describe("auth and organizations", () => {
  it("rejects missing, bad and admin-less requests", async () => {
    expect((await h.call("GET", "/v0/inboxes")).status).toBe(401);
    expect((await h.call("GET", "/v0/inboxes", { key: "rm_nope_nope" })).status).toBe(401);
    expect((await h.call("POST", "/admin/organizations", { body: { name: "x" } })).status).toBe(401);
    const { key } = await h.newOrg("Acme");
    const org = await h.call("GET", "/v0/organizations", { key });
    expect(org.body).toMatchObject({ name: "Acme", plan: "startup", inbox_count: 0 });
  });

  it("returns 404 for unknown routes and 405 for wrong methods", async () => {
    const { key } = await h.newOrg();
    expect((await h.call("GET", "/v0/nope", { key })).status).toBe(404);
    expect((await h.call("PUT", "/v0/inboxes", { key })).status).toBe(405);
  });

  it("rate limits per organization with Retry-After", async () => {
    const { key } = await h.newOrg("Small", "free"); // 20 rps
    let last = 0;
    for (let i = 0; i < 21; i++) last = (await h.call("GET", "/v0/organizations", { key })).status;
    expect(last).toBe(429);
    h.advance(1100);
    expect((await h.call("GET", "/v0/organizations", { key })).status).toBe(200);
  });
});

describe("inboxes", () => {
  it("creates on the shared domain, is idempotent on client_id and enforces plan limits", async () => {
    const { key } = await h.newOrg("Free", "free");
    const a = await h.call("POST", "/v0/inboxes", { key, body: { client_id: "agent-1" } });
    expect(a.status).toBe(201);
    expect(a.body.inbox_id).toMatch(new RegExp(`@${SHARED.replace(/\./g, "\\.")}$`));
    const again = await h.call("POST", "/v0/inboxes", { key, body: { client_id: "agent-1" } });
    expect(again.status).toBe(200);
    expect(again.body.inbox_id).toBe(a.body.inbox_id);
    for (let i = 0; i < 4; i++) await h.call("POST", "/v0/inboxes", { key, body: {} });
    const over = await h.call("POST", "/v0/inboxes", { key, body: {} });
    expect(over.status).toBe(403);
    expect(over.body.code).toBe("limit_exceeded");
    const list = await h.call("GET", "/v0/inboxes?limit=2", { key });
    expect(list.body.count).toBe(2);
    const page2 = await h.call("GET", `/v0/inboxes?limit=3&page_token=${list.body.next_page_token}`, { key });
    expect(page2.body.count).toBe(3);
    expect(page2.body.next_page_token).toBeNull();
  });

  it("rejects taken addresses and isolates organizations", async () => {
    const one = await setup();
    const two = await h.newOrg("Other");
    const dup = await h.call("POST", "/v0/inboxes", { key: two.key, body: { username: "support" } });
    expect(dup.status).toBe(409);
    expect((await h.call("GET", `/v0/inboxes/${one.inboxId}`, { key: two.key })).status).toBe(404);
    const patched = await h.call("PATCH", `/v0/inboxes/${encodeURIComponent(one.inboxId)}`, { key: one.key, body: { display_name: "Helpdesk" } });
    expect(patched.body.display_name).toBe("Helpdesk");
  });

  it("shows last sent / received on the list and merges threads across several inboxes", async () => {
    const { key, inboxId: a } = await setup();
    const b = (await h.call("POST", "/v0/inboxes", { key, body: { username: "sales" } })).body.inbox_id as string;
    const c = (await h.call("POST", "/v0/inboxes", { key, body: { username: "quiet" } })).body.inbox_id as string;

    const idle = await h.call("GET", "/v0/inboxes", { key });
    expect(idle.body.inboxes[0]).toMatchObject({ last_sent_at: null, last_received_at: null, last_sent_to: [] });

    await h.call("POST", `/v0/inboxes/${a}/messages/send`, { key, body: { to: ["x@example.com"], subject: "from a", text: "1" } });
    h.advance(60_000);
    const sentB = await h.call("POST", `/v0/inboxes/${b}/messages/send`, { key, body: { to: ["y@example.com"], subject: "from b", text: "2" } });
    h.advance(60_000);
    await h.inbound(await h.composeInbound({ from: "z@example.com", to: [b], subject: "hello b", text: "3" }), [b]);

    const list = (await h.call("GET", "/v0/inboxes", { key })).body.inboxes as any[];
    const byAddr = Object.fromEntries(list.map((i) => [i.inbox_id, i]));
    expect(byAddr[a]).toMatchObject({ last_sent_subject: "from a", last_sent_to: ["x@example.com"], last_received_at: null });
    expect(byAddr[b]).toMatchObject({ last_sent_subject: "from b" });
    expect(byAddr[b].last_received_at).toBeTruthy();
    expect(byAddr[c].last_sent_at).toBeNull();

    // Two inboxes merged, newest activity first; the quiet inbox is excluded.
    const merged = await h.call("GET", `/v0/threads?inbox_ids=${encodeURIComponent(a)},${encodeURIComponent(b)}`, { key });
    expect(merged.body.threads.map((t: any) => t.subject)).toEqual(["hello b", "from b", "from a"]);
    expect(merged.body.threads.map((t: any) => t.last_direction)).toEqual(["inbound", "outbound", "outbound"]);
    const only = await h.call("GET", `/v0/threads?inbox_ids=${encodeURIComponent(c)}`, { key });
    expect(only.body.threads).toEqual([]);
    expect(sentB.status).toBe(202);

    // Addresses outside the caller's scope are rejected rather than silently ignored.
    const other = await h.newOrg("Other");
    expect((await h.call("GET", `/v0/threads?inbox_ids=${encodeURIComponent(a)}`, { key: other.key })).status).toBe(404);
  });
});

describe("the mail loop: send → SES → reply → thread", () => {
  it("sends through SES, receives a reply into the same thread, and replies back", async () => {
    const { key, inboxId } = await setup();
    const hook = await h.call("POST", "/v0/webhooks", {
      key,
      body: { url: "https://hooks.example.com/rm", event_types: ["message.sent", "message.received", "message.delivered"] },
    });
    expect(hook.status).toBe(201);

    // 1. Send
    const sent = await h.call("POST", `/v0/inboxes/${inboxId}/messages/send`, {
      key,
      body: { to: "Customer <customer@example.com>", subject: "Your order", text: "It shipped!", html: "<p>It shipped!</p>", labels: ["orders"] },
    });
    expect(sent.status).toBe(202);
    expect(h.mailer.sent).toHaveLength(1);
    const out = h.mailer.sent[0];
    expect(out.from).toBe(inboxId);
    expect(out.to).toEqual(["customer@example.com"]);
    expect(out.configurationSet).toBe("rm-default");
    expect(out.tags.rm_message).toBe(sent.body.message_id);
    const raw = out.raw.toString();
    expect(raw).toMatch(/From: "?Support Agent"? <support@/);
    // Queued, then sent by the queue: the Message-ID SES assigned is on the message.
    expect(sent.body.status).toBe("queued");
    expect(sent.body.rfc_message_id).toBeNull();
    const sentMsg = (await h.call("GET", `/v0/inboxes/${inboxId}/messages/${sent.body.message_id}`, { key })).body;
    expect(sentMsg.status).toBe("sent");
    expect(sentMsg.rfc_message_id).toBe(`<${out.sesMessageId}@ap-south-1.amazonses.com>`);

    // message.sent webhook, signed
    const sentHook = h.webhookCalls.find((c) => JSON.parse(c.body).event_type === "message.sent")!;
    expect(sentHook).toBeTruthy();
    expect(verifySignature(hook.body.secret, sentHook.headers, sentHook.body, 300, Math.floor(h.clock.t / 1000))).toBe(true);
    expect(sentHook.headers["svix-signature"]).toBe(sentHook.headers["webhook-signature"]);

    // 2. SES delivery event
    expect(await ses("Delivery", 0, { delivery: { timestamp: new Date().toISOString(), recipients: ["customer@example.com"] } })).toBe("delivered");
    const afterDelivery = await h.call("GET", `/v0/inboxes/${inboxId}/messages/${sent.body.message_id}`, { key });
    expect(afterDelivery.body).toMatchObject({ delivery_status: "delivered", status: "sent", text: "It shipped!", labels: ["orders", "sent"] });
    expect(h.webhookCalls.some((c) => JSON.parse(c.body).event_type === "message.delivered")).toBe(true);

    // 3. Customer replies, quoting us; In-Reply-To carries the SES-assigned Message-ID
    h.advance(60_000);
    const replyRaw = await h.composeInbound({
      from: "Customer <customer@example.com>",
      to: [inboxId],
      subject: "Re: Your order",
      text: "Great, thanks! When will it arrive?\n\nOn Fri, 20 Nov 2026, Support Agent wrote:\n> It shipped!",
      inReplyTo: sentMsg.rfc_message_id,
      references: [sentMsg.rfc_message_id],
      attachments: [{ filename: "invoice.pdf", content: Buffer.from("%PDF-1.4 fake") }],
    });
    const r = await h.inbound(replyRaw, [inboxId]);
    expect(r.stored).toBe(1);

    const thread = await h.call("GET", `/v0/threads/${sent.body.thread_id}`, { key });
    expect(thread.body.message_count).toBe(2);
    const received = thread.body.messages[1];
    expect(received).toMatchObject({
      direction: "inbound",
      from: "customer@example.com",
      extracted_text: "Great, thanks! When will it arrive?",
      labels: ["received", "unread"],
      authentication_results: { spf: "pass", dkim: "pass", dmarc: "pass" },
    });
    expect(received.attachments[0]).toMatchObject({ filename: "invoice.pdf", content_type: "application/pdf" });
    expect(thread.body.labels).toEqual(["orders", "received", "sent", "unread"]);

    const recvHook = JSON.parse(h.webhookCalls.find((c) => JSON.parse(c.body).event_type === "message.received")!.body);
    expect(recvHook.message.extracted_text).toBe("Great, thanks! When will it arrive?");
    expect(recvHook.thread.thread_id).toBe(sent.body.thread_id);

    // attachment download
    const att = await h.call("GET", `/v0/inboxes/${inboxId}/messages/${received.message_id}/attachments/${received.attachments[0].attachment_id}`, { key });
    expect(att.body.download_url).toContain("memory://inbound/att/");

    // 4. Reply back in-thread
    const back = await h.call("POST", `/v0/inboxes/${inboxId}/messages/${received.message_id}/reply`, { key, body: { text: "Tomorrow." } });
    expect(back.status).toBe(202);
    expect(back.body.thread_id).toBe(sent.body.thread_id);
    const backRaw = h.mailer.sent[1].raw.toString().replace(/\r\n[ \t]+/g, " ");
    expect(h.mailer.sent[1].to).toEqual(["customer@example.com"]);
    expect(backRaw).toContain("Subject: Re: Your order");
    expect(backRaw).toContain(`In-Reply-To: ${received.rfc_message_id}`);
    expect(backRaw).toContain(sentMsg.rfc_message_id);

    // 5. Label workflow
    const upd = await h.call("PATCH", `/v0/inboxes/${inboxId}/messages/${received.message_id}`, { key, body: { add_labels: ["replied"], remove_labels: ["unread"] } });
    expect(upd.body.labels).toEqual(["received", "replied"]);
    const unread = await h.call("GET", `/v0/inboxes/${inboxId}/threads?labels=unread`, { key });
    expect(unread.body.count).toBe(0);
    const search = await h.call("GET", `/v0/inboxes/${inboxId}/messages/search?q=arrive`, { key });
    expect(search.body.messages.map((m: any) => m.message_id)).toEqual([received.message_id]);
  });

  it("gives inline attachment links only for safe image types and PDF", async () => {
    const { key, inboxId } = await setup();
    const raw = await h.composeInbound({
      from: "customer@example.com",
      to: [inboxId],
      subject: "Files",
      text: "See attached",
      attachments: [
        { filename: "photo.png", content: Buffer.from("\x89PNG fake") },
        { filename: "invoice.pdf", content: Buffer.from("%PDF-1.4 fake") },
        { filename: "logo.svg", content: Buffer.from("<svg onload=alert(1)></svg>") },
        { filename: "page.html", content: Buffer.from("<script>alert(1)</script>") },
        { filename: "notes.txt", content: Buffer.from("hello") },
      ],
    });
    await h.inbound(raw, [inboxId]);
    const list = await h.call("GET", `/v0/inboxes/${inboxId}/messages`, { key });
    const msg = await h.call("GET", `/v0/inboxes/${inboxId}/messages/${list.body.messages[0].message_id}`, { key });
    const byName = Object.fromEntries(msg.body.attachments.map((a: any) => [a.filename, a]));
    const link = (name: string, q = "?disposition=inline") =>
      h.call("GET", `/v0/inboxes/${inboxId}/messages/${msg.body.message_id}/attachments/${byName[name].attachment_id}${q}`, { key });

    const png = await link("photo.png");
    expect(png.status).toBe(200);
    expect(png.body.disposition).toBe("inline");
    expect(png.body.download_url).toContain("disposition=inline");
    expect(png.body.download_url).toContain(`type=${encodeURIComponent("image/png")}`);
    const pdf = await link("invoice.pdf");
    expect(pdf.body).toMatchObject({ disposition: "inline", content_type: "application/pdf" });
    expect(pdf.body.download_url).toContain(`type=${encodeURIComponent("application/pdf")}`);

    // Script-capable and other types never come back inline, even when asked.
    for (const name of ["logo.svg", "page.html", "notes.txt"]) {
      const r = await link(name);
      expect(r.status).toBe(200);
      expect(r.body.disposition).toBe("attachment");
      expect(r.body.download_url).not.toContain("disposition=inline");
      expect(r.body.download_url).not.toContain("type=");
    }

    // Without the parameter everything stays a download, and the thread routes behave the same.
    const plain = await link("photo.png", "");
    expect(plain.body.disposition).toBe("attachment");
    expect(plain.body.download_url).not.toContain("disposition=inline");
    const viaThread = await h.call("GET", `/v0/threads/${msg.body.thread_id}/attachments/${byName["photo.png"].attachment_id}?disposition=inline`, { key });
    expect(viaThread.body.disposition).toBe("inline");
    const viaInboxThread = await h.call(
      "GET",
      `/v0/inboxes/${inboxId}/threads/${msg.body.thread_id}/attachments/${byName["logo.svg"].attachment_id}?disposition=inline`,
      { key },
    );
    expect(viaInboxThread.body.disposition).toBe("attachment");
  });

  it("threads replies that only reference our own Message-ID (if SES kept it)", async () => {
    const { key, inboxId } = await setup();
    const sent = await h.call("POST", `/v0/inboxes/${inboxId}/messages/send`, { key, body: { to: "a@example.com", subject: "Hi", text: "Hello" } });
    const ourId = h.mailer.sent[0].raw.toString().match(/Message-ID: (<[^>]+>)/)![1];
    const raw = await h.composeInbound({ from: "a@example.com", to: [inboxId], subject: "Re: Hi", text: "Yo", inReplyTo: ourId, references: [ourId] });
    await h.inbound(raw, [inboxId]);
    const t = await h.call("GET", `/v0/threads/${sent.body.thread_id}`, { key });
    expect(t.body.message_count).toBe(2);
  });

  it("supports reply-all, forward with attachments and plus-addressing", async () => {
    const { key, inboxId } = await setup();
    const [user, domain] = inboxId.split("@");
    const raw = await h.composeInbound({
      from: "boss@example.com",
      to: [`${user}+billing@${domain}`, "colleague@example.com"],
      subject: "Invoice",
      text: "See attached",
      attachments: [{ filename: "inv.txt", content: Buffer.from("total: 10") }],
    });
    await h.inbound(raw, [`${user}+billing@${domain}`]);
    const list = await h.call("GET", `/v0/inboxes/${inboxId}/messages`, { key });
    const msg = list.body.messages[0];
    await h.call("POST", `/v0/inboxes/${inboxId}/messages/${msg.message_id}/reply-all`, { key, body: { text: "On it" } });
    expect(h.mailer.sent[0].to).toEqual(["boss@example.com"]);
    expect(h.mailer.sent[0].cc).toEqual(["colleague@example.com"]);
    await h.call("POST", `/v0/inboxes/${inboxId}/messages/${msg.message_id}/forward`, { key, body: { to: "accounting@example.com", text: "FYI" } });
    const fwd = h.mailer.sent[1].raw.toString();
    expect(fwd).toContain("Subject: Fwd: Invoice");
    expect(fwd).toContain("inv.txt");
    expect(fwd).toContain("Forwarded message");
  });

  it("rejects bad sends with clear errors", async () => {
    const { key, inboxId } = await setup();
    const noTo = await h.call("POST", `/v0/inboxes/${inboxId}/messages/send`, { key, body: { subject: "x", text: "y" } });
    expect(noTo.status).toBe(400);
    const badAddr = await h.call("POST", `/v0/inboxes/${inboxId}/messages/send`, { key, body: { to: "nope", text: "y" } });
    expect(badAddr.status).toBe(400);
    h.mailer.failNextSend = Object.assign(new Error("Email address is not verified."), { name: "MessageRejected" });
    // SES refusing the message is final: no retries, the message is marked failed and dead-lettered.
    const rejected = await h.call("POST", `/v0/inboxes/${inboxId}/messages/send`, { key, body: { to: "a@example.com", text: "y" } });
    expect(rejected.status).toBe(202);
    const failed = await h.call("GET", `/v0/inboxes/${inboxId}/messages/${rejected.body.message_id}`, { key });
    expect(failed.body.status).toBe("failed");
    const dead = await h.call("GET", "/admin/send-dead-letters", { headers: { authorization: `Bearer ${ADMIN}` } });
    expect(dead.body.dead_letters).toEqual([expect.objectContaining({ message_id: rejected.body.message_id, error_code: "domain_not_verified", attempts: 1 })]);
    expect(await h.sendQueue()).toBe(0);
  });

  it("honors Idempotency-Key", async () => {
    const { key, inboxId } = await setup();
    const body = { to: "a@example.com", subject: "once", text: "only once" };
    const headers = { "idempotency-key": "send-123" };
    const a = await h.call("POST", `/v0/inboxes/${inboxId}/messages/send`, { key, body, headers });
    const b = await h.call("POST", `/v0/inboxes/${inboxId}/messages/send`, { key, body, headers });
    expect(b.body.message_id).toBe(a.body.message_id);
    expect(h.mailer.sent).toHaveLength(1);
    const c = await h.call("POST", `/v0/inboxes/${inboxId}/messages/send`, { key, body: { ...body, text: "different" }, headers });
    expect(c.status).toBe(422);
    expect(c.body.code).toBe("idempotency_key_reused");
  });

  it("uses the tracked config set for open tracking and records opens once", async () => {
    const { key, inboxId } = await setup();
    const noHtml = await h.call("POST", `/v0/inboxes/${inboxId}/messages/send`, { key, body: { to: "a@example.com", text: "x", track_opens: true } });
    expect(noHtml.status).toBe(422);
    const sent = await h.call("POST", `/v0/inboxes/${inboxId}/messages/send`, { key, body: { to: "a@example.com", html: "<p>x</p>", track_opens: true } });
    expect(h.mailer.sent[0].configurationSet).toBe("rm-tracked");
    expect(await ses("Open", 0, { open: { timestamp: new Date(h.clock.t).toISOString() } })).toBe("opened");
    expect(await ses("Open", 0, { open: { timestamp: new Date(h.clock.t).toISOString() } })).toBe("already_opened");
    const m = await h.call("GET", `/v0/inboxes/${inboxId}/messages/${sent.body.message_id}`, { key });
    expect(m.body.labels).toContain("opened");
    expect(m.body.opened_at).toBeTruthy();
  });
});

describe("inbound filtering", () => {
  it("drops viruses and DMARC-enforced failures, hides spam, labels unauthenticated mail", async () => {
    const { key, inboxId } = await setup();
    const mk = (subject: string) => h.composeInbound({ from: "x@sender.com", to: [inboxId], subject, text: subject });

    expect((await h.inbound(await mk("virus"), [inboxId], { virus: "FAIL" })).reason).toBe("virus");
    const dm = await h.inbound(await mk("spoof"), [inboxId], { dmarc: "FAIL", dmarcPolicy: "reject" });
    expect(dm.results[0].status).toBe("blocked_dmarc");
    await h.inbound(await mk("spammy"), [inboxId], { spam: "FAIL" });
    await h.inbound(await mk("unauth"), [inboxId], { spf: "FAIL", dkim: "GRAY", dmarc: "GRAY" });
    expect((await h.inbound(await mk("nobody"), ["ghost@" + SHARED])).reason).toBe("unknown_recipient");

    const visible = await h.call("GET", `/v0/inboxes/${inboxId}/messages`, { key });
    expect(visible.body.messages.map((m: any) => m.subject)).toEqual(["unauth"]);
    expect(visible.body.messages[0].labels).toContain("unauthenticated");
    const all = await h.call("GET", `/v0/inboxes/${inboxId}/messages?include_spam=true`, { key });
    expect(all.body.count).toBe(2);

    const ev = await h.call("GET", `/v0/metrics/events?event_types=message.received,message.received.spam,message.received.blocked,message.received.unauthenticated`, { key });
    const total = (t: string) => ev.body[t].reduce((n: number, x: any) => n + x.count, 0);
    expect([total("message.received"), total("message.received.spam"), total("message.received.blocked"), total("message.received.unauthenticated")]).toEqual([1, 1, 1, 1]);
  });

  it("deduplicates the same email delivered twice", async () => {
    const { key, inboxId } = await setup();
    const raw = await h.composeInbound({ from: "x@sender.com", to: [inboxId], subject: "dup", text: "dup" });
    await h.inbound(raw, [inboxId]);
    await h.inbound(raw, [inboxId]);
    expect((await h.call("GET", `/v0/inboxes/${inboxId}/messages`, { key })).body.count).toBe(1);
  });

  it("applies receive block lists", async () => {
    const { key, inboxId } = await setup();
    await h.call("POST", "/v0/lists", { key, body: { direction: "receive", type: "block", entry: "spammer.com" } });
    const r = await h.inbound(await h.composeInbound({ from: "a@spammer.com", to: [inboxId], subject: "buy", text: "now" }), [inboxId]);
    expect(r.results[0].status).toBe("blocked_list");
  });
});

describe("bounces, complaints, suppression and reputation", () => {
  it("suppresses hard bounces and complaints and blocks later sends to them", async () => {
    const { key, inboxId } = await setup();
    await h.call("POST", `/v0/inboxes/${inboxId}/messages/send`, { key, body: { to: ["gone@example.com", "ok@example.com"], text: "hi" } });
    await ses("Bounce", 0, {
      bounce: { bounceType: "Permanent", bounceSubType: "General", timestamp: new Date().toISOString(), bouncedRecipients: [{ emailAddress: "gone@example.com", status: "5.1.1", diagnosticCode: "smtp; 550 no such user" }] },
    });
    // duplicate SQS delivery of the same SES event is ignored
    await ses("Bounce", 0, {
      bounce: { bounceType: "Permanent", bounceSubType: "General", timestamp: new Date().toISOString(), bouncedRecipients: [{ emailAddress: "gone@example.com", status: "5.1.1" }] },
    });
    const sup = await h.call("GET", "/v0/suppressions", { key });
    expect(sup.body.suppressions).toEqual([expect.objectContaining({ address: "gone@example.com", reason: "bounce" })]);
    const blocked = await h.call("POST", `/v0/inboxes/${inboxId}/messages/send`, { key, body: { to: "gone@example.com", text: "again" } });
    expect(blocked.status).toBe(403);
    expect(blocked.body.code).toBe("recipient_suppressed");
    const ev = await h.call("GET", "/v0/metrics/events?event_types=message.bounced", { key });
    expect(ev.body["message.bounced"]).toHaveLength(1);

    await h.call("DELETE", `/v0/suppressions/${encodeURIComponent("gone@example.com")}`, { key });
    expect((await h.call("POST", `/v0/inboxes/${inboxId}/messages/send`, { key, body: { to: "gone@example.com", text: "again" } })).status).toBe(202);
  });

  it("suspends sending when the bounce rate crosses the threshold, but keeps receiving", async () => {
    const { key, inboxId, orgId } = await setup();
    for (let i = 0; i < 10; i++) {
      await h.call("POST", `/v0/inboxes/${inboxId}/messages/send`, { key, body: { to: `user${i}@example.com`, text: "hi" } });
    }
    for (let i = 0; i < 3; i++) {
      await ses("Bounce", i, {
        bounce: { bounceType: "Permanent", bounceSubType: "General", timestamp: new Date().toISOString(), bouncedRecipients: [{ emailAddress: `user${i}@example.com` }] },
      });
    }
    const rates = await h.call("GET", "/v0/metrics/rates?rate_types=bounce&period=3600&window=86400", { key });
    expect(rates.body.bounce.at(-1)).toMatchObject({ sent: 10, rate: 0.3 });
    const org = await h.call("GET", "/v0/organizations", { key });
    expect(org.body.suspended_reason).toBe("message.bounced");
    const send = await h.call("POST", `/v0/inboxes/${inboxId}/messages/send`, { key, body: { to: "new@example.com", text: "hi" } });
    expect(send.status).toBe(403);
    expect(send.body.code).toBe("account_suspended");
    const r = await h.inbound(await h.composeInbound({ from: "x@y.com", to: [inboxId], subject: "still here", text: "hi" }), [inboxId]);
    expect(r.stored).toBe(1);
    await h.call("POST", `/admin/organizations/${orgId}/unsuspend`, { headers: admin });
    expect((await h.call("POST", `/v0/inboxes/${inboxId}/messages/send`, { key, body: { to: "new@example.com", text: "hi" } })).status).toBe(202);
  });

  it("enforces daily plan send limits", async () => {
    const { key } = await h.newOrg("Free", "free"); // 100/day
    const inbox = (await h.call("POST", "/v0/inboxes", { key, body: {} })).body.inbox_id;
    const many = Array.from({ length: 50 }, (_, i) => `r${i}@example.com`);
    expect((await h.call("POST", `/v0/inboxes/${inbox}/messages/send`, { key, body: { to: many, text: "a" } })).status).toBe(202);
    expect((await h.call("POST", `/v0/inboxes/${inbox}/messages/send`, { key, body: { bcc: many, to: "x@example.com", text: "b" } })).status).toBe(400);
    expect((await h.call("POST", `/v0/inboxes/${inbox}/messages/send`, { key, body: { to: many, text: "b" } })).status).toBe(202);
    const over = await h.call("POST", `/v0/inboxes/${inbox}/messages/send`, { key, body: { to: "one@example.com", text: "c" } });
    expect(over.status).toBe(403);
    expect(over.body.code).toBe("send_limit_exceeded");
    h.advance(25 * 3600_000);
    expect((await h.call("POST", `/v0/inboxes/${inbox}/messages/send`, { key, body: { to: "one@example.com", text: "c" } })).status).toBe(202);
  });

  it("applies send block and allow lists", async () => {
    const { key, inboxId } = await setup();
    await h.call("POST", "/v0/lists", { key, body: { direction: "send", type: "block", entry: "competitor.com" } });
    const r = await h.call("POST", `/v0/inboxes/${inboxId}/messages/send`, { key, body: { to: "ceo@competitor.com", text: "hi" } });
    expect(r.body.code).toBe("recipient_blocked");
    const lists = await h.call("GET", "/v0/lists?direction=send", { key });
    expect(lists.body.entries).toHaveLength(1);
    await h.call("DELETE", `/v0/lists/${lists.body.entries[0].entry_id}`, { key });
    expect((await h.call("POST", `/v0/inboxes/${inboxId}/messages/send`, { key, body: { to: "ceo@competitor.com", text: "hi" } })).status).toBe(202);
  });
});

describe("custom domains", () => {
  it("provisions BYODKIM + MAIL FROM, returns DNS records, verifies and emits domain.verified", async () => {
    const { key } = await h.newOrg();
    await h.call("POST", "/v0/webhooks", { key, body: { url: "https://h.example.com", event_types: ["domain.verified"] } });
    const d = await h.call("POST", "/v0/domains", { key, body: { domain: "Acme.io" } });
    expect(d.status).toBe(201);
    expect(d.body.status).toBe("pending");
    expect(d.body.inboxes).toHaveLength(5);
    expect(d.body.inboxes.every((i: any) => i.email.endsWith("@acme.io"))).toBe(true);
    const recs = Object.fromEntries(d.body.records.map((r: any) => [r.purpose, r]));
    expect(recs.receiving).toMatchObject({ type: "MX", name: "acme.io", value: "inbound-smtp.ap-south-1.amazonaws.com", priority: 10 });
    expect(recs.mail_from).toMatchObject({ type: "MX", name: "mail.acme.io", value: "feedback-smtp.ap-south-1.amazonses.com" });
    expect(recs.spf.value).toBe("v=spf1 include:amazonses.com -all");
    expect(recs.dkim.name).toBe("rm1._domainkey.acme.io");
    expect(recs.dkim.value.length).toBeLessThan(255); // 1024-bit key fits one TXT string
    expect(h.mailer.identities.get("acme.io")).toMatchObject({ selector: "rm1", mailFrom: "mail.acme.io" });

    const zone = await h.call("GET", `/v0/domains/${d.body.domain_id}/zone-file`, { key });
    expect(zone.body).toContain("@\t3600\tIN\tMX\t10 inbound-smtp.ap-south-1.amazonaws.com.");

    // Inboxes can't use it until verified
    expect((await h.call("POST", "/v0/inboxes", { key, body: { username: "sales", domain: "acme.io" } })).body.code).toBe("domain_not_verified");

    h.mailer.verify("acme.io");
    h.dns.mx.set("acme.io", [{ exchange: "inbound-smtp.ap-south-1.amazonaws.com", priority: 10 }]);
    expect(await checkPendingDomains(h.s)).toBeGreaterThanOrEqual(1);
    const v = await h.call("GET", `/v0/domains/${d.body.domain_id}`, { key });
    expect(v.body.status).toBe("verified");
    expect(h.webhookCalls.some((c) => JSON.parse(c.body).event_type === "domain.verified")).toBe(true);
    // A domain holds at most 5 inboxes, and it already has 5.
    const sixth = await h.call("POST", "/v0/inboxes", { key, body: { username: "sales", domain: "acme.io" } });
    expect(sixth.status).toBe(403);
    expect(sixth.body.code).toBe("limit_exceeded");
    // Free a slot, then a named inbox fits.
    await h.call("DELETE", `/v0/inboxes/${d.body.inboxes[0].inbox_id}`, { key });
    const inbox = await h.call("POST", "/v0/inboxes", { key, body: { username: "sales", domain: "acme.io" } });
    expect(inbox.body.inbox_id).toBe("sales@acme.io");

    expect((await h.call("DELETE", `/v0/domains/${d.body.domain_id}`, { key })).body.code).toBe("domain_in_use");
    const onDomain = await h.call("GET", "/v0/inboxes?domain=acme.io&limit=100", { key });
    expect(onDomain.body.count).toBe(5);
    for (const i of onDomain.body.inboxes) await h.call("DELETE", `/v0/inboxes/${i.inbox_id}`, { key });
    expect((await h.call("DELETE", `/v0/domains/${d.body.domain_id}`, { key })).status).toBe(204);
    expect(h.mailer.identities.has("acme.io")).toBe(false);
  });

  it("never takes over an SES identity that belongs to someone else in the account", async () => {
    const { key } = await h.newOrg();
    h.mailer.foreign.add("spotme.pics");
    const r = await h.call("POST", "/v0/domains", { key, body: { domain: "spotme.pics" } });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe("domain_taken");
    const dup = await h.call("POST", "/v0/domains", { key, body: { domain: SHARED } });
    expect(dup.status).toBe(409);
  });
});

describe("pods and scoped API keys", () => {
  it("isolates pods and restricts pod- and inbox-scoped keys", async () => {
    const { key } = await h.newOrg();
    const podA = (await h.call("POST", "/v0/pods", { key, body: { name: "tenant-a", client_id: "a" } })).body;
    const podB = (await h.call("POST", "/v0/pods", { key, body: { name: "tenant-b" } })).body;
    expect((await h.call("POST", "/v0/pods", { key, body: { client_id: "a" } })).body.pod_id).toBe(podA.pod_id);
    const ia = (await h.call("POST", `/v0/pods/${podA.pod_id}/inboxes`, { key, body: { username: "a1" } })).body;
    const ib = (await h.call("POST", `/v0/pods/${podB.pod_id}/inboxes`, { key, body: { username: "b1" } })).body;

    const podKey = (await h.call("POST", "/v0/api-keys", { key, body: { name: "tenant a", pod_id: podA.pod_id } })).body.api_key;
    const seen = await h.call("GET", "/v0/inboxes", { key: podKey });
    expect(seen.body.inboxes.map((i: any) => i.inbox_id)).toEqual([ia.inbox_id]);
    expect((await h.call("GET", `/v0/inboxes/${ib.inbox_id}`, { key: podKey })).status).toBe(404);
    expect((await h.call("POST", "/v0/pods", { key: podKey, body: {} })).status).toBe(403);
    const created = await h.call("POST", "/v0/inboxes", { key: podKey, body: { username: "a2" } });
    expect(created.body.pod_id).toBe(podA.pod_id);

    const inboxKey = (await h.call("POST", "/v0/api-keys", { key, body: { name: "one inbox", inbox_id: ia.inbox_id } })).body.api_key;
    expect((await h.call("GET", "/v0/inboxes", { key: inboxKey })).body.count).toBe(1);
    expect((await h.call("POST", "/v0/inboxes", { key: inboxKey, body: {} })).status).toBe(403);
    expect((await h.call("POST", `/v0/inboxes/${ia.inbox_id}/messages/send`, { key: inboxKey, body: { to: "x@example.com", text: "hi" } })).status).toBe(202);
    expect((await h.call("POST", `/v0/inboxes/${ib.inbox_id}/messages/send`, { key: inboxKey, body: { to: "x@example.com", text: "hi" } })).status).toBe(404);

    // pod-scoped metrics only count that pod
    await h.call("POST", `/v0/inboxes/${ib.inbox_id}/messages/send`, { key, body: { to: "y@example.com", text: "hi" } });
    const podEvents = await h.call("GET", `/v0/pods/${podA.pod_id}/metrics/events?event_types=message.sent`, { key });
    expect(podEvents.body["message.sent"]).toHaveLength(1);
    const orgEvents = await h.call("GET", `/v0/metrics/events?event_types=message.sent`, { key });
    expect(orgEvents.body["message.sent"]).toHaveLength(2);

    await h.call("DELETE", `/v0/pods/${podB.pod_id}`, { key });
    expect((await h.call("GET", `/v0/inboxes/${ib.inbox_id}`, { key })).status).toBe(404);
  });
});

describe("drafts", () => {
  it("creates, edits, schedules and sends drafts exactly once", async () => {
    const { key, inboxId } = await setup();
    const d = await h.call("POST", `/v0/inboxes/${inboxId}/drafts`, { key, body: { to: "client@example.com", subject: "Proposal", text: "v1", client_id: "p1" } });
    expect(d.status).toBe(201);
    expect((await h.call("POST", `/v0/inboxes/${inboxId}/drafts`, { key, body: { client_id: "p1" } })).body.draft_id).toBe(d.body.draft_id);
    await h.call("PATCH", `/v0/inboxes/${inboxId}/drafts/${d.body.draft_id}`, { key, body: { text: "v2 reviewed" } });
    const sent = await h.call("POST", `/v0/inboxes/${inboxId}/drafts/${d.body.draft_id}/send`, { key, body: { add_labels: ["approved"] } });
    expect(sent.status).toBe(202);
    expect(h.mailer.sent[0].raw.toString()).toContain("v2 reviewed");
    expect((await h.call("GET", `/v0/inboxes/${inboxId}/drafts/${d.body.draft_id}`, { key })).status).toBe(404);
    expect((await h.call("POST", `/v0/inboxes/${inboxId}/drafts/${d.body.draft_id}/send`, { key, body: {} })).status).toBe(404);
    const m = await h.call("GET", `/v0/inboxes/${inboxId}/messages/${sent.body.message_id}`, { key });
    expect(m.body.labels).toContain("approved");

    const at = new Date(h.clock.t + 3600_000).toISOString();
    const sched = await h.call("POST", `/v0/inboxes/${inboxId}/drafts`, { key, body: { to: "later@example.com", text: "later", send_at: at } });
    expect(sched.body.send_status).toBe("scheduled");
    expect(await sendDueDrafts(h.s)).toBe(0);
    h.advance(3601_000);
    expect(await sendDueDrafts(h.s)).toBe(1);
    await h.sendQueue();
    expect(h.mailer.sent.at(-1)!.to).toEqual(["later@example.com"]);
  });
});

describe("webhooks", () => {
  it("retries failed deliveries on schedule and filters by inbox", async () => {
    const { key, inboxId } = await setup();
    const other = (await h.call("POST", "/v0/inboxes", { key, body: { username: "other" } })).body.inbox_id;
    const hook = await h.call("POST", "/v0/webhooks", { key, body: { url: "https://h.example.com", event_types: ["message.sent"], inbox_ids: [inboxId] } });
    expect(hook.body.inbox_ids).toEqual([inboxId]);

    h.webhookStatus.code = 500;
    await h.call("POST", `/v0/inboxes/${inboxId}/messages/send`, { key, body: { to: "a@example.com", text: "x" } });
    await h.call("POST", `/v0/inboxes/${other}/messages/send`, { key, body: { to: "a@example.com", text: "x" } });
    expect(h.webhookCalls).toHaveLength(1); // other inbox filtered out
    expect((await processDueDeliveries(h.s)).due).toBe(0); // 5s not elapsed
    h.advance(6000);
    h.webhookStatus.code = 200;
    expect(await processDueDeliveries(h.s)).toEqual({ due: 1, succeeded: 1 });
    expect(h.webhookCalls).toHaveLength(2);
    expect(h.webhookCalls[0].headers["webhook-id"]).toBe(h.webhookCalls[1].headers["webhook-id"]);

    const upd = await h.call("PATCH", `/v0/webhooks/${hook.body.webhook_id}`, { key, body: { add_inbox_ids: [other], event_types: ["message.sent", "message.received"] } });
    expect(upd.body.inbox_ids.sort()).toEqual([inboxId, other].sort());
    expect((await h.call("POST", "/v0/webhooks", { key, body: { url: "https://h.example.com", event_types: ["nope"] } })).status).toBe(400);
  });
});

describe("websockets", () => {
  it("authenticates, subscribes and pushes matching events", async () => {
    const { key, inboxId } = await setup();
    expect((await wsConnect(h.s, "c1", "rm_bad_key")).statusCode).toBe(401);
    expect((await wsConnect(h.s, "c1", key)).statusCode).toBe(200);
    await wsMessage(h.s, "c1", JSON.stringify({ type: "subscribe", inbox_ids: [inboxId], event_types: ["message.received"] }));
    expect(h.ws.posted.at(-1)!.data).toMatchObject({ type: "subscribed", inbox_ids: [inboxId] });
    await h.call("POST", `/v0/inboxes/${inboxId}/messages/send`, { key, body: { to: "a@example.com", text: "x" } });
    await h.inbound(await h.composeInbound({ from: "a@example.com", to: [inboxId], subject: "ping", text: "hello" }), [inboxId]);
    const events = h.ws.posted.filter((p) => p.data.type === "event");
    expect(events.map((e) => e.data.event_type)).toEqual(["message.received"]);
    expect(events[0].data.message.subject).toBe("ping");
  });
});

describe("metrics", () => {
  it("buckets events, computes rolling rates and reports usage", async () => {
    const { key, inboxId } = await setup();
    const start = new Date(h.clock.t).toISOString();
    for (let i = 0; i < 4; i++) {
      await h.call("POST", `/v0/inboxes/${inboxId}/messages/send`, { key, body: { to: `u${i}@example.com`, text: "x" } });
      h.advance(30 * 60_000);
    }
    const end = new Date(h.clock.t).toISOString();
    await ses("Complaint", 0, { complaint: { timestamp: new Date().toISOString(), complainedRecipients: [{ emailAddress: "u0@example.com" }] } });
    h.advance(60_000);

    const ev = await h.call("GET", `/v0/metrics/events?event_types=message.sent&period=3600&start=${start}&end=${end}`, { key });
    expect(ev.body["message.sent"].map((b: any) => b.count)).toEqual([2, 2]);
    const raw = await h.call("GET", `/v0/inboxes/${inboxId}/metrics/events?event_types=message.sent`, { key });
    expect(raw.body["message.sent"]).toHaveLength(4);

    // Windows are (t - window, t]; place the last grid point just after the complaint.
    const rStart = new Date(Date.parse(start) + 59_000).toISOString();
    const rEnd = new Date(h.clock.t).toISOString();
    const rates = await h.call("GET", `/v0/metrics/rates?period=3600&window=10800&start=${rStart}&end=${rEnd}`, { key });
    expect(rates.body.complaint).toHaveLength(2);
    expect(rates.body.complaint.at(-1)).toMatchObject({ sent: 4, rate: 0.25 });
    expect(rates.body.bounce.at(-1).rate).toBe(0);
    expect((await h.call("GET", `/v0/metrics/rates?period=3600&window=5000`, { key })).status).toBe(400);

    await snapshotUsage(h.s);
    const usage = await h.call("GET", "/v0/metrics/usage?usage_types=message_count,inbox_count", { key });
    expect(usage.body.message_count.at(-1).value).toBe(4);
    expect(usage.body.inbox_count.at(-1).value).toBe(1);
    expect((await h.call("GET", `/v0/inboxes/${inboxId}/metrics/usage?usage_types=pod_count`, { key })).status).toBe(400);
    expect((await h.call("GET", `/v0/metrics/events?start=2020-01-01T00:00:00Z`, { key })).status).toBe(400);
  });

  it("totals any date range for the console's date filter", async () => {
    const { key, orgId } = await setup();
    const inboxId = (await h.call("GET", "/v0/inboxes", { key })).body.inboxes[0].inbox_id;
    const day1 = new Date(h.clock.t).toISOString();
    for (let i = 0; i < 3; i++) await h.call("POST", `/v0/inboxes/${inboxId}/messages/send`, { key, body: { to: `a${i}@example.com`, text: "x" } });
    h.advance(2 * 86400_000);
    const day3 = new Date(h.clock.t).toISOString();
    for (let i = 0; i < 4; i++) await h.call("POST", `/v0/inboxes/${inboxId}/messages/send`, { key, body: { to: `b${i}@example.com`, text: "x" } });
    const ts = new Date(h.clock.t).toISOString();
    await ses("Bounce", 3, { bounce: { bounceType: "Permanent", bounceSubType: "General", timestamp: ts, bouncedRecipients: [{ emailAddress: "b0@example.com" }] } });
    await ses("Bounce", 4, { bounce: { bounceType: "Transient", bounceSubType: "MailboxFull", timestamp: ts, bouncedRecipients: [{ emailAddress: "b1@example.com" }] } });
    await ses("Complaint", 5, { complaint: { timestamp: ts, complainedRecipients: [{ emailAddress: "b2@example.com" }] } });
    h.advance(60_000);

    // Default window: the last 24 hours. Only hard bounces count toward the bounce rate.
    const now = await h.call("GET", "/v0/metrics/summary", { key });
    expect(now.status).toBe(200);
    expect(now.body.counts).toMatchObject({ "message.sent": 4, "message.bounced": 2, "message.complained": 1 });
    expect(now.body).toMatchObject({ hard_bounces: 1, bounce_rate: 0.25, complaint_rate: 0.25 });

    const first = await h.call("GET", `/v0/inboxes/${inboxId}/metrics/summary?start=${day1}&end=${day3}`, { key });
    expect(first.body).toMatchObject({ start: day1, end: day3, hard_bounces: 0, bounce_rate: 0, complaint_rate: 0 });
    expect(first.body.counts["message.sent"]).toBe(3);
    const empty = await h.call("GET", `/v0/metrics/summary?start=${new Date(Date.parse(day1) + 86400_000).toISOString()}&end=${day3}`, { key });
    expect(empty.body).toMatchObject({ bounce_rate: null, complaint_rate: null });
    expect((await h.call("GET", `/v0/metrics/summary?start=${day3}&end=${day1}`, { key })).status).toBe(400);
    expect((await h.call("GET", "/v0/metrics/summary?start=2020-01-01T00:00:00Z", { key })).status).toBe(400);

    // Per-inbox totals for the console's tables, and the weekday × hour grid.
    const breakdown = await h.call("GET", `/v0/metrics/breakdown?start=${day1}`, { key });
    expect(breakdown.status).toBe(200);
    expect(breakdown.body.inboxes).toHaveLength(1);
    expect(breakdown.body.inboxes[0]).toMatchObject({ inbox_id: inboxId, hard_bounces: 1, bounce_rate: 1 / 7 });
    expect(breakdown.body.inboxes[0].counts).toMatchObject({ "message.sent": 7, "message.bounced": 2, "message.complained": 1 });
    expect((await h.call("GET", `/v0/metrics/breakdown?start=${new Date(Date.parse(ts) - 40 * 86400_000).toISOString()}`, { key })).status).toBe(400);
    const heat = await h.call("GET", "/v0/metrics/heatmap?tz=UTC&days=7", { key });
    expect(heat.status).toBe(200);
    expect(heat.body.days).toHaveLength(7);
    expect(heat.body.days.flat().reduce((a: number, b: number) => a + b, 0)).toBe(7);
    expect((await h.call("GET", "/v0/metrics/heatmap?tz=Mars/Base", { key })).status).toBe(400);

    // The events list takes the same range (default: the last 7 days).
    const listed = await h.call("GET", `/v0/events?limit=200&event_type=message.sent&start=${day1}&end=${day3}`, { key });
    expect(listed.body.count).toBe(3);
    expect((await h.call("GET", "/v0/events?limit=200&event_type=message.sent", { key })).body.count).toBe(7);
    expect((await h.call("GET", `/v0/events?start=${day3}&end=${day1}`, { key })).status).toBe(400);

    // The admin organization list counts sent and received messages in the range.
    const admin = { authorization: `Bearer ${ADMIN}` };
    const orgs = await h.call("GET", `/admin/organizations?start=${day1}&end=${day3}`, { headers: admin });
    const mine = orgs.body.organizations.find((o: any) => o.organization_id === orgId);
    expect(mine).toMatchObject({ sent: 3, received: 0 });
    expect(mine).not.toHaveProperty("sent_24h");
    expect((await h.call("GET", `/admin/organizations?start=${day3}&end=${day1}`, { headers: admin })).status).toBe(400);
  });
});

describe("operator activity", () => {
  it("lists recent events and webhook delivery attempts", async () => {
    const { key, inboxId } = await setup();
    const sent = await h.call("POST", `/v0/inboxes/${encodeURIComponent(inboxId)}/messages/send`, {
      key,
      body: { to: "lead@example.com", subject: "Hello there", text: "hi" },
    });
    expect(sent.status).toBe(202);

    const events = await h.call("GET", "/v0/events?limit=20", { key });
    expect(events.status).toBe(200);
    const sentEvent = events.body.events.find((e: { event_type: string }) => e.event_type === "message.sent");
    expect(sentEvent.summary).toContain("Hello there");
    expect(sentEvent).not.toHaveProperty("payload");
    expect((await h.call("GET", "/v0/events?event_type=nope", { key })).status).toBe(400);

    const deliveries = await h.call("GET", "/v0/webhook-deliveries?status=failed", { key });
    expect(deliveries.status).toBe(200);
    expect(deliveries.body.deliveries).toEqual([]);
    expect((await h.call("GET", "/v0/webhook-deliveries?status=nope", { key })).status).toBe(400);
  });
});
