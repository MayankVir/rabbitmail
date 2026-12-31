/**
 * The API server. In production (RM_DATABASE_URL and AWS keys set) it is bundled to dist/server.mjs
 * and run with node; see the Dockerfile. Locally it runs the full API on http://localhost:3001 without AWS:
 *  - Postgres: PGlite persisted in .rabbitmail/pgdata
 *  - SES: simulated. Sends are "delivered" after a second; mail addressed to a local inbox
 *    loops back through the real inbound pipeline, so agents can email each other.
 *  - POST /local/inbound simulates mail from the outside world.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { migrate, pgDriver, serialized } from "../lib/db";
import { MemoryBlob, MemoryBus, MemoryDns, MemoryLimiter, MemoryMailer, MemoryWs } from "../lib/memory";
import { NodeDns, S3Blob, SesMailer } from "../lib/aws";
import { configFromEnv, type Services } from "../lib/services";
import { loadEnvFile } from "../lib/envFile";
import { postgresDb } from "../lib/postgres";
import { runExclusive, trackJob } from "../lib/dbstats";
import { ensureIndexes } from "../lib/indexes";
import { buildRouter } from "../api/routes";
import { fanoutEvent, processDueDeliveries } from "../domain/webhooks";
import { handleSesEvent } from "../domain/sesEvents";
import { processInbound } from "../inbound/process";
import { buildMime } from "../domain/mime";
import { createOrganization } from "../domain/orgs";
import { ensureSharedDomain, checkPendingDomains } from "../domain/domains";
import { sweepUnpublished } from "../domain/events";
import { sendDueDrafts } from "../domain/drafts";
import { snapshotUsage } from "../domain/metrics";
import { runRetention } from "../domain/retention";
import { loadPlanLimits } from "../domain/limits";
import { evaluateActiveDomains, evaluateActiveOrgs } from "../domain/reputation";
import { runImports } from "../domain/imports";
import { billingSweep } from "../domain/billing";
import { startSender } from "../domain/sendQueue";
import { drainBackground } from "../lib/background";

loadEnvFile(join(process.cwd(), ".env"));

const PORT = Number(process.env.PORT ?? 3001);
const DIR = join(process.cwd(), ".rabbitmail");
const ADMIN = process.env.RM_ADMIN_TOKEN ?? "local-admin-token";
/**
 * RM_ROLE splits the work between containers so slow background work can never stall requests:
 *  - "api": answers requests, runs no scheduled jobs.
 *  - "worker": runs the scheduled jobs (imports, sweeps, webhook retries, usage snapshots, index
 *    builds) and answers only /health.
 *  - "all" (the default, and local dev): both in one process.
 */
const ROLE = (["api", "worker", "all"] as const).find((r) => r === process.env.RM_ROLE?.trim()) ?? "all";
const runsJobs = ROLE !== "api";
mkdirSync(DIR, { recursive: true });

