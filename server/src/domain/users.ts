/**
 * Console users: username + password sign-in, sessions, and organization memberships.
 * API keys remain the machine credential; a session acts inside one organization at a time,
 * picked with the X-Org-Id header.
 */
import { randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import type { Services } from "../lib/services";
import { ApiError, badRequest, conflict, forbidden, notFound, unauthorized } from "../lib/errors";
import { isUuid, sha256 } from "../lib/ids";
import { parse, z } from "../lib/validate";
import type { Auth, OrgRow } from "./auth";
import { normalizeEmail, planOf } from "./orgs";
import { invalidateAuth } from "./auth";

export type Role = "owner" | "admin" | "member";
export const ROLES: Role[] = ["owner", "admin", "member"];

export interface UserRow {
  id: string;
  username: string;
  email: string | null;
  password_hash: string;
  is_superadmin: boolean;
  last_login_at: string | null;
  created_at: string;
}

export const SESSION_PREFIX = "rms_";
const SESSION_DAYS = 30;

/* ---------------- passwords ---------------- */

const N = 16384, R = 8, P = 1, KEYLEN = 64;

function scrypt(password: string, salt: Buffer, n: number, r: number, p: number): Promise<Buffer> {
  return new Promise((ok, fail) =>
    scryptCb(password, salt, KEYLEN, { N: n, r, p, maxmem: 64 * 1024 * 1024 }, (e, k) => (e ? fail(e) : ok(k))),
  );
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, N, R, P);
  return `scrypt$${N}$${R}$${P}$${salt.toString("base64")}$${key.toString("base64")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [algo, n, r, p, salt, hash] = stored.split("$");
  if (algo !== "scrypt" || !hash) return false;
  const want = Buffer.from(hash, "base64");
  const got = await scrypt(password, Buffer.from(salt, "base64"), Number(n), Number(r), Number(p));
  return got.length === want.length && timingSafeEqual(got, want);
}

/* ---------------- validation ---------------- */

const Username = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9._-]{2,39}$/, "username must be 3-40 characters: letters, digits, dot, dash or underscore");
const Password = z.string().min(8, "password must be at least 8 characters").max(200);

const Signup = z.object({
  username: Username,
  password: Password,
  email: z.string().max(320).optional(),
  organization_name: z.string().trim().min(1).max(100).optional(),
});
const Login = z.object({ username: z.string().trim().toLowerCase().min(1).max(40), password: z.string().min(1).max(200) });
const ChangePassword = z.object({ current_password: z.string().min(1).max(200), new_password: Password });
const AdminCreateUser = z.object({
  username: Username,
  password: Password,
  email: z.string().max(320).optional(),
  is_superadmin: z.boolean().optional(),
  organization_id: z.string().optional(),
  role: z.enum(["owner", "admin", "member"]).optional(),
});
const AddMember = z.object({ username: Username, role: z.enum(["owner", "admin", "member"]).default("member") });
const UpdateMember = z.object({ role: z.enum(["owner", "admin", "member"]) });

/* ---------------- serialization ---------------- */

export const serializeUser = (u: UserRow) => ({
  user_id: u.id,
  username: u.username,
  email: u.email,
  is_superadmin: u.is_superadmin,
  last_login_at: u.last_login_at,
  created_at: u.created_at,
});

/** Organizations the user can open: their memberships, or every organization for a superadmin. */
export async function userOrgs(s: Services, u: Pick<UserRow, "id" | "is_superadmin">) {
  const rows = await s.db.query<OrgRow & { role: Role | null }>(
    u.is_superadmin
      ? `SELECT o.*, m.role FROM organizations o LEFT JOIN memberships m ON m.org_id = o.id AND m.user_id = $1::uuid
          WHERE o.staging_for IS NULL ORDER BY (m.role IS NULL), o.name, o.created_at`
      : `SELECT o.*, m.role FROM memberships m JOIN organizations o ON o.id = m.org_id
          WHERE m.user_id = $1::uuid ORDER BY o.name, o.created_at`,
    [u.id],
  );
  return rows.map((o) => ({
    organization_id: o.id,
    name: o.name,
    plan: o.plan,
    role: o.role ?? (u.is_superadmin ? "superadmin" : null),
    suspended_at: o.suspended_at,
  }));
}

/* ---------------- sessions ---------------- */

async function startSession(s: Services, user: UserRow) {
  const token = `${SESSION_PREFIX}${randomBytes(32).toString("base64url")}`;
  const expires = new Date(s.now().getTime() + SESSION_DAYS * 86400_000);
  await s.db.exec("INSERT INTO sessions (user_id, token_hash, expires_at) VALUES ($1::uuid, $2, $3::timestamptz)", [user.id, sha256(token), expires.toISOString()]);
  await s.db.exec("UPDATE users SET last_login_at = now() WHERE id = $1::uuid", [user.id]);
  return { token, expires_at: expires.toISOString(), user: serializeUser(user), organizations: await userOrgs(s, user) };
}

/** The user behind a session token, or null when the token is unknown or expired. */
export async function userForSession(s: Services, token: string): Promise<(UserRow & { session_id: string }) | null> {
  if (!token.startsWith(SESSION_PREFIX)) return null;
  const row = await s.db.one<UserRow & { session_id: string; last_used_at: string | null }>(
    `SELECT u.*, x.id AS session_id, x.last_used_at FROM sessions x JOIN users u ON u.id = x.user_id
      WHERE x.token_hash = $1 AND x.expires_at > $2::timestamptz`,
    [sha256(token), s.now().toISOString()],
  );
  if (!row) return null;
  if (!row.last_used_at || Date.parse(row.last_used_at) < s.now().getTime() - 5 * 60_000) {
    s.db.exec("UPDATE sessions SET last_used_at = now() WHERE id = $1::uuid", [row.session_id]).catch(() => undefined);
  }
  return row;
}

export function bearer(header: string | undefined | null): string | null {
  const m = header?.match(/^Bearer\s+(\S+)$/i);
  return m?.[1] ?? null;
}

export async function requireSessionUser(s: Services, header: string | undefined | null) {
  const token = bearer(header);
  const u = token ? await userForSession(s, token) : null;
  if (!u) throw new ApiError(401, "unauthorized", "Missing or expired session", "Sign in again.");
  return u;
}

/**
 * Resolve the organization a session acts on. With no X-Org-Id the user's first organization is used.
 * A superadmin may open any organization.
 */
export async function sessionAuth(s: Services, user: UserRow, orgHeader: string | undefined): Promise<Auth> {
  let orgId = orgHeader?.trim() || null;
  if (orgId && !isUuid(orgId)) throw badRequest("X-Org-Id must be an organization id");
  if (!orgId) {
    const first = (await userOrgs(s, user))[0];
    if (!first) throw forbidden("no_organization", "You are not a member of any organization", "Ask an owner to add you, or create one.");
    orgId = first.organization_id;
  }
  const row = await s.db.one<{ org: OrgRow; role: Role | null }>(
    `SELECT to_jsonb(o) AS org, m.role FROM organizations o
       LEFT JOIN memberships m ON m.org_id = o.id AND m.user_id = $2::uuid
      WHERE o.id = $1::uuid`,
    [orgId, user.id],
  );
  if (!row || (!row.role && !user.is_superadmin)) throw notFound("Organization");
  return {
    org: row.org,
    orgId: row.org.id,
    keyId: null,
    podId: null,
    inboxId: null,
    inboxAddress: null,
    user: { id: user.id, username: user.username, isSuperadmin: user.is_superadmin, role: row.role ?? "owner" },
  };
}

/** Members can read and send mail. Changing keys, webhooks, domains, settings or members needs owner or admin. */
export function requireManager(a: Auth) {
  if (a.user && a.user.role === "member" && !a.user.isSuperadmin) {
    throw forbidden("missing_permission", "Your role in this organization cannot do this", "Ask an owner or admin.");
  }
}

/* ---------------- auth endpoints ---------------- */

export function signupEnabled() {
  return (process.env.RM_SIGNUP ?? "open").toLowerCase() !== "closed";
}

async function insertUser(s: Services, db: Services["db"], input: { username: string; password: string; email?: string; is_superadmin?: boolean }) {
  const taken = await db.one("SELECT 1 FROM users WHERE username = $1", [input.username]);
  if (taken) throw conflict("username_taken", "That username is taken");
  return (await db.one<UserRow>(
    "INSERT INTO users (username, email, password_hash, is_superadmin) VALUES ($1, $2, $3, $4) RETURNING *",
    [input.username, normalizeEmail(input.email), await hashPassword(input.password), input.is_superadmin ?? false],
  ))!;
}

/** Sign up: creates the user and an organization they own, then signs them in. */
export async function signup(s: Services, body: unknown) {
  if (!signupEnabled()) throw forbidden("signup_closed", "Sign-up is closed", "Ask an administrator for an account.");
  const input = parse(Signup, body);
  const user = await s.db.tx(async (db) => {
    const u = await insertUser(s, db, input);
    const org = await db.one<OrgRow>("INSERT INTO organizations (name, plan, contact_email) VALUES ($1, 'free', $2) RETURNING *", [
      input.organization_name ?? `${input.username}'s organization`,
      u.email,
    ]);
    await db.exec("INSERT INTO memberships (user_id, org_id, role) VALUES ($1::uuid, $2::uuid, 'owner')", [u.id, org!.id]);
    return u;
  });
  return { status: 201, body: await startSession(s, user) };
}

