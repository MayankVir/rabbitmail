/**
 * Import an existing mailbox (raw .eml files, e.g. copied off an old IMAP provider) into an inbox.
 *
 * Stored like live inbound mail (raw MIME, body, attachments, threading by In-Reply-To/References,
 * search text), with three differences because this is history, not new mail:
 *  - no events: no message.received webhook, so no agent reacts to an old email;
 *  - the message keeps its own Date as created_at, so threads sort by when mail really happened;
 *  - inbound mail is not marked unread.
 * Messages from the old "Sent" folder become outbound messages with status "sent".
 * Re-running is safe: a Message-ID already in the inbox is skipped.
 */
import { simpleParser, type AddressObject, type ParsedMail } from "mailparser";
import type { Services } from "../lib/services";
import { uniqueAddresses } from "../lib/addresses";
import { uuid } from "../lib/ids";
import type { InboxRow } from "../domain/inboxes";
import { htmlToText, makePreview, SEARCH_TEXT_CHARS } from "../domain/mime";
import type { MessageBody } from "../domain/messages";
import { extractReplyHtml, extractReplyText } from "./replyExtract";
import { badRequest, notFound } from "../lib/errors";

export type ImportFolder = "inbox" | "sent" | "spam";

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

export async function importRawMessage(s: Services, input: { inbox: string; raw: Buffer; folder: ImportFolder }) {
  const inbox = await s.db.one<InboxRow>("SELECT * FROM inboxes WHERE address = $1", [input.inbox.toLowerCase()]);
  if (!inbox) throw notFound(`Inbox ${input.inbox}`);
  if (!input.raw?.length) throw badRequest("raw is empty");

  const raw = input.raw;
  const p = await simpleParser(raw, { skipImageLinks: true });
  const outbound = input.folder === "sent";
  const from = addresses(p.from)[0] ?? (outbound ? inbox.address : "unknown@invalid");
  const to = addresses(p.to);
  const text = p.text ?? (p.html ? htmlToText(p.html) : "");
  const html = p.html || undefined;
  const body: MessageBody = {
    text: p.text ?? undefined,
    html,
    extracted_text: extractReplyText(text),
    extracted_html: html ? extractReplyHtml(html) : undefined,
  };
  const id = uuid();
  const rfcId = p.messageId ? (p.messageId.startsWith("<") ? p.messageId : `<${p.messageId}>`) : `<${id}@import.rabbitmail>`;
  const dup = await s.db.one<{ id: string }>("SELECT id FROM messages WHERE inbox_id = $1::uuid AND rfc_message_id = $2", [inbox.id, rfcId]);
  if (dup) return { status: "duplicate" as const, message_id: dup.id, rfc_message_id: rfcId };

  const refs = referencesOf(p);
  const date = p.date && !Number.isNaN(p.date.getTime()) ? p.date : s.now();
  const prefix = `imports/${inbox.org_id}/${id}`;
  const atts = p.attachments.map((a, i) => ({ key: `${prefix}/att/${i}`, a }));
  await s.blob.put(`${prefix}/raw.eml`, raw, "message/rfc822");
  await s.blob.put(`${prefix}/body.json`, JSON.stringify(body), "application/json");
  await Promise.all(atts.map((x) => s.blob.put(x.key, x.a.content, x.a.contentType)));

  const labels = (outbound ? ["sent"] : ["received", ...(input.folder === "spam" ? ["spam"] : [])]).sort();
  const lead = (outbound ? to[0] ?? from : from).toLowerCase();

  const out = await s.db.tx(async (db) => {
    const parent = refs.length
      ? await db.one<{ thread_id: string; pod_id: string | null }>(
          `SELECT m.thread_id, t.pod_id FROM messages m JOIN threads t ON t.id = m.thread_id
            WHERE m.inbox_id = $1::uuid AND (m.rfc_message_id = ANY($2::text[]) OR m.alt_message_id = ANY($2::text[]))
            ORDER BY m.created_at DESC LIMIT 1`,
          [inbox.id, refs],
        )
      : null;
    const podId = parent ? parent.pod_id : inbox.pod_id;
    const threadId =
      parent?.thread_id ??
      (await db.one<{ id: string }>(
        "INSERT INTO threads (org_id, pod_id, inbox_id, subject, last_message_at, lead_email) VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5::timestamptz, $6) RETURNING id",
        [inbox.org_id, inbox.pod_id, inbox.id, p.subject ?? null, date, lead],
      ))!.id;
    const inserted = await db.exec(
      `INSERT INTO messages (id, org_id, pod_id, inbox_id, thread_id, direction, rfc_message_id, ses_message_id, from_addr,
         to_addrs, cc_addrs, reply_to, subject, preview, labels, in_reply_to, references_ids, headers, size_bytes, raw_key,
         body_key, has_attachments, status, auth_results, search_tsv, sent_at, created_at, metadata, lead_email)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6, $7, NULL, $8, $9::text[], $10::text[], $11::text[],
         $12, $13, $14::text[], $15, $16::text[], $17::jsonb, $18::bigint, $19, $20, $21::boolean, $22, '{}'::jsonb,
         to_tsvector('simple', $23), $24::timestamptz, $24::timestamptz, '{}'::jsonb, $25)
       ON CONFLICT (inbox_id, rfc_message_id) DO NOTHING`,
      [
        id, inbox.org_id, podId, inbox.id, threadId, outbound ? "outbound" : "inbound", rfcId, from, to, addresses(p.cc),
        addresses(p.replyTo), p.subject ?? null, makePreview(body.extracted_text), labels, p.inReplyTo ?? null, refs, headerMap(p),
        raw.length, `${prefix}/raw.eml`, `${prefix}/body.json`, atts.length > 0, outbound ? "sent" : "received",
        `${p.subject ?? ""} ${from} ${text}`.slice(0, SEARCH_TEXT_CHARS), date, lead,
      ],
    );
    if (!inserted) return null;
    for (const x of atts) {
      await db.exec(
        `INSERT INTO attachments (message_id, org_id, filename, content_type, size_bytes, content_id, inline, s3_key)
         VALUES ($1::uuid, $2::uuid, $3, $4, $5::bigint, $6, $7::boolean, $8)`,
        [id, inbox.org_id, x.a.filename ?? null, x.a.contentType ?? null, x.a.size ?? x.a.content.length, x.a.cid ?? null,
         x.a.contentDisposition === "inline", x.key],
      );
    }
    await db.exec("SELECT refresh_thread($1::uuid)", [threadId]);
    return { threadId };
  });
  if (!out) return { status: "duplicate" as const, rfc_message_id: rfcId };
  return { status: "imported" as const, message_id: id, thread_id: out.threadId, rfc_message_id: rfcId, date: date.toISOString(), attachments: atts.length };
}
