/**
 * /v0/imports: move an AgentMail account, history included, into this organization.
 *
 *   POST /v0/imports            {api_key, region?, options?}  start (one active import per org)
 *   GET  /v0/imports            list
 *   GET  /v0/imports/{id}       progress, per-inbox counts, report
 *   POST /v0/imports/{id}/pause | resume {api_key?} | sync | finish | cancel
 *   POST /v0/imports/lookup     {kind, ids[]}  AgentMail ids → RabbitMail ids
 */
import type { Services } from "../../lib/services";
import { type Auth, requireOrgKey } from "../auth";
import { badRequest, conflict, forbidden, notFound } from "../../lib/errors";
import { domainOf } from "../../lib/addresses";
import { planOf } from "../orgs";
import { tenantName } from "../domains";
import { isUuid } from "../../lib/ids";
import { parse, z } from "../../lib/validate";
import { open, seal } from "../../lib/secretBox";
import { agentmail, AGENTMAIL_BASES, SourceError, SourceRateLimited } from "./agentmail";
import { rethreadOrphanReplies } from "../rethread";
import { isAgentMailDomain, SOURCE, type ImportOptions, type ImportRow } from "./engine";
import { invalidateDomain } from "../policy";

export { runImports } from "./engine";

const Options = z
  .object({
    inboxes: z.array(z.string().max(320)).max(10_000).optional(),
    drafts: z.boolean().optional(),
    webhooks: z.boolean().optional(),
    lists: z.boolean().optional(),
  })
  .optional();

const StartImport = z.object({
  source: z.literal("agentmail").optional(),
  api_key: z.string().min(8).max(500),
  /** us (api.agentmail.to, default) or eu (api.agentmail.eu). */
  region: z.enum(["us", "eu"]).optional(),
  options: Options,
});

const Resume = z.object({ api_key: z.string().min(8).max(500).optional() }).optional();
const Lookup = z.object({
  kind: z.enum(["pod", "domain", "inbox", "thread", "message", "draft", "webhook"]),
  ids: z.array(z.string().min(1).max(998)).min(1).max(1000),
});

/**
 * Time left for the history phase, from the speed over the last few minutes and the size of the
 * inboxes finished so far (AgentMail doesn't say how big an inbox is until it has been read).
 * Null when there isn't enough to go on yet.
 */
export function estimate(r: ImportRow, inboxes: any[], now = Date.now()) {
  if (r.status !== "running" || r.phase !== "history" || r.sync_count > 0) return null;
  const samples: { t: number; n: number }[] = r.report?.progress ?? [];
  if (samples.length < 2) return null;
  const first = samples[0];
  const last = samples[samples.length - 1];
  const spanSec = (last.t - first.t) / 1000;
  if (spanSec < 60 || now - last.t > 10 * 60_000) return null;
  const perSec = (last.n - first.n) / spanSec;
  const finished = inboxes.filter((i) => i.status === "done" || i.status === "drafts");
  if (perSec <= 0 || !finished.length) return null;
  const avg = finished.reduce((a, i) => a + i.listed, 0) / finished.length;
  const remaining = inboxes
    .filter((i) => i.status === "pending" || i.status === "messages")
    .reduce((a, i) => a + Math.max(avg - i.listed, i.status === "messages" ? 50 : 0), 0);
  return {
    eta_seconds: Math.round(remaining / perSec),
    messages_per_minute: Math.round(perSec * 60),
    messages_remaining_estimate: Math.round(remaining),
  };
}

