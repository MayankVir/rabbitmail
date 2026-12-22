import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ADMIN, harness, type Harness } from "./helpers";
import { checkPendingDomains } from "../src/domain/domains";
import { extractKeys, rootDomain } from "../src/domain/metadata";

let h: Harness;
beforeEach(async () => {
  h = await harness();
});
afterEach(async () => {
  await h.close();
});

const admin = { authorization: `Bearer ${ADMIN}` };

async function verifyDomain(name: string) {
  h.mailer.verify(name);
  h.dns.mx.set(name, [{ exchange: "inbound-smtp.ap-south-1.amazonaws.com", priority: 10 }]);
  await checkPendingDomains(h.s);
}

async function enterpriseOrg() {
  const r = await h.call("POST", "/admin/organizations", { headers: admin, body: { name: "Plix", plan: "enterprise" } });
  expect(r.status).toBe(201);
  return r.body.api_key as string;
}

describe("metadata key extraction", () => {
  it("reads messy keys, nesting and URLs", () => {
    expect(extractKeys({ sourceId: "Jenna-Site", Campaign_ID: "dec", leadEmail: "X@Acme.com" })).toMatchObject({
      sourceId: "jenna-site",
      campaignId: "dec",
      leadEmail: "x@acme.com",
    });
    expect(extractKeys({ website: { url: "https://www.MyselfJenna.me/landing?x=1", name: "Jenna" }, lead: { email: "a@b.co", name: "A" } })).toMatchObject({
      sourceId: "myselfjenna.me",
      sourceName: "Jenna",
      leadEmail: "a@b.co",
      leadName: "A",
    });
    expect(extractKeys({ "site-id": 42, campaign: { id: "c1", name: "Launch" } })).toMatchObject({ sourceId: "42", campaignId: "c1", campaignName: "Launch" });
    // A bare utm-style "source" is not a website.
    expect(extractKeys({ source: "facebook" }).sourceId).toBeUndefined();
    expect(extractKeys({ email: "not-an-email" }).leadEmail).toBeUndefined();
  });

  it("finds the root domain", () => {
    expect(rootDomain("amber.myselfjenna.me")).toBe("myselfjenna.me");
    expect(rootDomain("myselfjenna.me")).toBe("myselfjenna.me");
    expect(rootDomain("a.b.example.co.uk")).toBe("example.co.uk");
  });
});

