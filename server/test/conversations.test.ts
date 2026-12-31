import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ADMIN, harness, sesEvent, type Harness } from "./helpers";
import { checkPendingDomains } from "../src/domain/domains";
import { handleSesEvent, unwrapSesEvent } from "../src/domain/sesEvents";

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

async function orgWithEmail(email = "owner@client.test") {
  const r = await h.call("POST", "/admin/organizations", { headers: admin, body: { name: "Kushal", plan: "enterprise", email } });
  expect(r.status).toBe(201);
  return { key: r.body.api_key as string, orgId: r.body.organization.organization_id as string };
}

describe("domains come with inboxes", () => {
  it("creates 5 inboxes per domain by default, honours usernames and inbox_count", async () => {
    const { key } = await orgWithEmail();
    const d1 = await h.call("POST", "/v0/domains", { key, body: { domain: "example1.io" } });
    expect(d1.status).toBe(201);
    expect(d1.body.inboxes).toHaveLength(5);
    expect(new Set(d1.body.inboxes.map((i: any) => i.email)).size).toBe(5);

    const d2 = await h.call("POST", "/v0/domains", { key, body: { domain: "example2.io", inbox_count: 2, inbox_usernames: ["jane"] } });
    expect(d2.body.inboxes.map((i: any) => i.email)).toContain("jane@example2.io");
    expect(d2.body.inboxes).toHaveLength(2);

    const d3 = await h.call("POST", "/v0/domains", { key, body: { domain: "example3.io", inbox_count: 0 } });
    expect(d3.body.inboxes).toEqual([]);

    const bad = await h.call("POST", "/v0/domains", { key, body: { domain: "example4.io", inbox_usernames: ["a b"] } });
    expect(bad.status).toBe(400);
  });

  it("registers many domains at once; each succeeds or fails on its own", async () => {
    const { key } = await orgWithEmail();
    await h.call("POST", "/v0/domains", { key, body: { domain: "taken.io" } });
    const r = await h.call("POST", "/v0/domains/bulk", { key, body: { domains: ["a.io", "B.io", "taken.io", "not a domain", "a.io"] } });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ count: 4, created: 2, failed: 2 });
    const byName = Object.fromEntries(r.body.results.map((x: any) => [x.domain, x]));
    expect(byName["a.io"].result.inboxes).toHaveLength(5);
    expect(byName["b.io"].ok).toBe(true);
    expect(byName["taken.io"].error.code).toBe("domain_exists");
    expect(byName["not a domain"].ok).toBe(false);
    expect((await h.call("GET", "/v0/inboxes?limit=100", { key })).body.count).toBe(5 + 10);
  });

  it("filters domains and inboxes by verification state and domain", async () => {
    const { key } = await orgWithEmail();
    await h.call("POST", "/v0/domains", { key, body: { domain: "one.io" } });
    await h.call("POST", "/v0/domains", { key, body: { domain: "two.io", inbox_count: 2 } });
    await verifyDomain("one.io");

    const verified = await h.call("GET", "/v0/domains?dns_verified=true", { key });
    expect(verified.body.domains.map((d: any) => d.domain)).toEqual(["one.io"]);
    expect(verified.body.domains[0].dns_verified).toBe(true);
    expect((await h.call("GET", "/v0/domains?status=pending", { key })).body.domains.map((d: any) => d.domain)).toEqual(["two.io"]);
    expect((await h.call("GET", "/v0/domains?status=bogus", { key })).status).toBe(400);

    expect((await h.call("GET", "/v0/inboxes?domain=one.io&limit=100", { key })).body.count).toBe(5);
    expect((await h.call("GET", "/v0/inboxes?dns_verified=true&limit=100", { key })).body.count).toBe(5);
    const unverified = await h.call("GET", "/v0/inboxes?dns_verified=false&limit=100", { key });
    expect(unverified.body.count).toBe(2);
    expect(unverified.body.inboxes.every((i: any) => i.domain === "two.io" && i.dns_verified === false)).toBe(true);

    const page1 = await h.call("GET", "/v0/domains?limit=1", { key });
    expect(page1.body.domains).toHaveLength(1);
    const page2 = await h.call("GET", `/v0/domains?limit=1&page_token=${page1.body.next_page_token}`, { key });
    expect(page2.body.domains[0].domain).not.toBe(page1.body.domains[0].domain);
    expect(page2.body.next_page_token).toBeNull();
  });
});