function serialize(r: ImportRow, inboxes?: any[]) {
  const t = inboxes
    ? inboxes.reduce(
        (acc, i) => {
          acc.inboxes++;
          if (i.status === "done") acc.inboxes_done++;
          acc.messages_listed += i.listed;
          acc.messages_imported += i.imported;
          acc.messages_existing += i.existing;
          acc.messages_failed += i.failed;
          acc.drafts += i.drafts;
          acc.bytes += Number(i.bytes);
          return acc;
        },
        { inboxes: 0, inboxes_done: 0, messages_listed: 0, messages_imported: 0, messages_existing: 0, messages_failed: 0, drafts: 0, bytes: 0 },
      )
    : undefined;
  const { consecutive_errors: _c, progress: _p, ...report } = r.report ?? {};
  const est = inboxes ? estimate(r, inboxes) : null;
  return {
    import_id: r.id,
    source: r.source,
    region: r.api_base.endsWith(".eu") ? "eu" : "us",
    key_hint: r.key_hint,
    key_stored: !!r.secret_enc,
    status: r.status,
    phase: r.phase,
    options: r.options,
    sync_count: r.sync_count,
    /** Staged: the data waits in a hidden staging area until applied. */
    staged: !!r.staging_org_id,
    applied_at: r.applied_at,
    error: r.error,
    next_run_at: r.next_run_at,
    ...(t ? { totals: t } : {}),
    ...(inboxes ? { eta_seconds: est?.eta_seconds ?? null, messages_per_minute: est?.messages_per_minute ?? null } : {}),
    report,
    ...(inboxes
      ? {
          inboxes: inboxes.map((i) => ({
            source_inbox_id: i.source_inbox_id,
            inbox_id: i.address,
            status: i.status,
            listed: i.listed,
            imported: i.imported,
            existing: i.existing,
            failed: i.failed,
            drafts: i.drafts,
            bytes: Number(i.bytes),
            failures: i.failures,
            error: i.error,
          })),
        }
      : {}),
    created_at: r.created_at,
    updated_at: r.updated_at,
    finished_at: r.finished_at,
  };
}

async function getRow(s: Services, a: Auth, id: string) {
  requireOrgKey(a);
  if (!isUuid(id)) throw notFound("Import");
  const r = await s.db.one<ImportRow>("SELECT * FROM imports WHERE id = $1::uuid AND org_id = $2::uuid", [id, a.orgId]);
  if (!r) throw notFound("Import");
  return r;
}

async function checkKey(s: Services, base: string, key: string) {
  try {
    await agentmail(s, base, key).check();
  } catch (e) {
    if (e instanceof SourceError && (e.status === 401 || e.status === 403)) {
      throw badRequest("AgentMail rejected this API key", "Copy an organization-level key from the AgentMail console.");
    }
    if (e instanceof SourceError || e instanceof SourceRateLimited) throw badRequest(`Could not reach AgentMail: ${e.message}`);
    throw e;
  }
}

/**
 * Before copying anything: does the AgentMail account fit this organization's plan? An import that
 * would stop halfway (domains refused, their inboxes skipped) is refused upfront with the numbers.
 */
async function preflight(s: Services, a: Auth, base: string, key: string, options: ImportOptions = {}) {
  const am = agentmail(s, base, key);
  let domains, inboxes;
  try {
    [domains, inboxes] = await Promise.all([am.domains().catch(() => []), am.inboxes()]);
  } catch (e) {
    if (e instanceof SourceError || e instanceof SourceRateLimited) throw badRequest(`Could not read the AgentMail account: ${e.message}`);
    throw e;
  }
  const wanted = options.inboxes?.length ? new Set(options.inboxes.map((x) => x.toLowerCase())) : null;
  const picked = inboxes.filter((i) => !wanted || wanted.has((i.email ?? i.inbox_id).toLowerCase()) || wanted.has(i.inbox_id.toLowerCase()));
  const orgDomains = new Set(
    (await s.db.query<{ name: string }>("SELECT name FROM domains WHERE org_id = $1::uuid", [a.orgId])).map((d) => d.name),
  );
  const orgAddresses = new Set(
    (await s.db.query<{ address: string }>("SELECT address FROM inboxes WHERE org_id = $1::uuid", [a.orgId])).map((i) => i.address),
  );
  const newDomains = domains.filter((d) => !orgDomains.has(d.domain.toLowerCase())).length;
  const perDomain = new Map<string, number>();
  let newInboxes = 0;
  for (const i of picked) {
    const email = (i.email ?? i.inbox_id).toLowerCase();
    if (orgAddresses.has(email)) continue;
    newInboxes++;
    const d = domainOf(email);
    if (!isAgentMailDomain(d)) perDomain.set(d, (perDomain.get(d) ?? 0) + 1);
  }
  const plan = planOf(s, a.org);
  const c = (await s.db.one<{ d: number; i: number }>(
    "SELECT (SELECT count(*) FROM domains WHERE org_id = $1::uuid)::int AS d, (SELECT count(*) FROM inboxes WHERE org_id = $1::uuid)::int AS i",
    [a.orgId],
  ))!;
  const busiest = Math.max(0, ...perDomain.values());
  const over: string[] = [];
  if (plan.domains !== null && c.d + newDomains > plan.domains) over.push(`${c.d + newDomains} custom domains (plan allows ${plan.domains})`);
  if (plan.inboxes !== null && c.i + newInboxes > plan.inboxes) over.push(`${c.i + newInboxes} inboxes (plan allows ${plan.inboxes})`);
  if (plan.inboxesPerDomain !== null && busiest > plan.inboxesPerDomain) over.push(`${busiest} inboxes on one domain (plan allows ${plan.inboxesPerDomain})`);
  const counts = { domains: domains.length, inboxes: picked.length, new_domains: newDomains, new_inboxes: newInboxes, busiest_domain_inboxes: busiest };
  if (over.length) {
    throw forbidden(
      "limit_exceeded",
      `This AgentMail account doesn't fit the ${a.org.plan} plan: it needs ${over.join(", ")}.`,
      "Upgrade the plan, or import fewer inboxes with options.inboxes, then start again.",
      { needed: counts, plan: a.org.plan },
    );
  }
  return counts;
}

