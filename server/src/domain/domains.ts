/**
 * Custom domains on SES: we generate a 1024-bit DKIM key (BYODKIM, fits a single 255-char TXT
 * string on every DNS host), hand the private key to SES and keep only the public key.
 * Inbound needs nothing per domain: the catch-all receipt rule covers every verified identity.
 */
import { generateKeyPairSync } from "node:crypto";
import type { Services } from "../lib/services";
import { type Auth, requireNoInboxScope, scopeFilter } from "./auth";
import { ApiError, badRequest, conflict, forbidden, notFound } from "../lib/errors";
import { decodeCursor, encodeCursor, isUuid } from "../lib/ids";
import { isValidDomain, isValidLocalPart } from "../lib/addresses";
import { parse, z } from "../lib/validate";
import { planOf } from "./orgs";
import { withEvents } from "./events";
import { randomUsername, serializeInbox, type InboxRow } from "./inboxes";
import { assignDomainPod, metadataMode, metadataSchema, moveDomainToPod, resolvePodFromMetadata, updateRowMetadata, type Metadata } from "./metadata";
import { invalidateDomain } from "./policy";

const DKIM_SELECTOR = "rm1";
/** Inboxes created automatically on every submitted domain unless the caller says otherwise. */
export const DEFAULT_INBOXES_PER_DOMAIN = 5;
/** Request-shape ceiling only. The real per-domain cap is the plan's inboxesPerDomain, checked below. */
const INBOX_INPUT_CEILING = 1000;
const MAX_BULK_DOMAINS = 50;

const CreateDomain = z.object({
  domain: z.string().min(3).max(253),
  feedback_enabled: z.boolean().optional(),
  inbound_enabled: z.boolean().optional(),
  pod_id: z.string().optional(),
  /** How many inboxes to create on the domain (default 5). */
  inbox_count: z.number().int().min(0).max(INBOX_INPUT_CEILING).optional(),
  /** Local parts for the new inboxes; any remaining inboxes get random names. */
  inbox_usernames: z.array(z.string().min(1).max(64)).max(INBOX_INPUT_CEILING).optional(),
  /** Customer metadata. Its source key (or the domain's root) picks the pod when pod_id is not given. */
  metadata: metadataSchema.optional(),
});

const CreateDomainsBulk = z.object({
  domains: z.array(z.string().min(3).max(253)).min(1).max(MAX_BULK_DOMAINS),
  pod_id: z.string().optional(),
  inbox_count: z.number().int().min(0).max(INBOX_INPUT_CEILING).optional(),
  feedback_enabled: z.boolean().optional(),
  inbound_enabled: z.boolean().optional(),
  metadata: metadataSchema.optional(),
});

const UpdateDomain = z.object({ metadata: metadataSchema, mode: metadataMode, move: z.boolean().optional() });
const MoveDomain = z.object({ pod_id: z.string().nullable().optional(), metadata: metadataSchema.optional() });

export interface DomainRow {
  id: string;
  org_id: string | null;
  pod_id: string | null;
  name: string;
  status: string;
  dkim_selector: string;
  dkim_public_key: string;
  dkim_status: string | null;
  mail_from_domain: string;
  mail_from_status: string | null;
  mx_status: string | null;
  inbound_enabled: boolean;
  feedback_enabled: boolean;
  ses_tenant: string | null;
  failure_reason: string | null;
  verified_at: string | null;
  last_checked_at: string | null;
  suspended_at: string | null;
  suspended_reason: string | null;
  reputation_level: number;
  reputation_reset_at: string | null;
  created_by_key_id: string | null;
  metadata?: Metadata;
  created_at: string;
}

export const inboundMxHost = (region: string) => `inbound-smtp.${region}.amazonaws.com`;
export const feedbackMxHost = (region: string) => `feedback-smtp.${region}.amazonses.com`;
export const tenantName = (orgId: string) => `org-${orgId}`;

function recordStatus(s: string | null | undefined) {
  if (s === "SUCCESS" || s === "VERIFIED") return "verified";
  if (s === "FAILED") return "failed";
  return "pending";
}

