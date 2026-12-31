import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { harness, type Harness } from "./helpers";

let h: Harness;
beforeEach(async () => {
  h = await harness();
});
afterEach(async () => {
  await h.close();
});

const batch = (key: string, messages: unknown[], headers: Record<string, string> = {}) =>
  h.call("POST", "/v0/messages/send-batch", { key, body: { messages }, headers });

async function setup(plan = "startup") {
  const { key, orgId } = await h.newOrg("Poko", plan);
  const a = (await h.call("POST", "/v0/inboxes", { key, body: { username: "anna" } })).body.inbox_id as string;
  const b = (await h.call("POST", "/v0/inboxes", { key, body: { username: "bob" } })).body.inbox_id as string;
  return { key, orgId, a, b };
}

describe("send batch", () => {
  it("queues new emails, follow-ups and replies from several inboxes in one transaction, and reports rejects per message", async () => {
    const { key, orgId, a, b } = await setup();
    const first = (await h.call("POST", `/v0/inboxes/${a}/messages/send`, { key, body: { to: "lead1@x.test", subject: "Intro", text: "hi" } })).body;
    const replyIn = await h.inbound(await h.composeInbound({ from: "lead2@x.test", to: [b], subject: "Question", text: "?" }), [b]);
    const inboundId = (await h.s.db.one<any>("SELECT id FROM messages WHERE direction = 'inbound' AND inbox_id = (SELECT id FROM inboxes WHERE address = $1)", [b])).id;
    expect(replyIn.stored).toBe(1);
    await h.s.db.exec("INSERT INTO suppressions (org_id, address, reason) VALUES ($1::uuid, 'gone@x.test', 'bounce')", [orgId]);
    await h.sendQueue();
    h.autoSend = false;

    let txs = 0;
    const tx = h.s.db.tx.bind(h.s.db);
    h.s.db.tx = ((fn: any) => (txs++, tx(fn))) as typeof h.s.db.tx;
    const r = await batch(key, [
      { inbox_id: a, to: ["n1@x.test"], subject: "Hello 1", text: "one", metadata: { campaign_id: "spring" } },
      { inbox_id: b, to: "n2@x.test", subject: "Hello 2", html: "<p>two</p>" },
      { inbox_id: a, thread_id: first.thread_id, to: "lead1@x.test", text: "following up" },
      { inbox_id: b, reply_to_message_id: inboundId, text: "answer" },
      { inbox_id: a, to: ["gone@x.test"], subject: "x", text: "x" }, // suppressed
      { inbox_id: a, subject: "no recipients", text: "x" },
      { inbox_id: "nobody@nowhere.test", to: "n3@x.test", text: "x" },
      { to: "n4@x.test", text: "x" },
    ]);
    h.s.db.tx = tx;
    expect(r.status).toBe(202);
    expect(txs).toBe(1); // every accepted message saved in one transaction
    expect(r.body).toMatchObject({ status: "queued", queued: 4, rejected: 4 });
    expect(r.body.results.map((x: any) => [x.index, x.status, x.error?.code])).toEqual([
      [0, "queued", undefined],
      [1, "queued", undefined],
      [2, "queued", undefined],
      [3, "queued", undefined],
      [4, "rejected", "recipient_suppressed"],
      [5, "rejected", "validation_error"],
      [6, "rejected", "not_found"],
      [7, "rejected", "validation_error"],
    ]);
    const [n1, , followUp, reply] = r.body.results;
    expect(n1.metadata).toMatchObject({ campaign_id: "spring" });
    expect(followUp.thread_id).toBe(first.thread_id);
    const replyMsg = await h.s.db.one<any>("SELECT thread_id, to_addrs, subject, in_reply_to FROM messages WHERE id = $1::uuid", [reply.message_id]);
    expect(replyMsg).toMatchObject({ to_addrs: ["lead2@x.test"], subject: "Re: Question" });
    expect(replyMsg.in_reply_to).toBeTruthy();

    expect(await h.sendQueue()).toBe(4);
    const statuses = await h.s.db.query<any>("SELECT status FROM messages WHERE id = ANY($1::uuid[])", [r.body.results.slice(0, 4).map((x: any) => x.message_id)]);
    expect(statuses.map((x) => x.status)).toEqual(["sent", "sent", "sent", "sent"]);
  });

  it("counts the whole batch against the daily quota", async () => {
    const { key, a } = await setup("free"); // 100 a day
    const forty = (p: string) => Array.from({ length: 40 }, (_, i) => `${p}${i}@x.test`);
    const r = await batch(key, [
      { inbox_id: a, to: forty("a"), text: "1" },
      { inbox_id: a, to: forty("b"), text: "2" },
      { inbox_id: a, to: forty("c"), text: "3" },
    ]);
    expect(r.status).toBe(202);
    expect(r.body.results.map((x: any) => x.status)).toEqual(["queued", "queued", "rejected"]);
    expect(r.body.results[2].error.code).toBe("send_limit_exceeded");
  });

  it("saves nothing and leaves no files when the batch cannot be saved; the same request can be repeated", async () => {
    const { key, a } = await setup();
    const blobsBefore = h.blob.objects.size;
    const tx = h.s.db.tx.bind(h.s.db);
    h.s.db.tx = (async () => {
      throw new Error("boom");
    }) as typeof h.s.db.tx;
    const messages = [
      { inbox_id: a, to: "x1@x.test", text: "1" },
      { inbox_id: a, to: "x2@x.test", text: "2" },
    ];
    const failed = await batch(key, messages, { "idempotency-key": "batch-1" });
    h.s.db.tx = tx;
    expect(failed.status).toBe(500);
    expect((await h.s.db.one<any>("SELECT count(*)::int AS n FROM messages WHERE direction = 'outbound'")).n).toBe(0);
    expect(h.blob.objects.size).toBe(blobsBefore);

    const ok = await batch(key, messages, { "idempotency-key": "batch-1" });
    expect(ok.status).toBe(202);
    expect(ok.body.queued).toBe(2);
    const again = await batch(key, messages, { "idempotency-key": "batch-1" });
    expect(again.body.results.map((x: any) => x.message_id)).toEqual(ok.body.results.map((x: any) => x.message_id));
    expect((await h.s.db.one<any>("SELECT count(*)::int AS n FROM messages WHERE direction = 'outbound'")).n).toBe(2);
  });

  it("refuses more than 100 messages, and is available as the send_messages_batch MCP tool", async () => {
    const { key, a } = await setup();
    const tooMany = await batch(key, Array.from({ length: 101 }, (_, i) => ({ inbox_id: a, to: `t${i}@x.test`, text: "x" })));
    expect(tooMany.status).toBe(400);

    const r = await h.call("POST", "/mcp", {
      key,
      body: {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "send_messages_batch",
          arguments: { idempotency_key: "mcp-1", messages: Array.from({ length: 30 }, (_, i) => ({ inbox_id: a, to: [`m${i}@x.test`], subject: `Hi ${i}`, text: "hello" })) },
        },
      },
    });
    expect(r.body.result.isError).toBeFalsy();
    const out = JSON.parse(r.body.result.content[0].text);
    expect(out).toMatchObject({ status: "queued", queued: 30, rejected: 0 });
    const tools = (await h.call("POST", "/mcp", { key, body: { jsonrpc: "2.0", id: 2, method: "tools/list" } })).body.result.tools;
    expect(tools.find((t: any) => t.name === "send_messages_batch").inputSchema.properties.messages.maxItems).toBe(100);
  });
});
