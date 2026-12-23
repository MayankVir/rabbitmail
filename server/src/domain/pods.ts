import type { Services } from "../lib/services";
import { type Auth, requireOrgKey } from "./auth";
import { badRequest, forbidden, notFound } from "../lib/errors";
import { planOf } from "./orgs";
import { decodeCursor, encodeCursor, isUuid } from "../lib/ids";
import { clientId, parse, z } from "../lib/validate";
import { deleteDomainRow } from "./domains";
import {
  autoAssignPods,
  regroupThreadPods,
  metadataMode,
  metadataSchema,
  normalizeSource,
  resolvePodFromMetadata,
  updateRowMetadata,
  upsertPod,
} from "./metadata";

const CreatePod = z.object({ name: z.string().max(200).optional(), client_id: clientId, metadata: metadataSchema.optional() });
const UpdatePod = z.object({ name: z.string().min(1).max(200).optional(), metadata: metadataSchema.optional(), mode: metadataMode });
const ResolvePod = z.object({ metadata: metadataSchema, domain: z.string().max(253).optional() });

const COUNTS = `(SELECT count(*)::int FROM domains d WHERE d.pod_id = p.id) AS domain_count,
                (SELECT count(*)::int FROM inboxes i WHERE i.pod_id = p.id) AS inbox_count,
                (SELECT count(*)::int FROM threads t WHERE t.pod_id = p.id) AS thread_count`;

const serialize = (p: any) => ({
  pod_id: p.id,
  name: p.name,
  client_id: p.client_id,
  /** The normalized lead-source key the pod was created from (same as client_id). */
  source_id: p.client_id,
  metadata: p.metadata ?? {},
  ...(p.domain_count !== undefined ? { domain_count: p.domain_count, inbox_count: p.inbox_count, thread_count: p.thread_count } : {}),
  suspended_at: p.suspended_at,
  created_at: p.created_at,
  updated_at: p.updated_at ?? p.created_at,
});

export async function listPods(s: Services, a: Auth, q: { limit: number; page_token?: string }) {
  if (a.podId) {
    const p = await s.db.one(`SELECT p.*, ${COUNTS} FROM pods p WHERE p.id = $1::uuid`, [a.podId]);
    return { count: 1, pods: [serialize(p)], next_page_token: null };
  }
  const cur = decodeCursor(q.page_token);
  const rows = await s.db.query(
    `SELECT p.*, ${COUNTS} FROM pods p WHERE p.org_id = $1::uuid
       AND ($2::timestamptz IS NULL OR (p.created_at, p.id) < ($2::timestamptz, $3::uuid))
     ORDER BY p.created_at DESC, p.id DESC LIMIT $4::int`,
    [a.orgId, cur?.t ?? null, cur?.id ?? null, q.limit + 1],
  );
  const page = rows.slice(0, q.limit);
  return {
    count: page.length,
    pods: page.map(serialize),
    next_page_token: rows.length > q.limit ? encodeCursor({ t: page.at(-1)!.created_at, id: page.at(-1)!.id }) : null,
  };
}

export async function createPod(s: Services, a: Auth, body: unknown) {
  requireOrgKey(a);
  const input = parse(CreatePod, body);
  if (input.client_id) {
    const key = normalizeSource(input.client_id);
    const existing = await s.db.one("SELECT * FROM pods WHERE org_id = $1::uuid AND client_id = $2", [a.orgId, key]);
    const p = await upsertPod(s, s.db, a.orgId, a.org.plan, key, input.name, input.metadata);
    return { status: existing ? 200 : 201, body: serialize(p) };
  }
  const limit = planOf(s, a.org).pods;
  if (limit !== null) {
    const c = await s.db.one<{ n: number }>("SELECT count(*)::int AS n FROM pods WHERE org_id = $1::uuid", [a.orgId]);
    if (c!.n >= limit) throw forbidden("limit_exceeded", `Your plan allows ${limit} pods`, "Upgrade your plan on the Billing page, or delete a pod.");
  }
  const p = await s.db.one(
    "INSERT INTO pods (org_id, name, metadata) VALUES ($1::uuid, $2, $3::jsonb) RETURNING *",
    [a.orgId, input.name ?? null, input.metadata ?? {}],
  );
  return { status: 201, body: serialize(p) };
}

/** Find or create the pod a piece of customer metadata points at. Idempotent. */
export async function resolvePod(s: Services, a: Auth, body: unknown) {
  requireOrgKey(a);
  const input = parse(ResolvePod, body);
  const before = await s.db.one<{ n: number }>("SELECT count(*)::int AS n FROM pods WHERE org_id = $1::uuid", [a.orgId]);
  const pod = await resolvePodFromMetadata(s, s.db, a, input.metadata, input.domain);
  if (!pod) throw badRequest("metadata has no source key", "Send source_id (or site_id, website, source_url, domain), or pass domain.");
  const after = await s.db.one<{ n: number }>("SELECT count(*)::int AS n FROM pods WHERE org_id = $1::uuid", [a.orgId]);
  return { status: after!.n > before!.n ? 201 : 200, body: serialize(await getPodRow(s, a, pod.id)) };
}

export async function getPodRow(s: Services, a: Auth, podId: string) {
  if (!isUuid(podId)) throw notFound("Pod");
  if (a.podId && a.podId !== podId) throw notFound("Pod");
  if (a.inboxId) throw notFound("Pod");
  const p = await s.db.one(`SELECT p.*, ${COUNTS} FROM pods p WHERE p.id = $1::uuid AND p.org_id = $2::uuid`, [podId, a.orgId]);
  if (!p) throw notFound("Pod");
  return p;
}

export async function getPod(s: Services, a: Auth, podId: string) {
  return serialize(await getPodRow(s, a, podId));
}

export async function updatePod(s: Services, a: Auth, podId: string, body: unknown) {
  const p = await getPodRow(s, a, podId);
  const input = parse(UpdatePod, body);
  if (input.name) await s.db.exec("UPDATE pods SET name = $2, updated_at = now() WHERE id = $1::uuid", [p.id, input.name]);
  if (input.metadata) await updateRowMetadata(s.db, "pods", p.id, input.metadata, input.mode);
  return getPod(s, a, p.id);
}

export async function autoAssign(s: Services, a: Auth) {
  requireOrgKey(a);
  return autoAssignPods(s, a);
}

/** Regroup existing threads into pods by the source key in their metadata (customer_website, source_id, ...). */
export async function regroupThreads(s: Services, a: Auth) {
  requireOrgKey(a);
  return regroupThreadPods(s, a);
}

export async function deletePod(s: Services, a: Auth, podId: string) {
  requireOrgKey(a);
  await getPodRow(s, a, podId);
  const domains = await s.db.query("SELECT * FROM domains WHERE pod_id = $1::uuid", [podId]);
  for (const d of domains) await deleteDomainRow(s, d);
  // Threads placed in this pod by metadata (on other pods' domains) go back to their inbox's pod.
  await s.db.exec(
    `UPDATE messages m SET pod_id = i.pod_id FROM inboxes i WHERE m.pod_id = $1::uuid AND i.id = m.inbox_id`,
    [podId],
  );
  await s.db.exec(`UPDATE threads t SET pod_id = i.pod_id FROM inboxes i WHERE t.pod_id = $1::uuid AND i.id = t.inbox_id`, [podId]);
  await s.db.exec("DELETE FROM pods WHERE id = $1::uuid", [podId]);
}
