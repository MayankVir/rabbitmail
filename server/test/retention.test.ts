import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { harness, type Harness } from "./helpers";
import { RETENTION, runRetention } from "../src/domain/retention";
import { createSender } from "../src/domain/sendQueue";

let h: Harness;
beforeEach(async () => {
  h = await harness();
});
afterEach(async () => {
  await h.close();
});

const DAY = 86_400_000;
const ago = (ms: number) => new Date(Date.now() - ms);

describe("retention", () => {
  it("clears old bookkeeping in batches, slims old event payloads and keeps everything recent", async () => {
    h.clock.t = Date.now(); // rows below use the database's now() for "recent"
    const { key, orgId } = await h.newOrg();
    const webhook = (await h.call("POST", "/v0/webhooks", { key, body: { url: "https://h.example.com", event_types: ["message.sent"] } })).body.webhook_id as string;
    expect(webhook).toBeTruthy();

    for (let i = 0; i < 7; i++) {
      await h.s.db.exec("INSERT INTO idempotency_keys (org_id, key, request_hash, created_at) VALUES ($1::uuid, $2, 'h', $3::timestamptz)", [orgId, `old${i}`, ago(2 * DAY)]);
      await h.s.db.exec(
        "INSERT INTO webhook_deliveries (webhook_id, event_id, status, updated_at) VALUES ($1::uuid, $2, 'succeeded', $3::timestamptz)",
        [webhook, `ev_old${i}`, ago(40 * DAY)],
      );
    }
    await h.s.db.exec("INSERT INTO idempotency_keys (org_id, key, request_hash) VALUES ($1::uuid, 'fresh', 'h')", [orgId]);
    await h.s.db.exec("INSERT INTO webhook_deliveries (webhook_id, event_id, status) VALUES ($1::uuid, 'ev_fresh', 'succeeded')", [webhook]);
    const inbox = (await h.call("POST", "/v0/inboxes", { key, body: { username: "amy" } })).body.inbox_id as string;
    const msg = (await h.call("POST", `/v0/inboxes/${inbox}/messages/send`, { key, body: { to: "b@y.test", subject: "Hi", text: "x" } })).body.message_id;
    await h.s.db.exec(
      `INSERT INTO send_dead_letters (message_id, org_id, priority, envelope, attempts, error_code, error_message, failed_at)
       VALUES ($3::uuid, $1::uuid, 1, '{}', 9, 'x', 'x', $2::timestamptz), ($3::uuid, $1::uuid, 1, '{}', 9, 'x', 'x', now())`,
      [orgId, ago(31 * DAY), msg],
    );

    const big = { message: { message_id: "m1", inbox_id: "a@x.test", thread_id: "t1", from: "a@x.test", to: ["b@y.test"], subject: "Hi", text: "x".repeat(5000), headers: { a: "b" } }, thread: { thread_id: "t1" } };
    const bounce = { ...big, bounce: { type: "Permanent", recipients: ["b@y.test"] } };
    for (let i = 0; i < 5; i++) {
      await h.s.db.exec(
        "INSERT INTO events (id, org_id, event_type, payload, created_at) VALUES ($1, $2::uuid, 'message.received', $3::jsonb, $4::timestamptz)",
        [`evt_old_${i}`, orgId, big, ago((20 + i) * DAY)],
      );
    }
    await h.s.db.exec("INSERT INTO events (id, org_id, event_type, payload, created_at) VALUES ('evt_bounce', $1::uuid, 'message.bounced', $2::jsonb, $3::timestamptz)", [orgId, bounce, ago(30 * DAY)]);
    await h.s.db.exec("INSERT INTO events (id, org_id, event_type, payload, created_at) VALUES ('evt_domain', $1::uuid, 'domain.verified', $2::jsonb, $3::timestamptz)", [orgId, { domain: { domain: "x.test" } }, ago(30 * DAY)]);
    await h.s.db.exec("INSERT INTO events (id, org_id, event_type, payload) VALUES ('evt_new', $1::uuid, 'message.received', $2::jsonb)", [orgId, big]);

    const opts = { ...RETENTION, batch: 3, maxBatches: 10 };
    const r = await runRetention(h.s, opts);
    expect(r).toMatchObject({ idempotency_keys: 7, webhook_deliveries: 7, dead_letters: 1, events_trimmed: 6 });

    expect((await h.s.db.query<any>("SELECT key FROM idempotency_keys WHERE org_id = $1::uuid", [orgId])).map((x) => x.key)).toEqual(["fresh"]);
    expect((await h.s.db.query<any>("SELECT event_id FROM webhook_deliveries WHERE event_id LIKE 'ev\\_%'")).map((x) => x.event_id)).toEqual(["ev_fresh"]);
    expect((await h.s.db.one<any>("SELECT count(*)::int AS n FROM send_dead_letters")).n).toBe(1);

    const payload = async (id: string) => (await h.s.db.one<any>("SELECT payload FROM events WHERE id = $1", [id])).payload;
    expect(await payload("evt_old_0")).toEqual({ trimmed: true, message: { message_id: "m1", inbox_id: "a@x.test", thread_id: "t1", from: "a@x.test", to: ["b@y.test"], subject: "Hi" } });
    expect((await payload("evt_bounce")).bounce).toEqual({ type: "Permanent", recipients: ["b@y.test"] }); // reputation reads it
    expect(await payload("evt_domain")).toEqual({ domain: { domain: "x.test" } });
    expect((await payload("evt_new")).message.text).toHaveLength(5000);

    // Resumes from its marker: nothing left to do, and the activity feed still summarizes old events.
    expect(await runRetention(h.s, opts)).toEqual({ idempotency_keys: 0, webhook_deliveries: 0, dead_letters: 0, events_trimmed: 0 });
    const feed = await h.call("GET", `/v0/events?start=${ago(40 * DAY).toISOString()}&limit=50`, { key });
    expect(feed.status).toBe(200);
    expect(feed.body.events.find((e: any) => e.event_id === "evt_old_0").summary).toBe("a@x.test · Hi · b@y.test");
  });
});

