/**
 * Copies a whole AgentMail account into an organization: pods, domains, inboxes, allow/block
 * lists, webhooks (created disabled), every message with its raw source and attachments (sent,
 * received, spam, blocked and trash), threads as AgentMail grouped them, drafts, bounce
 * suppressions and metrics history. Nothing is sent and no webhook fires for imported mail.
 *
 * Phases: setup → history (one inbox at a time, one page at a time) → verify → done.
 * Each worker tick holds a lease on one import and stops at a time budget, saving its place
 * (page token per inbox), so imports survive restarts and deploys. Every copied record lands in
 * import_id_map first-write-wins, so any step can be repeated safely. A catch-up sync re-runs
 * setup and history for mail newer than the last run.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { simpleParser, type AddressObject, type ParsedMail } from "mailparser";
import type { Services } from "../../lib/services";
import type { Db } from "../../lib/db";
import { ApiError } from "../../lib/errors";
import { uuid } from "../../lib/ids";
import { domainOf, isValidLocalPart, parseMailbox, uniqueAddresses } from "../../lib/addresses";
import { open } from "../../lib/secretBox";
import type { Auth } from "../auth";
import { authForOrg } from "../internalAuth";
import { planOf } from "../orgs";
import { htmlToText, makePreview, SEARCH_TEXT_CHARS } from "../mime";
import { upsertPod } from "../metadata";
import { createDomain } from "../domains";
import { createWebhook } from "../webhooks";
import { createDraft } from "../drafts";
import { DELIVERABLE_EVENT_TYPES } from "../events";
import { extractReplyHtml, extractReplyText } from "../../inbound/replyExtract";
import { discardStep } from "./discard";
import { agentmail, SourceError, SourceRateLimited, type AgentMailClient, type AmMessage } from "./agentmail";

export const SOURCE = "agentmail";
const LEASE_SEC = 300;
const MAX_FAILURES_KEPT = 100;
/** Catch-up runs re-list a margin before the last run, to cover clock skew and late arrivals. */
const SYNC_MARGIN_MS = 24 * 3600 * 1000;

export interface ImportRow {
  id: string;
  org_id: string;
  source: string;
  api_base: string;
  secret_enc: string | null;
  key_hint: string | null;
  options: ImportOptions;
  status: string;
  phase: string;
  sync_after: string | null;
  sync_count: number;
  report: Record<string, any>;
  error: string | null;
  lease_until: string | null;
  next_run_at: string | null;
  created_at: string;
  updated_at: string;
  started_at: string;
  finished_at: string | null;
  /** Where this run writes. Null for imports made before staging existed (they wrote directly). */
  staging_org_id: string | null;
  applied_at: string | null;
}

export interface ImportOptions {
  /** Only these source inboxes (addresses). Default: all. */
  inboxes?: string[];
  drafts?: boolean;
  webhooks?: boolean;
  lists?: boolean;
}

interface Ctx {
  s: Services;
  a: Auth;
  imp: ImportRow;
  am: AgentMailClient;
  deadline: number;
  /** The organization the import is for. ctx.imp.org_id is where this run writes (its staging org). */
  target: string;
  /** Domains that failed in this setup run → why. */
  domainErrors?: Map<string, string>;
}

/* ------------------------------------------------------------------ */
/* Id map                                                              */
/* ------------------------------------------------------------------ */

export async function mapGet(db: Db, orgId: string, kind: string, sourceId: string): Promise<string | null> {
  const r = await db.one<{ target_id: string }>(
    `SELECT target_id FROM import_id_map
      WHERE org_id IN ($1::uuid, (SELECT staging_for FROM organizations WHERE id = $1::uuid))
        AND source = $2 AND kind = $3 AND source_id = $4
      LIMIT 1`,
    [orgId, SOURCE, kind, sourceId],
  );
  return r?.target_id ?? null;
}

async function mapPut(db: Db, imp: ImportRow, kind: string, sourceId: string, targetId: string) {
  await db.exec(
    `INSERT INTO import_id_map (org_id, source, kind, source_id, target_id, import_id)
     VALUES ($1::uuid, $2, $3, $4, $5, $6::uuid) ON CONFLICT DO NOTHING`,
    [imp.org_id, SOURCE, kind, sourceId, targetId, imp.id],
  );
}

/* ------------------------------------------------------------------ */
/* Worker                                                              */
/* ------------------------------------------------------------------ */

/** Claim one runnable import and work on it until the budget runs out. */
export async function runImports(s: Services, opts: { budgetMs?: number } = {}) {
  const started = Date.now();
  const budget = opts.budgetMs ?? 45_000;
  const imp = await s.db.one<ImportRow>(
    `UPDATE imports SET lease_until = now() + make_interval(secs => $1::int), updated_at = now()
      WHERE id = (
        SELECT id FROM imports
         WHERE status IN ('running', 'discarding') AND (lease_until IS NULL OR lease_until < now())
           AND (next_run_at IS NULL OR next_run_at <= now())
         ORDER BY updated_at LIMIT 1
         FOR UPDATE SKIP LOCKED)
      RETURNING *`,
    [LEASE_SEC],
  );
  // Keys are held only as long as they are useful: 30 days after an import completed.
  await s.db.exec(
    "UPDATE imports SET secret_enc = NULL WHERE secret_enc IS NOT NULL AND status IN ('completed', 'failed', 'cancelled') AND updated_at < now() - interval '30 days'",
  );
  if (!imp) return { ran: null };
  try {
    if (imp.status === "discarding") await discardStep(s, imp, started + budget);
    else await step(s, imp, started + budget);
  } catch (e: any) {
    await failOrRetry(s, imp, e);
  } finally {
    await s.db.exec("UPDATE imports SET lease_until = NULL, updated_at = now() WHERE id = $1::uuid", [imp.id]);
  }
  return { ran: imp.id };
}

/**
 * The importer shares the database pool with live API traffic. However wide it copies from
 * AgentMail, it uses at most IMPORT_DB_SLOTS connections at a time (across all imports), so the
 * rest of the pool stays free for customers. Re-entrant: a call made while holding a slot (inside
 * a transaction, say) doesn't take a second one.
 */
const IMPORT_DB_SLOTS = Number(process.env.RM_IMPORT_DB_SLOTS ?? 3);
const slotHeld = new AsyncLocalStorage<true>();
let slotsInUse = 0;
const slotWaiters: (() => void)[] = [];

