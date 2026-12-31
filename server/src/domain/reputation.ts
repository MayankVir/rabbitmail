/**
 * Reputation guards. Every tenant shares the SES account's reputation, so we stop a bad sender
 * well before it could push the whole account toward SES's review thresholds
 * (bounces 5%, complaints 0.1%). Only permanent bounces count, as with SES.
 *
 * Two guards:
 *  - per domain (every custom domain is judged on its own): emails the key's owner as the bounce
 *    rate crosses each warning threshold (3 / 3.5 / 4 / 4.5% by default) and suspends sending
 *    from that domain at the ban rate (5%). Receiving is never affected.
 *  - per organization, only for inboxes on the shared domain (they have no domain of their own).
 */
import type { Services } from "../lib/services";
import { buildMime } from "./mime";
import { withEvents } from "./events";
import { suspendOrganization } from "./orgs";
import { invalidateDomain } from "./policy";

export interface OrgRates {
  sent: number;
  bounced: number;
  complained: number;
  bounceRate: number | null;
  complaintRate: number | null;
}

function toRates(r: { sent: number; bounced: number; complained: number }): OrgRates {
  return {
    ...r,
    bounceRate: r.sent ? r.bounced / r.sent : null,
    complaintRate: r.sent ? r.complained / r.sent : null,
  };
}

/** Organization-wide rates over inboxes on the shared domain (custom domains are judged separately). */
export async function orgRates(s: Services, orgId: string, windowHours = s.config.reputation.windowHours): Promise<OrgRates> {
  const r = await s.db.one<{ sent: number; bounced: number; complained: number }>(
    `SELECT coalesce(sum(e.count) FILTER (WHERE e.event_type = 'message.sent'), 0)::int AS sent,
            coalesce(sum(e.count) FILTER (WHERE e.event_type = 'message.bounced' AND e.payload->'bounce'->>'type' = 'Permanent'), 0)::int AS bounced,
            coalesce(sum(e.count) FILTER (WHERE e.event_type = 'message.complained'), 0)::int AS complained
       FROM events e
      WHERE e.org_id = $1::uuid AND e.event_type IN ('message.sent', 'message.bounced', 'message.complained')
        AND e.created_at > $2::timestamptz - make_interval(hours => $3::int)
        AND NOT EXISTS (SELECT 1 FROM inboxes i WHERE i.id = e.inbox_id AND i.domain_id IS NOT NULL)`,
    [orgId, s.now(), windowHours],
  );
  return toRates(r!);
}

/** Returns the suspension reason applied, if any. */
export async function evaluateOrg(s: Services, orgId: string): Promise<string | null> {
  const org = await s.db.one<{ suspended_at: string | null }>("SELECT suspended_at FROM organizations WHERE id = $1::uuid", [orgId]);
  if (!org || org.suspended_at) return null;
  const r = await orgRates(s, orgId);
  const { bounce, complaint } = s.config.reputation;
  let reason: string | null = null;
  if (r.sent >= complaint.minSent && (r.complaintRate ?? 0) > complaint.rate) reason = "message.complained";
  else if (r.sent >= bounce.minSent && (r.bounceRate ?? 0) > bounce.rate) reason = "message.bounced";
  if (reason) await suspendOrganization(s, orgId, reason);
  return reason;
}

/** Scheduled sweep over orgs that bounced or got complaints recently. */
export async function evaluateActiveOrgs(s: Services) {
  const orgs = await s.db.query<{ org_id: string }>(
    `SELECT DISTINCT org_id FROM events
      WHERE event_type IN ('message.bounced', 'message.complained') AND created_at > $1::timestamptz - interval '1 hour'`,
    [s.now()],
  );
  const suspended: string[] = [];
  for (const o of orgs) if (await evaluateOrg(s, o.org_id)) suspended.push(o.org_id);
  return suspended;
}

/* ------------------------------------------------------------------ */
/* Per-domain reputation                                               */
/* ------------------------------------------------------------------ */

export const SUSPENDED_LEVEL = 5;

interface DomainRepRow {
  id: string;
  org_id: string | null;
  pod_id: string | null;
  name: string;
  suspended_at: string | null;
  suspended_reason: string | null;
  reputation_level: number;
  reputation_reset_at: string | null;
  created_by_key_id: string | null;
}

export interface DomainRates extends OrgRates {
  window_hours: number;
}

