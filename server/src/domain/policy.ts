/** Checks every send must pass before it reaches SES. */
import type { Db } from "../lib/db";
import type { Services } from "../lib/services";
import type { Auth } from "./auth";
import type { InboxRow } from "./inboxes";
import { ApiError, forbidden } from "../lib/errors";
import { domainOf } from "../lib/addresses";
import { describeSuspension } from "./auth";
import { planOf } from "./orgs";
import { storageBytes } from "./billing";
import { cached, invalidate, peek, put } from "../lib/cache";

interface ListEntry {
  list_type: "allow" | "block";
  entry: string;
}

/** Cache ages. Writes in this process clear entries at once; see lib/cache.ts. */
const LISTS_TTL_MS = 30_000;
const DOMAIN_TTL_MS = 30_000;
const STORAGE_TTL_MS = 5 * 60_000;
/** The daily/monthly send totals are re-read at most this often; sends in between are counted locally. */
const SEND_USAGE_TTL_MS = 60_000;

/**
 * The org's allow/block entries that apply to this inbox. All of the org's entries for a direction
 * are cached together (read on every send and every received message) and filtered here.
 */
export async function listEntriesFor(s: Services, inbox: InboxRow, direction: "send" | "receive"): Promise<ListEntry[]> {
  const all = await cached(s, `lists:${inbox.org_id}:${direction}`, LISTS_TTL_MS, () =>
    s.db.query<ListEntry & { pod_id: string | null; inbox_id: string | null }>(
      "SELECT list_type, entry, pod_id, inbox_id FROM list_entries WHERE org_id = $1::uuid AND direction = $2",
      [inbox.org_id, direction],
    ),
  );
  return all.filter((e) => (e.pod_id === null || e.pod_id === inbox.pod_id) && (e.inbox_id === null || e.inbox_id === inbox.id));
}

/** Call after changing an org's list entries. */
export function invalidateLists(s: Services, orgId: string) {
  invalidate(s, `lists:${orgId}:`);
}

export interface SendDomain {
  name: string;
  suspended_at: string | null;
  suspended_reason: string | null;
  ses_tenant: string | null;
}

/** The sending domain's suspension and SES tenant, cached briefly. */
export async function sendDomain(s: Services, domainId: string): Promise<SendDomain | null> {
  return cached(s, `domain:${domainId}`, DOMAIN_TTL_MS, () =>
    s.db.one<SendDomain>("SELECT name, suspended_at, suspended_reason, ses_tenant FROM domains WHERE id = $1::uuid", [domainId]),
  );
}

/** Call after suspending, unsuspending or changing the tenant of a domain. */
export function invalidateDomain(s: Services, domainId: string) {
  invalidate(s, `domain:${domainId}`);
}

/**
 * Emails sent today (last 24h) and this month. Summing the events on every send read more rows as
 * the day went on; now the totals are read once a minute and this process's sends are added on top.
 */
async function sendUsage(s: Services, orgId: string, withMonth: boolean): Promise<{ day: number; month: number }> {
  const key = `sendusage:${orgId}`;
  const hit = peek<{ day: number; month: number; withMonth: boolean }>(s, key);
  if (hit && hit.ageMs < SEND_USAGE_TTL_MS && (hit.value.withMonth || !withMonth)) return hit.value;
  const now = s.now();
  const usage = await s.db.one<{ day: number; month: number }>(
    `SELECT coalesce(sum(count) FILTER (WHERE created_at > $2::timestamptz - interval '1 day'), 0)::int AS day,
            coalesce(sum(count) FILTER (WHERE created_at >= date_trunc('month', $2::timestamptz)), 0)::int AS month
       FROM events
      WHERE org_id = $1::uuid AND event_type = 'message.sent'
        AND created_at >= ${withMonth ? "least(date_trunc('month', $2::timestamptz), $2::timestamptz - interval '1 day')" : "$2::timestamptz - interval '1 day'"}`,
    [orgId, now],
  );
  const value = { day: usage?.day ?? 0, month: usage?.month ?? 0, withMonth };
  put(s, key, value);
  return value;
}

/** Count a send against the cached totals (the event row is the durable record). */
export function countSend(s: Services, orgId: string, n: number) {
  const hit = peek<{ day: number; month: number; withMonth: boolean }>(s, `sendusage:${orgId}`);
  if (hit) put(s, `sendusage:${orgId}`, { ...hit.value, day: hit.value.day + n, month: hit.value.month + n }, s.now().getTime() - hit.ageMs);
}