async function withSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (slotHeld.getStore()) return fn();
  if (slotsInUse >= IMPORT_DB_SLOTS) await new Promise<void>((resolve) => slotWaiters.push(resolve));
  else slotsInUse++;
  try {
    return await slotHeld.run(true, fn);
  } finally {
    const next = slotWaiters.shift();
    if (next) next();
    else slotsInUse--;
  }
}

export function limitedDb(db: Db): Db {
  return {
    query: (sql, params) => withSlot(() => db.query(sql, params)),
    one: (sql, params) => withSlot(() => db.one(sql, params)),
    exec: (sql, params) => withSlot(() => db.exec(sql, params)),
    tx: (fn) => withSlot(() => db.tx(fn)),
  };
}

/** The pool had no free connection in time: transient, try again shortly. */
export function isPoolTimeout(e: any) {
  return /timeout exceeded when trying to connect|Connection terminated due to connection timeout/i.test(String(e?.message ?? e));
}

/** Our provider's control-plane APIs allow about one domain registration per second. */
export function isThrottle(e: any) {
  return /throttl|toomanyrequests/i.test(String(e?.name ?? "")) || /rate exceeded|too many requests|throttl/i.test(String(e?.message ?? ""));
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
let lastDomainCreate = 0;

/** Space domain registrations out and retry when throttled anyway. */
async function throttled<T>(fn: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const wait = lastDomainCreate + 1200 - Date.now();
    if (wait > 0) await pause(wait);
    lastDomainCreate = Date.now();
    try {
      return await fn();
    } catch (e) {
      if (!isThrottle(e) || attempt >= 6) throw e;
      await pause(1500 * attempt);
    }
  }
}

async function failOrRetry(s: Services, imp: ImportRow, e: any) {
  if (isPoolTimeout(e)) {
    await s.db.exec("UPDATE imports SET next_run_at = now() + interval '15 seconds' WHERE id = $1::uuid", [imp.id]);
    return;
  }
  if (isThrottle(e)) {
    // Not a failure: progress is kept (each finished domain is recorded), so just come back shortly.
    await s.db.exec("UPDATE imports SET next_run_at = now() + interval '20 seconds', error = $2 WHERE id = $1::uuid", [
      imp.id,
      "Setting up domains takes a moment: registrations are paced. Continuing automatically.",
    ]);
    return;
  }
  if (e instanceof SourceRateLimited) {
    await s.db.exec("UPDATE imports SET next_run_at = now() + make_interval(secs => $2::int), error = $3 WHERE id = $1::uuid", [
      imp.id,
      e.retryAfterSec,
      e.message,
    ]);
    return;
  }
  if (e instanceof SourceError && (e.status === 401 || e.status === 403)) {
    await s.db.exec("UPDATE imports SET status = 'paused', error = $2 WHERE id = $1::uuid", [
      imp.id,
      "AgentMail rejected the API key. Resume the import with a valid key.",
    ]);
    return;
  }
  // Anything else: back off and try again; give up after repeated failures.
  const fails = (imp.report?.consecutive_errors ?? 0) + 1;
  s.log("error", "import step failed", { import: imp.id, error: String(e?.stack ?? e) });
  await s.db.exec(
    `UPDATE imports SET error = $2, report = jsonb_set(report, '{consecutive_errors}', to_jsonb($3::int)),
        status = CASE WHEN $3::int >= 10 AND status = 'running' THEN 'failed' ELSE status END,
        next_run_at = now() + make_interval(secs => $4::int)
      WHERE id = $1::uuid`,
    [imp.id, String(e?.message ?? e).slice(0, 1000), fails, Math.min(60 * fails, 900)],
  );
}

async function step(s: Services, imp: ImportRow, deadline: number) {
  if (!imp.secret_enc) throw new Error("No AgentMail key stored. Resume the import with the key.");
  let key: string;
  try {
    key = open(imp.secret_enc);
  } catch {
    await s.db.exec("UPDATE imports SET status = 'paused', error = $2 WHERE id = $1::uuid", [
      imp.id,
      "The stored AgentMail key can no longer be read. Resume the import with the key.",
    ]);
    return;
  }
  // Staged imports write into their hidden staging organization until the user applies them.
  const work = imp.staging_org_id ?? imp.org_id;
  const ctx: Ctx = {
    s: { ...s, db: limitedDb(s.db) },
    a: await authForOrg(s, work),
    imp: { ...imp, org_id: work },
    target: imp.org_id,
    am: agentmail(s, imp.api_base, key),
    deadline,
  };
  let phase = imp.phase;
  while (Date.now() < deadline) {
    if (phase === "setup") {
      await setup(ctx);
      phase = await setPhase(s, imp, "history");
    } else if (phase === "history") {
      const more = await historyStep(ctx);
      if (!more) phase = await setPhase(s, imp, "verify");
    } else if (phase === "verify") {
      if (!(await verify(ctx))) continue;
      await s.db.exec(
        `UPDATE imports SET phase = 'done', status = $2, finished_at = now(), error = NULL,
                report = report - 'consecutive_errors' WHERE id = $1::uuid`,
        // Staged: wait for the user to apply (or discard) it.
        [imp.id, imp.staging_org_id ? "ready" : "completed"],
      );
      return;
    } else {
      return;
    }
    // Paused or cancelled by the user mid-run.
    const cur = await s.db.one<{ status: string }>("SELECT status FROM imports WHERE id = $1::uuid", [imp.id]);
    if (cur?.status !== "running") return;
  }
}

async function setPhase(s: Services, imp: ImportRow, phase: string) {
  await s.db.exec("UPDATE imports SET phase = $2, error = NULL, report = report - 'consecutive_errors' WHERE id = $1::uuid", [imp.id, phase]);
  return phase;
}

async function report(s: Services, imp: ImportRow, patch: Record<string, unknown>) {
  await s.db.exec("UPDATE imports SET report = report || $2::jsonb WHERE id = $1::uuid", [imp.id, patch]);
}

/* ------------------------------------------------------------------ */
/* Setup: pods, domains, inboxes, lists, webhooks                       */
/* ------------------------------------------------------------------ */

