/**
 * Customer metadata and automatic pods.
 *
 * A customer's own system (e.g. a lead-gen platform with several websites) sends free-form JSON
 * with its API calls. We store it as sent and pull out a few keys:
 *   source  → the pod (one pod per lead source / website, created on first sight)
 *   campaign, lead email/name → filterable columns on threads and messages
 * Keys are matched loosely (case, separators and a few aliases), one level of nesting deep,
 * because the incoming JSON is not under our control.
 */
import type { Db } from "../lib/db";
import type { Services } from "../lib/services";
import type { Auth } from "./auth";
import { badRequest, conflict, forbidden, notFound } from "../lib/errors";
import { z } from "../lib/validate";
import { planOf } from "./orgs";

export type Metadata = Record<string, unknown>;

const MAX_METADATA_BYTES = 16_384;

export const metadataSchema = z
  .record(z.string().max(200), z.unknown())
  .refine((m) => JSON.stringify(m).length <= MAX_METADATA_BYTES, { message: `metadata must be at most ${MAX_METADATA_BYTES} bytes of JSON` });

/** merge (default): shallow merge, a key set to null is removed. replace: overwrite. */
export const metadataMode = z.enum(["merge", "replace"]).optional();

export interface MetadataKeys {
  sourceId?: string;
  sourceName?: string;
  sourceUrl?: string;
  campaignId?: string;
  campaignName?: string;
  leadEmail?: string;
  leadName?: string;
}

const norm = (k: string) => k.toLowerCase().replace(/[^a-z0-9]/g, "");

// Flattened, normalized key → field. "source.id" flattens to "sourceid", "lead.email" to "leademail".
const ALIASES: Record<keyof MetadataKeys, string[]> = {
  // A bare "source" is left out on purpose: it is usually a utm/ad source, not a website.
  // customer_website first after source_id: a sender's own "domain" key is often the shared sending domain.
  sourceId: ["sourceid", "customerwebsite", "customersite", "customerdomain", "siteid", "websiteid", "sourcekey", "site", "website", "sourcedomain", "sitedomain", "websitedomain", "domain", "rootdomain"],
  sourceName: ["sourcename", "sitename", "websitename", "brand", "brandname"],
  sourceUrl: ["sourceurl", "siteurl", "websiteurl", "url"],
  campaignId: ["campaignid", "campaignkey", "campaign", "campaignslug"],
  campaignName: ["campaignname", "campaigntitle"],
  leadEmail: ["leademail", "leadmail", "contactemail", "prospectemail", "recipientemail", "email"],
  leadName: ["leadname", "contactname", "prospectname", "leadfullname", "fullname", "name"],
};

function scalar(v: unknown): string | undefined {
  if (typeof v === "string") return v.trim().slice(0, 256) || undefined;
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return undefined;
}

/** Top-level keys plus one nested level ({source: {id}} → "sourceid"); top level wins. */
function flatten(meta: Metadata): Map<string, string> {
  const out = new Map<string, string>();
  const nested: [string, string][] = [];
  for (const [k, v] of Object.entries(meta ?? {})) {
    const s = scalar(v);
    if (s !== undefined) {
      if (!out.has(norm(k))) out.set(norm(k), s);
    } else if (v && typeof v === "object" && !Array.isArray(v)) {
      for (const [k2, v2] of Object.entries(v as Metadata)) {
        const s2 = scalar(v2);
        if (s2 === undefined) continue;
        // {source: {id}} → "sourceid", {lead: {email}} → "leademail".
        nested.push([norm(k) + norm(k2), s2]);
      }
    }
  }
  for (const [k, v] of nested) if (!out.has(k)) out.set(k, v);
  return out;
}

