import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { migrate, pgDriver, serialized } from "../src/lib/db";
import { MemoryBlob, MemoryBus, MemoryDns, MemoryLimiter, MemoryMailer, MemoryWs } from "../src/lib/memory";
import { DEFAULT_PLANS, type Services } from "../src/lib/services";
import { buildRouter } from "../src/api/routes";
import { fanoutEvent } from "../src/domain/webhooks";
import { buildMime } from "../src/domain/mime";
import { checkPendingDomains } from "../src/domain/domains";
import { processInbound, type InboundEnvelope } from "../src/inbound/process";
import { drainBackground } from "../src/lib/background";
import { drainSendQueue } from "../src/domain/sendQueue";

export const ADMIN = "test-admin-token-0123456789";
export const SHARED = "agents.rabbitmail.test";

export function loadMigrations() {
  const dir = join(__dirname, "..", "db", "migrations");
  return readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .map((f) => ({ name: f, sql: readFileSync(join(dir, f), "utf8") }));
}

export interface Harness {
  s: Services;
  mailer: MemoryMailer;
  blob: MemoryBlob;
  bus: MemoryBus;
  dns: MemoryDns;
  ws: MemoryWs;
  limiter: MemoryLimiter;
  webhookCalls: { url: string; headers: Record<string, string>; body: string }[];
  webhookStatus: { code: number };
  clock: { t: number };
  advance(ms: number): void;
  /** Send everything in the send queue after each call (default true), as a running sender would. */
  autoSend: boolean;
  /** Send what is due in the send queue now (rates ignored); returns how many were attempted. */
  sendQueue(): Promise<number>;
  call(method: string, path: string, opts?: { key?: string; body?: unknown; headers?: Record<string, string> }): Promise<{ status: number; body: any; headers: Record<string, string> }>;
  newOrg(name?: string, plan?: string): Promise<{ orgId: string; key: string }>;
  inbound(raw: Buffer, recipients: string[], verdicts?: Partial<InboundEnvelope["verdicts"]>): Promise<any>;
  composeInbound(opts: { from: string; to: string[]; subject: string; text?: string; html?: string; inReplyTo?: string; references?: string[]; attachments?: { filename: string; content: Buffer }[] }): Promise<Buffer>;
  close(): Promise<void>;
}