describe("pods from metadata", () => {
  it("resolves the same pod for the same source however it is spelled", async () => {
    const key = await enterpriseOrg();
    const a = await h.call("POST", "/v0/pods/resolve", { key, body: { metadata: { source_url: "https://jenna.example/", source_name: "Jenna" } } });
    expect(a.status).toBe(201);
    expect(a.body).toMatchObject({ source_id: "jenna.example", name: "Jenna", metadata: { source_url: "https://jenna.example/" } });
    const b = await h.call("POST", "/v0/pods/resolve", { key, body: { metadata: { siteId: "JENNA.example" } } });
    expect(b.status).toBe(200);
    expect(b.body.pod_id).toBe(a.body.pod_id);
    const none = await h.call("POST", "/v0/pods/resolve", { key, body: { metadata: { foo: "bar" } } });
    expect(none.status).toBe(400);

    const upd = await h.call("PATCH", `/v0/pods/${a.body.pod_id}`, { key, body: { name: "Jenna site", metadata: { owner: "kushal", source_url: null } } });
    expect(upd.body).toMatchObject({ name: "Jenna site", metadata: { owner: "kushal" } });
    expect(upd.body.metadata.source_url).toBeUndefined();
  });

  it("puts a domain created with metadata into its pod; its inboxes follow", async () => {
    const key = await enterpriseOrg();
    const d = await h.call("POST", "/v0/domains", { key, body: { domain: "amber.jenna.example", inbox_count: 2, metadata: { source_id: "jenna", plan: "x" } } });
    expect(d.status).toBe(201);
    expect(d.body.pod_id).toBeTruthy();
    expect(d.body.metadata).toEqual({ source_id: "jenna", plan: "x" });
    expect(d.body.inboxes.every((i: any) => i.pod_id === d.body.pod_id)).toBe(true);

    // No source key: falls back to the domain's root.
    const d2 = await h.call("POST", "/v0/domains", { key, body: { domain: "ask.morgan.example", inbox_count: 1, metadata: { note: "n" } } });
    const pods = (await h.call("GET", "/v0/pods", { key })).body.pods;
    expect(pods.find((p: any) => p.pod_id === d2.body.pod_id).source_id).toBe("morgan.example");
    expect(pods.find((p: any) => p.pod_id === d.body.pod_id)).toMatchObject({ domain_count: 1, inbox_count: 2 });
  });

  it("refuses to repoint a domain at another pod unless moved explicitly", async () => {
    const key = await enterpriseOrg();
    const d = await h.call("POST", "/v0/domains", { key, body: { domain: "one.example", inbox_count: 1, metadata: { source_id: "a" } } });
    const clash = await h.call("PATCH", `/v0/domains/${d.body.domain_id}`, { key, body: { metadata: { source_id: "b" } } });
    expect(clash.status).toBe(409);
    expect(clash.body.code).toBe("pod_conflict");

    const same = await h.call("PATCH", `/v0/domains/${d.body.domain_id}`, { key, body: { metadata: { source_id: "a", extra: 1 } } });
    expect(same.status).toBe(200);
    expect(same.body.metadata).toMatchObject({ source_id: "a", extra: 1 });

    const moved = await h.call("POST", `/v0/domains/${d.body.domain_id}/move`, { key, body: { metadata: { source_id: "b" } } });
    expect(moved.status).toBe(200);
    expect(moved.body.pod_id).not.toBe(d.body.pod_id);
    expect(moved.body.moved.inboxes).toBe(1);
    const inbox = (await h.call("GET", `/v0/inboxes/${d.body.inboxes[0].email}`, { key })).body;
    expect(inbox.pod_id).toBe(moved.body.pod_id);

    const out = await h.call("POST", `/v0/domains/${d.body.domain_id}/move`, { key, body: { pod_id: null } });
    expect(out.body.pod_id).toBeNull();
  });

  it("auto-assigns pod-less domains by root domain, with their mail", async () => {
    const key = await enterpriseOrg();
    for (const n of ["amber.jenna.example", "ask.jenna.example", "x.morgan.example"]) {
      await h.call("POST", "/v0/domains", { key, body: { domain: n, inbox_count: 1 } });
      await verifyDomain(n);
    }
    const inboxes = (await h.call("GET", "/v0/inboxes?limit=10", { key })).body.inboxes;
    const amber = inboxes.find((i: any) => i.domain === "amber.jenna.example").email;
    const sent = await h.call("POST", `/v0/inboxes/${amber}/messages/send`, { key, body: { to: "lead@client.test", subject: "Hi", text: "Hello" } });
    expect(sent.status).toBe(200);
    expect(sent.body.pod_id).toBeNull();

    const r = await h.call("POST", "/v0/pods/auto-assign", { key });
    expect(r.body.assigned).toBe(3);
    expect(r.body.pods.map((p: any) => [p.name, p.domains]).sort()).toEqual([["jenna.example", 2], ["morgan.example", 1]]);
    const jenna = r.body.pods.find((p: any) => p.name === "jenna.example").pod_id;
    const thread = (await h.call("GET", `/v0/threads/${sent.body.thread_id}`, { key })).body;
    expect(thread.pod_id).toBe(jenna);
    expect(thread.messages[0].pod_id).toBe(jenna);
    expect((await h.call("GET", `/v0/threads?pod_id=${jenna}`, { key })).body.count).toBe(1);
    expect((await h.call("POST", "/v0/pods/auto-assign", { key })).body.assigned).toBe(0);
  });
});

