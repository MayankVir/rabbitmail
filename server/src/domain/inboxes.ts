import { randomBytes } from "node:crypto";
import type { Services } from "../lib/services";
import { type Auth, requireNoInboxScope, scopeFilter } from "./auth";
import { badRequest, conflict, forbidden, notFound } from "../lib/errors";
import { decodeCursor, encodeCursor, isUuid } from "../lib/ids";
import { isValidLocalPart } from "../lib/addresses";
import { clientId, parse, z } from "../lib/validate";
import { planOf } from "./orgs";
import { cached, orgReadKey } from "../lib/cache";
import { metadataMode, metadataSchema, mergeMetadata, type Metadata } from "./metadata";

export interface InboxRow {
  id: string;
  address: string;
  org_id: string;
  pod_id: string | null;
  domain_id: string | null;
  display_name: string | null;
  client_id: string | null;
  suspended_at: string | null;
  suspended_reason: string | null;
  metadata?: Metadata;
  created_at: string;
  updated_at: string;
}

const CreateInbox = z.object({
  username: z.string().min(1).max(64).optional(),
  domain: z.string().min(3).max(253).optional(),
  display_name: z.string().max(200).optional(),
  client_id: clientId,
  pod_id: z.string().optional(),
  metadata: metadataSchema.optional(),
});

const UpdateInbox = z.object({ display_name: z.string().max(200).nullable().optional(), metadata: metadataSchema.optional(), mode: metadataMode });

/** Mail activity joined onto list responses so a console can show "last sent" without N+1 calls. */
export interface InboxActivity {
  last_sent_at?: string | null;
  last_sent_subject?: string | null;
  last_sent_to?: string[] | null;
  last_received_at?: string | null;
}

export function serializeInbox(i: InboxRow & InboxActivity & { domain_status?: string | null }) {
  return {
    inbox_id: i.address,
    email: i.address,
    domain: i.address.slice(i.address.lastIndexOf("@") + 1),
    // Only present on list responses, where the domain is joined in.
    ...(i.domain_status !== undefined ? { dns_verified: i.domain_status === "verified", domain_status: i.domain_status } : {}),
    ...(i.last_sent_at !== undefined
      ? {
          last_sent_at: i.last_sent_at,
          last_sent_subject: i.last_sent_subject ?? null,
          last_sent_to: i.last_sent_to ?? [],
          last_received_at: i.last_received_at ?? null,
        }
      : {}),
    pod_id: i.pod_id,
    metadata: i.metadata ?? {},
    display_name: i.display_name,
    client_id: i.client_id,
    suspended_at: i.suspended_at,
    created_at: i.created_at,
    updated_at: i.updated_at,
  };
}

/** Look up an inbox by address (or internal id) within the caller's scope. */
export async function findInbox(s: Services, a: Auth, idOrAddress: string): Promise<InboxRow> {
  const key = decodeURIComponent(idOrAddress).toLowerCase();
  const byId = isUuid(key);
  const f = scopeFilter(a, "i", 2, "id");
  const row = await s.db.one<InboxRow>(
    `SELECT * FROM inboxes i WHERE ${byId ? "i.id = $1::uuid" : "i.address = $1"} AND ${f.sql}`,
    [key, ...f.params],
  );
  if (!row) throw notFound("Inbox");
  return row;
}

export function randomUsername() {
  const words = ["swift", "bright", "calm", "keen", "bold", "quick", "clever", "steady", "sunny", "brave"];
  const animals = ["rabbit", "otter", "falcon", "lynx", "heron", "fox", "badger", "wren", "orca", "ibex"];
  const b = randomBytes(3);
  return `${words[b[0] % words.length]}${animals[b[1] % animals.length]}${100 + (b[2] % 900)}`;
}

