/**
 * Inbound pipeline. SES receives the mail (MX → inbound-smtp.<region>.amazonaws.com), stores the
 * raw MIME in S3 and publishes a receipt notification with SPF/DKIM/DMARC/spam/virus verdicts.
 * Here we apply the drop/label rules, route recipients to inboxes, thread, store and emit events.
 *
 *  virus FAIL                                   → dropped silently (no message, no event)
 *  DMARC FAIL + sender policy quarantine/reject → dropped, metric message.received.blocked
 *  sender on a receive block list               → dropped, metric message.received.blocked
 *  spam FAIL                                    → stored with `spam`, hidden by default, metric only
 *  nothing passes / DMARC fail under p=none     → stored with `unauthenticated`
 */
import { simpleParser, type AddressObject, type ParsedMail } from "mailparser";
import type { Services } from "../lib/services";
import { canonicalRecipient, uniqueAddresses } from "../lib/addresses";
import { uuid } from "../lib/ids";
import { withEvents } from "../domain/events";
import { listEntriesFor, rejectedByLists } from "../domain/policy";
import type { InboxRow } from "../domain/inboxes";
import { htmlToText, makePreview, SEARCH_TEXT_CHARS } from "../domain/mime";
import { MSG_COLS, serializeMessage, type MessageBody, type MessageRow } from "../domain/messages";
import { serializeThread } from "../domain/threads";
import { extractReplyHtml, extractReplyText } from "./replyExtract";

export type Verdict = "PASS" | "FAIL" | "GRAY" | "PROCESSING_FAILED" | "DISABLED" | undefined;

export interface InboundEnvelope {
  sesMessageId: string;
  recipients: string[];
  rawKey: string;
  receivedAt?: string;
  verdicts: { spam?: Verdict; virus?: Verdict; spf?: Verdict; dkim?: Verdict; dmarc?: Verdict; dmarcPolicy?: string };
}

/** Parse an SES "Received" notification (from SNS, possibly wrapped in an SQS body). */
export function envelopeFromSesNotification(n: any): InboundEnvelope | null {
  if (typeof n?.Message === "string") n = JSON.parse(n.Message); // SNS envelope
  if (n?.notificationType !== "Received" && n?.eventType !== "Received") return null;
  const r = n.receipt;
  if (r?.action?.type !== "S3") return null;
  return {
    sesMessageId: n.mail.messageId,
    recipients: r.recipients ?? n.mail.destination ?? [],
    rawKey: r.action.objectKey,
    receivedAt: r.timestamp ?? n.mail.timestamp,
    verdicts: {
      spam: r.spamVerdict?.status,
      virus: r.virusVerdict?.status,
      spf: r.spfVerdict?.status,
      dkim: r.dkimVerdict?.status,
      dmarc: r.dmarcVerdict?.status,
      dmarcPolicy: r.dmarcPolicy,
    },
  };
}

const authWord = (v: Verdict) =>
  v === "PASS" ? "pass" : v === "FAIL" ? "fail" : v === "GRAY" ? "none" : v === "PROCESSING_FAILED" ? "temperror" : undefined;

function addresses(a: AddressObject | AddressObject[] | undefined): string[] {
  const list = Array.isArray(a) ? a : a ? [a] : [];
  return uniqueAddresses(list.flatMap((x) => x.value.flatMap((v) => (v.group ? v.group : [v]))).map((v) => v.address ?? "").filter(Boolean));
}

const HIDDEN_HEADERS = /^(received|authentication-results|arc-.*|dkim-signature|x-ses-.*|x-amz-.*|return-path|x-original-to|delivered-to)$/i;

function headerMap(p: ParsedMail): Record<string, string> {
  const out: Record<string, string> = {};
  for (const h of p.headerLines ?? []) {
    if (HIDDEN_HEADERS.test(h.key) || out[h.key] !== undefined || Object.keys(out).length >= 60) continue;
    out[h.key] = h.line.slice(h.line.indexOf(":") + 1).trim().slice(0, 2000);
  }
  return out;
}

function referencesOf(p: ParsedMail): string[] {
  const refs = Array.isArray(p.references) ? p.references : p.references ? p.references.split(/\s+/) : [];
  return [...new Set([...(p.inReplyTo ? [p.inReplyTo] : []), ...refs].map((r) => r.trim()).filter(Boolean))];
}