export function domainRecords(region: string, d: DomainRow) {
  const recs: Record<string, unknown>[] = [
    { purpose: "receiving", type: "MX", name: d.name, value: inboundMxHost(region), priority: 10, status: recordStatus(d.mx_status) },
  ];
  recs.push(
    { purpose: "mail_from", type: "MX", name: d.mail_from_domain, value: feedbackMxHost(region), priority: 10, status: recordStatus(d.mail_from_status) },
    { purpose: "spf", type: "TXT", name: d.mail_from_domain, value: "v=spf1 include:amazonses.com -all", status: recordStatus(d.mail_from_status) },
    { purpose: "dkim", type: "TXT", name: `${d.dkim_selector}._domainkey.${d.name}`, value: `v=DKIM1; k=rsa; p=${d.dkim_public_key}`, status: recordStatus(d.dkim_status) },
    { purpose: "dmarc", type: "TXT", name: `_dmarc.${d.name}`, value: "v=DMARC1; p=reject; adkim=r; aspf=r", status: "recommended" },
  );
  return recs;
}

export function serializeDomain(s: Services, d: DomainRow & { inbox_count?: number }) {
  return {
    domain_id: d.id,
    domain: d.name,
    pod_id: d.pod_id,
    metadata: d.metadata ?? {},
    status: d.status,
    inbound_enabled: d.inbound_enabled,
    feedback_enabled: d.feedback_enabled,
    failure_reason: d.failure_reason,
    dns_verified: d.status === "verified",
    reputation: {
      status: d.suspended_at ? "suspended" : d.reputation_level > 0 ? "warning" : "ok",
      level: d.reputation_level,
      suspended_at: d.suspended_at,
      suspended_reason: d.suspended_reason,
    },
    records: domainRecords(s.config.region, d),
    ...(d.inbox_count !== undefined ? { inbox_count: d.inbox_count } : {}),
    verified_at: d.verified_at,
    created_at: d.created_at,
  };
}

export function zoneFile(s: Services, d: DomainRow) {
  const lines = [`; RabbitMail DNS records for ${d.name}`, `$ORIGIN ${d.name}.`];
  for (const r of domainRecords(s.config.region, d) as any[]) {
    const host = r.name === d.name ? "@" : r.name.slice(0, -(d.name.length + 1));
    if (r.type === "MX") lines.push(`${host}\t3600\tIN\tMX\t${r.priority} ${r.value}.`);
    else lines.push(`${host}\t3600\tIN\tTXT\t"${r.value}"`);
  }
  return lines.join("\n") + "\n";
}

function generateDkimKey() {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 1024,
    publicKeyEncoding: { type: "spki", format: "der" },
    privateKeyEncoding: { type: "pkcs1", format: "der" },
  });
  return { publicKey: publicKey.toString("base64"), privateKey: privateKey.toString("base64") };
}

/** Create the SES identity, then the row. The private key never touches our database. */
async function provision(
  s: Services,
  input: { orgId: string | null; podId: string | null; name: string; inbound: boolean; feedback: boolean; keyId?: string | null },
) {
  const name = input.name.toLowerCase().replace(/\.$/, "");
  if (!isValidDomain(name)) throw badRequest(`Invalid domain: ${input.name}`);
  const existing = await s.db.one("SELECT id FROM domains WHERE name = $1", [name]);
  if (existing) throw conflict("domain_exists", `${name} is already registered`);

  const key = generateDkimKey();
  // New domains join the org's SES tenant when tenants are on globally, or when the org was already moved into one.
  const orgOnTenant = input.orgId
    ? !!(await s.db.one("SELECT 1 FROM domains WHERE org_id = $1::uuid AND ses_tenant IS NOT NULL LIMIT 1", [input.orgId]))
    : false;
  const tenant = (s.config.sesTenantsEnabled || orgOnTenant) && input.orgId ? tenantName(input.orgId) : undefined;
  if (tenant) await s.mailer.ensureTenant(tenant);
  const create = () =>
    s.mailer.createDomainIdentity({
      domain: name,
      selector: DKIM_SELECTOR,
      privateKeyBase64: key.privateKey,
      mailFromDomain: `mail.${name}`,
      configurationSet: s.config.configSetDefault,
      tenant,
    });
  try {
    try {
      await create();
    } catch (e: any) {
      // Our own leftover (e.g. an earlier attempt that failed halfway, with no row here): replace it.
      if (e?.name !== "AlreadyExistsException" || !(await s.mailer.isOwnIdentity?.(name))) throw e;
      s.log("warn", "replacing leftover identity", { domain: name });
      await s.mailer.deleteDomainIdentity(name);
      await create();
    }
  } catch (e: any) {
    if (e?.name === "AlreadyExistsException") {
      // The identity exists in this SES account but not in our database: it belongs to someone
      // else (another product in the same AWS account). Never take it over.
      throw conflict("domain_taken", `${name} is already registered with the email provider`);
    }
    throw e;
  }
  try {
    return await s.db.one<DomainRow>(
      `INSERT INTO domains (org_id, pod_id, name, status, dkim_selector, dkim_public_key, mail_from_domain,
                            inbound_enabled, feedback_enabled, ses_tenant, created_by_key_id)
       VALUES ($1::uuid, $2::uuid, $3, 'pending', $4, $5, $6, $7::boolean, $8::boolean, $9, $10::uuid) RETURNING *`,
      [input.orgId, input.podId, name, DKIM_SELECTOR, key.publicKey, `mail.${name}`, input.inbound, input.feedback, tenant ?? null, input.keyId ?? null],
    );
  } catch (e) {
    await s.mailer.deleteDomainIdentity(name).catch(() => undefined);
    throw e;
  }
}