/** A hidden organization the import fills; nothing in it is visible or active until applied. */
async function createStagingOrg(s: Services, a: Auth) {
  const r = await s.db.one<{ id: string }>(
    "INSERT INTO organizations (name, plan, staging_for) VALUES ($1, $2, $3::uuid) RETURNING id",
    [`${a.org.name} (AgentMail import, staging)`, a.org.plan, a.orgId],
  );
  return r!.id;
}

export async function startImport(s: Services, a: Auth, body: unknown) {
  requireOrgKey(a);
  const input = parse(StartImport, body);
  const active = await s.db.one(
    "SELECT id FROM imports WHERE org_id = $1::uuid AND status IN ('running', 'paused', 'ready', 'discarding')",
    [a.orgId],
  );
  if (active) throw conflict("import_in_progress", "An import is already in progress. Apply or discard it first.");
  const base = input.region === "eu" ? AGENTMAIL_BASES[1] : AGENTMAIL_BASES[0];
  const key = input.api_key.trim();
  await checkKey(s, base, key);
  const counts = await preflight(s, a, base, key, input.options ?? {});
  const staging = await createStagingOrg(s, a);
  const r = await s.db.one<ImportRow>(
    `INSERT INTO imports (org_id, source, api_base, secret_enc, key_hint, options, created_by, report, staging_org_id)
     VALUES ($1::uuid, $2, $3, $4, $5, $6::jsonb, $7, $8::jsonb, $9::uuid) RETURNING *`,
    [a.orgId, SOURCE, base, seal(key), key.slice(-4), input.options ?? {}, a.user?.username ?? a.keyId, { source_counts: counts }, staging],
  );
  return { status: 201, body: serialize(r!, []) };
}

export async function listImports(s: Services, a: Auth) {
  requireOrgKey(a);
  const rows = await s.db.query<ImportRow>("SELECT * FROM imports WHERE org_id = $1::uuid AND status <> 'discarded' ORDER BY created_at DESC LIMIT 50", [a.orgId]);
  return { count: rows.length, imports: rows.map((r) => serialize(r)) };
}

export async function getImport(s: Services, a: Auth, id: string) {
  const r = await getRow(s, a, id);
  const inboxes = await s.db.query("SELECT * FROM import_inboxes WHERE import_id = $1::uuid ORDER BY address", [r.id]);
  return serialize(r, inboxes);
}

export async function pauseImport(s: Services, a: Auth, id: string) {
  const r = await getRow(s, a, id);
  if (r.status !== "running") throw conflict("invalid_state", `The import is ${r.status}`);
  await s.db.exec("UPDATE imports SET status = 'paused', updated_at = now() WHERE id = $1::uuid", [r.id]);
  return getImport(s, a, id);
}

export async function resumeImport(s: Services, a: Auth, id: string, body: unknown) {
  const r = await getRow(s, a, id);
  const input = parse(Resume, body ?? {});
  if (!["paused", "failed"].includes(r.status)) throw conflict("invalid_state", `The import is ${r.status}`);
  if (!input?.api_key && !r.secret_enc) throw badRequest("api_key is required: the stored key was removed");
  if (input?.api_key) await checkKey(s, r.api_base, input.api_key.trim());
  await s.db.exec(
    `UPDATE imports SET status = 'running', error = NULL, next_run_at = NULL, report = report - 'consecutive_errors',
            secret_enc = coalesce($2, secret_enc), key_hint = coalesce($3, key_hint), updated_at = now()
      WHERE id = $1::uuid`,
    [r.id, input?.api_key ? seal(input.api_key.trim()) : null, input?.api_key ? input.api_key.trim().slice(-4) : null],
  );
  return getImport(s, a, id);
}