describe("metadata on mail", () => {
  async function setup() {
    const key = await enterpriseOrg();
    const d = await h.call("POST", "/v0/domains", { key, body: { domain: "mail.jenna.example", inbox_count: 1 } });
    await verifyDomain("mail.jenna.example");
    await h.call("POST", "/v0/webhooks", { key, body: { url: "https://hooks.test/rm", event_types: ["message.received", "message.sent"] } });
    return { key, inbox: d.body.inboxes[0].email as string };
  }

  it("send metadata assigns the pod, lands on the thread, and replies and webhooks carry it", async () => {
    const { key, inbox } = await setup();
    const meta = { source_id: "jenna", campaign_id: "spring-launch", lead: { email: "Lead@Client.test", name: "Lee" }, crm: { id: 7 } };
    const sent = await h.call("POST", `/v0/inboxes/${inbox}/messages/send`, { key, body: { to: "lead@client.test", subject: "Hi", text: "Hello", metadata: meta } });
    expect(sent.status).toBe(200);
    expect(sent.body.pod_id).toBeTruthy();
    expect(sent.body.metadata).toEqual(meta);

    const sentHook = JSON.parse(h.webhookCalls.find((c) => JSON.parse(c.body).event_type === "message.sent")!.body);
    expect(sentHook.pod_id).toBe(sent.body.pod_id);
    expect(sentHook.message).toMatchObject({ campaign_id: "spring-launch", lead_email: "lead@client.test", metadata: meta });

    const msg = (await h.call("GET", `/v0/inboxes/${inbox}/messages/${sent.body.message_id}`, { key })).body;
    const raw = await h.composeInbound({ from: "lead@client.test", to: [inbox], subject: "Re: Hi", text: "Sounds good", inReplyTo: msg.rfc_message_id });
    await h.inbound(raw, [inbox]);
    const recvHook = JSON.parse(h.webhookCalls.find((c) => JSON.parse(c.body).event_type === "message.received")!.body);
    expect(recvHook.pod_id).toBe(sent.body.pod_id);
    expect(recvHook.message).toMatchObject({ thread_id: sent.body.thread_id, campaign_id: "spring-launch", metadata: meta });
    expect(recvHook.thread).toMatchObject({ campaign_id: "spring-launch", lead_email: "lead@client.test" });

    // Filters.
    expect((await h.call("GET", "/v0/threads?campaign_id=spring-launch", { key })).body.count).toBe(1);
    expect((await h.call("GET", "/v0/threads?campaign_id=other", { key })).body.count).toBe(0);
    expect((await h.call("GET", "/v0/messages?lead_email=LEAD@client.test", { key })).body.count).toBe(2);
    expect((await h.call("GET", `/v0/messages?pod_id=${sent.body.pod_id}`, { key })).body.count).toBe(2);
    expect((await h.call("GET", "/v0/threads?metadata.source_id=jenna", { key })).body.count).toBe(1);

    // Pods are per thread: a send naming another source from the same inbox goes to that source's pod.
    const other = await h.call("POST", `/v0/inboxes/${inbox}/messages/send`, { key, body: { to: "b@client.test", subject: "x", text: "x", metadata: { customer_website: "https://www.morgan.example/" } } });
    expect(other.status).toBe(200);
    expect(other.body.pod_id).toBeTruthy();
    expect(other.body.pod_id).not.toBe(sent.body.pod_id);
    expect((await h.call("GET", `/v0/inboxes/${inbox}`, { key })).body.pod_id).toBe(sent.body.pod_id);
    const morgan = (await h.call("GET", `/v0/pods/${other.body.pod_id}`, { key })).body;
    expect(morgan).toMatchObject({ source_id: "morgan.example", domain_count: 0, thread_count: 1 });

    // A reply in that thread, and the lead's answer, stay in the thread's pod.
    const otherMsg = (await h.call("GET", `/v0/inboxes/${inbox}/messages/${other.body.message_id}`, { key })).body;
    await h.inbound(await h.composeInbound({ from: "b@client.test", to: [inbox], subject: "Re: x", text: "ok", inReplyTo: otherMsg.rfc_message_id }), [inbox]);
    const follow = await h.call("POST", `/v0/inboxes/${inbox}/messages/send`, { key, body: { to: "b@client.test", thread_id: other.body.thread_id, text: "great" } });
    expect(follow.body.pod_id).toBe(other.body.pod_id);
    const t = (await h.call("GET", `/v0/threads/${other.body.thread_id}`, { key })).body;
    expect(t.pod_id).toBe(other.body.pod_id);
    expect(t.messages.map((m: any) => m.pod_id)).toEqual([other.body.pod_id, other.body.pod_id, other.body.pod_id]);

    // Moving the domain moves its own mail, not threads placed in another pod by metadata.
    const domainId = (await h.call("GET", "/v0/domains", { key })).body.domains[0].domain_id;
    const moved = await h.call("POST", `/v0/domains/${domainId}/move`, { key, body: { pod_id: null } });
    expect(moved.status).toBe(200);
    expect((await h.call("GET", `/v0/threads/${sent.body.thread_id}`, { key })).body.pod_id).toBeNull();
    expect((await h.call("GET", `/v0/threads/${other.body.thread_id}`, { key })).body.pod_id).toBe(other.body.pod_id);
  });

  it("regroups existing threads by customer_website, across a shared sending domain", async () => {
    const { key, inbox } = await setup();
    const sends = [];
    for (const site of ["mices.lol", "toughtongueai.com", "mices.lol"]) {
      sends.push((await h.call("POST", `/v0/inboxes/${inbox}/messages/send`, { key, body: { to: `lead@${site}`, subject: "Hi", text: "Hello" } })).body);
    }
    // Metadata pushed later, as an old integration would have it, without a pod.
    await h.call("POST", "/v0/pods/auto-assign", { key });
    const domainPod = (await h.call("GET", `/v0/inboxes/${inbox}`, { key })).body.pod_id;
    for (const [i, site] of ["mices.lol", "toughtongueai.com", "mices.lol"].entries()) {
      await h.s.db.exec("UPDATE threads SET metadata = $2::jsonb WHERE id = $1::uuid", [sends[i].thread_id, { customer_website: `https://${site}`, domain: "mail.jenna.example" }]);
    }
    const r = await h.call("POST", "/v0/pods/regroup", { key });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ threads_with_source: 3, moved_threads: 3, moved_messages: 3 });
    expect(r.body.pods.map((p: any) => [p.source_id, p.threads])).toEqual([["mices.lol", 2], ["toughtongueai.com", 1]]);
    const mices = r.body.pods[0].pod_id;
    expect((await h.call("GET", `/v0/threads?pod_id=${mices}`, { key })).body.count).toBe(2);
    expect((await h.call("GET", `/v0/messages?pod_id=${mices}`, { key })).body.count).toBe(2);
    expect((await h.call("GET", `/v0/inboxes/${inbox}`, { key })).body.pod_id).toBe(domainPod);
    expect((await h.call("POST", "/v0/pods/regroup", { key })).body.moved_threads).toBe(0);

    // Thread metadata sync moves a thread too.
    const sync = await h.call("POST", "/v0/metadata/sync", { key, body: { items: [{ type: "thread", id: sends[1].thread_id, metadata: { customer_website: "mices.lol" } }] } });
    expect(sync.body.results[0].pod_id).toBe(mices);
    expect((await h.call("GET", `/v0/threads/${sends[1].thread_id}`, { key })).body.messages[0].pod_id).toBe(mices);
  });

  it("bulk sync updates records by whatever id the caller knows", async () => {
    const { key, inbox } = await setup();
    const sent = await h.call("POST", `/v0/inboxes/${inbox}/messages/send`, { key, body: { to: "lead@client.test", subject: "Hi", text: "Hello" } });
    const msg = (await h.call("GET", `/v0/inboxes/${inbox}/messages/${sent.body.message_id}`, { key })).body;
    const r = await h.call("POST", "/v0/metadata/sync", {
      key,
      body: {
        items: [
          { type: "domain", domain: "mail.jenna.example", metadata: { source_id: "jenna" } },
          { type: "inbox", address: inbox, metadata: { persona: "Jenna" } },
          { type: "message", rfc_message_id: msg.rfc_message_id, metadata: { step: 1 } },
          { type: "lead", lead_email: "lead@client.test", metadata: { campaign_id: "c9" } },
          { type: "thread", id: "00000000-0000-0000-0000-000000000000", metadata: { x: 1 } },
          { type: "pod", source_id: "jenna", metadata: { owner: "kushal" } },
        ],
      },
    });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ count: 6, updated: 5, failed: 1 });
    expect(r.body.results[4]).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(r.body.results[0].pod_changed).toBe(true);

    const thread = (await h.call("GET", `/v0/threads/${sent.body.thread_id}`, { key })).body;
    expect(thread).toMatchObject({ campaign_id: "c9", pod_id: r.body.results[0].pod_id });
    expect(thread.messages[0].metadata).toEqual({ step: 1 });
    expect((await h.call("GET", `/v0/inboxes/${inbox}`, { key })).body.metadata).toEqual({ persona: "Jenna" });
    expect((await h.call("GET", "/v0/pods", { key })).body.pods[0].metadata).toMatchObject({ owner: "kushal" });

    const upd = await h.call("PATCH", `/v0/threads/${sent.body.thread_id}`, { key, body: { metadata: { stage: "won" }, mode: "replace" } });
    expect(upd.body.metadata).toEqual({ stage: "won" });
    expect(upd.body.campaign_id).toBeNull();
  });
});

