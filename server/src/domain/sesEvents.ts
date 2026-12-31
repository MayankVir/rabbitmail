/**
 * SES configuration-set events (delivered via EventBridge → SQS). They are matched back to our
 * message by the rm_message tag we set on every send, falling back to the SES message id.
 */
import type { Services } from "../lib/services";
import { sha256 } from "../lib/ids";
import { withEvents } from "./events";
import { evaluateSender } from "./reputation";

export interface SesEventDetail {
  eventType: string; // Send | Delivery | Bounce | Complaint | Reject | Open | Click | DeliveryDelay | RenderingFailure
  mail: { messageId: string; timestamp?: string; destination?: string[]; tags?: Record<string, string[]> };
  delivery?: { timestamp: string; recipients: string[]; smtpResponse?: string; processingTimeMillis?: number };
  bounce?: {
    bounceType: string;
    bounceSubType: string;
    timestamp: string;
    bouncedRecipients: { emailAddress: string; action?: string; status?: string; diagnosticCode?: string }[];
  };
  complaint?: { timestamp: string; complainedRecipients: { emailAddress: string }[]; complaintFeedbackType?: string };
  reject?: { reason: string };
  open?: { timestamp: string; userAgent?: string; ipAddress?: string };
  deliveryDelay?: { timestamp: string; delayType: string; delayedRecipients: { emailAddress: string }[] };
}

/** Configuration-set events use an object of string arrays. Identity notifications sometimes use {name, value} pairs. */
function tagMap(tags: unknown): Record<string, string[]> | undefined {
  if (!tags) return undefined;
  if (!Array.isArray(tags)) return tags as Record<string, string[]>;
  const out: Record<string, string[]> = {};
  for (const t of tags) {
    const name = t?.name ?? t?.Name;
    const value = t?.value ?? t?.Value;
    if (typeof name !== "string" || value == null) continue;
    (out[name] ??= []).push(String(value));
  }
  return out;
}

/** Same recipients in a different order, or from a second notification path, must produce one event id. */
function recipientKey(addresses: string[]): string {
  return [...addresses].map((a) => a.toLowerCase()).sort().join(",");
}

/** Accepts a configuration-set event, an identity notification, or an EventBridge envelope ({ detail }). */
export function unwrapSesEvent(body: any): SesEventDetail | null {
  const d = body?.detail ?? body;
  if (!d?.eventType && d?.notificationType) d.eventType = d.notificationType;
  if (d?.mail) d.mail.tags = tagMap(d.mail.tags);
  return d?.eventType && d?.mail?.messageId ? d : null;
}