describe("threads", () => {
  it("adds a message to an existing thread when thread_id is sent, otherwise starts a new one", async () => {
    const { key } = await orgWithEmail();
    await h.call("POST", "/v0/domains", { key, body: { domain: "acme.io", inbox_usernames: ["amy", "bob"], inbox_count: 2 } });
    await verifyDomain("acme.io");

    const first = await h.call("POST", "/v0/inboxes/amy@acme.io/messages/send", { key, body: { to: "lead@x.com", subject: "Quick question", text: "hi" } });
    expect(first.status).toBe(202);
    h.advance(3 * 86400_000); // the follow-up goes out days later
    const follow = await h.call("POST", "/v0/inboxes/amy@acme.io/messages/send", { key, body: { to: "lead@x.com", thread_id: first.body.thread_id, text: "following up" } });
    expect(follow.body.thread_id).toBe(first.body.thread_id);
    expect(follow.body.message_id).not.toBe(first.body.message_id);
    const raw = h.mailer.sent[1].raw.toString().replace(/\r\n\s+/g, " "); // unfold long headers
    expect(raw).toContain("Subject: Re: Quick question");
    const firstMsg = (await h.call("GET", `/v0/inboxes/amy@acme.io/messages/${first.body.message_id}`, { key })).body;
    expect(raw).toContain(`In-Reply-To: ${firstMsg.rfc_message_id}`);

    const fresh = await h.call("POST", "/v0/inboxes/amy@acme.io/messages/send", { key, body: { to: "lead@x.com", subject: "Other", text: "x" } });
    expect(fresh.body.thread_id).not.toBe(first.body.thread_id);

    const t = await h.call("GET", `/v0/threads/${first.body.thread_id}`, { key });
    expect(t.body.message_count).toBe(2);
    expect(t.body.messages.map((m: any) => m.message_id)).toEqual([first.body.message_id, follow.body.message_id]);

    // Threads belong to one inbox
    expect((await h.call("POST", "/v0/inboxes/bob@acme.io/messages/send", { key, body: { to: "lead@x.com", thread_id: first.body.thread_id, text: "no" } })).status).toBe(404);
    expect((await h.call("POST", "/v0/inboxes/amy@acme.io/messages/send", { key, body: { to: "lead@x.com", thread_id: "nope", text: "no" } })).status).toBe(400);
  });

  it("filters threads by domain, reply state and date range", async () => {
    const { key } = await orgWithEmail();
    await h.call("POST", "/v0/domains", { key, body: { domain: "acme.io", inbox_usernames: ["amy"], inbox_count: 1 } });
    await h.call("POST", "/v0/domains", { key, body: { domain: "warm.io", inbox_usernames: ["cat"], inbox_count: 1 } });
    const a = await h.call("POST", "/v0/inboxes/amy@acme.io/messages/send", { key, body: { to: "l1@x.com", subject: "A", text: "a" } });
    const b = await h.call("POST", "/v0/inboxes/amy@acme.io/messages/send", { key, body: { to: "l2@x.com", subject: "B", text: "b" } });
    await h.call("POST", "/v0/inboxes/cat@warm.io/messages/send", { key, body: { to: "l3@x.com", subject: "C", text: "c" } });

    const ids = (r: any) => r.body.threads.map((t: any) => t.thread_id).sort();
    expect(ids(await h.call("GET", "/v0/threads?domain=acme.io", { key }))).toEqual([a.body.thread_id, b.body.thread_id].sort());
    expect((await h.call("GET", "/v0/threads?domain=warm.io", { key })).body.count).toBe(1);
    expect((await h.call("GET", "/v0/threads?domain=nope.io", { key })).body.count).toBe(0);
    expect((await h.call("GET", "/v0/threads?inbox_id=cat@warm.io", { key })).body.count).toBe(1);

    // l1 replies to thread A
    const aRfc = (await h.call("GET", `/v0/inboxes/amy@acme.io/messages/${a.body.message_id}`, { key })).body.rfc_message_id;
    const raw = await h.composeInbound({ from: "l1@x.com", to: ["amy@acme.io"], subject: "Re: A", text: "sounds good", inReplyTo: aRfc, references: [aRfc] });
    await h.inbound(raw, ["amy@acme.io"]);
    expect(ids(await h.call("GET", "/v0/threads?replied=true", { key }))).toEqual([a.body.thread_id]);
    expect((await h.call("GET", "/v0/threads?replied=false&domain=acme.io", { key })).body.threads.map((t: any) => t.thread_id)).toEqual([b.body.thread_id]);

    const now = new Date(h.clock.t);
    const day = 86400_000;
    const inRange = await h.call("GET", `/v0/threads?domain=acme.io&after=${new Date(+now - day).toISOString()}&before=${new Date(+now + day).toISOString()}`, { key });
    expect(inRange.body.count).toBe(2);
    expect((await h.call("GET", `/v0/threads?after=${new Date(+now + day).toISOString()}`, { key })).body.count).toBe(0);
  });
});