async function main() {
  const useAws = Boolean(process.env.AWS_ACCESS_KEY_ID?.trim() && process.env.AWS_SECRET_ACCESS_KEY?.trim());
  if (!useAws) {
    process.env.RM_SHARED_DOMAIN ??= "agents.localhost.dev";
    process.env.RM_CONFIG_SET_DEFAULT ??= "local-default";
    process.env.RM_CONFIG_SET_TRACKED ??= "local-tracked";
  } else {
    // Every real send has to name a configuration set. The identity default did not,
    // and a send without one never publishes the bounce that the rate is counted from.
    process.env.RM_CONFIG_SET_DEFAULT ??= "rabbitmail";
    process.env.RM_CONFIG_SET_TRACKED ??= "rabbitmail-tracked";
  }
  process.env.RM_ALLOW_HTTP_WEBHOOKS ??= "true";
  const config = configFromEnv();
  process.env.AWS_REGION ??= config.region;
  const databaseUrl = process.env.RM_DATABASE_URL?.trim();
  // PGlite (an in-process Postgres for local dev) is a dev dependency, loaded only without RM_DATABASE_URL:
  // the production image does not install it.
  const db = databaseUrl
    ? postgresDb(databaseUrl)
    : serialized(pgDriver(new (await import("@electric-sql/pglite")).PGlite(join(DIR, "pgdata")) as any));
  const migDir = join(process.cwd(), "db", "migrations");
  await migrate(db, readdirSync(migDir).filter((f) => f.endsWith(".sql")).map((f) => ({ name: f, sql: readFileSync(join(migDir, f), "utf8") })));

  const mailer = useAws
    ? new SesMailer({
        region: config.region,
        accountId: process.env.RM_ACCOUNT_ID ?? "",
        configSets: [config.configSetDefault, config.configSetTracked].filter(Boolean) as string[],
        sharedDomain: config.sharedDomain || undefined,
      })
    : new MemoryMailer();
  const blob = process.env.RM_BUCKET?.trim() ? new S3Blob(process.env.RM_BUCKET.trim()) : new MemoryBlob();
  const bus = new MemoryBus();
  const dns = useAws ? new NodeDns() : new MemoryDns();
  const s: Services = {
    config,
    db,
    blob,
    mailer,
    bus,
    limiter: new MemoryLimiter(),
    dns,
    ws: new MemoryWs(),
    fetch: globalThis.fetch,
    now: () => new Date(),
    log: (level, msg, data) => {
      if (level !== "info" || msg !== "request") console.log(`[${level}] ${msg}`, data ? JSON.stringify(data) : "");
    },
  };
  await loadPlanLimits(s);
  bus.onPublish = async (evs) => {
    for (const e of evs) await fanoutEvent(s, e).catch((err) => console.error("fanout", err));
  };

  if (blob instanceof MemoryBlob) {
    const blobFile = join(DIR, "blobs.json");
    if (existsSync(blobFile)) {
      for (const [k, v] of Object.entries(JSON.parse(readFileSync(blobFile, "utf8")) as Record<string, string>)) blob.objects.set(k, Buffer.from(v, "base64"));
    }
    const persistBlobs = () =>
      writeFileSync(blobFile, JSON.stringify(Object.fromEntries([...blob.objects].map(([k, v]) => [k, v.toString("base64")]))));
    const origPut = blob.put.bind(blob);
    blob.put = async (k, b, ct) => {
      await origPut(k, b, ct);
      persistBlobs();
    };
  }

  if (mailer instanceof MemoryMailer) {
    const origSend = mailer.sendRaw.bind(mailer);
    mailer.sendRaw = async (input) => {
      const out = await origSend(input);
      setTimeout(async () => {
        const recipients = [...input.to, ...input.cc, ...input.bcc];
        await handleSesEvent(s, {
          eventType: "Delivery",
          mail: { messageId: out.sesMessageId, tags: Object.fromEntries(Object.entries(input.tags).map(([k, v]) => [k, [v]])) },
          delivery: { timestamp: new Date().toISOString(), recipients },
        }).catch((e) => console.error("delivery sim", e));
        const local = recipients.filter((r) => r.endsWith(`@${config.sharedDomain}`));
        if (local.length) {
          const raw = Buffer.from(
            input.raw.toString("utf8").replace(/^Message-ID: .*$/im, `Message-ID: <${out.sesMessageId}@${config.sesMessageIdDomain}>`),
          );
          await inbound(raw, local);
        }
      }, 1000);
      return out;
    };
  }

  const inbound = async (raw: Buffer, recipients: string[]) => {
    const sesId = `local${Date.now()}${Math.random().toString(36).slice(2, 8)}`;
    await blob.put(`inbound/${sesId}`, raw);
    return processInbound(s, {
      sesMessageId: sesId,
      recipients,
      rawKey: `inbound/${sesId}`,
      verdicts: { spam: "PASS", virus: "PASS", spf: "PASS", dkim: "PASS", dmarc: "PASS" },
    });
  };

  if (mailer instanceof MemoryMailer && dns instanceof MemoryDns) {
    await ensureSharedDomain(s).catch(() => undefined);
    mailer.identities.set(config.sharedDomain, { selector: "rm1", mailFrom: `mail.${config.sharedDomain}`, verified: true });
    dns.mx.set(config.sharedDomain, [{ exchange: `inbound-smtp.${config.region}.amazonaws.com`, priority: 10 }]);
    await checkPendingDomains(s);
  } else if (config.sharedDomain) {
    await ensureSharedDomain(s).catch((e) => console.error("shared domain", e));
    if (runsJobs) await checkPendingDomains(s).catch((e) => console.error("domain check", e));
  }
  const stateFile = join(DIR, "local.json");
  let state: { api_key?: string; organization_id?: string } = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, "utf8")) : {};
  // Only for the local database. With RM_DATABASE_URL (production) the container disk is wiped on every
  // deploy, so this used to create a new empty "Local Dev" organization on each start.
  if (!state.api_key && !databaseUrl) {
    const r = await createOrganization(s, { name: "Local Dev", plan: "startup" });
    state = { api_key: r.api_key, organization_id: r.organization.organization_id };
    writeFileSync(stateFile, JSON.stringify(state, null, 2));
  }

  // The send queue's sender: in the worker, or here when no separate worker runs. See domain/sendQueue.ts.
  const sender = runsJobs ? startSender(s) : null;

  if (runsJobs) {
    // Scheduled jobs. runExclusive skips a tick while the previous run is still going (overlapping runs
    // once stacked up and swamped the database), and every query inside goes to the jobs' own
    // connection pool, so jobs can never take the connections the API needs. Timings: GET /admin/db/activity.
    setInterval(
      () =>
        runExclusive("minute", async () => {
          await trackJob("sweepUnpublished", () => sweepUnpublished(s)).catch(() => undefined);
          await trackJob("processDueDeliveries", () => processDueDeliveries(s)).catch(() => undefined);
          await trackJob("sendDueDrafts", () => sendDueDrafts(s)).catch(() => undefined);
          await trackJob("billingSweep", () => billingSweep(s)).catch((e) => console.error("billing", e));
          if (useAws) {
            await trackJob("checkPendingDomains", () => checkPendingDomains(s)).catch((e) => console.error("domain check", e));
            await trackJob("evaluateActiveOrgs", () => evaluateActiveOrgs(s)).catch((e) => console.error("reputation", e));
            await trackJob("evaluateActiveDomains", () => evaluateActiveDomains(s)).catch((e) => console.error("domain reputation", e));
          }
        }),
      60_000,
    );
    // Usage is stored per hour, so every 30 minutes is plenty.
    setInterval(() => runExclusive("snapshotUsage", () => snapshotUsage(s)).catch(() => undefined), 30 * 60_000);
    // Old idempotency keys and webhook delivery records, and the email content copied into old events.
    // Nothing metrics or analytics read is deleted. See domain/retention.ts.
    const retention = () => runExclusive("retention", () => runRetention(s)).catch((e) => console.error("retention", e));
    setTimeout(retention, 5 * 60_000);
    setInterval(retention, 60 * 60_000);
    // Indexes the busy queries need, built in the background without blocking writes. See lib/indexes.ts.
    void runExclusive("ensureIndexes", () => ensureIndexes(s)).catch((e) => console.error("indexes", e));
    // Imports run in their own loop: a step can take most of a minute and must not hold up the rest.
    let importing = false;
    setInterval(async () => {
      if (importing) return;
      importing = true;
      try {
        while ((await trackJob("runImports", () => runImports(s, { budgetMs: 45_000 }))).ran) {
          /* keep going while there is work */
        }
      } catch (e) {
        console.error("imports", e);
      } finally {
        importing = false;
      }
    }, 15_000);
  }

  const router = buildRouter();
  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", `http://localhost:${PORT}`);
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = chunks.length ? Buffer.concat(chunks).toString("utf8") : undefined;
    const headers = Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(",") : v]));

    if (url.pathname === "/local/inbound" && req.method === "POST") {
      try {
        const b = JSON.parse(body ?? "{}");
        const { raw } = await buildMime({
          from: b.from ?? "someone@example.com", to: [].concat(b.to), cc: [], bcc: [], replyTo: [], subject: b.subject ?? "(no subject)",
          text: b.text, html: b.html, inReplyTo: b.in_reply_to, references: b.in_reply_to ? [b.in_reply_to] : [], messageIdDomain: "example.com",
        });
        const r = await inbound(raw, [].concat(b.to));
        res.writeHead(200, { "content-type": "application/json", "access-control-allow-origin": "*" }).end(JSON.stringify(r));
      } catch (e: any) {
        res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ message: String(e?.message ?? e) }));
      }
      return;
    }
    // A worker takes no traffic; it answers /health only, for the container health check.
    if (ROLE === "worker" && url.pathname !== "/health") return void res.writeHead(404).end();
    const out = await router.handle(s, { method: req.method ?? "GET", path: url.pathname, query: Object.fromEntries(url.searchParams), headers, body }, ADMIN);
    res.writeHead(out.status, out.headers).end(out.body);
  };
  const server = createServer((req, res) => {
    // Anything that escapes (a client that hung up mid-body, a bad URL) answers this request only;
    // it must never become an unhandled rejection that takes the whole server down.
    handle(req, res).catch((e) => {
      console.error(JSON.stringify({ level: "error", msg: "request failed", error: String(e?.stack ?? e) }));
      if (!res.headersSent && !res.destroyed) res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ name: "ServerError", code: "internal_error", message: "Internal server error" }));
    });
  }).listen(PORT, () => {
    console.log(`\nRabbitMail API  http://localhost:${PORT}`);
    console.log(`Database        ${databaseUrl ? "Postgres (RM_DATABASE_URL)" : "local"}`);
    console.log(`Role            ${ROLE}${runsJobs ? " (runs scheduled jobs)" : " (no scheduled jobs)"}`);
    console.log(`SES             ${useAws ? `real (${config.region})` : "simulated"}`);
    console.log(`Shared domain   ${config.sharedDomain}`);
    if (state.api_key) console.log(`API key         ${state.api_key}`);
    // Never print the real admin token: in production these lines go to the container logs.
    console.log(`Admin token     ${databaseUrl ? "(set from RM_ADMIN_TOKEN)" : ADMIN}\n`);
  });

  // On deploy the container is stopped with SIGTERM: stop taking requests, let sends and requests in
  // progress finish, publish pending events, then exit. Anything unfinished is safe in the database
  // (queued mail, unpublished events) and is picked up by the next process.
  let stopping = false;
  const shutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.log(JSON.stringify({ level: "info", msg: "shutting down", signal }));
    const force = setTimeout(() => process.exit(0), 25_000);
    force.unref();
    await new Promise<void>((r) => server.close(() => r()));
    await sender?.stop().catch(() => undefined);
    await drainBackground(s).catch(() => undefined);
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

// Log and keep serving: one stray rejection must not restart the container and drop every request.
process.on("unhandledRejection", (e: any) => console.error(JSON.stringify({ level: "error", msg: "unhandled rejection", error: String(e?.stack ?? e) })));
process.on("uncaughtException", (e: any) => console.error(JSON.stringify({ level: "error", msg: "uncaught exception", error: String(e?.stack ?? e) })));

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