/**
 * Create `count` inboxes on a freshly registered domain, in one transaction. Usernames come from
 * the caller first, then random names. The domain is brand new, so addresses cannot collide.
 */
async function provisionInboxes(s: Services, d: DomainRow, count: number, usernames: string[] = []): Promise<InboxRow[]> {
  const names: string[] = [];
  for (const raw of usernames) {
    const u = raw.toLowerCase();
    if (!isValidLocalPart(u) || u.includes("+")) throw badRequest(`Invalid inbox username: ${raw}`);
    if (names.includes(u)) throw badRequest(`Duplicate inbox username: ${raw}`);
    names.push(u);
  }
  while (names.length < count) {
    const u = randomUsername();
    if (!names.includes(u)) names.push(u);
  }
  if (!names.length) return [];
  return s.db.tx(async (db) => {
    const rows: InboxRow[] = [];
    for (const u of names) {
      const row = await db.one<InboxRow>(
        `INSERT INTO inboxes (address, org_id, pod_id, domain_id) VALUES ($1, $2::uuid, $3::uuid, $4::uuid) RETURNING *`,
        [`${u}@${d.name}`, d.org_id, d.pod_id, d.id],
      );
      rows.push(row!);
    }
    return rows;
  });
}

type CreateDomainInput = z.infer<typeof CreateDomain>;

async function createDomainFromInput(s: Services, a: Auth, input: CreateDomainInput, podIdFromPath?: string) {
  requireNoInboxScope(a);
  let podId = a.podId ?? podIdFromPath ?? input.pod_id ?? null;
  if (podId && !isUuid(podId)) throw badRequest("pod_id must be a UUID");
  if (a.podId && podId !== a.podId) throw notFound("Pod");
  if (podId && !(await s.db.one("SELECT 1 AS ok FROM pods WHERE id = $1::uuid AND org_id = $2::uuid", [podId, a.orgId]))) {
    throw notFound("Pod");
  }
  if (s.config.sharedDomain && input.domain.toLowerCase() === s.config.sharedDomain) {
    throw conflict("domain_exists", `${input.domain} is the shared domain`);
  }
  const plan = planOf(s, a.org);
  if (plan.domains !== null) {
    const c = await s.db.one<{ n: number }>("SELECT count(*)::int AS n FROM domains WHERE org_id = $1::uuid", [a.orgId]);
    if (c!.n >= plan.domains) throw forbidden("limit_exceeded", `Your plan allows ${plan.domains} custom domains`, "Upgrade your plan or add more on the Billing page.");
  }
  const perDomain = plan.inboxesPerDomain;
  // Unnamed default: 5 inboxes, or fewer if the plan allows fewer per domain.
  const defaultCount = perDomain === null ? DEFAULT_INBOXES_PER_DOMAIN : Math.min(DEFAULT_INBOXES_PER_DOMAIN, perDomain);
  const inboxCount = Math.max(input.inbox_count ?? defaultCount, input.inbox_usernames?.length ?? 0);
  if (perDomain !== null && inboxCount > perDomain) {
    throw forbidden("limit_exceeded", `Your plan allows ${perDomain} inboxes per domain`, "Pass a smaller inbox_count or fewer inbox_usernames.");
  }
  if (plan.inboxes !== null && inboxCount > 0) {
    const c = await s.db.one<{ n: number }>("SELECT count(*)::int AS n FROM inboxes WHERE org_id = $1::uuid", [a.orgId]);
    if (c!.n + inboxCount > plan.inboxes) {
      throw forbidden("limit_exceeded", `Your plan allows ${plan.inboxes} inboxes`, "Upgrade your plan on the Billing page, or pass a smaller inbox_count.");
    }
  }
  // Without an explicit pod, metadata decides it: its source key, else the domain's root.
  if (!podId && input.metadata) podId = (await resolvePodFromMetadata(s, s.db, a, input.metadata, input.domain))?.id ?? null;
  let d = await provision(s, {
    orgId: a.orgId,
    podId,
    name: input.domain,
    inbound: input.inbound_enabled ?? true,
    feedback: input.feedback_enabled ?? true,
    keyId: a.keyId,
  });
  if (input.metadata) d = (await updateRowMetadata(s.db, "domains", d!.id, input.metadata)) as DomainRow;
  const inboxes = await provisionInboxes(s, d!, inboxCount, input.inbox_usernames);
  return { ...serializeDomain(s, d!), inboxes: inboxes.map(serializeInbox) };
}