describe("per-domain reputation", () => {
  async function bounce(msgIndex: number, address: string) {
    const d = unwrapSesEvent(
      sesEvent("Bounce", h.mailer.sent[msgIndex], {
        bounce: {
          bounceType: "Permanent",
          bounceSubType: "General",
          timestamp: new Date(h.clock.t).toISOString(),
          bouncedRecipients: [{ emailAddress: address }],
        },
      }),
    )!;
    return handleSesEvent(h.s, d);
  }
  const alerts = () => h.mailer.sent.filter((m) => m.tags.rm_alert === "domain_reputation");

  /** Sends 200 emails (4 messages x 50 recipients) from one inbox on `domain`; returns message count. */
  async function sendBatch(key: string, inbox: string) {
    for (let m = 0; m < 4; m++) {
      const to = Array.from({ length: 50 }, (_, i) => `r${m}-${i}-${inbox.split("@")[1]}@lead.test`);
      const r = await h.call("POST", `/v0/inboxes/${inbox}/messages/send`, { key, body: { to, text: "hi" } });
      expect(r.status).toBe(202);
    }
  }

  it("emails the key's owner at 3, 3.5, 4 and 4.5% and suspends only that domain at 5%", async () => {
    const { key, orgId } = await orgWithEmail("kushal@example.test");
    const a = (await h.call("POST", "/v0/domains", { key, body: { domain: "a.io", inbox_usernames: ["x"], inbox_count: 1 } })).body;
    const b = (await h.call("POST", "/v0/domains", { key, body: { domain: "b.io", inbox_usernames: ["y"], inbox_count: 1 } })).body;
    await sendBatch(key, "x@a.io"); // sends 0..3
    await sendBatch(key, "y@b.io"); // sends 4..7

    for (let i = 0; i < 5; i++) await bounce(i % 4, `gone${i}@lead.test`);
    expect(alerts()).toHaveLength(0); // 2.5%
    expect((await h.call("GET", `/v0/domains/${a.domain_id}/reputation`, { key })).body).toMatchObject({ status: "ok", level: 0, sent: 200, bounced: 5, bounce_rate: 0.025 });

    const expected = [
      { n: 6, level: 1, rate: "3%" },
      { n: 7, level: 2, rate: "3.5%" },
      { n: 8, level: 3, rate: "4%" },
      { n: 9, level: 4, rate: "4.5%" },
    ];
    for (const e of expected) {
      await bounce(e.n % 4, `gone${e.n}@lead.test`);
      const sent = alerts();
      expect(sent).toHaveLength(e.level);
      const last = sent.at(-1)!;
      expect(last.to).toEqual(["kushal@example.test"]);
      expect(last.from).toBe("alerts@a.io");
      expect(last.raw.toString()).toContain(`Bounce rate warning for a.io: ${e.rate}`);
      expect((await h.call("GET", `/v0/domains/${a.domain_id}/reputation`, { key })).body).toMatchObject({ status: "warning", level: e.level });
    }
    // Still sending at 4.5%
    expect((await h.call("POST", "/v0/inboxes/x@a.io/messages/send", { key, body: { to: "fresh0@lead.test", text: "hi" } })).status).toBe(202);

    // Re-delivery of a duplicate SES event does not alert again
    const before = alerts().length;
    await bounce(9 % 4, "gone9@lead.test");
    expect(alerts()).toHaveLength(before);

    // 10 / 201 sent is just under 5% because of the extra send above; push it over
    await bounce(0, "gone10@lead.test");
    await bounce(1, "gone11@lead.test");
    const rep = (await h.call("GET", `/v0/domains/${a.domain_id}/reputation`, { key })).body;
    expect(rep).toMatchObject({ status: "suspended", level: 5, suspended_reason: "message.bounced" });
    expect(alerts().at(-1)!.raw.toString()).toContain("Sending suspended for a.io");
    expect(alerts().at(-1)!.to).toEqual(["kushal@example.test"]);

    // a.io can no longer send, b.io (and receiving) still work, the org is not suspended
    const blocked = await h.call("POST", "/v0/inboxes/x@a.io/messages/send", { key, body: { to: "new@lead.test", text: "hi" } });
    expect(blocked.status).toBe(403);
    expect(blocked.body.code).toBe("domain_suspended");
    expect((await h.call("POST", "/v0/inboxes/y@b.io/messages/send", { key, body: { to: "new@lead.test", text: "hi" } })).status).toBe(202);
    const inboundRaw = await h.composeInbound({ from: "l@x.com", to: ["x@a.io"], subject: "still receiving", text: "hi" });
    expect((await h.inbound(inboundRaw, ["x@a.io"])).stored).toBe(1);
    expect((await h.call("GET", "/v0/organizations", { key })).body.suspended_at).toBeNull();
    expect((await h.call("GET", "/v0/domains?suspended=true", { key })).body.domains.map((d: any) => d.domain)).toEqual(["a.io"]);
    expect((await h.call("GET", `/v0/domains/${b.domain_id}/reputation`, { key })).body.status).toBe("ok");

    // Operator lifts the suspension later on; counting starts afresh
    h.advance(60_000);
    expect((await h.call("POST", `/admin/domains/${a.domain_id}/unsuspend`, { headers: admin })).status).toBe(200);
    expect((await h.call("POST", "/v0/inboxes/x@a.io/messages/send", { key, body: { to: "new2@lead.test", text: "hi" } })).status).toBe(202);
    expect((await h.call("GET", `/v0/domains/${a.domain_id}/reputation`, { key })).body).toMatchObject({ status: "ok", sent: 1, bounced: 0 });
    void orgId;
  });

  it("sends alerts to the email on the key that registered the domain", async () => {
    const { key: orgKey } = await orgWithEmail("ops@kushal.test");
    const podKey = await h.call("POST", "/v0/pods", { key: orgKey, body: { name: "client-1" } });
    const k = await h.call("POST", "/v0/api-keys", { key: orgKey, body: { name: "client-1", pod_id: podKey.body.pod_id, email: "client1@client.test" } });
    expect(k.status).toBe(201);
    expect(k.body.email).toBe("client1@client.test");
    expect((await h.call("POST", "/v0/api-keys", { key: orgKey, body: { name: "bad", email: "nope" } })).status).toBe(400);

    await h.call("POST", "/v0/domains", { key: k.body.api_key, body: { domain: "c1.io", inbox_usernames: ["x"], inbox_count: 1 } });
    await sendBatch(k.body.api_key, "x@c1.io");
    for (let i = 0; i < 6; i++) await bounce(i % 4, `g${i}@lead.test`);
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0].to).toEqual(["client1@client.test"]);
  });

  it("does not judge small samples", async () => {
    const { key } = await orgWithEmail();
    await h.call("POST", "/v0/domains", { key, body: { domain: "tiny.io", inbox_usernames: ["x"], inbox_count: 1 } });
    for (let i = 0; i < 4; i++) await h.call("POST", "/v0/inboxes/x@tiny.io/messages/send", { key, body: { to: `t${i}@lead.test`, text: "hi" } });
    for (let i = 0; i < 4; i++) await bounce(i, `t${i}@lead.test`); // 100% but only 4 sent (< min 20)
    expect(alerts()).toHaveLength(0);
    expect((await h.call("POST", "/v0/inboxes/x@tiny.io/messages/send", { key, body: { to: "ok@lead.test", text: "hi" } })).status).toBe(202);
  });
});