/** Catch-up: copy anything new (new inboxes, new mail) since the last run. Use it right after moving MX. */
export async function syncImport(s: Services, a: Auth, id: string, body: unknown) {
  const r = await getRow(s, a, id);
  const input = parse(Resume, body ?? {});
  if (r.status !== "completed") throw conflict("invalid_state", `Only a completed import can be synced (this one is ${r.status})`);
  if (!input?.api_key && !r.secret_enc) throw badRequest("api_key is required: the stored key was removed");
  if (input?.api_key) await checkKey(s, r.api_base, input.api_key.trim());
  await preflight(s, a, r.api_base, input?.api_key?.trim() ?? open(r.secret_enc!), r.options ?? {});
  const staging = await createStagingOrg(s, a);
  await s.db.exec(
    `UPDATE imports SET status = 'running', phase = 'setup', sync_after = coalesce(finished_at, started_at), sync_count = sync_count + 1,
            staging_org_id = $4::uuid,
            started_at = now(), finished_at = NULL, error = NULL, next_run_at = NULL,
            secret_enc = coalesce($2, secret_enc), key_hint = coalesce($3, key_hint), updated_at = now()
      WHERE id = $1::uuid`,
    [r.id, input?.api_key ? seal(input.api_key.trim()) : null, input?.api_key ? input.api_key.trim().slice(-4) : null, staging],
  );
  return getImport(s, a, id);
}

/** Done with AgentMail: forget the key. Imported data stays. */
export async function finishImport(s: Services, a: Auth, id: string) {
  const r = await getRow(s, a, id);
  if (r.status === "running") throw conflict("invalid_state", "Pause the import or let it complete first");
  await s.db.exec("UPDATE imports SET secret_enc = NULL, updated_at = now() WHERE id = $1::uuid", [r.id]);
  return getImport(s, a, id);
}

/**
 * Roll back: stop the import and remove everything it copied. A staged import is removed with its
 * staging organization; an older (direct) import removes only what it created. Runs in the background.
 */
export async function discardImport(s: Services, a: Auth, id: string) {
  const r = await getRow(s, a, id);
  if (r.status === "discarding" || r.status === "discarded") return getImport(s, a, id);
  if (r.status === "completed" && r.staging_org_id === null && r.applied_at) {
    throw conflict("invalid_state", "This import was applied. Its data is part of the organization now.");
  }
  await s.db.exec(
    "UPDATE imports SET status = 'discarding', secret_enc = NULL, error = NULL, next_run_at = NULL, updated_at = now() WHERE id = $1::uuid",
    [r.id],
  );
  return getImport(s, a, id);
}

export const cancelImport = discardImport;

/**
 * Confirm a staged import: move everything from the staging organization into this one, in one
 * transaction. Lists, suppressions and webhooks only take effect from here on.
 */
