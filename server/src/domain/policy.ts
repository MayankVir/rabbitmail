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

interface ListEntry {
  list_type: "allow" | "block";
  entry: string;
}

export async function listEntriesFor(db: Db, inbox: InboxRow, direction: "send" | "receive"): Promise<ListEntry[]> {
  return db.query<ListEntry>(
    `SELECT list_type, entry FROM list_entries
      WHERE org_id = $1::uuid AND direction = $2
        AND (pod_id IS NULL OR pod_id = $3::uuid)
        AND (inbox_id IS NULL OR inbox_id = $4::uuid)`,
    [inbox.org_id, direction, inbox.pod_id, inbox.id],
  );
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
    const dom = await db.one<{ name: string; suspended_at: string | null; suspended_reason: string | null }>(
      "SELECT name, suspended_at, suspended_reason FROM domains WHERE id = $1::uuid",
      [inbox.domain_id],
    );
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

  const rejected = rejectedByLists(recipients, await listEntriesFor(db, inbox, "send"));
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
    const now = s.now();
    // Read only as far back as a limit needs: a plan with no monthly cap reads one day, not the month.
    const usage = await db.one<{ day: number; month: number }>(
      `SELECT coalesce(sum(count) FILTER (WHERE created_at > $2::timestamptz - interval '1 day'), 0)::int AS day,
              coalesce(sum(count) FILTER (WHERE created_at >= date_trunc('month', $2::timestamptz)), 0)::int AS month
         FROM events
        WHERE org_id = $1::uuid AND event_type = 'message.sent'
          AND created_at >= ${plan.monthlySend !== null ? "least(date_trunc('month', $2::timestamptz), $2::timestamptz - interval '1 day')" : "$2::timestamptz - interval '1 day'"}`,
      [a.orgId, now],
    );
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
    const used = await storageBytes(s, a.orgId);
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