export async function createInbox(s: Services, a: Auth, body: unknown, podIdFromPath?: string) {
  requireNoInboxScope(a);
  const input = parse(CreateInbox, body);
  let podId = a.podId ?? podIdFromPath ?? input.pod_id ?? null;
  if (podId && !isUuid(podId)) throw badRequest("pod_id must be a UUID");
  if (a.podId && podId !== a.podId) throw notFound("Pod");
  if (podId && !(await s.db.one("SELECT 1 AS ok FROM pods WHERE id = $1::uuid AND org_id = $2::uuid", [podId, a.orgId]))) {
    throw notFound("Pod");
  }

  if (input.client_id) {
    const existing = await s.db.one<InboxRow>("SELECT * FROM inboxes WHERE org_id = $1::uuid AND client_id = $2", [a.orgId, input.client_id]);
    if (existing) return { status: 200, body: serializeInbox(existing) };
  }

  if (a.org.suspended_at) throw forbidden("account_suspended", "Account suspended", "Contact support.");
  const limit = planOf(s, a.org).inboxes;
  if (limit !== null) {
    const c = await s.db.one<{ n: number }>("SELECT count(*)::int AS n FROM inboxes WHERE org_id = $1::uuid", [a.orgId]);
    if (c!.n >= limit) throw forbidden("limit_exceeded", `Your plan allows ${limit} inboxes`, "Upgrade your plan on the Billing page, or delete an inbox.");
  }

  const domain = (input.domain ?? s.config.sharedDomain).toLowerCase();
  if (!domain) throw badRequest("domain is required: no shared domain is configured");
  let domainId: string | null = null;
  if (domain !== s.config.sharedDomain) {
    const d = await s.db.one<any>("SELECT * FROM domains WHERE name = $1 AND org_id = $2::uuid", [domain, a.orgId]);
    if (!d) throw notFound(`Domain ${domain}`);
    if (podId && d.pod_id && d.pod_id !== podId) throw notFound(`Domain ${domain}`);
    if (d.status !== "verified" && d.status !== "verifying") {
      throw forbidden("domain_not_verified", `${domain} is not verified yet`, "Publish the DNS records, then call POST /v0/domains/{id}/verify.");
    }
    const perDomain = planOf(s, a.org).inboxesPerDomain;
    if (perDomain !== null) {
      const used = await s.db.one<{ n: number }>("SELECT count(*)::int AS n FROM inboxes WHERE domain_id = $1::uuid", [d.id]);
      if (used!.n >= perDomain) {
        throw forbidden("limit_exceeded", `Your plan allows ${perDomain} inboxes per domain`, `${domain} already has ${used!.n}. Delete one or use another domain.`);
      }
    }
    domainId = d.id;
    // An inbox always lives in its domain's pod.
    podId = podId ?? d.pod_id ?? null;
  }

  const username = (input.username ?? randomUsername()).toLowerCase();
  if (!isValidLocalPart(username)) throw badRequest(`Invalid username: ${input.username}`);
  if (username.includes("+")) throw badRequest("username cannot contain '+' (it is used for sub-addressing)");
  const address = `${username}@${domain}`;
  if (await s.db.one("SELECT 1 AS ok FROM inboxes WHERE address = $1", [address])) {
    throw conflict("inbox_exists", `${address} is already taken`);
  }
  const row = await s.db.one<InboxRow>(
    `INSERT INTO inboxes (address, org_id, pod_id, domain_id, display_name, client_id, metadata)
     VALUES ($1, $2::uuid, $3::uuid, $4::uuid, $5, $6, $7::jsonb) RETURNING *`,
    [address, a.orgId, podId, domainId, input.display_name ?? null, input.client_id ?? null, input.metadata ?? {}],
  );
  return { status: 201, body: serializeInbox(row!) };
}

export interface InboxFilters {
  limit: number;
  page_token?: string;
  pod_id?: string;
  /** Domain name, e.g. "mail.example.com". */
  domain?: string;
  domain_id?: string;
  /** true = only inboxes whose domain has all DNS records verified, false = the rest. */
  dns_verified?: boolean;
  /** pending | verifying | verified | failed */
  domain_status?: string;
  suspended?: boolean;
  after?: Date;
  before?: Date;
}

/** Seconds an inbox list page may be served from cache (each row looks up the latest sent and received mail). */
const INBOX_LIST_TTL_MS = 15_000;

export async function listInboxes(s: Services, a: Auth, q: InboxFilters) {
  // Keyed by everything that shapes the answer: the caller's scope and every filter.
  const key = orgReadKey(a.orgId, "inboxes", a.podId ?? null, a.inboxId ?? null, q);
  return cached(s, key, INBOX_LIST_TTL_MS, () => loadInboxes(s, a, q));
}