export async function applyImport(s: Services, a: Auth, id: string) {
  const r = await getRow(s, a, id);
  if (r.status !== "ready" || !r.staging_org_id) throw conflict("invalid_state", `Only an import that is ready can be applied (this one is ${r.status})`);
  const S = r.staging_org_id;
  const T = r.org_id;
  await s.db.tx(async (db) => {
    // Moving a large import takes minutes, far past the API's 25s statement limit (lib/postgres.ts).
    await db.exec("SET LOCAL statement_timeout = '30min'");
    await db.exec("SET LOCAL lock_timeout = '2min'");
    // Pods already here (same client_id) absorb their staged twins.
    for (const table of ["domains", "inboxes", "threads", "messages", "drafts", "events", "list_entries"]) {
      await db.exec(
        `UPDATE ${table} x SET pod_id = tp.id FROM pods sp JOIN pods tp ON tp.org_id = $2::uuid AND tp.client_id = sp.client_id
          WHERE sp.org_id = $1::uuid AND x.pod_id = sp.id`,
        [S, T],
      );
    }
    await db.exec("DELETE FROM pods sp WHERE sp.org_id = $1::uuid AND EXISTS (SELECT 1 FROM pods tp WHERE tp.org_id = $2::uuid AND tp.client_id = sp.client_id)", [S, T]);
    await db.exec("UPDATE pods SET org_id = $2::uuid WHERE org_id = $1::uuid", [S, T]);
    await db.exec(
      `UPDATE inboxes i SET client_id = NULL WHERE i.org_id = $1::uuid
         AND EXISTS (SELECT 1 FROM inboxes t WHERE t.org_id = $2::uuid AND t.client_id = i.client_id)`,
      [S, T],
    );
    await db.exec(
      `UPDATE webhooks w SET client_id = NULL WHERE w.org_id = $1::uuid
         AND EXISTS (SELECT 1 FROM webhooks t WHERE t.org_id = $2::uuid AND t.client_id = w.client_id)`,
      [S, T],
    );
    for (const table of ["domains", "inboxes", "threads", "messages", "attachments", "drafts", "events", "webhooks"]) {
      await db.exec(`UPDATE ${table} SET org_id = $2::uuid WHERE org_id = $1::uuid`, [S, T]);
    }
    await db.exec(
      `INSERT INTO list_entries (org_id, pod_id, inbox_id, direction, list_type, entry, reason, created_at)
       SELECT $2::uuid, pod_id, inbox_id, direction, list_type, entry, reason, created_at FROM list_entries WHERE org_id = $1::uuid
       ON CONFLICT DO NOTHING`,
      [S, T],
    );
    await db.exec(
      `INSERT INTO suppressions (org_id, address, reason, detail, created_at)
       SELECT $2::uuid, address, reason, detail, created_at FROM suppressions WHERE org_id = $1::uuid ON CONFLICT DO NOTHING`,
      [S, T],
    );
    await db.exec(
      `INSERT INTO import_id_map (org_id, source, kind, source_id, target_id, import_id, created_at)
       SELECT $2::uuid, source, kind, source_id, target_id, import_id, created_at FROM import_id_map WHERE org_id = $1::uuid
       ON CONFLICT DO NOTHING`,
      [S, T],
    );
    await db.exec("UPDATE imports SET staging_org_id = NULL, status = 'completed', applied_at = now(), updated_at = now() WHERE id = $1::uuid", [r.id]);
    await db.exec("DELETE FROM organizations WHERE id = $1::uuid AND staging_for = $2::uuid", [S, T]);
  });
  // Domains registered under the staging org's sending tenant move to this org's.
  const tenanted = await s.db.query<{ id: string; name: string }>(
    "SELECT id, name FROM domains WHERE org_id = $1::uuid AND ses_tenant = $2",
    [T, tenantName(S)],
  );
  for (const d of tenanted) {
    try {
      await s.mailer.ensureTenant(tenantName(T));
      await s.mailer.associateIdentity(tenantName(T), d.name);
      await s.db.exec("UPDATE domains SET ses_tenant = $2 WHERE id = $1::uuid", [d.id, tenantName(T)]);
      invalidateDomain(s, d.id);
    } catch (e) {
      s.log("warn", "import apply: tenant move failed", { domain: d.name, error: String(e) });
    }
  }
  // Replies that arrived here before the mail they answer was copied now have a thread to join.
  try {
    const joined = await rethreadOrphanReplies(s, T);
    if (joined.count) {
      await s.db.exec(
        "UPDATE imports SET report = report || jsonb_build_object('replies_rethreaded', coalesce((report->>'replies_rethreaded')::int, 0) + $2::int) WHERE id = $1::uuid",
        [r.id, joined.count],
      );
    }
  } catch (e) {
    s.log("warn", "import apply: rethread failed", { org: T, error: String(e) });
  }
  return getImport(s, a, id);
}

/** Translate AgentMail ids into RabbitMail ids (inboxes come back as addresses). */
export async function lookupIds(s: Services, a: Auth, body: unknown) {
  requireOrgKey(a);
  const input = parse(Lookup, body);
  const rows = await s.db.query<{ source_id: string; target_id: string }>(
    `SELECT source_id, target_id FROM import_id_map WHERE org_id = $1::uuid AND source = $2 AND kind = $3 AND source_id = ANY($4::text[])`,
    [a.orgId, SOURCE, input.kind, input.ids],
  );
  const map = new Map(rows.map((r) => [r.source_id, r.target_id]));
  if (input.kind === "inbox" && map.size) {
    const addrs = await s.db.query<{ id: string; address: string }>("SELECT id, address FROM inboxes WHERE id = ANY($1::uuid[])", [[...map.values()]]);
    const byId = new Map(addrs.map((x) => [x.id, x.address]));
    for (const [k, v] of map) map.set(k, byId.get(v) ?? v);
  }
  return { kind: input.kind, results: input.ids.map((id) => ({ source_id: id, id: map.get(id) ?? null })) };
}