export async function login(s: Services, body: unknown, ip: string | undefined) {
  const input = parse(Login, body);
  // 10 attempts per username and 30 per address every 15 minutes.
  for (const [key, limit] of [[`login:u:${input.username}`, 10], [`login:ip:${ip ?? "?"}`, 30]] as const) {
    const rl = await s.limiter.hit(key, limit, 900);
    if (!rl.allowed) throw new ApiError(429, "rate_limited", "Too many sign-in attempts", "Wait, then try again.", { retry_after_sec: rl.retryAfterSec });
  }
  const user = await s.db.one<UserRow>("SELECT * FROM users WHERE username = $1", [input.username]);
  // Hash even for unknown users so response time does not reveal which usernames exist.
  const ok = user ? await verifyPassword(input.password, user.password_hash) : (await hashPassword(input.password), false);
  if (!user || !ok) throw unauthorized("Wrong username or password");
  return startSession(s, user);
}

export async function logout(s: Services, header: string | undefined) {
  const token = bearer(header);
  if (token?.startsWith(SESSION_PREFIX)) await s.db.exec("DELETE FROM sessions WHERE token_hash = $1", [sha256(token)]);
  return { status: 204 };
}

export async function me(s: Services, header: string | undefined) {
  const u = await requireSessionUser(s, header);
  return { user: serializeUser(u), organizations: await userOrgs(s, u) };
}

