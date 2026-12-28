import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ADMIN, SHARED, harness, type Harness } from "./helpers";
import { runImports } from "../src/domain/imports";
import { estimate } from "../src/domain/imports/index";

let h: Harness;
beforeEach(async () => {
  h = await harness();
});
afterEach(async () => {
  await h.close();
});

const KEY = "am_test_key_123456";
const BASE = "https://api.agentmail.to/v0";
const CDN = "https://cdn.agentmail.test";

function eml(o: { id: string; date: string; from: string; to: string; subject: string; text: string; inReplyTo?: string }) {
  return Buffer.from(
    [
      `Message-ID: <${o.id}>`,
      `Date: ${o.date}`,
      `From: ${o.from}`,
      `To: ${o.to}`,
      `Subject: ${o.subject}`,
      ...(o.inReplyTo ? [`In-Reply-To: <${o.inReplyTo}>`, `References: <${o.inReplyTo}>`] : []),
      "MIME-Version: 1.0",
      "Content-Type: text/plain; charset=utf-8",
      "",
      o.text,
      "",
    ].join("\r\n"),
  );
}

/** A tiny AgentMail: two inboxes, threads, a reply whose raw source is missing (JSON fallback), spam, a bounce, a draft. */
function fakeAgentMail() {
  const messages: Record<string, any[]> = {
    "support@acme.example": [
      {
        message_id: "am-m1", thread_id: "am-t1", labels: ["sent", "delivered"], timestamp: "2025-03-01T10:00:00Z",
        from: "Support <support@acme.example>", to: ["lead@client.test"], subject: "Your order",
        raw: eml({ id: "m1@acme.example", date: "Sat, 01 Mar 2025 10:00:00 +0000", from: "Support <support@acme.example>", to: "lead@client.test", subject: "Your order", text: "It shipped." }),
      },
      {
        message_id: "am-m2", thread_id: "am-t1", labels: ["received", "unread"], timestamp: "2025-03-02T09:00:00Z",
        from: "Lee <lead@client.test>", to: ["support@acme.example"], subject: "Re: Your order",
        // No raw source: imported from the message JSON plus the attachment endpoint.
        full: {
          text: "Thanks! Invoice attached.", html: "<p>Thanks! Invoice attached.</p>", in_reply_to: "m1@acme.example", references: ["m1@acme.example"],
          headers: { "Message-ID": "<m2@client.test>" }, attachments: [{ attachment_id: "a1", filename: "invoice.pdf", content_type: "application/pdf", size: 5 }],
        },
      },
      {
        message_id: "am-m3", thread_id: "am-t2", labels: ["sent", "bounced"], timestamp: "2025-03-03T08:00:00Z",
        from: "support@acme.example", to: ["gone@nowhere.test"], subject: "Hello",
        raw: eml({ id: "m3@acme.example", date: "Mon, 03 Mar 2025 08:00:00 +0000", from: "support@acme.example", to: "gone@nowhere.test", subject: "Hello", text: "Hi" }),
      },
    ],
    "bot@agentmail.to": [
      {
        message_id: "am-m4", thread_id: "am-t3", labels: ["received", "spam"], timestamp: "2025-03-04T08:00:00Z",
        from: "spammer@spam.test", to: ["bot@agentmail.to"], subject: "WIN",
        raw: eml({ id: "m4@spam.test", date: "Tue, 04 Mar 2025 08:00:00 +0000", from: "spammer@spam.test", to: "bot@agentmail.to", subject: "WIN", text: "prize" }),
      },
    ],
  };
  const calls: string[] = [];
  const extraInboxes: any[] = [];
  const limits = { throttle: 0 };
  const fetch = (async (url: string, init: any) => {
    const u = new URL(String(url));
    calls.push(`${u.pathname}${u.search}`);
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
    if (limits.throttle > 0 && u.origin !== CDN) {
      limits.throttle--;
      return new Response(JSON.stringify({ message: "slow down" }), { status: 429, headers: { "retry-after": "1" } });
    }
    if (u.origin === CDN) {
      if (init?.headers?.authorization) return new Response("auth leaked to CDN", { status: 400 });
      const [, kind, a, b] = u.pathname.split("/");
      if (kind === "raw") return new Response(Object.values(messages).flat().find((m) => m.message_id === a).raw);
      if (kind === "att") return new Response(Buffer.from(`${a}:${b}`));
      return new Response("", { status: 404 });
    }
    if (init?.headers?.authorization !== `Bearer ${KEY}`) return json({ message: "Unauthorized" }, 401);
    const p = u.pathname.replace("/v0", "").split("/").map(decodeURIComponent);
    const pageOf = (key: string, all: any[], size = 100) => {
      const start = Number(u.searchParams.get("page_token") ?? 0);
      const items = all.slice(start, start + size);
      return json({ count: items.length, [key]: items, next_page_token: start + size < all.length ? String(start + size) : undefined });
    };
    const strip = (m: any) => {
      const { raw: _r, full: _f, ...rest } = m;
      return { inbox_id: "x", ...rest };
    };
    if (p[1] === "pods") return pageOf("pods", [{ pod_id: "am-p1", name: "Acme", client_id: "acme" }]);
    if (p[1] === "domains") return pageOf("domains", [{ domain_id: "am-d1", domain: "acme.example", pod_id: "am-p1", feedback_enabled: true }]);
    if (p[1] === "api-keys") return pageOf("api_keys", [{ name: "production", prefix: "am_live" }]);
    if (p[1] === "webhooks") {
      return pageOf("webhooks", [
        { webhook_id: "am-w1", url: "https://hooks.client.test/am", enabled: true, event_types: ["message.received", "calendar.event.created"], inbox_ids: ["support@acme.example"] },
      ]);
    }
    if (p[1] === "lists") {
      if (p[2] === "receive" && p[3] === "block") return pageOf("entries", [{ entry: "spam.test", direction: "receive", list_type: "block", reason: "spam" }]);
      if (p[2] === "reply" && p[3] === "allow") return pageOf("entries", [{ entry: "vip.test", direction: "reply", list_type: "allow" }]);
      return pageOf("entries", []);
    }
    if (p[1] === "inboxes" && p.length === 2) {
      return pageOf("inboxes", [
        { inbox_id: "support@acme.example", email: "support@acme.example", pod_id: "am-p1", display_name: "Acme Support <support@acme.example>", metadata: { team: "cx" } },
        { inbox_id: "bot@agentmail.to", email: "bot@agentmail.to", pod_id: "am-p1" },
        ...extraInboxes,
      ]);
    }
    if (p[1] === "inboxes") {
      const list = messages[p[2]] ?? [];
      if (p[3] === "messages" && p.length === 4) {
        const after = u.searchParams.get("after");
        expect(u.searchParams.get("include_spam")).toBe("true");
        expect(u.searchParams.get("include_trash")).toBe("true");
        return pageOf("messages", list.filter((m) => !after || m.timestamp > after).map(strip), 2);
      }
      const m = list.find((x) => x.message_id === p[4]);
      if (p[3] === "messages" && p[5] === "raw") return m?.raw ? json({ message_id: m.message_id, size: m.raw.length, download_url: `${CDN}/raw/${m.message_id}` }) : json({ message: "Not found" }, 404);
      if (p[3] === "messages" && p[5] === "attachments") return json({ download_url: `${CDN}/att/${p[4]}/${p[6]}` });
      if (p[3] === "messages" && p.length === 5) return m ? json({ ...strip(m), ...(m.full ?? {}) }) : json({ message: "Not found" }, 404);
      if (p[3] === "drafts" && p.length === 4) {
        return pageOf("drafts", p[2] === "support@acme.example" ? [{ draft_id: "am-dr1", labels: [] }] : []);
      }
      if (p[3] === "drafts" && p.length === 5) {
        return json({
          draft_id: "am-dr1", to: ["lead@client.test"], subject: "Re: Your order", text: "Follow-up", in_reply_to: "am-m2",
          send_status: "scheduled", send_at: "2030-01-01T09:00:00Z", labels: [],
        });
      }
    }
    return json({ message: `no route ${u.pathname}` }, 404);
  }) as unknown as typeof globalThis.fetch;
  return { messages, calls, fetch, extraInboxes, limits };
}

