import type { Services } from "../lib/services";
import { type Auth, invalidateAuth, requireNoInboxScope, scopeFilter } from "./auth";
import { badRequest, notFound } from "../lib/errors";
import { isUuid, newApiKey } from "../lib/ids";
import { parse, z } from "../lib/validate";
import { findInbox } from "./inboxes";
import { normalizeEmail } from "./orgs";

const CreateKey = z.object({
  name: z.string().min(1).max(100),
  pod_id: z.string().optional(),
  inbox_id: z.string().optional(),
  /** Who is told when a domain registered with this key hits bounce-rate warnings or a suspension. */
  email: z.string().max(320).optional(),
});

function serialize(k: any) {
  return {
    api_key_id: k.id,
    name: k.name,
    email: k.email ?? null,
    prefix: `rm_${k.prefix}`,
    pod_id: k.pod_id,
    inbox_id: k.inbox_address ?? null,
    last_used_at: k.last_used_at,
    created_at: k.created_at,
  };
}

export async function listApiKeys(s: Services, a: Auth) {
  const f = scopeFilter(a, "k", 1);
  const rows = await s.db.query(
    `SELECT k.*, i.address AS inbox_address FROM api_keys k LEFT JOIN inboxes i ON i.id = k.inbox_id
      WHERE ${f.sql} ORDER BY k.created_at DESC`,
    f.params,
  );
  return { count: rows.length, api_keys: rows.map(serialize) };
}

/** Keys can only be created at or below the caller's own scope. */
export async function createApiKey(s: Services, a: Auth, body: unknown) {
  requireNoInboxScope(a);
  const input = parse(CreateKey, body);
  let podId: string | null = a.podId;
  let inboxId: string | null = null;
  if (input.pod_id) {
    if (!isUuid(input.pod_id)) throw badRequest("pod_id must be a UUID");
    if (a.podId && a.podId !== input.pod_id) throw notFound("Pod");
    const pod = await s.db.one("SELECT id FROM pods WHERE id = $1::uuid AND org_id = $2::uuid", [input.pod_id, a.orgId]);
    if (!pod) throw notFound("Pod");
    podId = input.pod_id;
  }
  if (input.inbox_id) {
    const inbox = await findInbox(s, a, input.inbox_id);
    if (podId && inbox.pod_id !== podId) throw badRequest("inbox_id is not in pod_id");
    inboxId = inbox.id;
    podId = inbox.pod_id;
  }
  const k = newApiKey();
  const row = await s.db.one(
    `INSERT INTO api_keys (org_id, pod_id, inbox_id, name, prefix, key_hash, email)
     VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6, $7) RETURNING *`,
    [a.orgId, podId, inboxId, input.name, k.prefix, k.hash, normalizeEmail(input.email)],
  );
  return { ...serialize({ ...row, inbox_address: input.inbox_id?.toLowerCase() ?? null }), api_key: k.key };
}

/**
 * Keys are stored only as hashes, so an existing key can never be read back. Rotating issues a
 * new secret for the same key record (same scope, name and alert email) and the old secret stops
 * working immediately. A key may rotate itself; the response carries its replacement.
 */
export async function rotateApiKey(s: Services, a: Auth, id: string) {
  requireNoInboxScope(a);
  if (!isUuid(id)) throw notFound("API key");
  const f = scopeFilter(a, "k", 2);
  const existing = await s.db.one<any>(`SELECT k.id FROM api_keys k WHERE k.id = $1::uuid AND ${f.sql}`, [id, ...f.params]);
  if (!existing) throw notFound("API key");
  const k = newApiKey();
  const row = await s.db.one(
    "UPDATE api_keys SET prefix = $2, key_hash = $3, last_used_at = NULL WHERE id = $1::uuid RETURNING *",
    [id, k.prefix, k.hash],
  );
  invalidateAuth(s);
  const inbox = row.inbox_id ? await s.db.one<any>("SELECT address FROM inboxes WHERE id = $1::uuid", [row.inbox_id]) : null;
  return { ...serialize({ ...row, inbox_address: inbox?.address ?? null }), api_key: k.key };
}

export async function deleteApiKey(s: Services, a: Auth, id: string) {
  requireNoInboxScope(a);
  if (!isUuid(id)) throw notFound("API key");
  const f = scopeFilter(a, "k", 2);
  const n = await s.db.exec(`DELETE FROM api_keys k WHERE k.id = $1::uuid AND ${f.sql}`, [id, ...f.params]);
  if (!n) throw notFound("API key");
  invalidateAuth(s);
}