/** Hostname for anything that looks like a URL or domain, else the value itself. */
export function normalizeSource(v: string): string {
  const t = v.trim().toLowerCase();
  const m = t.match(/^(?:[a-z][a-z0-9+.-]*:\/\/)?(?:www\.)?([a-z0-9-]+(?:\.[a-z0-9-]+)+)(?::\d+)?(?:[/?#].*)?$/);
  return (m ? m[1] : t).slice(0, 256);
}

export function extractKeys(meta: Metadata | undefined | null): MetadataKeys {
  const flat = flatten(meta ?? {});
  const out: MetadataKeys = {};
  for (const field of Object.keys(ALIASES) as (keyof MetadataKeys)[]) {
    for (const alias of ALIASES[field]) {
      const v = flat.get(alias);
      if (v !== undefined) {
        out[field] = v;
        break;
      }
    }
  }
  if (out.sourceId) out.sourceId = normalizeSource(out.sourceId);
  else if (out.sourceUrl) out.sourceId = normalizeSource(out.sourceUrl);
  if (out.leadEmail) out.leadEmail = out.leadEmail.toLowerCase();
  if (out.leadEmail && !out.leadEmail.includes("@")) delete out.leadEmail;
  return out;
}

export function mergeMetadata(current: Metadata | null | undefined, patch: Metadata, mode: "merge" | "replace" = "merge"): Metadata {
  const base = mode === "replace" ? {} : { ...(current ?? {}) };
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete base[k];
    else base[k] = v;
  }
  if (JSON.stringify(base).length > MAX_METADATA_BYTES) throw badRequest(`metadata must be at most ${MAX_METADATA_BYTES} bytes of JSON`);
  return base;
}

const TWO_LEVEL_SUFFIXES = new Set(["co.uk", "org.uk", "ac.uk", "com.au", "net.au", "org.au", "co.in", "net.in", "org.in", "co.nz", "com.br", "com.mx", "co.jp", "com.sg", "co.za"]);

/** "amber.myselfjenna.me" → "myselfjenna.me" (with a short list of two-level public suffixes). */
export function rootDomain(name: string): string {
  const labels = name.toLowerCase().replace(/\.$/, "").split(".");
  if (labels.length <= 2) return labels.join(".");
  const last2 = labels.slice(-2).join(".");
  return TWO_LEVEL_SUFFIXES.has(last2) ? labels.slice(-3).join(".") : last2;
}

/* ------------------------------------------------------------------ */
/* Pods                                                                */
/* ------------------------------------------------------------------ */

export interface PodRow {
  id: string;
  org_id: string;
  name: string | null;
  client_id: string | null;
  metadata: Metadata;
  suspended_at: string | null;
  created_at: string;
  updated_at: string;
}

/** Find or create the pod for a source key. Name and metadata are filled in, never blanked. */
export async function upsertPod(s: Services, db: Db, orgId: string, plan: string, sourceId: string, name?: string, meta?: Metadata): Promise<PodRow> {
  const existing = await db.one<PodRow>("SELECT * FROM pods WHERE org_id = $1::uuid AND client_id = $2", [orgId, sourceId]);
  if (existing) {
    // Called on every send that carries metadata, so only write when something actually changed.
    const merged = meta ? mergeMetadata(existing.metadata, meta) : existing.metadata;
    const renamed = !!name && name !== existing.name;
    if (renamed || JSON.stringify(merged) !== JSON.stringify(existing.metadata ?? {})) {
      return (await db.one<PodRow>(
        "UPDATE pods SET name = coalesce($2, name), metadata = $3::jsonb, updated_at = now() WHERE id = $1::uuid RETURNING *",
        [existing.id, renamed ? name : null, merged],
      ))!;
    }
    return existing;
  }
  const limit = planOf(s, plan).pods;
  if (limit !== null) {
    const c = await db.one<{ n: number }>("SELECT count(*)::int AS n FROM pods WHERE org_id = $1::uuid", [orgId]);
    if (c!.n >= limit) throw forbidden("limit_exceeded", `Your plan allows ${limit} pods`, "Upgrade your plan on the Billing page, or delete a pod.");
  }
  return (await db.one<PodRow>(
    `INSERT INTO pods (org_id, name, client_id, metadata) VALUES ($1::uuid, $2, $3, $4::jsonb)
     ON CONFLICT (org_id, client_id) DO UPDATE SET updated_at = now() RETURNING *`,
    [orgId, name ?? sourceId, sourceId, meta ?? {}],
  ))!;
}

/**
 * The pod a piece of metadata points at, created if new. With no source key in the metadata the
 * fallback domain's root is used (e.g. the sending domain), so every source still gets a pod.
 */
export async function resolvePodFromMetadata(s: Services, db: Db, a: Auth, meta: Metadata, fallbackDomain?: string | null) {
  const keys = extractKeys(meta);
  const sourceId = keys.sourceId ?? (fallbackDomain ? rootDomain(fallbackDomain) : undefined);
  if (!sourceId) return null;
  const podMeta: Metadata = {};
  if (keys.sourceUrl) podMeta.source_url = keys.sourceUrl;
  if (keys.sourceName) podMeta.source_name = keys.sourceName;
  const pod = await upsertPod(s, db, a.orgId, a.org.plan, sourceId, keys.sourceName, podMeta);
  if (a.podId && pod.id !== a.podId) throw notFound("Pod");
  return pod;
}

/**
 * Move a domain and everything under it (inboxes, threads, messages, drafts, events) into a pod,
 * or out of any pod with podId null. One transaction.
 */
export async function moveDomainToPod(db: Db, domain: { id: string; name: string }, podId: string | null) {
  return db.tx(async (t) => {
    const old = (await t.one<{ pod_id: string | null }>("SELECT pod_id FROM domains WHERE id = $1::uuid", [domain.id]))?.pod_id ?? null;
    await t.exec("UPDATE domains SET pod_id = $2::uuid WHERE id = $1::uuid", [domain.id, podId]);
    const inboxes = await t.query<{ id: string }>(
      "UPDATE inboxes SET pod_id = $3::uuid, updated_at = now() WHERE domain_id = $1::uuid OR split_part(address, '@', 2) = $2 RETURNING id",
      [domain.id, domain.name, podId],
    );
    const ids = inboxes.map((r) => r.id);
    if (!ids.length) return { inboxes: 0, threads: 0, messages: 0 };
    // Threads placed in their own pod by metadata (a shared sending domain) stay where they are;
    // only mail that followed the domain's old pod moves with it.
    const same = "pod_id IS NOT DISTINCT FROM $3::uuid";
    const threads = await t.exec(`UPDATE threads SET pod_id = $2::uuid WHERE inbox_id = ANY($1::uuid[]) AND ${same}`, [ids, podId, old]);
    const messages = await t.exec(`UPDATE messages SET pod_id = $2::uuid WHERE inbox_id = ANY($1::uuid[]) AND ${same}`, [ids, podId, old]);
    await t.exec(`UPDATE drafts SET pod_id = $2::uuid WHERE inbox_id = ANY($1::uuid[]) AND ${same}`, [ids, podId, old]);
    await t.exec(`UPDATE events SET pod_id = $2::uuid WHERE inbox_id = ANY($1::uuid[]) AND ${same}`, [ids, podId, old]);
    return { inboxes: ids.length, threads, messages };
  });
}

interface DomainLite {
  id: string;
  name: string;
  org_id: string | null;
  pod_id: string | null;
}

/**
 * Point a domain at the pod its metadata names. A domain belongs to exactly one pod: if it is
 * already in a different one this is a 409 unless `move` is set.
 */
export async function assignDomainPod(s: Services, a: Auth, d: DomainLite, meta: Metadata, move = false) {
  const pod = await resolvePodFromMetadata(s, s.db, a, meta, d.name);
  if (!pod || d.pod_id === pod.id) return { pod, moved: false };
  if (d.pod_id && !move) {
    throw conflict("pod_conflict", `${d.name} already belongs to another pod. Use POST /v0/domains/{id}/move to move it.`);
  }
  await moveDomainToPod(s.db, d, pod.id);
  return { pod, moved: true };
}

/** Put every domain that has no pod into a pod named after its root domain. Safe to re-run. */
export async function autoAssignPods(s: Services, a: Auth) {
  const domains = await s.db.query<DomainLite>(
    "SELECT id, name, org_id, pod_id FROM domains WHERE org_id = $1::uuid AND pod_id IS NULL ORDER BY name",
    [a.orgId],
  );
  const pods = new Map<string, { pod_id: string; name: string; domains: number }>();
  for (const d of domains) {
    const root = rootDomain(d.name);
    const pod = await upsertPod(s, s.db, a.orgId, a.org.plan, root, root);
    await moveDomainToPod(s.db, d, pod.id);
    const p = pods.get(pod.id) ?? { pod_id: pod.id, name: pod.name ?? root, domains: 0 };
    p.domains++;
    pods.set(pod.id, p);
  }
  return { assigned: domains.length, pods: [...pods.values()] };
}

/**
 * The pod for a send. Pods are per thread: a source key in the send's metadata (source_id,
 * customer_website, ...) puts the thread and its messages in that source's pod, even when the
 * inbox or its domain is in another pod, so sending domains can be shared by several pods and a
 * send is never refused for it. An inbox with no pod yet (and its domain) joins the pod too.
 * Without a source key the thread keeps its pod, else the inbox's.
 */
export async function podForSend(
  s: Services,
  a: Auth,
  inbox: { id: string; address: string; pod_id: string | null; domain_id: string | null },
  meta: Metadata,
  threadPodId?: string | null,
): Promise<string | null> {
  const fallback = threadPodId !== undefined ? threadPodId : inbox.pod_id;
  if (!extractKeys(meta).sourceId) return fallback;
  const pod = (await resolvePodFromMetadata(s, s.db, a, meta))!;
  if (!inbox.pod_id) {
    const domain = inbox.domain_id
      ? await s.db.one<DomainLite>("SELECT id, name, org_id, pod_id FROM domains WHERE id = $1::uuid", [inbox.domain_id])
      : null;
    if (domain && !domain.pod_id) await moveDomainToPod(s.db, domain, pod.id);
    else await s.db.exec("UPDATE inboxes SET pod_id = $2::uuid, updated_at = now() WHERE id = $1::uuid", [inbox.id, pod.id]);
  }
  return pod.id;
}

/** Put threads (with their messages, and their messages' events) in a pod. */
export async function setThreadsPod(db: Db, threadIds: string[], podId: string | null) {
  if (!threadIds.length) return { threads: 0, messages: 0 };
  const threads = await db.exec(
    "UPDATE threads SET pod_id = $2::uuid WHERE id = ANY($1::uuid[]) AND pod_id IS DISTINCT FROM $2::uuid",
    [threadIds, podId],
  );
  const msgs = await db.query<{ id: string }>(
    "UPDATE messages SET pod_id = $2::uuid WHERE thread_id = ANY($1::uuid[]) AND pod_id IS DISTINCT FROM $2::uuid RETURNING id",
    [threadIds, podId],
  );
  if (msgs.length) {
    await db.exec("UPDATE events SET pod_id = $2::uuid WHERE message_id = ANY($1::uuid[])", [msgs.map((m) => m.id), podId]);
  }
  return { threads, messages: msgs.length };
}

/** After a thread's metadata changed: a source key in it moves the thread (and its mail) to that pod. */
export async function podThreadFromMetadata(s: Services, a: Auth, thread: { id: string; pod_id: string | null }, meta: Metadata) {
  if (!extractKeys(meta).sourceId) return thread.pod_id;
  const pod = (await resolvePodFromMetadata(s, s.db, a, meta))!;
  if (pod.id !== thread.pod_id) await setThreadsPod(s.db, [thread.id], pod.id);
  return pod.id;
}

/**
 * Regroup existing threads by the source key in their metadata (source_id, customer_website, ...):
 * one pod per source, created if new. Threads without a source key are left where they are.
 * Safe to re-run.
 */
export async function regroupThreadPods(s: Services, a: Auth) {
  const f = a.podId ? " AND pod_id = $2::uuid" : "";
  const rows = await s.db.query<{ id: string; pod_id: string | null; metadata: Metadata }>(
    `SELECT id, pod_id, metadata FROM threads WHERE org_id = $1::uuid AND metadata <> '{}'::jsonb${f}`,
    a.podId ? [a.orgId, a.podId] : [a.orgId],
  );
  const bySource = new Map<string, { meta: Metadata; ids: string[]; pods: Set<string | null> }>();
  for (const r of rows) {
    const src = extractKeys(r.metadata).sourceId;
    if (!src) continue;
    const g = bySource.get(src) ?? { meta: r.metadata, ids: [], pods: new Set() };
    g.ids.push(r.id);
    g.pods.add(r.pod_id);
    bySource.set(src, g);
  }
  const pods: { pod_id: string; name: string | null; source_id: string; threads: number; moved_threads: number; moved_messages: number }[] = [];
  let movedThreads = 0;
  let movedMessages = 0;
  for (const [src, g] of bySource) {
    const pod = (await resolvePodFromMetadata(s, s.db, a, g.meta))!;
    let threads = 0;
    let messages = 0;
    for (let i = 0; i < g.ids.length; i += 1000) {
      const r = await setThreadsPod(s.db, g.ids.slice(i, i + 1000), pod.id);
      threads += r.threads;
      messages += r.messages;
    }
    movedThreads += threads;
    movedMessages += messages;
    pods.push({ pod_id: pod.id, name: pod.name, source_id: src, threads: g.ids.length, moved_threads: threads, moved_messages: messages });
  }
  pods.sort((x, y) => y.threads - x.threads);
  return {
    threads_scanned: rows.length,
    threads_with_source: [...bySource.values()].reduce((n, g) => n + g.ids.length, 0),
    moved_threads: movedThreads,
    moved_messages: movedMessages,
    pods,
  };
}

/* ------------------------------------------------------------------ */
/* Updating metadata on stored records                                 */
/* ------------------------------------------------------------------ */

/** Thread/message columns derived from metadata. */
export function derivedColumns(meta: Metadata, fallbackLead?: string | null) {
  const k = extractKeys(meta);
  return { campaign_id: k.campaignId ?? null, lead_email: k.leadEmail ?? fallbackLead ?? null };
}

export async function updateRowMetadata(
  db: Db,
  table: "pods" | "domains" | "inboxes" | "threads" | "messages",
  id: string,
  patch: Metadata,
  mode: "merge" | "replace" = "merge",
) {
  const row = await db.one<{ metadata: Metadata; lead_email?: string | null }>(`SELECT * FROM ${table} WHERE id = $1::uuid`, [id]);
  if (!row) return null;
  const meta = mergeMetadata(row.metadata, patch, mode);
  if (table === "threads" || table === "messages") {
    const d = derivedColumns(meta);
    return db.one(
      `UPDATE ${table} SET metadata = $2::jsonb, campaign_id = $3, lead_email = coalesce($4, lead_email) WHERE id = $1::uuid RETURNING *`,
      [id, meta, d.campaign_id, d.lead_email],
    );
  }
  const touch = table === "pods" || table === "inboxes" ? ", updated_at = now()" : "";
  return db.one(`UPDATE ${table} SET metadata = $2::jsonb${touch} WHERE id = $1::uuid RETURNING *`, [id, meta]);
}

/* ------------------------------------------------------------------ */
/* List filters                                                        */
/* ------------------------------------------------------------------ */

export interface MetadataFilters {
  campaign_id?: string;
  lead_email?: string;
  /** metadata.<key>=<value> query parameters: exact match on top-level keys. */
  metadata?: Record<string, string>;
}

export function metadataFiltersFromQuery(q: Record<string, string | undefined>): MetadataFilters {
  const meta: Record<string, string> = {};
  for (const [k, v] of Object.entries(q)) {
    if (k.startsWith("metadata.") && k.length > 9 && v !== undefined) meta[k.slice(9)] = v;
  }
  return {
    campaign_id: q.campaign_id || undefined,
    lead_email: q.lead_email ? q.lead_email.toLowerCase() : undefined,
    metadata: Object.keys(meta).length ? meta : undefined,
  };
}

export function appendMetadataFilters(where: string[], params: unknown[], f: MetadataFilters | undefined, alias: string) {
  if (!f) return;
  if (f.campaign_id) {
    params.push(f.campaign_id);
    where.push(`${alias}.campaign_id = $${params.length}`);
  }
  if (f.lead_email) {
    params.push(f.lead_email);
    where.push(`${alias}.lead_email = $${params.length}`);
  }
  if (f.metadata) {
    params.push(f.metadata);
    where.push(`${alias}.metadata @> $${params.length}::jsonb`);
  }
}