async function drain() {
  for (let i = 0; i < 50; i++) {
    const r = await runImports(h.s, { budgetMs: 10_000 });
    if (!r.ran) return;
  }
  throw new Error("import did not finish");
}

async function apply(id: string, key: string) {
  const r = await h.call("POST", `/v0/imports/${id}/apply`, { key });
  expect(r.status).toBe(200);
  expect(r.body).toMatchObject({ status: "completed" });
  return r.body;
}

describe("AgentMail import", () => {
  it("copies the whole account with history, keeps threads and Message-IDs, and catches up", async () => {
    const am = fakeAgentMail();
    h.s.fetch = am.fetch;
    const { key } = await h.newOrg("Acme", "enterprise");

    const bad = await h.call("POST", "/v0/imports", { key, body: { api_key: "wrong_key_123" } });
    expect(bad.status).toBe(400);

    const start = await h.call("POST", "/v0/imports", { key, body: { api_key: KEY } });
    expect(start.status).toBe(201);
    expect(start.body).toMatchObject({ status: "running", phase: "setup", key_hint: "3456", key_stored: true });
    expect(JSON.stringify(start.body)).not.toContain(KEY);
    expect((await h.call("POST", "/v0/imports", { key, body: { api_key: KEY } })).status).toBe(409);

    await drain();
    const id = start.body.import_id;
    // Staged: nothing is in the organization until the import is applied.
    expect((await h.call("GET", `/v0/imports/${id}`, { key })).body).toMatchObject({ status: "ready", phase: "done", staged: true });
    expect((await h.call("GET", "/v0/inboxes", { key })).body.count).toBe(0);
    expect((await h.call("GET", "/v0/domains", { key })).body.domains ?? []).toHaveLength(0);
    await apply(id, key);
    const imp = (await h.call("GET", `/v0/imports/${id}`, { key })).body;
    expect(imp).toMatchObject({ status: "completed", phase: "done", error: null, staged: false });
    expect(imp.totals).toMatchObject({ inboxes: 2, inboxes_done: 2, messages_listed: 4, messages_imported: 4, messages_failed: 0, drafts: 1 });
    expect(imp.report.verification).toMatchObject({ ok: true, listed: 4, imported: 4, failed: 0 });
    expect(imp.report.inboxes.readdressed).toEqual([{ from: "bot@agentmail.to", to: `bot@${SHARED}` }]);
    expect(imp.report.domains[0]).toMatchObject({ domain: "acme.example", ok: true, status: "pending" });
    expect(imp.report.api_keys_to_recreate).toEqual([{ name: "production", prefix: "am_live" }]);
    expect(imp.report.notes.join(" ")).toContain("reply");
    expect(imp.report.webhooks[0]).toMatchObject({ ok: true, enabled: false, was_enabled: true, dropped_event_types: ["calendar.event.created"] });

    // Inboxes: same address on the customer's domain, in the pod; display name and metadata kept.
    const support = (await h.call("GET", "/v0/inboxes/support@acme.example", { key })).body;
    expect(support).toMatchObject({ display_name: "Acme Support", metadata: { team: "cx", agentmail_inbox_id: "support@acme.example" } });
    const pod = (await h.call("GET", "/v0/pods", { key })).body.pods.find((p: any) => p.source_id === "acme");
    expect(support.pod_id).toBe(pod.pod_id);

    // Threads as AgentMail grouped them, oldest first, with original dates and Message-IDs.
    const threads = (await h.call("GET", "/v0/inboxes/support@acme.example/threads", { key })).body.threads;
    expect(threads).toHaveLength(2);
    const t1 = threads.find((t: any) => t.metadata.agentmail_thread_id === "am-t1");
    const full = (await h.call("GET", `/v0/threads/${t1.thread_id}`, { key })).body;
    expect(full.messages.map((m: any) => [m.direction, m.rfc_message_id ?? m.message_id])).toHaveLength(2);
    const [m1, m2] = full.messages;
    expect(m1).toMatchObject({ labels: expect.arrayContaining(["sent", "delivered"]), metadata: { agentmail_message_id: "am-m1" } });
    expect(new Date(m1.timestamp ?? m1.created_at).toISOString()).toBe("2025-03-01T10:00:00.000Z");
    expect(m2).toMatchObject({ labels: expect.arrayContaining(["received", "unread"]), text: "Thanks! Invoice attached." });
    expect(m2.attachments).toHaveLength(1);
    expect(m2.attachments[0]).toMatchObject({ filename: "invoice.pdf" });

    // Spam kept (hidden by default like any spam), on the readdressed inbox.
    const bot = (await h.call("GET", `/v0/inboxes/bot@${SHARED}/messages?include_spam=true`, { key })).body;
    expect(bot.count).toBe(1);

    // Bounce became a suppression; allow/block list copied; webhook disabled with supported events only.
    expect((await h.call("GET", "/v0/suppressions", { key })).body.suppressions.map((x: any) => x.address)).toContain("gone@nowhere.test");
    expect((await h.call("GET", "/v0/lists", { key })).body.entries).toEqual([expect.objectContaining({ entry: "spam.test", direction: "receive", type: "block" })]);
    const hook = (await h.call("GET", "/v0/webhooks", { key })).body.webhooks[0];
    expect(hook).toMatchObject({ url: "https://hooks.client.test/am", enabled: false, event_types: ["message.received"] });

    // Draft: replying to the imported message, still scheduled.
    const drafts = (await h.call("GET", "/v0/inboxes/support@acme.example/drafts", { key })).body.drafts;
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({ subject: "Re: Your order", send_status: "scheduled" });

    // Old ids translate.
    const look = await h.call("POST", "/v0/imports/lookup", { key, body: { kind: "inbox", ids: ["bot@agentmail.to", "nope"] } });
    expect(look.body.results).toEqual([{ source_id: "bot@agentmail.to", id: `bot@${SHARED}` }, { source_id: "nope", id: null }]);

    // A reply to mail sent through AgentMail lands in the imported thread.
    await h.inbound(await h.composeInbound({ from: "lead@client.test", to: ["support@acme.example"], subject: "Re: Your order", text: "One more thing", inReplyTo: "<m1@acme.example>" }), ["support@acme.example"]);
    expect((await h.call("GET", `/v0/threads/${t1.thread_id}`, { key })).body.messages).toHaveLength(3);

    // Imported mail fires no webhooks and counts in history metrics.
    expect(h.webhookCalls).toHaveLength(0);

    // Catch-up after cutover: only new mail, nothing duplicated.
    am.messages["support@acme.example"].push({
      message_id: "am-m5", thread_id: "am-t2", labels: ["received"], timestamp: new Date(Date.now() + 1000).toISOString(),
      from: "gone@nowhere.test", to: ["support@acme.example"], subject: "Re: Hello",
      raw: eml({ id: "m5@nowhere.test", date: "Wed, 05 Mar 2025 08:00:00 +0000", from: "gone@nowhere.test", to: "support@acme.example", subject: "Re: Hello", text: "back", inReplyTo: "m3@acme.example" }),
    });
    const sync = await h.call("POST", `/v0/imports/${id}/sync`, { key });
    expect(sync.body).toMatchObject({ status: "running", sync_count: 1 });
    await drain();
    await apply(id, key);
    const after = (await h.call("GET", `/v0/imports/${id}`, { key })).body;
    expect(after).toMatchObject({ status: "completed" });
    expect(after.totals.messages_imported).toBe(5);
    expect(after.totals.messages_failed).toBe(0);
    expect((await h.call("GET", "/v0/inboxes/support@acme.example/messages", { key })).body.count).toBe(5);
    expect((await h.call("GET", "/v0/inboxes/support@acme.example/drafts", { key })).body.drafts).toHaveLength(1);

    // Finish forgets the key.
    const done = await h.call("POST", `/v0/imports/${id}/finish`, { key });
    expect(done.body.key_stored).toBe(false);
    expect((await h.call("POST", `/v0/imports/${id}/sync`, { key })).status).toBe(400);
  });

  it("refuses an account that doesn't fit the plan, and a catch-up copies the full history of inboxes added later", async () => {
    const am = fakeAgentMail();
    h.s.fetch = am.fetch;
    const free = await h.newOrg("Small", "free");
    // free: 1 domain, 3 inboxes. Already one domain here, so the AgentMail domain doesn't fit.
    await h.call("POST", "/v0/domains", { key: free.key, body: { domain: "own.example", inbox_count: 0 } });
    const refused = await h.call("POST", "/v0/imports", { key: free.key, body: { api_key: KEY } });
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe("limit_exceeded");
    expect(refused.body.message).toContain("2 custom domains (plan allows 1)");

    const { key } = await h.newOrg("Acme", "enterprise");
    const start = await h.call("POST", "/v0/imports", { key, body: { api_key: KEY } });
    expect(start.body.report.source_counts).toMatchObject({ domains: 1, inboxes: 2, new_domains: 1, new_inboxes: 2 });
    await drain();
    const id = start.body.import_id;
    await apply(id, key);

    // A new inbox appears at AgentMail with old mail; the catch-up copies all of it, not just recent mail.
    am.extraInboxes.push({ inbox_id: "sales@acme.example", email: "sales@acme.example", pod_id: "am-p1" });
    am.messages["sales@acme.example"] = [
      {
        message_id: "am-s1", thread_id: "am-ts1", labels: ["sent"], timestamp: "2024-01-01T00:00:00Z", from: "sales@acme.example", to: ["old@client.test"], subject: "Old deal",
        raw: eml({ id: "s1@acme.example", date: "Mon, 01 Jan 2024 00:00:00 +0000", from: "sales@acme.example", to: "old@client.test", subject: "Old deal", text: "hi" }),
      },
    ];
    expect((await h.call("POST", `/v0/imports/${id}/sync`, { key })).status).toBe(200);
    await drain();
    await apply(id, key);
    const imp = (await h.call("GET", `/v0/imports/${id}`, { key })).body;
    expect(imp.inboxes.find((i: any) => i.inbox_id === "sales@acme.example")).toMatchObject({ status: "done", imported: 1 });
    expect(imp.report.verification.ok).toBe(true);
  });

  it("joins replies that arrived before the catch-up copied the mail they answer", async () => {
    const am = fakeAgentMail();
    h.s.fetch = am.fetch;
    const { key, orgId } = await h.newOrg("Acme", "enterprise");
    const start = await h.call("POST", "/v0/imports", { key, body: { api_key: KEY } });
    await drain();
    const id = start.body.import_id;
    await apply(id, key);
    const t1 = (await h.call("GET", "/v0/inboxes/support@acme.example/threads", { key })).body.threads.find(
      (t: any) => t.metadata.agentmail_thread_id === "am-t1",
    );

    // After the cutover AgentMail still sent one more message in am-t1 (m6); the lead's reply to it lands here first.
    const m6At = Date.now();
    h.clock.t = m6At + 5000;
    await h.inbound(
      await h.composeInbound({ from: "lead@client.test", to: ["support@acme.example"], subject: "Re: Update", text: "Thanks for the update", inReplyTo: "<m6@acme.example>", references: ["<m6@acme.example>"] }),
      ["support@acme.example"],
    );
    const lone = (await h.call("GET", "/v0/inboxes/support@acme.example/threads", { key })).body.threads.find((t: any) => t.subject === "Re: Update");
    expect(lone).toBeTruthy();
    expect(lone.thread_id).not.toBe(t1.thread_id);
    // We answered the lead in that lone thread before the catch-up.
    const lastId = (await h.call("GET", `/v0/threads/${lone.thread_id}`, { key })).body.messages[0].message_id;
    expect((await h.call("POST", `/v0/inboxes/support@acme.example/messages/${lastId}/reply`, { key, body: { text: "Great" } })).status).toBe(200);

    // Nothing to join until the original is here.
    const admin = { headers: { authorization: `Bearer ${ADMIN}` } };
    expect((await h.call("POST", `/admin/organizations/${orgId}/rethread`, { ...admin, body: {} })).body).toMatchObject({ dry_run: true, count: 0 });

    am.messages["support@acme.example"].push({
      message_id: "am-m6", thread_id: "am-t1", labels: ["sent", "delivered"], timestamp: new Date(m6At).toISOString(),
      from: "support@acme.example", to: ["lead@client.test"], subject: "Update",
      raw: eml({ id: "m6@acme.example", date: new Date(m6At).toUTCString(), from: "support@acme.example", to: "lead@client.test", subject: "Update", text: "News", inReplyTo: "m2@client.test" }),
    });
    expect((await h.call("POST", `/v0/imports/${id}/sync`, { key })).status).toBe(200);
    await drain();
    const countAll = async () => (await h.s.db.one<{ n: number }>("SELECT count(*)::int AS n FROM messages WHERE org_id = $1::uuid", [orgId]))!.n;
    const staged = (await h.s.db.one<{ n: number }>("SELECT count(*)::int AS n FROM messages m JOIN organizations o ON o.id = m.org_id WHERE o.staging_for = $1::uuid", [orgId]))!.n;
    const total = (await countAll()) + staged;
    // Applying the catch-up joins the lone thread (reply and our answer) into am-t1.
    const applied = await apply(id, key);
    expect(applied.report.replies_rethreaded).toBe(1);
    // No email is removed: every message is still here, only re-pointed.
    expect(await countAll()).toBe(total);
    const full = (await h.call("GET", `/v0/threads/${t1.thread_id}`, { key })).body;
    expect(full.messages.map((m: any) => m.subject)).toEqual(["Your order", "Re: Your order", "Update", "Re: Update", "Re: Update"]);
    expect((await h.call("GET", `/v0/threads/${lone.thread_id}`, { key })).status).toBe(404);
    expect((await h.call("POST", `/admin/organizations/${orgId}/rethread`, { ...admin, body: { dry_run: false } })).body).toMatchObject({ count: 0 });
  });

  it("explains inboxes whose domain couldn't be added and does not report them as verified", async () => {
    const am = fakeAgentMail();
    h.s.fetch = am.fetch;
    const other = await h.newOrg("Other", "enterprise");
    await h.call("POST", "/v0/domains", { key: other.key, body: { domain: "acme.example", inbox_count: 0 } });
    const { key } = await h.newOrg("Acme", "enterprise");
    const start = await h.call("POST", "/v0/imports", { key, body: { api_key: KEY } });
    await drain();
    const imp = (await h.call("GET", `/v0/imports/${start.body.import_id}`, { key })).body;
    expect(imp.report.domains[0]).toMatchObject({ domain: "acme.example", ok: false });
    expect(imp.report.inboxes.failed[0].error).toBe("Not created: acme.example wasn't added (registered by another RabbitMail organization)");
    expect(imp.report.verification).toMatchObject({ ok: false, domains_failed: 1, inboxes_failed: 1 });
  });

  it("rides out throttled domain registration without failing", async () => {
    const am = fakeAgentMail();
    h.s.fetch = am.fetch;
    const real = h.mailer.createDomainIdentity.bind(h.mailer);
    let throttles = 2;
    h.mailer.createDomainIdentity = async (input: any) => {
      if (throttles-- > 0) throw Object.assign(new Error("Rate exceeded"), { name: "TooManyRequestsException" });
      return real(input);
    };
    const { key } = await h.newOrg("Acme", "enterprise");
    const start = await h.call("POST", "/v0/imports", { key, body: { api_key: KEY } });
    await drain();
    const imp = (await h.call("GET", `/v0/imports/${start.body.import_id}`, { key })).body;
    expect(imp).toMatchObject({ status: "ready", error: null });
    expect(imp.report.domains[0]).toMatchObject({ domain: "acme.example", ok: true });
    expect(imp.totals.messages_imported).toBe(4);
  }, 30_000);

  it("pauses on a revoked key and resumes with a new one", async () => {
    const am = fakeAgentMail();
    h.s.fetch = am.fetch;
    const { key } = await h.newOrg("Acme", "enterprise");
    const start = await h.call("POST", "/v0/imports", { key, body: { api_key: KEY, options: { inboxes: ["bot@agentmail.to"] } } });
    const id = start.body.import_id;
    // Revoke at AgentMail.
    h.s.fetch = (async (url: string, init: any) => am.fetch(url, { ...init, headers: { ...(init?.headers ?? {}), authorization: "Bearer revoked" } })) as any;
    await runImports(h.s, { budgetMs: 5000 });
    let imp = (await h.call("GET", `/v0/imports/${id}`, { key })).body;
    expect(imp.status).toBe("paused");
    expect(imp.error).toContain("rejected");
    h.s.fetch = am.fetch;
    expect((await h.call("POST", `/v0/imports/${id}/resume`, { key, body: { api_key: KEY } })).status).toBe(200);
    await drain();
    imp = (await h.call("GET", `/v0/imports/${id}`, { key })).body;
    expect(imp).toMatchObject({ status: "ready" });
    expect(imp.totals).toMatchObject({ inboxes: 1, messages_imported: 1 });
  });

  it("discard rolls a staged import back without touching existing data", async () => {
    const am = fakeAgentMail();
    h.s.fetch = am.fetch;
    const { key } = await h.newOrg("Acme", "enterprise");
    const mine = await h.call("POST", "/v0/domains", { key, body: { domain: "mine.example", inbox_count: 0 } });
    expect(mine.status).toBe(201);
    await h.call("POST", "/v0/inboxes", { key, body: { username: "keep" } });
    const start = await h.call("POST", "/v0/imports", { key, body: { api_key: KEY } });
    const id = start.body.import_id;
    await drain();
    expect((await h.call("GET", `/v0/imports/${id}`, { key })).body.status).toBe("ready");
    const d = await h.call("POST", `/v0/imports/${id}/discard`, { key });
    expect(d.status).toBe(200);
    expect(d.body.status).toBe("discarding");
    await drain();
    const imp = (await h.call("GET", `/v0/imports/${id}`, { key })).body;
    expect(imp).toMatchObject({ status: "discarded", key_stored: false, report: {}, inboxes: [] });
    expect((await h.call("GET", "/v0/imports", { key })).body.count).toBe(0);
    expect(h.mailer.identities.has("acme.example")).toBe(false);
    const inboxes = (await h.call("GET", "/v0/inboxes", { key })).body.inboxes.map((i: any) => i.inbox_id);
    expect(inboxes).toEqual([`keep@${SHARED}`]);
    expect((await h.call("GET", "/v0/domains", { key })).body.domains.map((x: any) => x.domain)).toEqual(["mine.example"]);
    expect((await h.call("GET", "/v0/imports/lookup", { key })).status).not.toBe(500);
    expect((await h.call("POST", `/v0/imports/${id}/apply`, { key })).status).toBe(409);
    // A fresh import can start again, and the domain registers cleanly.
    const again = await h.call("POST", "/v0/imports", { key, body: { api_key: KEY } });
    expect(again.status).toBe(201);
    await drain();
    await apply(again.body.import_id, key);
    expect((await h.call("GET", "/v0/inboxes", { key })).body.count).toBe(3);
  });

  it("discard rolls back an older import that wrote straight into the organization", async () => {
    const am = fakeAgentMail();
    h.s.fetch = am.fetch;
    const { key } = await h.newOrg("Acme", "enterprise");
    await h.call("POST", "/v0/inboxes", { key, body: { username: "keep" } });
    const start = await h.call("POST", "/v0/imports", { key, body: { api_key: KEY } });
    const id = start.body.import_id;
    await drain();
    await apply(id, key);
    // Make it look like an import from before staging, paused halfway.
    await h.s.db.exec("UPDATE imports SET status='paused', applied_at=NULL WHERE id=$1::uuid", [id]);
    expect((await h.call("POST", `/v0/imports/${id}/discard`, { key })).status).toBe(200);
    await drain();
    expect((await h.call("GET", `/v0/imports/${id}`, { key })).body.status).toBe("discarded");
    expect((await h.call("GET", "/v0/inboxes", { key })).body.inboxes.map((i: any) => i.inbox_id)).toEqual([`keep@${SHARED}`]);
    expect((await h.call("GET", "/v0/domains", { key })).body.domains).toHaveLength(0);
    expect((await h.call("GET", "/v0/lists", { key })).body.entries).toHaveLength(0);
    expect((await h.call("GET", "/v0/webhooks", { key })).body.webhooks).toHaveLength(0);
    expect(h.mailer.identities.has("acme.example")).toBe(false);
  });

  it("replaces our own leftover provider identity instead of reporting the domain taken", async () => {
    const am = fakeAgentMail();
    h.s.fetch = am.fetch;
    h.mailer.identities.set("acme.example", { selector: "x", mailFrom: "mail.acme.example", verified: false });
    const { key } = await h.newOrg("Acme", "enterprise");
    const start = await h.call("POST", "/v0/imports", { key, body: { api_key: KEY } });
    await drain();
    const imp = (await h.call("GET", `/v0/imports/${start.body.import_id}`, { key })).body;
    expect(imp.report.domains[0]).toMatchObject({ domain: "acme.example", ok: true });
  });

  it("copies inboxes in parallel and rides out AgentMail rate limits", async () => {
    const am = fakeAgentMail();
    h.s.fetch = am.fetch;
    // More inboxes than one round takes, each with its own mail.
    for (let n = 0; n < 6; n++) {
      const addr = `team${n}@acme.example`;
      am.extraInboxes.push({ inbox_id: addr, email: addr, pod_id: "am-p1" });
      am.messages[addr] = [0, 1, 2].map((k) => ({
        message_id: `am-x${n}-${k}`, thread_id: `am-tx${n}`, labels: ["received"], timestamp: `2025-04-0${k + 1}T00:00:00Z`,
        from: "lead@client.test", to: [addr], subject: "Hi",
        raw: eml({ id: `x${n}-${k}@client.test`, date: `Tue, 0${k + 1} Apr 2025 00:00:00 +0000`, from: "lead@client.test", to: addr, subject: "Hi", text: `n${k}` }),
      }));
    }
    const { key } = await h.newOrg("Acme", "enterprise");
    const start = await h.call("POST", "/v0/imports", { key, body: { api_key: KEY } });
    am.limits.throttle = 3;
    await drain();
    const imp = (await h.call("GET", `/v0/imports/${start.body.import_id}`, { key })).body;
    expect(imp).toMatchObject({ status: "ready", eta_seconds: null });
    expect(imp.totals).toMatchObject({ inboxes: 8, inboxes_done: 8, messages_imported: 22, messages_failed: 0 });
    expect(imp.report.progress).toBeUndefined();
  }, 60_000);

  it("retries failed messages in verify and clears them", async () => {
    const am = fakeAgentMail();
    h.s.fetch = am.fetch;
    const realPut = h.s.blob.put.bind(h.s.blob);
    let failures = 2;
    h.s.blob.put = (async (...args: any[]) => {
      if (failures-- > 0) throw new Error("timeout exceeded when trying to fetch");
      return (realPut as any)(...args);
    }) as any;
    const { key } = await h.newOrg("Acme", "enterprise");
    const start = await h.call("POST", "/v0/imports", { key, body: { api_key: KEY } });
    await drain();
    h.s.blob.put = realPut;
    const imp = (await h.call("GET", `/v0/imports/${start.body.import_id}`, { key })).body;
    expect(imp.status).toBe("ready");
    expect(imp.totals).toMatchObject({ messages_imported: 4, messages_failed: 0 });
    expect(imp.inboxes.flatMap((i: any) => i.failures)).toEqual([]);
    expect(imp.report.verification.ok).toBe(true);
  });

  it("estimates time left from recent speed and finished inbox sizes", () => {
    const now = Date.now();
    const row: any = {
      status: "running", phase: "history", sync_count: 0,
      report: { progress: [{ t: now - 120_000, n: 1000 }, { t: now - 60_000, n: 1300 }, { t: now, n: 1600 }] },
    };
    const inboxes = [
      { status: "done", listed: 1000 },
      { status: "messages", listed: 600 },
      { status: "pending", listed: 0 },
      { status: "pending", listed: 0 },
    ];
    // 300 messages/min; 400 + 1000 + 1000 left.
    expect(estimate(row, inboxes, now)).toEqual({ eta_seconds: 480, messages_per_minute: 300, messages_remaining_estimate: 2400 });
    expect(estimate({ ...row, phase: "verify" }, inboxes, now)).toBeNull();
    expect(estimate({ ...row, report: { progress: [{ t: now, n: 5 }] } }, inboxes, now)).toBeNull();
    expect(estimate(row, inboxes.filter((i) => i.status !== "done"), now)).toBeNull();
  });

  it("is admin-guarded for console members and needs an org key", async () => {
    const { key } = await h.newOrg("Acme", "enterprise");
    const pod = await h.call("POST", "/v0/pods", { key, body: { name: "p" } });
    const podKey = (await h.call("POST", "/v0/api-keys", { key, body: { name: "p", pod_id: pod.body.pod_id } })).body.api_key;
    expect((await h.call("GET", "/v0/imports", { key: podKey })).status).toBe(403);
    expect((await h.call("GET", "/v0/imports", { key })).body).toEqual({ count: 0, imports: [] });
    void ADMIN;
  });
});