export async function changePassword(s: Services, header: string | undefined, body: unknown) {
  const u = await requireSessionUser(s, header);
  const input = parse(ChangePassword, body);
  if (!(await verifyPassword(input.current_password, u.password_hash))) throw unauthorized("Current password is wrong");
  await s.db.exec("UPDATE users SET password_hash = $2, updated_at = now() WHERE id = $1::uuid", [u.id, await hashPassword(input.new_password)]);
  // Sign out every other session.
  await s.db.exec("DELETE FROM sessions WHERE user_id = $1::uuid AND id <> $2::uuid", [u.id, u.session_id]);
  return { status: 204 };
}

/** Signed-in user creates another organization they own. */
export async function createOwnedOrganization(s: Services, header: string | undefined, body: unknown) {
  const u = await requireSessionUser(s, header);
  if (!u.is_superadmin && !signupEnabled()) throw forbidden("signup_closed", "Creating organizations is closed");
  const input = parse(z.object({ name: z.string().trim().min(1).max(100), contact_email: z.string().max(320).optional() }), body);
  const org = await s.db.tx(async (db) => {
    const o = await db.one<OrgRow>("INSERT INTO organizations (name, plan, contact_email) VALUES ($1, 'free', $2) RETURNING *", [
      input.name,
      normalizeEmail(input.contact_email),
    ]);
    await db.exec("INSERT INTO memberships (user_id, org_id, role) VALUES ($1::uuid, $2::uuid, 'owner')", [u.id, o!.id]);
    return o!;
  });
  return { status: 201, body: { organization_id: org.id, name: org.name, plan: org.plan, role: "owner" } };
}

/* ---------------- members (org-scoped) ---------------- */

const serializeMember = (m: any) => ({ user_id: m.id, username: m.username, email: m.email, role: m.role, joined_at: m.joined_at });