async function setup(ctx: Ctx) {
  const { s, a, imp, am } = ctx;
  const orgs = [imp.org_id, ctx.target];
  const opts = imp.options ?? {};
  const notes: string[] = [];

  // Pods.
  const pods = await am.pods().catch(optional);
  for (const p of pods ?? []) {
    if (await mapGet(s.db, imp.org_id, "pod", p.pod_id)) continue;
    try {
      const pod = await upsertPod(s, s.db, imp.org_id, a.org.plan, p.client_id || `agentmail:${p.pod_id}`, p.name, { agentmail_pod_id: p.pod_id });
      await mapPut(s.db, imp, "pod", p.pod_id, pod.id);
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      notes.push(`Pod "${p.name}" was not created: ${e.message}. Its inboxes were imported without a pod.`);
    }
  }
  const podFor = async (amPod?: string | null) => (amPod ? await mapGet(s.db, imp.org_id, "pod", amPod) : null);

  // Custom domains. They start pending here: DNS has to point at us before they send or receive.
  const domains = await am.domains().catch(optional);
  const domainReport: Record<string, unknown>[] = [];
  const domainErrors = new Map<string, string>();
  ctx.domainErrors = domainErrors;
  for (const d of domains ?? []) {
    const name = d.domain.toLowerCase();
    let target = await mapGet(s.db, imp.org_id, "domain", d.domain_id);
    if (!target) {
      const mine = await s.db.one<{ id: string; org_id: string | null }>("SELECT id, org_id FROM domains WHERE name = $1", [name]);
      if (mine && !orgs.includes(mine.org_id ?? "")) {
        domainReport.push({ domain: name, ok: false, error: "Registered by another RabbitMail organization" });
        domainErrors.set(name, "registered by another RabbitMail organization");
        continue;
      }
      try {
        target =
          mine?.id ??
          (await throttled(async () =>
            createDomain(s, a, {
              domain: name,
              inbox_count: 0,
              pod_id: (await podFor(d.pod_id)) ?? undefined,
              feedback_enabled: d.feedback_enabled ?? true,
              inbound_enabled: d.inbound_enabled ?? true,
            }),
          )).domain_id;
      } catch (e) {
        if (!(e instanceof ApiError)) throw e;
        domainReport.push({ domain: name, ok: false, error: e.message });
        domainErrors.set(name, e.message.replace(/\.$/, ""));
        continue;
      }
      await mapPut(s.db, imp, "domain", d.domain_id, target!);
    }
    const row = await s.db.one<{ status: string }>("SELECT status FROM domains WHERE id = $1::uuid", [target]);
    domainReport.push({ domain: name, ok: true, domain_id: target, status: row?.status });
  }

  // Inboxes. Addresses on the customer's domains keep their address; addresses on AgentMail's own
  // domain get the same username on our shared domain (or a close variant when it is taken).
  const ourDomains = new Map(
    (await s.db.query<{ id: string; name: string; pod_id: string | null }>("SELECT id, name, pod_id FROM domains WHERE org_id = ANY($1::uuid[])", [orgs])).map(
      (d) => [d.name, d],
    ),
  );
  const wanted = opts.inboxes?.length ? new Set(opts.inboxes.map((x) => x.toLowerCase())) : null;
  const inboxes = await am.inboxes();
  const inboxReport = { total: 0, created: 0, readdressed: [] as { from: string; to: string }[], failed: [] as { inbox: string; error: string }[] };
  for (const ib of inboxes) {
    const email = (ib.email ?? ib.inbox_id).toLowerCase();
    if (wanted && !wanted.has(email) && !wanted.has(ib.inbox_id.toLowerCase())) continue;
    inboxReport.total++;
    let target = await mapGet(s.db, imp.org_id, "inbox", ib.inbox_id);
    if (!target) {
      try {
        const r = await importInbox(ctx, ib, email, ourDomains, await podFor(ib.pod_id));
        target = r.id;
        inboxReport.created += r.created ? 1 : 0;
        if (r.address !== email) inboxReport.readdressed.push({ from: email, to: r.address });
      } catch (e: any) {
        if (!(e instanceof ApiError)) throw e;
        inboxReport.failed.push({ inbox: email, error: e.message });
        continue;
      }
      await mapPut(s.db, imp, "inbox", ib.inbox_id, target);
    }
    const addr = (await s.db.one<{ address: string }>("SELECT address FROM inboxes WHERE id = $1::uuid", [target]))?.address ?? email;
    await s.db.exec(
      `INSERT INTO import_inboxes (import_id, source_inbox_id, inbox_id, address, status)
       VALUES ($1::uuid, $2, $3::uuid, $4, 'pending')
       ON CONFLICT (import_id, source_inbox_id) DO UPDATE
         SET status = CASE WHEN import_inboxes.status = 'skipped' THEN 'skipped' ELSE 'pending' END,
             page_token = NULL, inbox_id = EXCLUDED.inbox_id, address = EXCLUDED.address, updated_at = now()`,
      [imp.id, ib.inbox_id, target, addr],
    );
  }

  // Allow/block lists, org-wide. AgentMail's "reply" lists have no equivalent here.
  let listEntries = 0;
  if (opts.lists !== false) {
    for (const direction of ["send", "receive", "reply"]) {
      for (const type of ["allow", "block"]) {
        const entries = await am.list(direction, type).catch(optional);
        if (!entries?.length) continue;
        if (direction === "reply") {
          notes.push(`${entries.length} "reply" ${type}-list entries were not copied: RabbitMail has send and receive lists only.`);
          continue;
        }
        for (const e of entries) {
          listEntries += await s.db.exec(
            `INSERT INTO list_entries (org_id, direction, list_type, entry, reason) VALUES ($1::uuid, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
            [imp.org_id, direction, type, e.entry.trim().toLowerCase(), e.reason ?? "Imported from AgentMail"],
          );
        }
      }
    }
  }

  // Webhooks are created switched off with new secrets: turn them on at cutover.
  const webhookReport: Record<string, unknown>[] = [];
  if (opts.webhooks !== false) {
    const hooks = await am.webhooks().catch(optional);
    for (const w of hooks ?? []) {
      let target = await mapGet(s.db, imp.org_id, "webhook", w.webhook_id);
      const types = (w.event_types ?? []).filter((t): t is (typeof DELIVERABLE_EVENT_TYPES)[number] =>
        (DELIVERABLE_EVENT_TYPES as readonly string[]).includes(t),
      );
      const dropped = (w.event_types ?? []).filter((t) => !(types as string[]).includes(t));
      if (!target) {
        const mapped = (await Promise.all((w.inbox_ids ?? []).map((id) => mapGet(s.db, imp.org_id, "inbox", id)))).filter(Boolean) as string[];
        const inboxIds = mapped.length
          ? (await s.db.query<{ address: string }>("SELECT address FROM inboxes WHERE id = ANY($1::uuid[])", [mapped])).map((r) => r.address)
          : [];
        const podIds = (await Promise.all((w.pod_ids ?? []).map((id) => mapGet(s.db, imp.org_id, "pod", id)))).filter(Boolean) as string[];
        try {
          const r = await createWebhook(s, a, {
            url: w.url,
            event_types: types.length ? types : ["message.received"],
            inbox_ids: inboxIds.length ? inboxIds.slice(0, 10) : undefined,
            pod_ids: podIds.length ? podIds.slice(0, 10) : undefined,
            client_id: `agentmail:${w.webhook_id}`,
          });
          target = (r.body as any).webhook_id;
          await s.db.exec("UPDATE webhooks SET enabled = false, updated_at = now() WHERE id = $1::uuid", [target]);
        } catch (e) {
          if (!(e instanceof ApiError)) throw e;
          webhookReport.push({ url: w.url, ok: false, error: e.message });
          continue;
        }
        await mapPut(s.db, imp, "webhook", w.webhook_id, target!);
      }
      webhookReport.push({ url: w.url, ok: true, webhook_id: target, enabled: false, was_enabled: w.enabled, dropped_event_types: dropped });
    }
  }

  // API keys can't be copied (AgentMail never shows a key again): list them for re-creation.
  const keys = await am.apiKeys().catch(optional);

  await report(s, imp, {
    domains: domainReport,
    inboxes: inboxReport,
    list_entries_copied: listEntries,
    webhooks: webhookReport,
    api_keys_to_recreate: (keys ?? []).map((k: any) => ({ name: k.name ?? null, prefix: k.prefix ?? null })),
    notes,
  });
}

/** Resources a plan or key may not have (404/403 on a section): treat as empty, not as a failure. */
function optional(e: unknown): null {
  if (e instanceof SourceError && (e.status === 404 || e.status === 403 || e.status === 400)) return null;
  throw e;
}

async function importInbox(
  ctx: Ctx,
  ib: { inbox_id: string; display_name?: string | null; client_id?: string | null; metadata?: Record<string, unknown> | null },
  email: string,
  ourDomains: Map<string, { id: string; name: string; pod_id: string | null }>,
  podId: string | null,
): Promise<{ id: string; address: string; created: boolean }> {
  const { s, imp, a } = ctx;
  const domain = domainOf(email);
  const own = ourDomains.get(domain);
  let address = email;
  if (!own) {
    if (!isAgentMailDomain(domain)) {
      const why = ctx.domainErrors?.get(domain);
      throw new ApiError(409, "domain_not_imported", `Not created: ${domain} wasn't added${why ? ` (${why})` : ""}`);
    }
    if (!s.config.sharedDomain) throw new ApiError(422, "no_shared_domain", `${email} is on AgentMail's own domain and RabbitMail has no shared domain yet`);
    address = await freeSharedAddress(s, email.slice(0, email.lastIndexOf("@")));
  }
  const existing = await s.db.one<{ id: string; org_id: string; address: string }>("SELECT id, org_id, address FROM inboxes WHERE address = $1", [address]);
  if (existing) {
    if (existing.org_id !== imp.org_id && existing.org_id !== ctx.target) {
      throw new ApiError(409, "inbox_exists", `${address} belongs to another RabbitMail organization`);
    }
    return { id: existing.id, address, created: false };
  }
  const limit = planOf(s, a.org).inboxes;
  if (limit !== null) {
    const c = await s.db.one<{ n: number }>("SELECT count(*)::int AS n FROM inboxes WHERE org_id = ANY($1::uuid[])", [[imp.org_id, ctx.target]]);
    if (c!.n >= limit) throw new ApiError(403, "limit_exceeded", `Your plan allows ${limit} inboxes`);
  }
  const perDomain = planOf(s, a.org).inboxesPerDomain;
  if (own && perDomain !== null) {
    const c = await s.db.one<{ n: number }>("SELECT count(*)::int AS n FROM inboxes WHERE domain_id = $1::uuid", [own.id]);
    if (c!.n >= perDomain) throw new ApiError(403, "limit_exceeded", `Your plan allows ${perDomain} inboxes per domain`);
  }
  const name = ib.display_name ? parseDisplayName(ib.display_name) : null;
  const row = await s.db.one<{ id: string }>(
    `INSERT INTO inboxes (address, org_id, pod_id, domain_id, display_name, client_id, metadata)
     VALUES ($1, $2::uuid, $3::uuid, $4::uuid, $5, $6, $7::jsonb) RETURNING id`,
    [
      address,
      imp.org_id,
      own ? (own.pod_id ?? podId) : podId,
      own?.id ?? null,
      name,
      ib.client_id ?? null,
      { ...(ib.metadata ?? {}), agentmail_inbox_id: ib.inbox_id, ...(address !== email ? { agentmail_address: email } : {}) },
    ],
  );
  return { id: row!.id, address, created: true };
}

/** AgentMail's own sending domains: inboxes there can't keep their address. */
export function isAgentMailDomain(domain: string) {
  return /(^|\.)agentmail\.(to|eu|dev|cc|io)$/.test(domain);
}

function parseDisplayName(v: string) {
  const m = v.match(/^\s*"?([^"<]*?)"?\s*<[^>]+>\s*$/);
  return (m ? m[1] : v).trim().slice(0, 200) || null;
}

async function freeSharedAddress(s: Services, local: string) {
  const base = local.toLowerCase().replace(/\+.*$/, "").replace(/[^a-z0-9._-]/g, "") || "inbox";
  const domain = s.config.sharedDomain;
  for (let i = 0; i < 50; i++) {
    const u = i === 0 ? base : `${base}-${Math.random().toString(36).slice(2, 6)}`;
    if (!isValidLocalPart(u)) continue;
    if (!(await s.db.one("SELECT 1 AS ok FROM inboxes WHERE address = $1", [`${u}@${domain}`]))) return `${u}@${domain}`;
  }
  throw new ApiError(409, "inbox_exists", `No free address for ${local} on ${domain}`);
}

/* ------------------------------------------------------------------ */
/* History                                                             */
/* ------------------------------------------------------------------ */

interface ItemRow {
  import_id: string;
  source_inbox_id: string;
  inbox_id: string | null;
  address: string | null;
  status: string;
  page_token: string | null;
  history_complete: boolean;
  failures: { source_id: string; error: string }[];
}

interface InboxCtx {
  id: string;
  address: string;
  org_id: string;
  pod_id: string | null;
}

/**
 * How many messages are copied at once. AgentMail publishes no number for its API limit, so the
 * importer finds it: it starts moderate, widens after every round without a 429 and halves on one.
 * Spread over up to MAX_LANES inboxes at a time, each copying several threads in parallel.
 * Held in memory per import; after a restart it starts again from WIDTH_START.
 */
const WIDTH_MIN = 4;
const WIDTH_START = 8;
const WIDTH_MAX = 32;
const MAX_LANES = 4;
const widths = new Map<string, number>();

/** Throughput samples ({t: epoch ms, n: messages listed so far}) for the time-left estimate. */
const PROGRESS_WINDOW_MS = 10 * 60_000;
const progress = new Map<string, { t: number; n: number }[]>();

/** One round: one page from each of up to MAX_LANES inboxes, in parallel. Returns false when every inbox is done. */
async function historyStep(ctx: Ctx): Promise<boolean> {
  const { s, imp, am } = ctx;
  const width = widths.get(imp.id) ?? WIDTH_START;
  const lanes = Math.max(1, Math.min(MAX_LANES, Math.round(width / 4)));
  const threads = Math.max(2, Math.ceil(width / lanes));
  const items = await s.db.query<ItemRow>(
    `SELECT * FROM import_inboxes WHERE import_id = $1::uuid AND status IN ('pending', 'messages', 'drafts')
      ORDER BY (status = 'pending'), address LIMIT $2::int`,
    [imp.id, lanes],
  );
  if (!items.length) return false;
  const throttledBefore = am.stats.throttled;
  try {
    await pool(items, lanes, (item) => inboxPage(ctx, item, threads));
  } finally {
    const hit = am.stats.throttled > throttledBefore;
    widths.set(imp.id, hit ? Math.max(WIDTH_MIN, Math.floor(width / 2)) : Math.min(WIDTH_MAX, width + 4));
    await recordProgress(ctx).catch(() => undefined);
  }
  return true;
}

async function recordProgress(ctx: Ctx) {
  const { s, imp } = ctx;
  const row = await s.db.one<{ n: number }>("SELECT coalesce(sum(listed), 0)::int AS n FROM import_inboxes WHERE import_id = $1::uuid", [imp.id]);
  const now = Date.now();
  const seed = (imp.report?.progress as { t: number; n: number }[] | undefined) ?? [];
  const samples = [...(progress.get(imp.id) ?? seed), { t: now, n: row?.n ?? 0 }].filter((x) => now - x.t <= PROGRESS_WINDOW_MS).slice(-40);
  progress.set(imp.id, samples);
  await report(s, imp, { progress: samples });
}

/** One page of one inbox (or its drafts once the messages are done). */
async function inboxPage(ctx: Ctx, item: ItemRow, threads: number): Promise<void> {
  const { s, imp, am } = ctx;
  const inbox = item.inbox_id
    ? await s.db.one<InboxCtx>("SELECT id, address, org_id, pod_id FROM inboxes WHERE id = $1::uuid", [item.inbox_id])
    : null;
  if (!inbox) {
    await setItem(s, item, { status: "failed", error: "The inbox was deleted here" });
    return;
  }

  if (item.status === "pending") {
    await setItem(s, item, { status: "messages", page_token: null });
    item.status = "messages";
  }

  if (item.status === "messages") {
    // Catch-up runs list only recent mail, except for inboxes whose full history was never copied.
    const after = imp.sync_after && item.history_complete ? new Date(Date.parse(imp.sync_after) - SYNC_MARGIN_MS).toISOString() : null;
    const page = await am.messagesPage(item.source_inbox_id, item.page_token, after);
    const tally = { listed: page.items.length, imported: 0, existing: 0, failed: 0, bytes: 0 };
    const failures: { source_id: string; error: string }[] = [];
    // Messages of one thread run in order (threads are created on first sight); threads run in parallel.
    // Already copied (an earlier run of this page): one lookup for the whole page.
    const known = new Set(
      page.items.length
        ? (
            await s.db.query<{ source_id: string }>(
              `SELECT source_id FROM import_id_map
                WHERE org_id IN ($1::uuid, (SELECT staging_for FROM organizations WHERE id = $1::uuid))
                  AND source = $2 AND kind = 'message' AND source_id = ANY($3::text[])`,
              [imp.org_id, SOURCE, page.items.map((m) => m.message_id)],
            )
          ).map((r) => r.source_id)
        : [],
    );
    const byThread = new Map<string, AmMessage[]>();
    for (const m of page.items) {
      if (known.has(m.message_id)) {
        tally.existing++;
        continue;
      }
      byThread.set(m.thread_id, [...(byThread.get(m.thread_id) ?? []), m]);
    }
    await pool([...byThread.values()], threads, async (msgs) => {
      for (const m of msgs) {
        try {
          const r = await importMessage(ctx, inbox, item.source_inbox_id, m, true);
          if (r.created) {
            tally.imported++;
            tally.bytes += r.bytes;
          } else tally.existing++;
        } catch (e: any) {
          if (e instanceof SourceRateLimited || (e instanceof SourceError && (e.status === 401 || e.status === 403)) || isPoolTimeout(e)) throw e;
          tally.failed++;
          failures.push({ source_id: m.message_id, error: String(e?.message ?? e).slice(0, 300) });
        }
      }
    });
    await s.db.exec(
      `UPDATE import_inboxes SET listed = listed + $3, imported = imported + $4, existing = existing + $5, failed = failed + $6,
              bytes = bytes + $7::bigint, page_token = $8, status = $9,
              history_complete = history_complete OR $8::text IS NULL,
              failures = (SELECT coalesce(jsonb_agg(f), '[]'::jsonb) FROM (
                SELECT f FROM jsonb_array_elements(failures || $10::jsonb) f LIMIT ${MAX_FAILURES_KEPT}) x),
              updated_at = now()
        WHERE import_id = $1::uuid AND source_inbox_id = $2`,
      [
        item.import_id,
        item.source_inbox_id,
        tally.listed,
        tally.imported,
        tally.existing,
        tally.failed,
        tally.bytes,
        page.next,
        page.next ? "messages" : imp.options?.drafts === false ? "done" : "drafts",
        JSON.stringify(failures),
      ],
    );
    return;
  }

  // Drafts: few per inbox, done in one go.
  const drafts = await am.drafts(item.source_inbox_id).catch(optional);
  let n = 0;
  for (const d of drafts ?? []) {
    if (await mapGet(s.db, imp.org_id, "draft", d.draft_id)) continue;
    try {
      await importDraft(ctx, inbox, item.source_inbox_id, d.draft_id);
      n++;
    } catch (e: any) {
      if (e instanceof SourceRateLimited) throw e;
      await s.db.exec(
        `UPDATE import_inboxes SET failures = failures || $3::jsonb WHERE import_id = $1::uuid AND source_inbox_id = $2`,
        [item.import_id, item.source_inbox_id, JSON.stringify([{ source_id: `draft:${d.draft_id}`, error: String(e?.message ?? e).slice(0, 300) }])],
      );
    }
  }
  await s.db.exec(
    "UPDATE import_inboxes SET drafts = drafts + $3, status = 'done', updated_at = now() WHERE import_id = $1::uuid AND source_inbox_id = $2",
    [item.import_id, item.source_inbox_id, n],
  );
}

async function setItem(s: Services, item: ItemRow, patch: { status?: string; page_token?: string | null; error?: string }) {
  await s.db.exec(
    `UPDATE import_inboxes SET status = coalesce($3, status), page_token = CASE WHEN $4::boolean THEN $5 ELSE page_token END,
            error = coalesce($6, error), updated_at = now()
      WHERE import_id = $1::uuid AND source_inbox_id = $2`,
    [item.import_id, item.source_inbox_id, patch.status ?? null, "page_token" in patch, patch.page_token ?? null, patch.error ?? null],
  );
}

async function pool<T>(items: T[], size: number, fn: (x: T) => Promise<void>) {
  let next = 0;
  let failed: unknown = null;
  const worker = async () => {
    while (next < items.length && !failed) {
      const x = items[next++];
      try {
        await fn(x);
      } catch (e) {
        failed = e;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
  if (failed) throw failed;
}

function addresses(a: AddressObject | AddressObject[] | undefined): string[] {
  const list = Array.isArray(a) ? a : a ? [a] : [];
  return uniqueAddresses(list.flatMap((x) => x.value.flatMap((v) => (v.group ? v.group : [v]))).map((v) => v.address ?? "").filter(Boolean));
}

function plainAddresses(list: string[] | undefined): string[] {
  const out: string[] = [];
  for (const v of list ?? []) {
    try {
      out.push(parseMailbox(v).address);
    } catch {
      /* skip unparseable */
    }
  }
  return uniqueAddresses(out);
}

const HIDDEN_HEADERS = /^(received|authentication-results|arc-.*|dkim-signature|x-ses-.*|x-amz-.*|return-path|x-original-to|delivered-to)$/i;
function headerMap(p: ParsedMail): Record<string, string> {
  const out: Record<string, string> = {};
  for (const h of p.headerLines ?? []) {
    if (HIDDEN_HEADERS.test(h.key) || out[h.key] !== undefined || Object.keys(out).length >= 60) continue;
    out[h.key] = h.line.slice(h.line.indexOf(":") + 1).trim().slice(0, 2000);
  }
  return out;
}

const bracket = (id: string) => (id.startsWith("<") ? id : `<${id}>`);

/**
 * Copy one message: raw source when AgentMail has it (exact bytes, so headers, Message-ID and
 * attachments are preserved), else rebuilt from the message JSON. Idempotent on the source id
 * and on (inbox, Message-ID).
 */
async function importMessage(
  ctx: Ctx,
  inbox: InboxCtx,
  sourceInbox: string,
  m: AmMessage,
  checked = false,
): Promise<{ created: boolean; bytes: number }> {
  const { s, imp, am } = ctx;
  if (!checked && (await mapGet(s.db, imp.org_id, "message", m.message_id))) return { created: false, bytes: 0 };

  let raw: Buffer | null = null;
  try {
    raw = await am.raw(sourceInbox, m.message_id);
  } catch (e) {
    if (e instanceof SourceRateLimited || !(e instanceof SourceError) || e.status === 401 || e.status === 403) throw e;
  }
  const p = raw ? await simpleParser(raw, { skipImageLinks: true }) : null;
  const full = p ? null : await am.message(sourceInbox, m.message_id);

  const labels = new Set((m.labels ?? []).map((l) => l.toLowerCase()).filter((l) => /^[a-z0-9._:\-/ ]{1,100}$/.test(l)));
  const fromAddr = p ? (addresses(p.from)[0] ?? plainAddresses([m.from])[0]) : plainAddresses([m.from])[0];
  const outbound = labels.has("sent") || (!labels.has("received") && fromAddr === inbox.address);
  labels.add(outbound ? "sent" : "received");

  const rfcRaw = p?.messageId ?? full?.headers?.["Message-ID"] ?? full?.headers?.["message-id"];
  const rfcId = rfcRaw ? bracket(rfcRaw.trim()) : `<agentmail.${m.message_id.replace(/[<>\s]/g, "")}@import.rabbitmail>`;
  const dup = await s.db.one<{ id: string; thread_id: string }>(
    "SELECT id, thread_id FROM messages WHERE inbox_id = $1::uuid AND (rfc_message_id = $2 OR alt_message_id = $2)",
    [inbox.id, rfcId],
  );
  if (dup) {
    await mapPut(s.db, imp, "message", m.message_id, dup.id);
    await mapPut(s.db, imp, "thread", m.thread_id, dup.thread_id);
    return { created: false, bytes: 0 };
  }

  const to = p ? addresses(p.to) : plainAddresses(full?.to ?? m.to);
  const cc = p ? addresses(p.cc) : plainAddresses(full?.cc ?? m.cc);
  const bcc = p ? addresses(p.bcc) : plainAddresses(full?.bcc ?? m.bcc);
  const replyTo = p ? addresses(p.replyTo) : plainAddresses(full?.reply_to);
  const subject = p?.subject ?? full?.subject ?? m.subject ?? null;
  const textBody = p ? (p.text ?? undefined) : (full?.text ?? undefined);
  const html = (p ? p.html || undefined : full?.html) ?? undefined;
  const text = textBody ?? (html ? htmlToText(html) : "");
  const refs = p
    ? [...new Set([...(p.inReplyTo ? [p.inReplyTo] : []), ...(Array.isArray(p.references) ? p.references : p.references ? p.references.split(/\s+/) : [])])]
    : (full?.references ?? []).map(bracket);
  const inReplyTo = p?.inReplyTo ?? (full?.in_reply_to ? bracket(full.in_reply_to) : null);
  const when = new Date(m.timestamp ?? p?.date ?? m.created_at ?? Date.now());

  const id = uuid();
  const prefix = `messages/${imp.org_id}/${id}`;
  const body = {
    text: textBody,
    html,
    extracted_text: extractReplyText(text),
    extracted_html: html ? extractReplyHtml(html) : undefined,
  };
  const atts: { key: string; filename?: string | null; contentType?: string | null; size: number; cid?: string | null; inline: boolean; content: Buffer }[] = [];
  if (p) {
    p.attachments.forEach((x, i) =>
      atts.push({
        key: `${prefix}/att/${i}`,
        filename: x.filename,
        contentType: x.contentType,
        size: x.size ?? x.content.length,
        cid: x.cid,
        inline: x.contentDisposition === "inline",
        content: x.content,
      }),
    );
  } else {
    for (const [i, x] of (full?.attachments ?? []).entries()) {
      const content = await am.attachment(sourceInbox, m.message_id, x.attachment_id);
      atts.push({
        key: `${prefix}/att/${i}`,
        filename: x.filename,
        contentType: x.content_type,
        size: content.length,
        cid: x.content_id,
        inline: x.content_disposition === "inline",
        content,
      });
    }
  }
  await Promise.all([
    raw ? s.blob.put(`${prefix}/raw.eml`, raw, "message/rfc822") : Promise.resolve(),
    s.blob.put(`${prefix}/body.json`, JSON.stringify(body), "application/json"),
    ...atts.map((x) => s.blob.put(x.key, x.content, x.contentType ?? undefined)),
  ]);

  const delivery = ["complained", "bounced", "rejected", "delivered"].find((l) => labels.has(l)) ?? null;
  const lead = outbound ? (to[0] ?? cc[0] ?? null) : fromAddr;
  const meta = { agentmail_message_id: m.message_id, agentmail_thread_id: m.thread_id };
  const sorted = [...labels].sort();
  const size = raw?.length ?? m.size ?? 0;

  const created = await s.db.tx(async (db) => {
    let threadId = await mapGet(db, imp.org_id, "thread", m.thread_id);
    if (threadId && !(await db.one("SELECT 1 AS ok FROM threads WHERE id = $1::uuid", [threadId]))) threadId = null;
    if (!threadId) {
      threadId = (await db.one<{ id: string }>(
        `INSERT INTO threads (org_id, pod_id, inbox_id, subject, last_message_at, metadata, lead_email, created_at)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5::timestamptz, $6::jsonb, $7, $5::timestamptz) RETURNING id`,
        [imp.org_id, inbox.pod_id, inbox.id, subject, when, { agentmail_thread_id: m.thread_id }, lead],
      ))!.id;
      await db.exec(
        `INSERT INTO import_id_map (org_id, source, kind, source_id, target_id, import_id) VALUES ($1::uuid, $2, 'thread', $3, $4, $5::uuid)
         ON CONFLICT (org_id, source, kind, source_id) DO UPDATE SET target_id = EXCLUDED.target_id`,
        [imp.org_id, SOURCE, m.thread_id, threadId, imp.id],
      );
    }
    const pod = (await db.one<{ pod_id: string | null }>("SELECT pod_id FROM threads WHERE id = $1::uuid", [threadId]))!.pod_id;
    const inserted = await db.exec(
      `INSERT INTO messages (id, org_id, pod_id, inbox_id, thread_id, direction, rfc_message_id, from_addr, to_addrs, cc_addrs,
         bcc_addrs, reply_to, subject, preview, labels, in_reply_to, references_ids, headers, size_bytes, raw_key, body_key,
         has_attachments, status, delivery_status, search_tsv, sent_at, created_at, metadata, lead_email)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6, $7, $8, $9::text[], $10::text[], $11::text[], $12::text[],
         $13, $14, $15::text[], $16, $17::text[], $18::jsonb, $19::bigint, $20, $21, $22::boolean, $23, $24,
         to_tsvector('simple', $25), $26::timestamptz, $26::timestamptz, $27::jsonb, $28)
       ON CONFLICT (inbox_id, rfc_message_id) DO NOTHING`,
      [
        id, imp.org_id, pod, inbox.id, threadId, outbound ? "outbound" : "inbound", rfcId, fromAddr ?? "unknown@invalid", to, cc, bcc,
        replyTo, subject, m.preview ?? makePreview(text), sorted, inReplyTo, refs, p ? headerMap(p) : (full?.headers ?? {}), size,
        raw ? `${prefix}/raw.eml` : null, `${prefix}/body.json`, atts.length > 0, outbound ? "sent" : "received", outbound ? delivery : null,
        `${subject ?? ""} ${fromAddr ?? ""} ${text}`.slice(0, SEARCH_TEXT_CHARS), when, meta, lead,
      ],
    );
    if (!inserted) return false;
    for (const x of atts) {
      await db.exec(
        `INSERT INTO attachments (message_id, org_id, filename, content_type, size_bytes, content_id, inline, s3_key)
         VALUES ($1::uuid, $2::uuid, $3, $4, $5::bigint, $6, $7::boolean, $8)`,
        [id, imp.org_id, x.filename ?? null, x.contentType ?? null, x.size, x.cid ?? null, x.inline, x.key],
      );
    }
    await db.exec("SELECT refresh_thread($1::uuid)", [threadId]);
    // Metrics history only: never delivered, already "published".
    const events: [string, number][] = outbound
      ? [["message.sent", Math.max(1, to.length + cc.length + bcc.length)]]
      : [[labels.has("spam") ? "message.received.spam" : "message.received", 1]];
    if (outbound && delivery) events.push([`message.${delivery}`, Math.max(1, to.length)]);
    for (const [type, count] of events) {
      await db.exec(
        `INSERT INTO events (id, org_id, pod_id, inbox_id, event_type, message_id, count, deliver, payload, published_at, created_at)
         VALUES ($1, $2::uuid, $3::uuid, $4::uuid, $5, $6::uuid, $7::int, false, $8::jsonb, now(), $9::timestamptz)
         ON CONFLICT (id) DO NOTHING`,
        [`evt_imp_${id.replace(/-/g, "")}_${type}`, imp.org_id, pod, inbox.id, type, id, count, { event_type: type, imported: true }, when],
      );
    }
    // Never mail an address again that bounced or complained at AgentMail.
    if (outbound && (delivery === "bounced" || delivery === "complained")) {
      for (const addr of to) {
        await db.exec(
          "INSERT INTO suppressions (org_id, address, reason, detail) VALUES ($1::uuid, $2, $3, 'Imported from AgentMail') ON CONFLICT DO NOTHING",
          [imp.org_id, addr, delivery === "bounced" ? "bounce" : "complaint"],
        );
      }
    }
    await db.exec(
      `INSERT INTO import_id_map (org_id, source, kind, source_id, target_id, import_id) VALUES ($1::uuid, $2, 'message', $3, $4, $5::uuid)
       ON CONFLICT DO NOTHING`,
      [imp.org_id, SOURCE, m.message_id, id, imp.id],
    );
    return true;
  });
  if (!created) {
    await s.blob.delete([`${prefix}/raw.eml`, `${prefix}/body.json`, ...atts.map((x) => x.key)]).catch(() => undefined);
    const other = await s.db.one<{ id: string }>("SELECT id FROM messages WHERE inbox_id = $1::uuid AND rfc_message_id = $2", [inbox.id, rfcId]);
    if (other) await mapPut(s.db, imp, "message", m.message_id, other.id);
    return { created: false, bytes: 0 };
  }
  return { created: true, bytes: size };
}

async function importDraft(ctx: Ctx, inbox: InboxCtx, sourceInbox: string, draftId: string) {
  const { s, a, imp, am } = ctx;
  const d = await am.draft(sourceInbox, draftId);
  const attachments = [];
  for (const x of d.attachments ?? []) {
    const content = await am.draftAttachment(sourceInbox, draftId, x.attachment_id);
    attachments.push({
      filename: x.filename ?? undefined,
      content_type: x.content_type ?? undefined,
      content_id: x.content_id ?? undefined,
      inline: x.content_disposition === "inline",
      content: content.toString("base64"),
    });
  }
  const parent = d.in_reply_to ? await mapGet(s.db, imp.org_id, "message", d.in_reply_to) : null;
  const sendAt = d.send_status === "scheduled" && d.send_at && Date.parse(d.send_at) > s.now().getTime() ? d.send_at : null;
  const r = await createDraft(s, a, inbox.address, {
    to: plainAddresses(d.to),
    cc: plainAddresses(d.cc),
    bcc: plainAddresses(d.bcc),
    reply_to: plainAddresses(d.reply_to),
    subject: d.subject ?? undefined,
    text: d.text ?? undefined,
    html: d.html ?? undefined,
    labels: (d.labels ?? []).filter((l) => /^[A-Za-z0-9._:\-/ ]{1,100}$/.test(l)).slice(0, 50),
    attachments: attachments.length ? attachments : undefined,
    send_at: sendAt,
    in_reply_to: parent ?? undefined,
    client_id: `agentmail:${draftId}`,
  });
  await mapPut(s.db, imp, "draft", draftId, (r.body as any).draft_id);
}

/* ------------------------------------------------------------------ */
/* Verify                                                              */
/* ------------------------------------------------------------------ */

/** Retry failed messages once, then compare what was listed with what landed. */
/** Retries each failed message once, then checks the counts. Returns false when it ran out of time (it picks up where it stopped). */
async function verify(ctx: Ctx): Promise<boolean> {
  const { s, imp, am } = ctx;
  const items = await s.db.query<ItemRow & { listed: number; imported: number; existing: number; failed: number; drafts: number; bytes: string }>(
    "SELECT * FROM import_inboxes WHERE import_id = $1::uuid ORDER BY address",
    [imp.id],
  );
  let outOfTime = false;
  for (const it of items) {
    type Failure = { source_id: string; error: string; retried?: boolean };
    const failures: Failure[] = it.failures ?? [];
    if (!it.failed || !it.inbox_id || !failures.some((f) => !f.retried && !f.source_id.startsWith("draft:"))) continue;
    if (Date.now() > ctx.deadline) {
      outOfTime = true;
      break;
    }
    const inbox = await s.db.one<InboxCtx>("SELECT id, address, org_id, pod_id FROM inboxes WHERE id = $1::uuid", [it.inbox_id]);
    if (!inbox) continue;
    const still: Failure[] = [];
    let fixed = 0;
    await pool(failures, 4, async (f) => {
      if (f.retried || f.source_id.startsWith("draft:") || Date.now() > ctx.deadline) {
        still.push(f);
        return;
      }
      try {
        const m = await am.message(it.source_inbox_id, f.source_id);
        await importMessage(ctx, inbox, it.source_inbox_id, m);
        fixed++;
      } catch (e: any) {
        if (e instanceof SourceRateLimited) throw e;
        // Transient on our side: leave it for the next pass rather than giving up on it.
        if (isPoolTimeout(e)) still.push(f);
        else still.push({ source_id: f.source_id, error: String(e?.message ?? e).slice(0, 300), retried: true });
      }
    });
    {
      await s.db.exec(
        `UPDATE import_inboxes SET failed = greatest(failed - $3, 0), imported = imported + $3, failures = $4::jsonb, updated_at = now()
          WHERE import_id = $1::uuid AND source_inbox_id = $2`,
        [it.import_id, it.source_inbox_id, fixed, JSON.stringify(still)],
      );
    }
    if (Date.now() > ctx.deadline) {
      outOfTime = true;
      break;
    }
  }
  if (outOfTime) return false;
  const totals = await s.db.one<any>(
    `SELECT count(*)::int AS inboxes,
            count(*) FILTER (WHERE status = 'done' AND failed = 0 AND listed = imported + existing)::int AS inboxes_ok,
            coalesce(sum(listed), 0)::int AS listed, coalesce(sum(imported), 0)::int AS imported,
            coalesce(sum(existing), 0)::int AS existing, coalesce(sum(failed), 0)::int AS failed,
            coalesce(sum(drafts), 0)::int AS drafts, coalesce(sum(bytes), 0)::bigint AS bytes
       FROM import_inboxes WHERE import_id = $1::uuid AND status <> 'skipped'`,
    [imp.id],
  );
  // Cross-check against what is actually stored for this org from AgentMail.
  const stored = await s.db.one<{ n: number }>(
    "SELECT count(*)::int AS n FROM import_id_map WHERE org_id = $1::uuid AND source = $2 AND kind = 'message'",
    [imp.org_id, SOURCE],
  );
  const rep = (await s.db.one<{ report: Record<string, any> }>("SELECT report FROM imports WHERE id = $1::uuid", [imp.id]))!.report ?? {};
  const domainsFailed = (rep.domains ?? []).filter((d: any) => !d.ok).length;
  const inboxesFailed = (rep.inboxes?.failed ?? []).length;
  await report(s, imp, {
    verification: {
      ...totals,
      bytes: Number(totals.bytes),
      messages_mapped: stored!.n,
      domains_failed: domainsFailed,
      inboxes_failed: inboxesFailed,
      ok: totals.failed === 0 && totals.inboxes_ok === totals.inboxes && domainsFailed === 0 && inboxesFailed === 0,
      checked_at: s.now().toISOString(),
    },
  });
  return true;
}