describe("conversation stats", () => {
  it("counts follow-ups before the first reply, replies, and filters on them", async () => {
    const key = await enterpriseOrg();
    const d = await h.call("POST", "/v0/domains", { key, body: { domain: "seq.example", inbox_count: 1 } });
    await verifyDomain("seq.example");
    const inbox = d.body.inboxes[0].email;
    const first = await h.call("POST", `/v0/inboxes/${inbox}/messages/send`, { key, body: { to: "lead@client.test", subject: "Hi", text: "One" } });
    h.advance(86_400_000);
    await h.call("POST", `/v0/inboxes/${inbox}/messages/send`, { key, body: { to: "lead@client.test", thread_id: first.body.thread_id, text: "Bump" } });
    await h.call("POST", `/v0/inboxes/${inbox}/messages/send`, { key, body: { to: "other@client.test", subject: "Solo", text: "x" } });

    let list = (await h.call("GET", "/v0/threads", { key })).body.threads;
    const seq = () => list.find((t: any) => t.thread_id === first.body.thread_id);
    expect(seq()).toMatchObject({ outbound_count: 2, inbound_count: 0, followup_count: 1, first_reply_at: null });
    expect((await h.call("GET", "/v0/threads?followups=true", { key })).body.threads.map((t: any) => t.thread_id)).toEqual([first.body.thread_id]);

    const msg = (await h.call("GET", `/v0/inboxes/${inbox}/messages/${first.body.message_id}`, { key })).body;
    h.advance(3_600_000);
    await h.inbound(await h.composeInbound({ from: "lead@client.test", to: [inbox], subject: "Re: Hi", text: "Yes", inReplyTo: msg.rfc_message_id }), [inbox]);
    h.advance(3_600_000);
    await h.call("POST", `/v0/inboxes/${inbox}/messages/send`, { key, body: { to: "lead@client.test", thread_id: first.body.thread_id, text: "Great" } });

    list = (await h.call("GET", "/v0/threads", { key })).body.threads;
    // The answer after the reply is a reply of ours, not another follow-up.
    expect(seq()).toMatchObject({ outbound_count: 3, inbound_count: 1, followup_count: 1 });
    expect(seq().first_reply_at).toBeTruthy();
    const detail = (await h.call("GET", `/v0/threads/${first.body.thread_id}`, { key })).body;
    expect(detail).toMatchObject({ followup_count: 1, inbound_count: 1 });
  });
});

