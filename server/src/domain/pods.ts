import type { Services } from "../lib/services";
import { type Auth, requireOrgKey } from "./auth";
import { forbidden, notFound } from "../lib/errors";
import { decodeCursor, encodeCursor, isUuid } from "../lib/ids";
import { clientId, parse, z } from "../lib/validate";
import { planOf } from "./orgs";
import { deleteDomainRow } from "./domains";

const CreatePod = z.object({ name: z.string().max(200).optional(), client_id: clientId });

const serialize = (p: any) => ({
  pod_id: p.id,
  name: p.name,
  client_id: p.client_id,
  suspended_at: p.suspended_at,
  created_at: p.created_at,
});

export async function listPods(s: Services, a: Auth, q: { limit: number; page_token?: string }) {
  if (a.podId) {
    const p = await s.db.one("SELECT * FROM pods WHERE id = $1::uuid", [a.podId]);
    return { count: 1, pods: [serialize(p)], next_page_token: null };
  }
  const cur = decodeCursor(q.page_token);
  const rows = await s.db.query(
    `SELECT * FROM pods WHERE org_id = $1::uuid
       AND ($2::timestamptz IS NULL OR (created_at, id) < ($2::timestamptz, $3::uuid))
     ORDER BY created_at DESC, id DESC LIMIT $4::int`,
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
    const existing = await s.db.one("SELECT * FROM pods WHERE org_id = $1::uuid AND client_id = $2", [a.orgId, input.client_id]);
    if (existing) return { status: 200, body: serialize(existing) };
  }
  const limit = planOf(s, a.org.plan).pods;
  if (limit !== null) {
    const c = await s.db.one<{ n: number }>("SELECT count(*)::int AS n FROM pods WHERE org_id = $1::uuid", [a.orgId]);
    if (c!.n >= limit) throw forbidden("limit_exceeded", `Your plan allows ${limit} pods`, "Upgrade your plan or delete a pod.");
  }
  const p = await s.db.one(
    `INSERT INTO pods (org_id, name, client_id) VALUES ($1::uuid, $2, $3)
     ON CONFLICT (org_id, client_id) DO UPDATE SET name = pods.name RETURNING *`,
    [a.orgId, input.name ?? null, input.client_id ?? null],
  );
  return { status: 201, body: serialize(p) };
}

export async function getPodRow(s: Services, a: Auth, podId: string) {
  if (!isUuid(podId)) throw notFound("Pod");
  if (a.podId && a.podId !== podId) throw notFound("Pod");
  if (a.inboxId) throw notFound("Pod");
  const p = await s.db.one("SELECT * FROM pods WHERE id = $1::uuid AND org_id = $2::uuid", [podId, a.orgId]);
  if (!p) throw notFound("Pod");
  return p;
}

export async function getPod(s: Services, a: Auth, podId: string) {
  return serialize(await getPodRow(s, a, podId));
}

export async function deletePod(s: Services, a: Auth, podId: string) {
  requireOrgKey(a);
  await getPodRow(s, a, podId);
  const domains = await s.db.query("SELECT * FROM domains WHERE pod_id = $1::uuid", [podId]);
  for (const d of domains) await deleteDomainRow(s, d);
  await s.db.exec("DELETE FROM pods WHERE id = $1::uuid", [podId]);
}