/** Register a domain and create its inboxes (5 by default). Returns the DNS records to publish. */
export async function createDomain(s: Services, a: Auth, body: unknown, podIdFromPath?: string) {
  return createDomainFromInput(s, a, parse(CreateDomain, body), podIdFromPath);
}

/** Register many domains at once; each succeeds or fails on its own. */
export async function createDomainsBulk(s: Services, a: Auth, body: unknown, podIdFromPath?: string) {
  requireNoInboxScope(a);
  const input = parse(CreateDomainsBulk, body);
  const names = [...new Set(input.domains.map((x) => x.toLowerCase().trim().replace(/\.$/, "")))];
  const results: Record<string, unknown>[] = new Array(names.length);
  const CONCURRENCY = 5;
  let next = 0;
  const worker = async () => {
    while (next < names.length) {
      const i = next++;
      try {
        const d = await createDomainFromInput(
          s,
          a,
          {
            domain: names[i],
            pod_id: input.pod_id,
            inbox_count: input.inbox_count,
            feedback_enabled: input.feedback_enabled,
            inbound_enabled: input.inbound_enabled,
            metadata: input.metadata,
          },
          podIdFromPath,
        );
        results[i] = { domain: names[i], ok: true, result: d };
      } catch (e) {
        if (!(e instanceof ApiError)) throw e;
        results[i] = { domain: names[i], ok: false, error: { code: e.code, message: e.message } };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, names.length) }, worker));
  const created = results.filter((r) => r.ok).length;
  return { count: results.length, created, failed: results.length - created, results };
}

/** Admin: register the shared domain every org can create inboxes on. Idempotent. */
export async function ensureSharedDomain(s: Services) {
  const name = s.config.sharedDomain;
  if (!name) throw badRequest("RM_SHARED_DOMAIN is not configured");
  const existing = await s.db.one<DomainRow>("SELECT * FROM domains WHERE name = $1", [name]);
  if (existing) return serializeDomain(s, existing);
  const d = await provision(s, { orgId: null, podId: null, name, inbound: true, feedback: true });
  return serializeDomain(s, d!);
}

export async function getDomainRow(s: Services, a: Auth, id: string): Promise<DomainRow> {
  if (!isUuid(id)) throw notFound("Domain");
  const f = scopeFilter({ ...a, inboxId: null }, "d", 2);
  const d = await s.db.one<DomainRow>(`SELECT * FROM domains d WHERE d.id = $1::uuid AND ${f.sql}`, [id, ...f.params]);
  if (!d) throw notFound("Domain");
  return d;
}

export interface DomainFilters {
  pod_id?: string;
  /** pending | verifying | verified | failed */
  status?: string;
  dns_verified?: boolean;
  suspended?: boolean;
  limit?: number;
  page_token?: string;
}