async function loadInboxes(s: Services, a: Auth, q: InboxFilters) {
  const cur = decodeCursor(q.page_token);
  const f = scopeFilter(a, "i", 1, "id");
  const params: unknown[] = [...f.params];
  let extra = "";
  if (q.pod_id) {
    if (!isUuid(q.pod_id)) throw badRequest("pod_id must be a UUID");
    params.push(q.pod_id);
    extra += ` AND i.pod_id = $${params.length}::uuid`;
  }
  if (q.domain) {
    params.push(q.domain.toLowerCase());
    extra += ` AND split_part(i.address, '@', 2) = $${params.length}`;
  }
  if (q.domain_id) {
    if (!isUuid(q.domain_id)) throw badRequest("domain_id must be a UUID");
    params.push(q.domain_id);
    extra += ` AND d.id = $${params.length}::uuid`;
  }
  if (q.domain_status) {
    if (!["pending", "verifying", "verified", "failed"].includes(q.domain_status)) {
      throw badRequest("domain_status must be one of pending, verifying, verified, failed");
    }
    params.push(q.domain_status);
    extra += ` AND d.status = $${params.length}`;
  }
  if (q.dns_verified !== undefined) extra += q.dns_verified ? ` AND d.status = 'verified'` : ` AND d.status IS DISTINCT FROM 'verified'`;
  if (q.suspended !== undefined) extra += q.suspended ? ` AND i.suspended_at IS NOT NULL` : ` AND i.suspended_at IS NULL`;
  if (q.after) {
    params.push(q.after);
    extra += ` AND i.created_at > $${params.length}::timestamptz`;
  }
  if (q.before) {
    params.push(q.before);
    extra += ` AND i.created_at < $${params.length}::timestamptz`;
  }
  params.push(cur?.t ?? null, cur?.id ?? null, q.limit + 1);
  const n = params.length;
  const rows = await s.db.query<InboxRow & InboxActivity & { domain_status: string | null }>(
    `SELECT i.*, d.status AS domain_status,
            ls.created_at AS last_sent_at, ls.subject AS last_sent_subject, ls.to_addrs AS last_sent_to,
            lr.created_at AS last_received_at
       FROM inboxes i LEFT JOIN domains d ON d.name = split_part(i.address, '@', 2)
       LEFT JOIN LATERAL (
         SELECT m.created_at, m.subject, m.to_addrs FROM messages m
          WHERE m.inbox_id = i.id AND m.direction = 'outbound'
          ORDER BY m.created_at DESC, m.id DESC LIMIT 1
       ) ls ON true
       LEFT JOIN LATERAL (
         SELECT m.created_at FROM messages m
          WHERE m.inbox_id = i.id AND m.direction = 'inbound' AND NOT ('spam' = ANY(m.labels))
          ORDER BY m.created_at DESC, m.id DESC LIMIT 1
       ) lr ON true
      WHERE ${f.sql}${extra}
       AND ($${n - 2}::timestamptz IS NULL OR (i.created_at, i.id) < ($${n - 2}::timestamptz, $${n - 1}::uuid))
     ORDER BY i.created_at DESC, i.id DESC LIMIT $${n}::int`,
    params as any,
  );
  const page = rows.slice(0, q.limit);
  return {
    count: page.length,
    inboxes: page.map(serializeInbox),
    next_page_token: rows.length > q.limit ? encodeCursor({ t: page.at(-1)!.created_at, id: page.at(-1)!.id }) : null,
  };
}

export async function updateInbox(s: Services, a: Auth, id: string, body: unknown) {
  const inbox = await findInbox(s, a, id);
  const input = parse(UpdateInbox, body);
  const displayName = input.display_name === undefined ? inbox.display_name : input.display_name;
  const metadata = input.metadata ? mergeMetadata(inbox.metadata, input.metadata, input.mode) : (inbox.metadata ?? {});
  const row = await s.db.one<InboxRow>(
    "UPDATE inboxes SET display_name = $2, metadata = $3::jsonb, updated_at = now() WHERE id = $1::uuid RETURNING *",
    [inbox.id, displayName, metadata],
  );
  return serializeInbox(row!);
}

export async function deleteInbox(s: Services, a: Auth, id: string) {
  requireNoInboxScope(a);
  const inbox = await findInbox(s, a, id);
  // Inbound raw mail and attachments are shared when one email reaches several of our inboxes,
  // so only delete objects nothing outside this inbox still references.
  const keys = await s.db.query<{ k: string }>(
    `SELECT m.body_key AS k FROM messages m WHERE m.inbox_id = $1::uuid AND m.body_key IS NOT NULL
     UNION ALL
     SELECT m.raw_key AS k FROM messages m WHERE m.inbox_id = $1::uuid AND m.raw_key IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM messages m2 WHERE m2.raw_key = m.raw_key AND m2.inbox_id <> $1::uuid)
     UNION ALL
     SELECT a.s3_key AS k FROM attachments a JOIN messages m ON m.id = a.message_id WHERE m.inbox_id = $1::uuid
        AND NOT EXISTS (SELECT 1 FROM attachments a2 JOIN messages m2 ON m2.id = a2.message_id
                         WHERE a2.s3_key = a.s3_key AND m2.inbox_id <> $1::uuid)`,
    [inbox.id],
  );
  await s.db.exec("DELETE FROM inboxes WHERE id = $1::uuid", [inbox.id]);
  await s.blob.delete(keys.map((r) => r.k)).catch((e) => s.log("warn", "blob cleanup failed", { error: String(e) }));
}