export async function domainRates(s: Services, d: Pick<DomainRepRow, "id" | "reputation_reset_at">): Promise<DomainRates> {
  const hours = s.config.domainReputation.windowHours;
  const r = await s.db.one<{ sent: number; bounced: number; complained: number }>(
    `SELECT coalesce(sum(e.count) FILTER (WHERE e.event_type = 'message.sent'), 0)::int AS sent,
            coalesce(sum(e.count) FILTER (WHERE e.event_type = 'message.bounced' AND e.payload->'bounce'->>'type' = 'Permanent'), 0)::int AS bounced,
            coalesce(sum(e.count) FILTER (WHERE e.event_type = 'message.complained'), 0)::int AS complained
       FROM events e JOIN inboxes i ON i.id = e.inbox_id
      WHERE i.domain_id = $1::uuid AND e.event_type IN ('message.sent', 'message.bounced', 'message.complained')
        AND e.created_at >= greatest($2::timestamptz - make_interval(hours => $3::int), coalesce($4::timestamptz, '-infinity'::timestamptz))`,
    [d.id, s.now(), hours, d.reputation_reset_at],
  );
  return { ...toRates(r!), window_hours: hours };
}

/** 0 = healthy, 1..n = number of warning thresholds crossed, SUSPENDED_LEVEL = at or above the ban rate. */
export function levelFor(s: Services, r: OrgRates): number {
  const c = s.config.domainReputation;
  if (r.sent < c.minSent || r.bounceRate === null) return 0;
  if (r.bounceRate >= c.banRate) return SUSPENDED_LEVEL;
  return c.alertRates.filter((x) => r.bounceRate! >= x).length;
}

export function domainHealth(d: { suspended_at: string | null; reputation_level: number }) {
  return d.suspended_at ? "suspended" : d.reputation_level > 0 ? "warning" : "ok";
}

export async function getDomainReputation(s: Services, d: DomainRepRow) {
  const r = await domainRates(s, d);
  const c = s.config.domainReputation;
  return {
    domain_id: d.id,
    domain: d.name,
    status: domainHealth(d),
    level: d.reputation_level,
    suspended_at: d.suspended_at,
    suspended_reason: d.suspended_reason,
    window_hours: r.window_hours,
    sent: r.sent,
    bounced: r.bounced,
    complained: r.complained,
    bounce_rate: r.bounceRate,
    complaint_rate: r.complaintRate,
    min_sent: c.minSent,
    warning_thresholds: c.alertRates,
    suspension_threshold: c.banRate,
  };
}

const pct = (x: number | null) => `${((x ?? 0) * 100).toFixed(2).replace(/\.?0+$/, "")}%`;

/** Who hears about a domain's reputation: the registering key's email, else the org contact email. */
async function alertRecipient(s: Services, d: DomainRepRow): Promise<string | null> {
  const row = await s.db.one<{ email: string | null }>(
    `SELECT coalesce(k.email, o.contact_email) AS email
       FROM domains d
       LEFT JOIN api_keys k ON k.id = d.created_by_key_id
       LEFT JOIN organizations o ON o.id = d.org_id
      WHERE d.id = $1::uuid`,
    [d.id],
  );
  return row?.email ?? null;
}

async function sendAlertEmail(s: Services, d: DomainRepRow, subject: string, text: string) {
  const to = await alertRecipient(s, d);
  if (!to) return s.log("warn", "reputation alert has no recipient", { domain: d.name });
  try {
    // Sent from the customer's own domain: it is already verified in SES, so we need no domain of our own.
    const from = `alerts@${d.name}`;
    const { raw } = await buildMime({
      from: `RabbitMail Alerts <${from}>`,
      to: [to],
      cc: [],
      bcc: [],
      replyTo: [],
      subject,
      text,
      configurationSet: s.config.configSetDefault,
      messageIdDomain: d.name,
      date: s.now(),
    });
    await s.mailer.sendRaw({
      from,
      to: [to],
      cc: [],
      bcc: [],
      raw,
      configurationSet: s.config.configSetDefault,
      tags: { rm_alert: "domain_reputation" },
    });
  } catch (e) {
    s.log("warn", "reputation alert email failed", { domain: d.name, error: String(e) });
  }
}

/**
 * Judge one domain. Idempotent: each warning level is announced once (the UPDATE only matches
 * when the stored level is lower), and a suspension happens once. Returns what happened.
 */