describe("pods and metadata over MCP", () => {
  it("backfills metadata, resolves pods and filters threads through MCP tools", async () => {
    const key = await enterpriseOrg();
    const tool = async (name: string, args: Record<string, unknown> = {}) => {
      const r = await h.call("POST", "/mcp", { key, body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } } });
      expect(r.status).toBe(200);
      const res = r.body.result;
      return { error: !!res.isError, body: JSON.parse(res.content[0].text) };
    };
    const names = (await h.call("POST", "/mcp", { key, body: { jsonrpc: "2.0", id: 1, method: "tools/list" } })).body.result.tools.map((t: any) => t.name);
    for (const n of ["sync_metadata", "resolve_pod", "update_pod", "get_pod", "auto_assign_pods", "update_domain_metadata", "move_domain", "update_inbox", "update_thread", "update_message", "list_all_messages"]) {
      expect(names).toContain(n);
    }

    const d = await tool("add_domain", { domain: "mcp.jenna.example", inbox_count: 1 });
    await verifyDomain("mcp.jenna.example");
    const inbox = d.body.inboxes[0].email;
    const sent = await tool("send_message", { inbox_id: inbox, to: ["lead@client.test"], subject: "Hi", text: "Hello" });
    expect(sent.error).toBe(false);

    const sync = await tool("sync_metadata", {
      items: [
        { type: "domain", domain: "mcp.jenna.example", metadata: { source_id: "jenna-site", source_name: "Jenna" } },
        { type: "lead", lead_email: "lead@client.test", metadata: { campaign_id: "dec" } },
      ],
    });
    expect(sync.body).toMatchObject({ updated: 2, failed: 0 });

    const pod = await tool("resolve_pod", { metadata: { siteId: "Jenna-Site" } });
    expect(pod.body).toMatchObject({ source_id: "jenna-site", domain_count: 1 });
    expect((await tool("update_pod", { pod_id: pod.body.pod_id, name: "Jenna" })).body.name).toBe("Jenna");

    const byMeta = await tool("list_threads", { campaign_id: "dec", pod_id: pod.body.pod_id });
    expect(byMeta.body.count).toBe(1);
    expect(byMeta.body.threads[0]).toMatchObject({ campaign_id: "dec", outbound_count: 1, inbound_count: 0 });
    expect((await tool("list_threads", { metadata: { campaign_id: "dec" } })).body.count).toBe(1);
    expect((await tool("list_all_messages", { lead_email: "lead@client.test" })).body.count).toBe(1);

    const upd = await tool("update_thread", { thread_id: sent.body.thread_id, metadata: { stage: "contacted" } });
    expect(upd.body.metadata).toMatchObject({ campaign_id: "dec", stage: "contacted" });
    expect((await tool("update_inbox", { inbox_id: inbox, metadata: { persona: "Jane" } })).body.metadata).toEqual({ persona: "Jane" });

    const clash = await tool("update_domain_metadata", { domain_id: d.body.domain_id, metadata: { source_id: "other" } });
    expect(clash.error).toBe(true);
    expect(clash.body.code ?? clash.body.error?.code).toBe("pod_conflict");
    const moved = await tool("move_domain", { domain_id: d.body.domain_id, pod_id: null });
    expect(moved.body.pod_id).toBeNull();
    expect((await tool("auto_assign_pods")).body.assigned).toBe(1);
  });
});