describe("API key lifecycle", () => {
  it("creates, lists, rotates and revokes keys, over REST and MCP", async () => {
    const { key: orgKey } = await orgWithEmail("ops@kushal.test");
    const pod = await h.call("POST", "/v0/pods", { key: orgKey, body: { name: "client-1" } });

    // Create a pod-scoped key over REST.
    const made = await h.call("POST", "/v0/api-keys", { key: orgKey, body: { name: "client-1", pod_id: pod.body.pod_id, email: "c1@client.test" } });
    expect(made.status).toBe(201);
    expect(made.body.api_key).toMatch(/^rm_/);

    // The secret is never returned by list.
    const listed = await h.call("GET", "/v0/api-keys", { key: orgKey });
    expect(JSON.stringify(listed.body)).not.toContain(made.body.api_key);

    // Rotate: same record, new secret, old one dead, scope and email kept.
    const rotated = await h.call("POST", `/v0/api-keys/${made.body.api_key_id}/rotate`, { key: orgKey });
    expect(rotated.status).toBe(200);
    expect(rotated.body.api_key_id).toBe(made.body.api_key_id);
    expect(rotated.body.api_key).not.toBe(made.body.api_key);
    expect(rotated.body.email).toBe("c1@client.test");
    expect(rotated.body.pod_id).toBe(pod.body.pod_id);
    expect((await h.call("GET", "/v0/api-keys", { key: made.body.api_key })).status).toBe(401);
    expect((await h.call("GET", "/v0/api-keys", { key: rotated.body.api_key })).status).toBe(200);

    // A pod-scoped key can't rotate a key outside its pod.
    const orgKeyId = listed.body.api_keys.find((k: any) => k.pod_id === null).api_key_id;
    expect((await h.call("POST", `/v0/api-keys/${orgKeyId}/rotate`, { key: rotated.body.api_key })).status).toBe(404);
    expect((await h.call("POST", "/v0/api-keys/nope/rotate", { key: orgKey })).status).toBe(404);

    // The same operations through MCP.
    const call = async (name: string, args: Record<string, unknown>) =>
      (await h.call("POST", "/mcp", { key: orgKey, body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } } })).body.result;
    const viaMcp = await call("create_api_key", { name: "mcp-made", pod_id: pod.body.pod_id });
    expect(viaMcp.isError).toBeFalsy();
    const created = JSON.parse(viaMcp.content[0].text);
    expect(created.api_key).toMatch(/^rm_/);
    const again = JSON.parse((await call("rotate_api_key", { api_key_id: created.api_key_id })).content[0].text);
    expect(again.api_key).not.toBe(created.api_key);
    expect(JSON.parse((await call("list_api_keys", {})).content[0].text).count).toBeGreaterThanOrEqual(3);
    expect((await call("delete_api_key", { api_key_id: created.api_key_id })).isError).toBeFalsy();
    expect((await h.call("GET", "/v0/api-keys", { key: again.api_key })).status).toBe(401);
  });
});

