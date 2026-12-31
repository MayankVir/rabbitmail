import type { Services } from "../lib/services";
import { type Auth, scopeFilter } from "./auth";
import { badRequest, conflict, notFound } from "../lib/errors";
import { isUuid } from "../lib/ids";
import { isValidDomain, parseMailbox } from "../lib/addresses";
import { parse, z } from "../lib/validate";
import { findInbox } from "./inboxes";
import { invalidateLists } from "./policy";

const CreateEntry = z.object({
  direction: z.enum(["send", "receive"]),
  type: z.enum(["allow", "block"]),
  entry: z.string().min(3).max(320),
  pod_id: z.string().optional(),
  inbox_id: z.string().optional(),
  reason: z.string().max(500).optional(),
});

const serialize = (e: any) => ({
  entry_id: e.id,
  direction: e.direction,
  type: e.list_type,
  entry: e.entry,
  pod_id: e.pod_id,
  inbox_id: e.inbox_address ?? null,
  reason: e.reason,
  created_at: e.created_at,
});

function normalizeEntry(raw: string) {
  const v = raw.trim().toLowerCase();
  if (v.includes("@")) return parseMailbox(v).address;
  if (!isValidDomain(v)) throw badRequest(`entry must be an email address or a domain: ${raw}`);
  return v;
}

/**
 * Org keys see every entry. Pod keys see org-wide entries plus their pod's.
 * Inbox keys see org-wide entries, their pod's, and their own inbox's: everything that applies to them.
 */
export async function listEntries(s: Services, a: Auth, q: { direction?: string; type?: string }) {
  const params: unknown[] = [a.orgId, a.podId, a.inboxId, q.direction ?? null, q.type ?? null];
  const rows = await s.db.query(
    `SELECT l.*, i.address AS inbox_address FROM list_entries l LEFT JOIN inboxes i ON i.id = l.inbox_id
      WHERE l.org_id = $1::uuid
        AND ($2::uuid IS NULL OR l.pod_id IS NULL OR l.pod_id = $2::uuid)
        AND ($3::uuid IS NULL OR l.inbox_id IS NULL OR l.inbox_id = $3::uuid)
        AND ($4::text IS NULL OR l.direction = $4::text)
        AND ($5::text IS NULL OR l.list_type = $5::text)
      ORDER BY l.created_at DESC`,
    params as any,
  );
  return { count: rows.length, entries: rows.map(serialize) };
}

export async function createEntry(s: Services, a: Auth, body: unknown) {
  const input = parse(CreateEntry, body);
  let podId = a.podId ?? input.pod_id ?? null;
  let inboxId: string | null = a.inboxId;
  let inboxAddress: string | null = a.inboxAddress;
  if (input.inbox_id) {
    const inbox = await findInbox(s, a, input.inbox_id);
    inboxId = inbox.id;
    inboxAddress = inbox.address;
    podId = inbox.pod_id;
  }
  if (podId && !isUuid(podId)) throw badRequest("pod_id must be a UUID");
  if (a.podId && podId !== a.podId) throw notFound("Pod");
  const entry = normalizeEntry(input.entry);
  const row = await s.db.one(
    `INSERT INTO list_entries (org_id, pod_id, inbox_id, direction, list_type, entry, reason)
     VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6, $7)
     ON CONFLICT DO NOTHING RETURNING *`,
    [a.orgId, podId, inboxId, input.direction, input.type, entry, input.reason ?? null],
  );
  if (!row) throw conflict("entry_exists", `${entry} is already on this list`);
  invalidateLists(s, a.orgId);
  return serialize({ ...row, inbox_address: inboxAddress });
}

export async function deleteEntry(s: Services, a: Auth, id: string) {
  if (!isUuid(id)) throw notFound("List entry");
  const f = scopeFilter(a, "l", 2);
  const n = await s.db.exec(`DELETE FROM list_entries l WHERE l.id = $1::uuid AND ${f.sql}`, [id, ...f.params]);
  if (!n) throw notFound("List entry");
  invalidateLists(s, a.orgId);
}

/* Suppressions: addresses that hard-bounced or complained. Org-wide. */

export async function listSuppressions(s: Services, a: Auth, q: { limit: number; reason?: string }) {
  const rows = await s.db.query(
    `SELECT address, reason, detail, created_at FROM suppressions
      WHERE org_id = $1::uuid AND ($2::text IS NULL OR reason = $2::text)
      ORDER BY created_at DESC LIMIT $3::int`,
    [a.orgId, q.reason ?? null, q.limit],
  );
  return { count: rows.length, suppressions: rows };
}

export async function deleteSuppression(s: Services, a: Auth, address: string) {
  const n = await s.db.exec("DELETE FROM suppressions WHERE org_id = $1::uuid AND address = $2", [
    a.orgId,
    decodeURIComponent(address).toLowerCase(),
  ]);
  if (!n) throw notFound("Suppression");
}