export async function harness(opts: { plans?: typeof DEFAULT_PLANS } = {}): Promise<Harness> {
  const pg = new PGlite();
  const db = serialized(pgDriver(pg as any, { strict: true }));
  await migrate(db, loadMigrations());

  const clock = { t: Date.parse("2026-11-20T10:00:00Z") };
  const mailer = new MemoryMailer();
  const blob = new MemoryBlob();
  const bus = new MemoryBus();
  const dns = new MemoryDns();
  const ws = new MemoryWs();
  const limiter = new MemoryLimiter(() => clock.t);
  const webhookCalls: Harness["webhookCalls"] = [];
  const webhookStatus = { code: 200 };
  const fakeFetch = (async (url: string, init: any) => {
    webhookCalls.push({ url: String(url), headers: init.headers, body: init.body });
    return new Response(null, { status: webhookStatus.code });
  }) as unknown as typeof fetch;

  const s: Services = {
    config: {
      stage: "test",
      region: "ap-south-1",
      sharedDomain: SHARED,
      configSetDefault: "rm-default",
      configSetTracked: "rm-tracked",
      sesMessageIdDomain: "ap-south-1.amazonses.com",
      sesTenantsEnabled: false,
      plans: structuredClone(opts.plans ?? DEFAULT_PLANS),
      billing: null,
      reputation: { windowHours: 24, bounce: { minSent: 10, rate: 0.2 }, complaint: { minSent: 10, rate: 0.05 } },
      domainReputation: {
        windowHours: 168,
        minSent: 20,
        alertRates: [0.03, 0.035, 0.04, 0.045],
        banRate: 0.05,
        complaint: { minSent: 500, rate: 0.001 },
      },
      maxMessageBytes: 30 * 1024 * 1024,
      webhookTimeoutMs: 1000,
      requireHttpsWebhooks: false,
      inlineBodyLimitBytes: 64 * 1024,
    },
    db,
    blob,
    mailer,
    bus,
    limiter,
    dns,
    ws,
    fetch: fakeFetch,
    now: () => new Date(clock.t),
    log: (l: string, m: string, d?: unknown) => { if (process.env.TEST_LOG && l === "error") console.error(m, d); },
  };
  // Stand-in for EventBridge → SQS → fanout Lambda.
  bus.onPublish = async (events) => {
    for (const e of events) await fanoutEvent(s, e.id);
  };

  const router = buildRouter();
  let autoSend = true;
  const call: Harness["call"] = async (method, path, o = {}) => {
    const [p, qs] = path.split("?");
    const query = Object.fromEntries(new URLSearchParams(qs ?? ""));
    const headers: Record<string, string> = { ...(o.headers ?? {}) };
    if (o.key) headers.authorization = `Bearer ${o.key}`;
    const res = await router.handle(s, { method, path: p, query, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) }, ADMIN);
    // Background work (event publishing, the send queue) runs after the response; tests look at its results.
    await drainBackground(s);
    if (autoSend) {
      // A test that breaks the database on purpose must still get its answer.
      await drainSendQueue(s).catch(() => undefined);
      await drainBackground(s);
    }
    let body: any = res.body;
    try {
      body = res.body ? JSON.parse(res.body) : null;
    } catch {
      /* text body */
    }
    return { status: res.status, body, headers: res.headers };
  };

  // Shared domain, verified.
  await call("POST", "/admin/shared-domain", { headers: { authorization: `Bearer ${ADMIN}` } });
  mailer.verify(SHARED);
  dns.mx.set(SHARED, [{ exchange: "inbound-smtp.ap-south-1.amazonaws.com", priority: 10 }]);
  await checkPendingDomains(s);

  const sendQueue = async () => {
    const n = await drainSendQueue(s);
    await drainBackground(s);
    return n;
  };
  const h: Harness = {
    s, mailer, blob, bus, dns, ws, limiter, webhookCalls, webhookStatus, clock,
    advance: (ms) => (clock.t += ms),
    get autoSend() {
      return autoSend;
    },
    set autoSend(v: boolean) {
      autoSend = v;
    },
    sendQueue,
    call,
    async newOrg(name = "Acme", plan = "startup") {
      const r = await call("POST", "/admin/organizations", { headers: { authorization: `Bearer ${ADMIN}` }, body: { name, plan } });
      if (r.status !== 201) throw new Error(JSON.stringify(r.body));
      return { orgId: r.body.organization.organization_id, key: r.body.api_key };
    },
    async composeInbound(o) {
      const { raw } = await buildMime({
        from: o.from, to: o.to, cc: [], bcc: [], replyTo: [], subject: o.subject, text: o.text, html: o.html,
        inReplyTo: o.inReplyTo, references: o.references, messageIdDomain: o.from.split("@")[1],
        attachments: (o.attachments ?? []).map((a) => ({ filename: a.filename, content: a.content })),
        date: new Date(clock.t),
      });
      return raw;
    },
    async inbound(raw, recipients, verdicts = {}) {
      const sesId = `in${Math.random().toString(36).slice(2)}`;
      const key = `inbound/${sesId}`;
      await blob.put(key, raw);
      const out = await processInbound(s, {
        sesMessageId: sesId,
        recipients,
        rawKey: key,
        verdicts: { spam: "PASS", virus: "PASS", spf: "PASS", dkim: "PASS", dmarc: "PASS", ...verdicts },
      });
      await drainBackground(s);
      return out;
    },
    close: () => pg.close(),
  };
  return h;
}

/** Bare SES config-set event, as it arrives inside the EventBridge envelope. */
export function sesEvent(type: string, sent: { sesMessageId: string; tags: Record<string, string> }, extra: Record<string, unknown>) {
  return {
    detail: {
      eventType: type,
      mail: { messageId: sent.sesMessageId, tags: Object.fromEntries(Object.entries(sent.tags).map(([k, v]) => [k, [v]])) },
      ...extra,
    },
  };
}