export async function listMembers(s: Services, a: Auth) {
  const rows = await s.db.query(
    `SELECT u.id, u.username, u.email, m.role, m.created_at AS joined_at FROM memberships m JOIN users u ON u.id = m.user_id
      WHERE m.org_id = $1::uuid ORDER BY m.created_at`,
    [a.orgId],
  );
  return { count: rows.length, members: rows.map(serializeMember) };
}

/** Only an owner (or superadmin) can grant or take away ownership. */
function assertCanTouchRole(a: Auth, role: Role) {
  requireManager(a);
  if (role === "owner" && a.user && a.user.role !== "owner" && !a.user.isSuperadmin) {
    throw forbidden("missing_permission", "Only an owner can add or change owners");
  }
}

export async function addMember(s: Services, a: Auth, body: unknown) {
  const input = parse(AddMember, body);
  assertCanTouchRole(a, input.role);
  const u = await s.db.one<UserRow>("SELECT * FROM users WHERE username = $1", [input.username]);
  if (!u) throw notFound("User");
  const exists = await s.db.one("SELECT 1 FROM memberships WHERE user_id = $1::uuid AND org_id = $2::uuid", [u.id, a.orgId]);
  if (exists) throw conflict("already_member", `${u.username} is already a member`);
  await s.db.exec("INSERT INTO memberships (user_id, org_id, role) VALUES ($1::uuid, $2::uuid, $3)", [u.id, a.orgId, input.role]);
  return { status: 201, body: serializeMember({ ...u, role: input.role, joined_at: s.now().toISOString() }) };
}

async function memberRow(s: Services, a: Auth, userId: string) {
  if (!isUuid(userId)) throw notFound("Member");
  const m = await s.db.one<{ role: Role }>("SELECT role FROM memberships WHERE user_id = $1::uuid AND org_id = $2::uuid", [userId, a.orgId]);
  if (!m) throw notFound("Member");
  return m;
}

async function assertNotLastOwner(s: Services, orgId: string) {
  const n = await s.db.one<{ n: number }>("SELECT count(*)::int AS n FROM memberships WHERE org_id = $1::uuid AND role = 'owner'", [orgId]);
  if (n!.n <= 1) throw conflict("last_owner", "An organization needs at least one owner");
}

export async function updateMember(s: Services, a: Auth, userId: string, body: unknown) {
  const input = parse(UpdateMember, body);
  const m = await memberRow(s, a, userId);
  assertCanTouchRole(a, input.role);
  assertCanTouchRole(a, m.role);
  if (m.role === "owner" && input.role !== "owner") await assertNotLastOwner(s, a.orgId);
  await s.db.exec("UPDATE memberships SET role = $3 WHERE user_id = $1::uuid AND org_id = $2::uuid", [userId, a.orgId, input.role]);
  return { user_id: userId, role: input.role };
}

export async function removeMember(s: Services, a: Auth, userId: string) {
  const m = await memberRow(s, a, userId);
  // Anyone may leave; removing someone else needs manager rights.
  if (a.user?.id !== userId) assertCanTouchRole(a, m.role);
  if (m.role === "owner") await assertNotLastOwner(s, a.orgId);
  await s.db.exec("DELETE FROM memberships WHERE user_id = $1::uuid AND org_id = $2::uuid", [userId, a.orgId]);
  return { status: 204 };
}

/* ---------------- superadmin ---------------- */

export async function adminListUsers(s: Services) {
  const rows = await s.db.query<UserRow & { orgs: any }>(
    `SELECT u.*, coalesce(jsonb_agg(jsonb_build_object('organization_id', o.id, 'name', o.name, 'role', m.role))
              FILTER (WHERE o.id IS NOT NULL), '[]'::jsonb) AS orgs
       FROM users u LEFT JOIN memberships m ON m.user_id = u.id LEFT JOIN organizations o ON o.id = m.org_id
      GROUP BY u.id ORDER BY u.created_at`,
  );
  return { count: rows.length, users: rows.map((u) => ({ ...serializeUser(u), organizations: u.orgs })) };
}