export async function evaluateDomain(s: Services, domainId: string): Promise<"suspended" | "alerted" | "recovered" | null> {
  const d = await s.db.one<DomainRepRow>(
    `SELECT id, org_id, pod_id, name, suspended_at, suspended_reason, reputation_level, reputation_reset_at, created_by_key_id
       FROM domains WHERE id = $1::uuid`,
    [domainId],
  );
  if (!d || d.suspended_at || !d.org_id) return null;

  const r = await domainRates(s, d);
  const c = s.config.domainReputation;
  let level = levelFor(s, r);
  let reason: string | null = level === SUSPENDED_LEVEL ? "message.bounced" : null;
  if (!reason && r.sent >= c.complaint.minSent && (r.complaintRate ?? 0) > c.complaint.rate) {
    level = SUSPENDED_LEVEL;
    reason = "message.complained";
  }

  if (level === 0) {
    if (d.reputation_level > 0) {
      await s.db.exec("UPDATE domains SET reputation_level = 0 WHERE id = $1::uuid AND suspended_at IS NULL", [d.id]);
      return "recovered";
    }
    return null;
  }
  if (level <= d.reputation_level) return null;

  const stats = { sent: r.sent, bounced: r.bounced, complained: r.complained, bounce_rate: r.bounceRate, complaint_rate: r.complaintRate, window_hours: r.window_hours };
  const base = { domain_id: d.id, domain: d.name, level, ...stats };

  if (reason) {
    const won = await withEvents(s, async (db, emit) => {
      const n = await db.exec(
        `UPDATE domains SET suspended_at = now(), suspended_reason = $2, reputation_level = $3::int
          WHERE id = $1::uuid AND suspended_at IS NULL`,
        [d.id, reason, level],
      );
      if (!n) return false;
      await emit({ org_id: d.org_id!, pod_id: d.pod_id, event_type: "domain.suspended", data: { domain: { ...base, reason } } });
      return true;
    });
    invalidateDomain(s, d.id);
    if (!won) return null;
    s.log("warn", "domain suspended", { domain: d.name, reason, ...stats });
    const what = reason === "message.complained" ? `spam complaint rate of ${pct(r.complaintRate)}` : `bounce rate of ${pct(r.bounceRate)}`;
    await sendAlertEmail(
      s,
      d,
      `[RabbitMail] Sending suspended for ${d.name}`,
      `Sending from ${d.name} has been suspended because of a ${what} ` +
        `(${r.bounced} bounced and ${r.complained} complaints out of ${r.sent} emails in the last ${r.window_hours} hours).\n\n` +
        `Messages from inboxes on this domain are now rejected. Receiving is not affected. ` +
        `Clean your list, verify recipients before sending, then ask the platform operator to lift the suspension.\n`,
    );
    return "suspended";
  }

  const won = await withEvents(s, async (db, emit) => {
    const n = await db.exec(
      "UPDATE domains SET reputation_level = $2::int WHERE id = $1::uuid AND suspended_at IS NULL AND reputation_level < $2::int",
      [d.id, level],
    );
    if (!n) return false;
    const threshold = c.alertRates[level - 1];
    await emit({ org_id: d.org_id!, pod_id: d.pod_id, event_type: "domain.reputation_alert", data: { domain: { ...base, threshold, ban_rate: c.banRate } } });
    return true;
  });
  if (!won) return null;
  const threshold = c.alertRates[level - 1];
  s.log("warn", "domain reputation warning", { domain: d.name, level, ...stats });
  await sendAlertEmail(
    s,
    d,
    `[RabbitMail] Bounce rate warning for ${d.name}: ${pct(r.bounceRate)}`,
    `The bounce rate for ${d.name} has reached ${pct(r.bounceRate)} (warning level ${level} of ${c.alertRates.length}, threshold ${pct(threshold)}).\n\n` +
      `${r.bounced} emails bounced out of ${r.sent} sent in the last ${r.window_hours} hours.\n` +
      `Sending from this domain is suspended automatically at ${pct(c.banRate)}. ` +
      `Verify recipient addresses and slow down sending from this domain to avoid that.\n`,
  );
  return "alerted";
}

/** Judge whichever guard applies to the inbox a message was sent from. */
export async function evaluateSender(s: Services, m: { org_id: string; inbox_id: string }) {
  const i = await s.db.one<{ domain_id: string | null }>("SELECT domain_id FROM inboxes WHERE id = $1::uuid", [m.inbox_id]);
  if (i?.domain_id) return evaluateDomain(s, i.domain_id);
  return evaluateOrg(s, m.org_id);
}

/** Scheduled sweep over domains that bounced or got complaints recently. */
export async function evaluateActiveDomains(s: Services) {
  const rows = await s.db.query<{ domain_id: string }>(
    `SELECT DISTINCT i.domain_id FROM events e JOIN inboxes i ON i.id = e.inbox_id
      WHERE i.domain_id IS NOT NULL AND e.event_type IN ('message.bounced', 'message.complained')
        AND e.created_at > $1::timestamptz - interval '1 hour'`,
    [s.now()],
  );
  const out: Record<string, string> = {};
  for (const r of rows) {
    const x = await evaluateDomain(s, r.domain_id);
    if (x) out[r.domain_id] = x;
  }
  return out;
}

/** Operator action: lift a domain suspension and start counting its rates afresh. */
export async function unsuspendDomain(s: Services, domainId: string) {
  const n = await s.db.exec(
    `UPDATE domains SET suspended_at = NULL, suspended_reason = NULL, reputation_level = 0, reputation_reset_at = $2::timestamptz
      WHERE id = $1::uuid`,
    [domainId, s.now()],
  );
  invalidateDomain(s, domainId);
  return n > 0;
}
