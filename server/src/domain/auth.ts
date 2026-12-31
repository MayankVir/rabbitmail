import type { Services } from "../lib/services";
import { forbidden, notFound, unauthorized } from "../lib/errors";
import { sha256 } from "../lib/ids";
import { SESSION_PREFIX, sessionAuth, userForSession, type Role } from "./users";
import { invalidate, peek, put } from "../lib/cache";

export interface OrgRow {
  id: string;
  name: string;
  plan: string;
  suspended_at: string | null;
  suspended_reason: string | null;
  contact_email?: string | null;
  /** Add-on quantities the organization pays for, e.g. {"sends": 2}. */
  billing_addons?: Record<string, number> | null;
  created_at: string;
}

export interface Auth {
  org: OrgRow;
  orgId: string;
  /** The API key used, or null for a signed-in console user / internal job. */
  keyId: string | null;
  /** Set when the key is scoped to a pod. */
  podId: string | null;
  /** Set when the key is scoped to one inbox (internal uuid + address). */
  inboxId: string | null;
  inboxAddress: string | null;
  /** Set when a console user (not an API key) is calling. */
  user?: { id: string; username: string; isSuperadmin: boolean; role: Role };
}

export async function authenticate(s: Services, header: string | undefined | null, orgHeader?: string): Promise<Auth> {
  const m = header?.match(/^Bearer\s+(\S+)$/i);
  const key = m?.[1] ?? (header && !header.includes(" ") ? header : null);
  if (key?.startsWith(SESSION_PREFIX)) {
    const user = await userForSession(s, key);
    if (!user) throw unauthorized("Session expired or signed out");
    return sessionAuth(s, user, orgHeader);
  }
  if (!key || !key.startsWith("rm_")) throw unauthorized();
  const row = await apiKeyRow(s, sha256(key));
  if (!row) throw unauthorized();
  return {
    org: row.org,
    orgId: row.org.id,
    keyId: row.key_id,
    podId: row.pod_id,
    inboxId: row.inbox_id,
    inboxAddress: row.inbox_address,
  };
}

/**
 * Every API request looked its key up. Found keys are cached for 30 seconds (unknown keys are not
 * cached, so a new key works at once). Deleting or rotating a key, or changing an organization,
 * clears the cache in this process; another process sees the change within 30 seconds.
 */
const KEY_TTL_MS = 30_000;

async function apiKeyRow(s: Services, hash: string): Promise<any | null> {
  const hit = peek<any>(s, `apikey:${hash}`);
  if (hit && hit.ageMs < KEY_TTL_MS) return hit.value;
  const row = await s.db.one<any>(
    `SELECT k.id AS key_id, k.pod_id, k.inbox_id, i.address AS inbox_address, to_jsonb(o) AS org
       FROM api_keys k
       JOIN organizations o ON o.id = k.org_id
       LEFT JOIN inboxes i ON i.id = k.inbox_id
      WHERE k.key_hash = $1`,
    [hash],
  );
  if (!row) return null;
  put(s, `apikey:${hash}`, row);
  // Best effort, and only when the key is read from the database (at most every 30 seconds).
  s.db
    .exec(
      "UPDATE api_keys SET last_used_at = now() WHERE id = $1::uuid AND (last_used_at IS NULL OR last_used_at < now() - interval '5 minutes')",
      [row.key_id],
    )
    .catch(() => undefined);
  return row;
}

/** Call after deleting or rotating API keys or changing an organization (plan, suspension, billing). */
export function invalidateAuth(s: Services) {
  invalidate(s, "apikey:");
}

export function requireOrgKey(a: Auth) {
  if (a.podId || a.inboxId) {
    throw forbidden(
      "missing_permission",
      "This API key is scoped to a pod or inbox and cannot do this",
      "Use an organization-level API key.",
    );
  }
}

export function requireNoInboxScope(a: Auth) {
  if (a.inboxId) {
    throw forbidden(
      "missing_permission",
      "This API key is scoped to a single inbox and cannot do this",
      "Use an organization- or pod-level API key.",
    );
  }
}

/** Throws 404 (not 403) for resources outside the key's scope, so ids don't leak. */
export function assertScope(
  a: Auth,
  r: { org_id: string | null; pod_id?: string | null; inbox_id?: string | null },
  what: string,
) {
  if (r.org_id !== a.orgId) throw notFound(what);
  if (a.podId && r.pod_id !== a.podId) throw notFound(what);
  if (a.inboxId && r.inbox_id !== undefined && r.inbox_id !== a.inboxId) throw notFound(what);
}

/** SQL fragment + params restricting a table alias to the key's scope. */
export function scopeFilter(a: Auth, alias: string, startIndex: number, inboxCol = "inbox_id") {
  const parts = [`${alias}.org_id = $${startIndex}::uuid`];
  const params: string[] = [a.orgId];
  if (a.podId) {
    params.push(a.podId);
    parts.push(`${alias}.pod_id = $${startIndex + params.length - 1}::uuid`);
  }
  if (a.inboxId) {
    params.push(a.inboxId);
    parts.push(`${alias}.${inboxCol} = $${startIndex + params.length - 1}::uuid`);
  }
  return { sql: parts.join(" AND "), params };
}

export function assertCanSend(a: Auth) {
  if (a.org.suspended_at) {
    throw forbidden(
      "account_suspended",
      `Message rejected: Your account has been suspended due to ${describeSuspension(a.org.suspended_reason)}`,
      "Fix the cause, then contact support to lift the suspension.",
      { suspended_reason: a.org.suspended_reason },
    );
  }
}

export function describeSuspension(reason: string | null) {
  switch (reason) {
    case "message.bounced":
      return "a high email bounce rate";
    case "message.complained":
      return "a high spam complaint rate";
    default:
      return reason ?? "a policy violation";
  }
}