describe("MCP server", () => {
  const rpc = (key: string | undefined, body: unknown) => h.call("POST", "/mcp", { key, body });
  const toolCall = async (key: string, name: string, args: Record<string, unknown>) => {
    const r = await rpc(key, { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name, arguments: args } });
    expect(r.status).toBe(200);
    return r.body.result as { isError?: boolean; content: { type: string; text: string }[] };
  };

  it("requires an API key", async () => {
    expect((await rpc(undefined, { jsonrpc: "2.0", id: 1, method: "initialize" })).status).toBe(401);
  });

  it("initializes, lists tools and ignores notifications", async () => {
    const { key } = await orgWithEmail();
    const init = await rpc(key, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "t", version: "1" } } });
    expect(init.body.result).toMatchObject({ protocolVersion: "2025-03-26", serverInfo: { name: "rabbitmail" }, capabilities: { tools: expect.anything() } });
    expect((await rpc(key, { jsonrpc: "2.0", method: "notifications/initialized" })).status).toBe(202);
    expect((await rpc(key, { jsonrpc: "2.0", id: 2, method: "ping" })).body.result).toEqual({});

    const list = await rpc(key, { jsonrpc: "2.0", id: 3, method: "tools/list" });
    const names = list.body.result.tools.map((t: any) => t.name);
    for (const n of ["add_domain", "add_domains_bulk", "list_domains", "verify_domain", "list_inboxes", "send_message", "list_threads", "get_thread", "get_domain_reputation"]) {
      expect(names).toContain(n);
    }
    const send = list.body.result.tools.find((t: any) => t.name === "send_message");
    expect(send.inputSchema.required).toEqual(["inbox_id", "to"]);
    expect(send.inputSchema.properties.thread_id).toBeDefined();
    expect((await rpc(key, { jsonrpc: "2.0", id: 4, method: "nope" })).body.error.code).toBe(-32601);
  });

  it("runs the full conversation flow through tools", async () => {
    const { key } = await orgWithEmail();
    const added = JSON.parse((await toolCall(key, "add_domain", { domain: "mcp.io", inbox_usernames: ["zed"], inbox_count: 1 })).content[0].text);
    expect(added.records.length).toBeGreaterThan(0);
    await verifyDomain("mcp.io");

    const inboxes = JSON.parse((await toolCall(key, "list_inboxes", { domain: "mcp.io", dns_verified: true })).content[0].text);
    expect(inboxes.inboxes.map((i: any) => i.email)).toEqual(["zed@mcp.io"]);

    const sent = JSON.parse((await toolCall(key, "send_message", { inbox_id: "zed@mcp.io", to: ["lead@x.com"], subject: "Hello", text: "hi" })).content[0].text);
    const follow = JSON.parse((await toolCall(key, "send_message", { inbox_id: "zed@mcp.io", to: ["lead@x.com"], thread_id: sent.thread_id, text: "again" })).content[0].text);
    expect(follow.thread_id).toBe(sent.thread_id);

    const threads = JSON.parse((await toolCall(key, "list_threads", { domain: "mcp.io", replied: false })).content[0].text);
    expect(threads.threads.map((t: any) => t.thread_id)).toEqual([sent.thread_id]);
    const thread = JSON.parse((await toolCall(key, "get_thread", { thread_id: sent.thread_id })).content[0].text);
    expect(thread.messages).toHaveLength(2);
    const rep = JSON.parse((await toolCall(key, "get_domain_reputation", { domain_id: added.domain_id })).content[0].text);
    expect(rep).toMatchObject({ domain: "mcp.io", status: "ok" });
  });

  it("reports API errors as tool errors and respects key scope", async () => {
    const { key } = await orgWithEmail();
    const r = await toolCall(key, "get_inbox", { inbox_id: "ghost@nowhere.io" });
    expect(r.isError).toBe(true);
    expect(JSON.parse(r.content[0].text).code).toBe("not_found");
    const missing = await toolCall(key, "get_thread", {});
    expect(missing.isError).toBe(true);
    const unknown = await rpc(key, { jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "nope", arguments: {} } });
    expect(unknown.body.error.code).toBe(-32602);

    // A pod-scoped key only sees its own pod through MCP too
    const p1 = (await h.call("POST", "/v0/pods", { key, body: { name: "one" } })).body.pod_id;
    const p2 = (await h.call("POST", "/v0/pods", { key, body: { name: "two" } })).body.pod_id;
    await h.call("POST", "/v0/domains", { key, body: { domain: "p1.io", pod_id: p1, inbox_count: 1 } });
    await h.call("POST", "/v0/domains", { key, body: { domain: "p2.io", pod_id: p2, inbox_count: 1 } });
    const podKey = (await h.call("POST", "/v0/api-keys", { key, body: { name: "p1", pod_id: p1 } })).body.api_key;
    const seen = JSON.parse((await toolCall(podKey, "list_domains", {})).content[0].text);
    expect(seen.domains.map((d: any) => d.domain)).toEqual(["p1.io"]);
  });
});