describe("MCP bulk sending", () => {
  async function orgWithInbox() {
    const { key } = await h.newOrg("Poko", "startup");
    const inbox = (await h.call("POST", "/v0/inboxes", { key, body: { username: "bulk" } })).body.inbox_id as string;
    return { key, inbox };
  }

  it("queues a JSON-RPC batch of sends, answers in order, and sends every one", async () => {
    const { key, inbox } = await orgWithInbox();
    h.autoSend = false;
    const batch = Array.from({ length: 20 }, (_, i) => ({
      jsonrpc: "2.0",
      id: i + 1,
      method: "tools/call",
      params: { name: "send_message", arguments: { inbox_id: inbox, to: [`lead${i}@x.test`], subject: `Hi ${i}`, text: "hello" } },
    }));
    const r = await h.call("POST", "/mcp", { key, body: batch });
    expect(r.status).toBe(200);
    expect(r.body.map((x: any) => x.id)).toEqual(batch.map((b) => b.id));
    const results = r.body.map((x: any) => {
      expect(x.result.isError).toBeFalsy();
      return JSON.parse(x.result.content[0].text);
    });
    expect(results.every((x: any) => x.status === "queued")).toBe(true);
    expect((await h.s.db.one<any>("SELECT count(*)::int AS n FROM send_queue")).n).toBe(20);

    const sender = createSender(h.s, { rate: 100 });
    for (let i = 0; i < 10 && (await h.s.db.one<any>("SELECT count(*)::int AS n FROM send_queue")).n > 0; i++) {
      await sender.tick();
      await sender.settle();
    }
    const statuses = await h.s.db.query<any>("SELECT status FROM messages WHERE id = ANY($1::uuid[])", [results.map((x: any) => x.message_id)]);
    expect(statuses.map((x) => x.status)).toEqual(Array(20).fill("sent"));
  });

  it("answers a database blip with a retryable tool error, not a failed request", async () => {
    const { key, inbox } = await orgWithInbox();
    await h.call("POST", "/mcp", { key, body: { jsonrpc: "2.0", id: 1, method: "ping" } }); // the API key is now cached
    const orig = h.s.db.query;
    h.s.db.query = async () => {
      throw Object.assign(new Error("canceling statement due to statement timeout"), { code: "57014" });
    };
    try {
      const r = await h.call("POST", "/mcp", {
        key,
        body: { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "list_threads", arguments: { inbox_id: inbox } } },
      });
      expect(r.status).toBe(200);
      expect(r.body.result.isError).toBe(true);
      expect(JSON.parse(r.body.result.content[0].text)).toMatchObject({ code: "service_unavailable", retryable: true, retry_after_sec: 5 });
    } finally {
      h.s.db.query = orig;
    }
  });
});