export async function adminCreateUser(s: Services, body: unknown) {
  const input = parse(AdminCreateUser, body);
  if (input.organization_id && !isUuid(input.organization_id)) throw badRequest("organization_id must be a UUID");
  const user = await s.db.tx(async (db) => {
    const u = await insertUser(s, db, input);
    if (input.organization_id) {
      const org = await db.one("SELECT id FROM organizations WHERE id = $1::uuid", [input.organization_id]);
      if (!org) throw notFound("Organization");
      await db.exec("INSERT INTO memberships (user_id, org_id, role) VALUES ($1::uuid, $2::uuid, $3)", [u.id, input.organization_id, input.role ?? "member"]);
    }
    return u;
  });
  return { status: 201, body: { ...serializeUser(user), organizations: await userOrgs(s, { ...user, is_superadmin: false }) } };
}

/** Every organization with usage counts, for the superadmin dashboard. */
export async function adminListOrganizations(s: Services, q: { start?: Date; end?: Date } = {}) {
  if (q.start && q.end && q.start >= q.end) throw badRequest("start must be before end");
  // Sent and received count messages in [start, end). Without a range: the last 24 hours.
  const ranged = Boolean(q.start || q.end);
  const rows = await s.db.query<any>(
    `SELECT o.*,
            (SELECT count(*) FROM domains d WHERE d.org_id = o.id)::int AS domain_count,
            (SELECT count(*) FROM inboxes i WHERE i.org_id = o.id)::int AS inbox_count,
            (SELECT count(*) FROM memberships m WHERE m.org_id = o.id)::int AS member_count,
            (SELECT count(*) FROM api_keys k WHERE k.org_id = o.id)::int AS api_key_count,
            (SELECT count(*) FROM messages x WHERE x.org_id = o.id AND x.direction = 'outbound' AND x.created_at >= coalesce($1::timestamptz, now() - interval '1 day') AND ($2::timestamptz IS NULL OR x.created_at < $2::timestamptz))::int AS sent,
            (SELECT count(*) FROM messages x WHERE x.org_id = o.id AND x.direction = 'inbound' AND x.created_at >= coalesce($1::timestamptz, now() - interval '1 day') AND ($2::timestamptz IS NULL OR x.created_at < $2::timestamptz))::int AS received,
            (SELECT coalesce(jsonb_agg(u.username ORDER BY u.username), '[]'::jsonb) FROM memberships m JOIN users u ON u.id = m.user_id
              WHERE m.org_id = o.id AND m.role = 'owner') AS owners
       FROM organizations o WHERE o.staging_for IS NULL ORDER BY o.created_at`,
    [q.start ?? null, q.end ?? null],
  );
  return {
    count: rows.length,
    organizations: rows.map((o) => ({
      organization_id: o.id,
      name: o.name,
      plan: o.plan,
      limits: planOf(s, o),
      contact_email: o.contact_email ?? null,
      suspended_at: o.suspended_at,
      suspended_reason: o.suspended_reason,
      domain_count: o.domain_count,
      inbox_count: o.inbox_count,
      member_count: o.member_count,
      api_key_count: o.api_key_count,
      sent: o.sent,
      received: o.received,
      // Kept for older consoles; only present when no range was asked for.
      ...(ranged ? {} : { sent_24h: o.sent, received_24h: o.received }),
      owners: o.owners,
      created_at: o.created_at,
    })),
  };
}

/** Delete an organization that has no domains, inboxes or messages. Refuses anything with data. */
export async function adminDeleteOrganization(s: Services, orgId: string) {
  if (!isUuid(orgId)) throw notFound("Organization");
  const c = await s.db.one<{ found: boolean; n: number }>(
    `SELECT EXISTS (SELECT 1 FROM organizations WHERE id = $1::uuid) AS found,
            ((SELECT count(*) FROM domains WHERE org_id = $1::uuid) + (SELECT count(*) FROM inboxes WHERE org_id = $1::uuid)
             + (SELECT count(*) FROM messages WHERE org_id = $1::uuid))::int AS n`,
    [orgId],
  );
  if (!c?.found) throw notFound("Organization");
  if (c.n > 0) throw conflict("organization_not_empty", "Delete the organization's domains and inboxes first");
  await s.db.exec("DELETE FROM organizations WHERE id = $1::uuid", [orgId]);
  invalidateAuth(s);
  return { status: 204 };
}