export async function processInbound(s: Services, env: InboundEnvelope) {
  const v = env.verdicts;
  if (v.virus === "FAIL") {
    s.log("warn", "inbound dropped: virus", { sesMessageId: env.sesMessageId });
    return { stored: 0, dropped: env.recipients, reason: "virus" };
  }

  const wanted = uniqueAddresses(env.recipients.map(canonicalRecipient));
  const inboxes = await s.db.query<InboxRow>("SELECT * FROM inboxes WHERE address = ANY($1::text[])", [wanted]);
  if (!inboxes.length) {
    s.log("info", "inbound for unknown recipients", { recipients: env.recipients });
    return { stored: 0, dropped: env.recipients, reason: "unknown_recipient" };
  }

  const raw = await s.blob.get(env.rawKey);
  const p = await simpleParser(raw, { skipImageLinks: true });
  const from = addresses(p.from)[0] ?? "unknown@invalid";
  const text = p.text ?? (p.html ? htmlToText(p.html) : "");
  const html = p.html || undefined;
  const body: MessageBody = {
    text: p.text ?? undefined,
    html,
    extracted_text: extractReplyText(text),
    extracted_html: html ? extractReplyHtml(html) : undefined,
  };
  const rfcId = p.messageId ? (p.messageId.startsWith("<") ? p.messageId : `<${p.messageId}>`) : `<${env.sesMessageId}@inbound.rabbitmail>`;
  const refs = referencesOf(p);
  const authResults = Object.fromEntries(
    Object.entries({ spf: authWord(v.spf), dkim: authWord(v.dkim), dmarc: authWord(v.dmarc) }).filter(([, x]) => x),
  );
  const policy = (v.dmarcPolicy ?? "").toLowerCase();
  const dmarcBlocked = v.dmarc === "FAIL" && (policy === "quarantine" || policy === "reject");
  const unauthenticated = (v.spf !== "PASS" && v.dkim !== "PASS" && v.dmarc !== "PASS") || (v.dmarc === "FAIL" && !dmarcBlocked);
  const spam = v.spam === "FAIL";

  // Attachments are stored once per inbound email and shared by every recipient inbox.
  const atts = p.attachments.map((a, i) => ({
    key: `inbound/att/${env.sesMessageId}/${i}`,
    a,
  }));
  await Promise.all(atts.map((x) => s.blob.put(x.key, x.a.content, x.a.contentType)));

  const results: { inbox: string; status: string; message_id?: string }[] = [];
  for (const inbox of inboxes) {
    if (dmarcBlocked) {
      await recordBlocked(s, inbox, "dmarc", from);
      results.push({ inbox: inbox.address, status: "blocked_dmarc" });
      continue;
    }
    if (rejectedByLists([from], await listEntriesFor(s, inbox, "receive")).length) {
      await recordBlocked(s, inbox, "list", from);
      results.push({ inbox: inbox.address, status: "blocked_list" });
      continue;
    }
    const dup = await s.db.one("SELECT id FROM messages WHERE inbox_id = $1::uuid AND rfc_message_id = $2", [inbox.id, rfcId]);
    if (dup) {
      results.push({ inbox: inbox.address, status: "duplicate", message_id: dup.id });
      continue;
    }

    const id = uuid();
    const bodyKey = `messages/${inbox.org_id}/${id}/body.json`;
    const bodyJson = JSON.stringify(body);
    await s.blob.put(bodyKey, bodyJson, "application/json");
    const labels = ["received", "unread", ...(spam ? ["spam"] : []), ...(unauthenticated ? ["unauthenticated"] : [])].sort();
    const now = s.now();

    await withEvents(s, async (db, emit) => {
      const parent = refs.length
        ? await db.one<{ thread_id: string }>(
            `SELECT thread_id FROM messages WHERE inbox_id = $1::uuid
               AND (rfc_message_id = ANY($2::text[]) OR alt_message_id = ANY($2::text[]))
             ORDER BY created_at DESC LIMIT 1`,
            [inbox.id, refs],
          )
        : null;
      let threadId = parent?.thread_id;
      // A reply inherits its thread's metadata (pod, campaign, lead), so webhooks carry it.
      const tmeta = threadId
        ? await db.one<{ metadata: Record<string, unknown>; campaign_id: string | null; lead_email: string | null; pod_id: string | null }>(
            "SELECT metadata, campaign_id, lead_email, pod_id FROM threads WHERE id = $1::uuid",
            [threadId],
          )
        : null;
      // Pods are per thread (metadata can put a thread in another pod than its inbox).
      const podId = tmeta ? tmeta.pod_id : inbox.pod_id;
      if (!threadId) {
        threadId = (await db.one<{ id: string }>(
          "INSERT INTO threads (org_id, pod_id, inbox_id, subject, last_message_at, lead_email) VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5::timestamptz, $6) RETURNING id",
          [inbox.org_id, inbox.pod_id, inbox.id, p.subject ?? null, now, from.toLowerCase()],
        ))!.id;
      }
      const inserted = await db.exec(
        `INSERT INTO messages (id, org_id, pod_id, inbox_id, thread_id, direction, rfc_message_id, ses_message_id, from_addr,
           to_addrs, cc_addrs, reply_to, subject, preview, labels, in_reply_to, references_ids, headers, size_bytes, raw_key,
           body_key, has_attachments, status, auth_results, search_tsv, sent_at, created_at, metadata, campaign_id, lead_email)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, 'inbound', $6, $7, $8, $9::text[], $10::text[], $11::text[],
           $12, $13, $14::text[], $15, $16::text[], $17::jsonb, $18::bigint, $19, $20, $21::boolean, 'received', $22::jsonb,
           to_tsvector('simple', $23), $24::timestamptz, $25::timestamptz, $26::jsonb, $27, $28)
         ON CONFLICT (inbox_id, rfc_message_id) DO NOTHING`,
        [
          id, inbox.org_id, podId, inbox.id, threadId, rfcId, env.sesMessageId, from, addresses(p.to), addresses(p.cc),
          addresses(p.replyTo), p.subject ?? null, makePreview(body.extracted_text), labels, p.inReplyTo ?? null, refs, headerMap(p),
          raw.length, env.rawKey, bodyKey, atts.length > 0, authResults, `${p.subject ?? ""} ${from} ${text}`.slice(0, SEARCH_TEXT_CHARS),
          p.date ?? now, now, tmeta?.metadata ?? {}, tmeta?.campaign_id ?? null, tmeta?.lead_email ?? from.toLowerCase(),
        ],
      );
      if (!inserted) return;
      for (const x of atts) {
        await db.exec(
          `INSERT INTO attachments (message_id, org_id, filename, content_type, size_bytes, content_id, inline, s3_key)
           VALUES ($1::uuid, $2::uuid, $3, $4, $5::bigint, $6, $7::boolean, $8)`,
          [id, inbox.org_id, x.a.filename ?? null, x.a.contentType ?? null, x.a.size ?? x.a.content.length, x.a.cid ?? null,
           x.a.contentDisposition === "inline", x.key],
        );
      }
      await db.exec("SELECT refresh_thread($1::uuid)", [threadId]);

      const msg = (await db.one<MessageRow>(`SELECT ${MSG_COLS} FROM messages m JOIN inboxes i ON i.id = m.inbox_id WHERE m.id = $1::uuid`, [id]))!;
      const attRows = await db.query("SELECT * FROM attachments WHERE message_id = $1::uuid ORDER BY created_at, id", [id]);
      const thread = await db.one("SELECT t.*, $2::text AS inbox_address FROM threads t WHERE t.id = $1::uuid", [threadId, inbox.address]);
      const inline = Buffer.byteLength(bodyJson) <= s.config.inlineBodyLimitBytes;
      const message = { ...serializeMessage(msg, { body: inline ? body : null, attachments: attRows }), ...(inline ? {} : { body_omitted: true }) };
      const common = { org_id: inbox.org_id, pod_id: podId, inbox_id: inbox.id, message_id: id };
      if (spam) {
        await emit({ ...common, event_type: "message.received.spam", deliver: false, data: { message_id: id } });
      } else {
        await emit({ ...common, event_type: "message.received", data: { message, thread: serializeThread(thread) } });
        if (unauthenticated) await emit({ ...common, event_type: "message.received.unauthenticated", deliver: false, data: { message_id: id } });
      }
    });
    results.push({ inbox: inbox.address, status: spam ? "spam" : "stored", message_id: id });
  }
  return { stored: results.filter((r) => r.message_id && r.status !== "duplicate").length, results };
}

async function recordBlocked(s: Services, inbox: InboxRow, reason: string, from: string) {
  await withEvents(s, async (_db, emit) => {
    await emit({
      org_id: inbox.org_id,
      pod_id: inbox.pod_id,
      inbox_id: inbox.id,
      event_type: "message.received.blocked",
      deliver: false,
      data: { reason, from },
    });
  });
}
