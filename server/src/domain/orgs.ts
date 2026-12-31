import type { Services } from "../lib/services";
import type { Auth, OrgRow } from "./auth";
import { badRequest, notFound } from "../lib/errors";
import { newApiKey } from "../lib/ids";
import type { Plan } from "../lib/services";
import { withAddons } from "./billing/catalog";
import { invalidateAuth } from "./auth";

/** An organization's limits: its plan's, plus any add-ons it pays for. Pass a plan name for the bare plan. */
export function planOf(s: Services, org: string | Pick<OrgRow, "plan" | "billing_addons">): Plan {
  if (typeof org === "string") return s.config.plans[org] ?? s.config.plans.free;
  return withAddons(s.config.plans[org.plan] ?? s.config.plans.free, org.billing_addons);
}

export function serializeOrg(s: Services, o: OrgRow, counts?: Record<string, number>) {
  return {
    organization_id: o.id,
    name: o.name,
    plan: o.plan,
    limits: planOf(s, o),
    suspended_at: o.suspended_at,
    suspended_reason: o.suspended_reason,
    contact_email: o.contact_email ?? null,
    ...(counts ?? {}),
    created_at: o.created_at,
  };
}

/** Admin: create an organization and its first organization-level API key. */
export async function createOrganization(s: Services, input: { name: string; plan?: string; email?: string }) {
  const plan = input.plan ?? "free";
  if (!s.config.plans[plan]) throw badRequest(`Unknown plan: ${plan}`);
  const email = normalizeEmail(input.email);
  return s.db.tx(async (db) => {
    const org = await db.one<OrgRow>("INSERT INTO organizations (name, plan, contact_email) VALUES ($1, $2, $3) RETURNING *", [
      input.name,
      plan,
      email,
    ]);
    const k = newApiKey();
    await db.exec("INSERT INTO api_keys (org_id, name, prefix, key_hash, email) VALUES ($1::uuid, $2, $3, $4, $5)", [
      org!.id,
      "default",
      k.prefix,
      k.hash,
      email,
    ]);
    return { organization: serializeOrg(s, org!), api_key: k.key };
  });
}

export async function getOrganization(s: Services, a: Auth) {
  const counts = await s.db.one<any>(
    `SELECT (SELECT count(*) FROM inboxes WHERE org_id = $1::uuid)::int AS inbox_count,
            (SELECT count(*) FROM domains WHERE org_id = $1::uuid)::int AS domain_count,
            (SELECT count(*) FROM pods WHERE org_id = $1::uuid)::int AS pod_count`,
    [a.orgId],
  );
  return { ...serializeOrg(s, a.org, counts ?? {}), role: a.user ? (a.user.isSuperadmin ? "superadmin" : a.user.role) : "api_key" };
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Lowercase and validate an email address; undefined/empty means "none". */
export function normalizeEmail(email: unknown): string | null {
  if (email === undefined || email === null || email === "") return null;
  if (typeof email !== "string" || !EMAIL_RE.test(email.trim())) throw badRequest("email must be a valid email address");
  return email.trim().toLowerCase();
}

/** Change an organization's name, plan and/or the contact email that receives its alerts. */
export async function updateOrganization(s: Services, orgId: string, input: { name?: string; plan?: string; contact_email?: string | null }) {
  if (input.plan !== undefined && !s.config.plans[input.plan]) throw badRequest(`Unknown plan: ${input.plan}`);
  if (input.name !== undefined && (typeof input.name !== "string" || !input.name.trim() || input.name.length > 100)) {
    throw badRequest("name must be 1-100 characters");
  }
  const email = input.contact_email === undefined ? undefined : normalizeEmail(input.contact_email);
  const o = await s.db.one<OrgRow>(
    `UPDATE organizations
        SET plan = coalesce($2, plan),
            name = coalesce($5, name),
            contact_email = CASE WHEN $3::boolean THEN $4 ELSE contact_email END,
            updated_at = now()
      WHERE id = $1::uuid RETURNING *`,
    [orgId, input.plan ?? null, email !== undefined, email ?? null, input.name?.trim() ?? null],
  );
  if (!o) throw notFound("Organization");
  invalidateAuth(s);
  return serializeOrg(s, o);
}

export const setPlan = (s: Services, orgId: string, plan: string) => updateOrganization(s, orgId, { plan });

export async function suspendOrganization(s: Services, orgId: string, reason: string) {
  await s.db.exec(
    "UPDATE organizations SET suspended_at = now(), suspended_reason = $2, updated_at = now() WHERE id = $1::uuid AND suspended_at IS NULL",
    [orgId, reason],
  );
  invalidateAuth(s);
  s.log("warn", "organization suspended", { orgId, reason });
}

export async function unsuspendOrganization(s: Services, orgId: string) {
  const o = await s.db.one<OrgRow>(
    "UPDATE organizations SET suspended_at = NULL, suspended_reason = NULL, updated_at = now() WHERE id = $1::uuid RETURNING *",
    [orgId],
  );
  if (!o) throw notFound("Organization");
  invalidateAuth(s);
  return serializeOrg(s, o);
}