export async function listDomains(s: Services, a: Auth, q: DomainFilters = {}) {
  const f = scopeFilter({ ...a, inboxId: null }, "d", 1);
  const params: unknown[] = [...f.params];
  const where = [f.sql];
  if (q.pod_id) {
    if (!isUuid(q.pod_id)) throw badRequest("pod_id must be a UUID");
    params.push(q.pod_id);
    where.push(`d.pod_id = $${params.length}::uuid`);
  }
  if (q.status) {
    if (!["pending", "verifying", "verified", "failed"].includes(q.status)) {
      throw badRequest("status must be one of pending, verifying, verified, failed");
    }
    params.push(q.status);
    where.push(`d.status = $${params.length}`);
  }
  if (q.dns_verified !== undefined) where.push(q.dns_verified ? `d.status = 'verified'` : `d.status <> 'verified'`);
  if (q.suspended !== undefined) where.push(q.suspended ? `d.suspended_at IS NOT NULL` : `d.suspended_at IS NULL`);
  const cur = decodeCursor(q.page_token);
  if (cur) {
    params.push(cur.t, cur.id);
    where.push(`(d.created_at, d.id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`);
  }
  const limit = q.limit ?? 100;
  params.push(limit + 1);
  const rows = await s.db.query<DomainRow & { inbox_count: number }>(
    `SELECT d.*, (SELECT count(*)::int FROM inboxes i WHERE split_part(i.address, '@', 2) = d.name) AS inbox_count
       FROM domains d WHERE ${where.join(" AND ")} ORDER BY d.created_at DESC, d.id DESC LIMIT $${params.length}::int`,
    params as any,
  );
  const page = rows.slice(0, limit);
  return {
    count: page.length,
    domains: page.map((d) => serializeDomain(s, d)),
    next_page_token: rows.length > limit ? encodeCursor({ t: page.at(-1)!.created_at, id: page.at(-1)!.id }) : null,
  };
}

/** Update a domain's metadata; a source key in it assigns the domain's pod (409 if it is in another, unless move). */
export async function updateDomain(s: Services, a: Auth, id: string, body: unknown) {
  requireNoInboxScope(a);
  const d = await getDomainRow(s, a, id);
  const input = parse(UpdateDomain, body);
  await updateRowMetadata(s.db, "domains", d.id, input.metadata, input.mode);
  const { pod, moved } = await assignDomainPod(s, a, d, input.metadata, input.move === true);
  return { ...serializeDomain(s, await getDomainRow(s, a, d.id)), pod_changed: moved, ...(pod ? { pod_name: pod.name } : {}) };
}

/** Move a domain (and its inboxes, threads, messages) into a pod, or out of all pods with pod_id null. */
export async function moveDomain(s: Services, a: Auth, id: string, body: unknown) {
  requireNoInboxScope(a);
  if (a.podId) throw forbidden("missing_permission", "A pod-scoped key cannot move domains between pods", "Use an organization-level API key.");
  const d = await getDomainRow(s, a, id);
  const input = parse(MoveDomain, body);
  let podId: string | null;
  if (input.metadata) {
    const pod = await resolvePodFromMetadata(s, s.db, a, input.metadata, d.name);
    podId = pod!.id;
  } else if (input.pod_id === undefined) {
    throw badRequest("pod_id or metadata is required");
  } else {
    podId = input.pod_id;
    if (podId && (!isUuid(podId) || !(await s.db.one("SELECT 1 AS ok FROM pods WHERE id = $1::uuid AND org_id = $2::uuid", [podId, a.orgId])))) {
      throw notFound("Pod");
    }
  }
  const counts = await moveDomainToPod(s.db, d, podId);
  return { ...serializeDomain(s, await getDomainRow(s, a, d.id)), moved: counts };
}

export async function verifyDomain(s: Services, a: Auth, id: string) {
  requireNoInboxScope(a);
  const d = await getDomainRow(s, a, id);
  return serializeDomain(s, await checkDomain(s, d));
}

export async function deleteDomain(s: Services, a: Auth, id: string) {
  requireNoInboxScope(a);
  const d = await getDomainRow(s, a, id);
  const used = await s.db.one<{ n: number }>("SELECT count(*)::int AS n FROM inboxes WHERE domain_id = $1::uuid", [d.id]);
  if (used!.n > 0) throw conflict("domain_in_use", `${d.name} still has ${used!.n} inboxes. Delete them first.`);
  await deleteDomainRow(s, d);
}