export async function handleSesEvent(s: Services, d: SesEventDetail): Promise<string> {
  const tagged = d.mail.tags?.rm_message?.[0];
  const m = await s.db.one<any>(
    // Only the columns used below: the full row carries the search text and is read on every SES event.
    `SELECT m.id, m.org_id, m.pod_id, m.inbox_id, m.thread_id, m.ses_message_id, m.to_addrs, m.cc_addrs, m.bcc_addrs, m.opened_at,
            m.metadata, m.campaign_id, m.lead_email, i.address AS inbox_address
       FROM messages m JOIN inboxes i ON i.id = m.inbox_id
      WHERE ${tagged ? "m.id = $1::uuid" : "m.ses_message_id = $1"}`,
    [tagged ?? d.mail.messageId],
  );
  if (!m) {
    s.log("warn", "SES event for unknown message", { sesMessageId: d.mail.messageId, eventType: d.eventType });
    return "unknown_message";
  }
  const base = {
    inbox_id: m.inbox_address,
    thread_id: m.thread_id,
    message_id: m.id,
    pod_id: m.pod_id,
    campaign_id: m.campaign_id ?? null,
    lead_email: m.lead_email ?? null,
    metadata: m.metadata ?? {},
  };
  const evId = (suffix: string) => `ses_${sha256(`${d.mail.messageId}:${d.eventType}:${suffix}`).slice(0, 32)}`;
  const common = { org_id: m.org_id, pod_id: m.pod_id, inbox_id: m.inbox_id, message_id: m.id };
  const addLabel = async (db: any, label: string) => {
    await db.exec(
      "UPDATE messages SET labels = array(SELECT DISTINCT x FROM unnest(labels || ARRAY[$2::text]) x ORDER BY x) WHERE id = $1::uuid",
      [m.id, label],
    );
    await db.exec("SELECT refresh_thread($1::uuid)", [m.thread_id]);
  };

  switch (d.eventType) {
    case "Delivery": {
      const x = d.delivery!;
      await withEvents(s, async (db, emit) => {
        await db.exec(
          "UPDATE messages SET delivery_status = 'delivered' WHERE id = $1::uuid AND (delivery_status IS NULL OR delivery_status IN ('delayed', 'delivered'))",
          [m.id],
        );
        await emit({
          ...common,
          id: evId(recipientKey(x.recipients)),
          event_type: "message.delivered",
          count: x.recipients.length,
          data: { delivery: { ...base, timestamp: x.timestamp, recipients: x.recipients } },
        });
      });
      return "delivered";
    }
    case "Bounce": {
      const b = d.bounce!;
      const recipients = b.bouncedRecipients.map((r) => r.emailAddress.toLowerCase());
      await withEvents(s, async (db, emit) => {
        await db.exec("UPDATE messages SET delivery_status = 'bounced' WHERE id = $1::uuid", [m.id]);
        await addLabel(db, "bounced");
        if (b.bounceType === "Permanent") {
          for (const r of b.bouncedRecipients) {
            await db.exec(
              `INSERT INTO suppressions (org_id, address, reason, detail) VALUES ($1::uuid, $2, 'bounce', $3)
               ON CONFLICT (org_id, address) DO NOTHING`,
              [m.org_id, r.emailAddress.toLowerCase(), r.diagnosticCode ?? b.bounceSubType],
            );
          }
        }
        await emit({
          ...common,
          id: evId(recipientKey(recipients)),
          event_type: "message.bounced",
          count: recipients.length,
          data: {
            bounce: {
              ...base,
              timestamp: b.timestamp,
              type: b.bounceType,
              sub_type: b.bounceSubType,
              recipients: b.bouncedRecipients.map((r) => ({ address: r.emailAddress, status: r.status, diagnostic: r.diagnosticCode })),
            },
          },
        });
      });
      await evaluateSender(s, m);
      return "bounced";
    }
    case "Complaint": {
      const c = d.complaint!;
      const recipients = c.complainedRecipients.map((r) => r.emailAddress.toLowerCase());
      await withEvents(s, async (db, emit) => {
        await db.exec("UPDATE messages SET delivery_status = 'complained' WHERE id = $1::uuid", [m.id]);
        await addLabel(db, "complained");
        for (const r of recipients) {
          await db.exec(
            `INSERT INTO suppressions (org_id, address, reason, detail) VALUES ($1::uuid, $2, 'complaint', $3)
             ON CONFLICT (org_id, address) DO UPDATE SET reason = 'complaint'`,
            [m.org_id, r, c.complaintFeedbackType ?? null],
          );
        }
        await emit({
          ...common,
          id: evId(recipientKey(recipients)),
          event_type: "message.complained",
          count: recipients.length,
          data: { complaint: { ...base, timestamp: c.timestamp, type: c.complaintFeedbackType ?? null, recipients } },
        });
      });
      await evaluateSender(s, m);
      return "complained";
    }
    case "Reject": {
      await withEvents(s, async (db, emit) => {
        await db.exec("UPDATE messages SET delivery_status = 'rejected' WHERE id = $1::uuid", [m.id]);
        await emit({
          ...common,
          id: evId("reject"),
          event_type: "message.rejected",
          count: m.to_addrs.length + m.cc_addrs.length + m.bcc_addrs.length,
          data: { reject: { ...base, timestamp: s.now().toISOString(), reason: d.reject?.reason } },
        });
      });
      return "rejected";
    }
    case "Open": {
      if (m.opened_at) return "already_opened";
      await withEvents(s, async (db, emit) => {
        const n = await db.exec("UPDATE messages SET opened_at = $2::timestamptz WHERE id = $1::uuid AND opened_at IS NULL", [
          m.id,
          d.open?.timestamp ?? s.now(),
        ]);
        if (!n) return;
        await addLabel(db, "opened");
        await emit({
          ...common,
          id: evId("open"),
          event_type: "message.opened",
          data: { open: { ...base, timestamp: d.open?.timestamp, user_agent: d.open?.userAgent ?? null } },
        });
      });
      return "opened";
    }
    case "DeliveryDelay": {
      await s.db.exec("UPDATE messages SET delivery_status = 'delayed' WHERE id = $1::uuid AND delivery_status IS NULL", [m.id]);
      return "delayed";
    }
    default:
      return "ignored";
  }
}