const matches = (address: string, entry: string) =>
  entry.includes("@") ? address === entry : domainOf(address) === entry || domainOf(address).endsWith(`.${entry}`);

/** Returns the addresses that the lists reject (block hit, or allow list present and not matched). */
export function rejectedByLists(addresses: string[], entries: ListEntry[]): string[] {
  const blocks = entries.filter((e) => e.list_type === "block");
  const allows = entries.filter((e) => e.list_type === "allow");
  return addresses.filter(
    (a) => blocks.some((b) => matches(a, b.entry)) || (allows.length > 0 && !allows.some((x) => matches(a, x.entry))),
  );
}

export async function checkSendPolicy(s: Services, db: Db, a: Auth, inbox: InboxRow, recipients: string[]) {
  if (inbox.suspended_at) {
    throw forbidden("inbox_suspended", "Message rejected: this inbox has been suspended", "Contact support.");
  }
  if (inbox.domain_id) {
    const dom = await sendDomain(s, inbox.domain_id);
    if (dom?.suspended_at) {
      throw forbidden(
        "domain_suspended",
        `Message rejected: sending from ${dom.name} has been suspended due to ${describeSuspension(dom.suspended_reason)}`,
        "Clean your recipient list, then ask the platform operator to lift the suspension. Other domains are not affected.",
        { domain: dom.name, suspended_reason: dom.suspended_reason },
      );
    }
  }
  if (inbox.pod_id) {
    const pod = await db.one<{ suspended_at: string | null }>("SELECT suspended_at FROM pods WHERE id = $1::uuid", [inbox.pod_id]);
    if (pod?.suspended_at) throw forbidden("pod_suspended", "Message rejected: this pod has been suspended", "Contact support.");
  }

  const rejected = rejectedByLists(recipients, await listEntriesFor(s, inbox, "send"));
  if (rejected.length) {
    throw forbidden("recipient_blocked", `Your send lists do not allow: ${rejected.join(", ")}`, "Update your allow/block lists.", {
      recipients: rejected,
    });
  }

  const suppressed = await db.query<{ address: string; reason: string }>(
    "SELECT address, reason FROM suppressions WHERE org_id = $1::uuid AND address = ANY($2::text[])",
    [a.orgId, recipients],
  );
  if (suppressed.length) {
    throw forbidden(
      "recipient_suppressed",
      `Message rejected: sending to suppressed address(es): ${suppressed.map((x) => x.address).join(", ")}`,
      "These addresses bounced or complained. Remove them from your recipients.",
      { suppressed },
    );
  }

  const plan = planOf(s, a.org);
  if (plan.dailySend !== null || plan.monthlySend !== null) {
    const usage = await sendUsage(s, a.orgId, plan.monthlySend !== null);
    const n = recipients.length;
    if (plan.dailySend !== null && usage!.day + n > plan.dailySend) {
      throw forbidden("send_limit_exceeded", `Daily send limit of ${plan.dailySend} emails reached`, "Wait, or upgrade your plan on the Billing page.", {
        limit: plan.dailySend,
        used: usage!.day,
      });
    }
    if (plan.monthlySend !== null && usage!.month + n > plan.monthlySend) {
      throw forbidden("send_limit_exceeded", `Monthly send limit of ${plan.monthlySend} emails reached`, "Upgrade your plan or add more on the Billing page.", {
        limit: plan.monthlySend,
        used: usage!.month,
      });
    }
  }

  if (plan.storageGb !== null && plan.storageGb !== undefined) {
    const used = await cached(s, `storage:${a.orgId}`, STORAGE_TTL_MS, () => storageBytes(s, a.orgId));
    if (used > plan.storageGb * 1024 ** 3) {
      throw forbidden("storage_limit_exceeded", `Your plan's ${plan.storageGb} GB of stored mail is full`, "Delete old messages, or upgrade your plan or add storage on the Billing page.", {
        limit_gb: plan.storageGb,
        used_bytes: used,
      });
    }
  }

  // Last, so a message that is refused above does not use up the rate.
  if (plan.sendPerSecond !== null) {
    const rl = await s.limiter.hit(`send:${a.orgId}`, plan.sendPerSecond, 1);
    if (!rl.allowed) {
      throw new ApiError(429, "send_rate_exceeded", `Send rate of ${plan.sendPerSecond} emails/second exceeded`, "Wait for Retry-After seconds, then send again.", {
        limit: plan.sendPerSecond,
        retry_after_sec: rl.retryAfterSec,
      });
    }
  }
}