export async function deleteDomainRow(s: Services, d: DomainRow) {
  await s.mailer.deleteDomainIdentity(d.name);
  await s.db.exec("DELETE FROM domains WHERE id = $1::uuid", [d.id]);
}

/** Poll SES + DNS and move the domain through pending → verified / failed. */
export async function checkDomain(s: Services, d: DomainRow): Promise<DomainRow> {
  const ses = await s.mailer.getDomainIdentity(d.name);
  const mx = await s.dns.resolveMx(d.name);
  const want = inboundMxHost(s.config.region);
  const mxStatus = mx.some((r) => r.exchange.toLowerCase().replace(/\.$/, "") === want) ? "VERIFIED" : "PENDING";
  let status = "pending";
  let reason: string | null = null;
  if (!ses.exists) {
    status = "failed";
    reason = "identity_missing";
  } else if (ses.dkimStatus === "FAILED") {
    status = "failed";
    reason = "dkim_failed";
  } else if (ses.verifiedForSending && ses.dkimStatus === "SUCCESS" && mxStatus === "VERIFIED") {
    status = "verified";
  } else if (ses.verifiedForSending || ses.dkimStatus === "SUCCESS") {
    status = "verifying";
  }
  if (ses.mailFromStatus === "FAILED" && !reason) reason = "ses_mail_from_failed";

  const becameVerified = status === "verified" && d.status !== "verified";
  return withEvents(s, async (db, emit) => {
    const row = await db.one<DomainRow>(
      `UPDATE domains SET status = $2, dkim_status = $3, mail_from_status = $4, mx_status = $5, failure_reason = $6,
              last_checked_at = now(), verified_at = CASE WHEN $7::boolean THEN now() ELSE verified_at END
        WHERE id = $1::uuid RETURNING *`,
      [d.id, status, ses.dkimStatus ?? null, ses.mailFromStatus ?? null, mxStatus, reason, becameVerified],
    );
    if (becameVerified && d.org_id) {
      await emit({
        org_id: d.org_id,
        pod_id: d.pod_id,
        event_type: "domain.verified",
        data: { domain: { domain_id: d.id, domain: d.name, status: "verified" } },
      });
    }
    return row!;
  });
}

/** Scheduled: re-check domains that are not verified yet (and verified ones once a day). */
export async function checkPendingDomains(s: Services, limit = 50) {
  const rows = await s.db.query<DomainRow>(
    `SELECT * FROM domains
      WHERE (status IN ('pending', 'verifying') AND (last_checked_at IS NULL OR last_checked_at < now() - interval '2 minutes'))
         OR (status = 'verified' AND last_checked_at < now() - interval '1 day')
      ORDER BY last_checked_at NULLS FIRST LIMIT $1::int`,
    [limit],
  );
  for (const d of rows) {
    try {
      await checkDomain(s, d);
    } catch (e) {
      s.log("warn", "domain check failed", { domain: d.name, error: String(e) });
    }
  }
  return rows.length;
}

/**
 * Superadmin: put an organization in its own SES tenant ("org-<id>") and attach every domain it owns.
 * Sends from those domains then carry the tenant, so SES tracks their reputation separately.
 */
export async function moveOrgToTenant(s: Services, orgId: string) {
  if (!isUuid(orgId)) throw notFound("Organization");
  const org = await s.db.one("SELECT id FROM organizations WHERE id = $1::uuid", [orgId]);
  if (!org) throw notFound("Organization");
  const tenant = tenantName(orgId);
  await s.mailer.ensureTenant(tenant);
  const domains = await s.db.query<{ id: string; name: string }>("SELECT id, name FROM domains WHERE org_id = $1::uuid ORDER BY name", [orgId]);
  const failed: { domain: string; error: string }[] = [];
  let moved = 0;
  for (const d of domains) {
    try {
      await s.mailer.associateIdentity(tenant, d.name);
      await s.db.exec("UPDATE domains SET ses_tenant = $2 WHERE id = $1::uuid", [d.id, tenant]);
      invalidateDomain(s, d.id);
      moved++;
    } catch (e: any) {
      failed.push({ domain: d.name, error: String(e?.message ?? e) });
    }
  }
  return { tenant, domains: domains.length, moved, failed };
}
