import type { Services } from "../lib/services";
import { type Auth, assertCanSend, scopeFilter } from "./auth";
import { ApiError, badRequest, notFound, unprocessable } from "../lib/errors";
import { decodeCursor, encodeCursor, isUuid, uuid } from "../lib/ids";
import { canonicalRecipient, domainOf, formatMailbox, parseMailbox, toList, uniqueAddresses } from "../lib/addresses";
import { addressList, labelList, parse, z } from "../lib/validate";
import { findInbox, type InboxRow } from "./inboxes";
import { buildMime, forwardSubject, htmlToText, makePreview, replySubject, type OutgoingAttachment } from "./mime";
import { checkSendPolicy, countSend, sendDomain } from "./policy";
import { admitSend } from "../lib/admission";
import { withEvents } from "./events";
import { tenantName } from "./domains";
import {
  appendMetadataFilters,
  derivedColumns,
  mergeMetadata,
  metadataMode,
  metadataSchema,
  podForSend,
  setThreadsPod,
  updateRowMetadata,
  type Metadata,
  type MetadataFilters,
} from "./metadata";

/* ------------------------------------------------------------------ */
/* Rows and serialization                                              */
/* ------------------------------------------------------------------ */

export interface MessageRow {
  id: string;
  org_id: string;
  pod_id: string | null;
  inbox_id: string;
  inbox_address: string;
  thread_id: string;
  direction: "inbound" | "outbound";
  rfc_message_id: string;
  alt_message_id: string | null;
  ses_message_id: string | null;
  from_addr: string;
  to_addrs: string[];
  cc_addrs: string[];
  bcc_addrs: string[];
  reply_to: string[];
  subject: string | null;
  preview: string | null;
  labels: string[];
  in_reply_to: string | null;
  references_ids: string[];
  headers: Record<string, string>;
  size_bytes: number;
  raw_key: string | null;
  body_key: string | null;
  has_attachments: boolean;
  status: string;
  delivery_status: string | null;
  auth_results: Record<string, string> | null;
  track_opens: boolean;
  opened_at: string | null;
  sent_at: string | null;
  metadata: Metadata;
  campaign_id: string | null;
  lead_email: string | null;
  created_at: string;
}

export interface MessageBody {
  text?: string;
  html?: string;
  extracted_text?: string;
  extracted_html?: string;
}

export const MSG_COLS = `m.id, m.org_id, m.pod_id, m.inbox_id, i.address AS inbox_address, m.thread_id, m.direction,
  m.rfc_message_id, m.alt_message_id, m.ses_message_id, m.from_addr, m.to_addrs, m.cc_addrs, m.bcc_addrs, m.reply_to,
  m.subject, m.preview, m.labels, m.in_reply_to, m.references_ids, m.headers, m.size_bytes, m.raw_key, m.body_key,
  m.has_attachments, m.status, m.delivery_status, m.auth_results, m.track_opens, m.opened_at, m.sent_at, m.metadata, m.campaign_id, m.lead_email, m.created_at`;

export function serializeAttachment(a: any) {
  return {
    attachment_id: a.id,
    filename: a.filename,
    content_type: a.content_type,
    size: Number(a.size_bytes),
    inline: a.inline,
    content_id: a.content_id,
  };
}

export function serializeMessage(m: MessageRow, extra: { body?: MessageBody | null; attachments?: any[] } = {}) {
  return {
    message_id: m.id,
    rfc_message_id: m.rfc_message_id,
    inbox_id: m.inbox_address,
    thread_id: m.thread_id,
    pod_id: m.pod_id,
    campaign_id: m.campaign_id ?? null,
    lead_email: m.lead_email ?? null,
    metadata: m.metadata ?? {},
    direction: m.direction,
    labels: m.labels,
    status: m.status,
    delivery_status: m.delivery_status,
    from: m.from_addr,
    to: m.to_addrs,
    cc: m.cc_addrs,
    ...(m.direction === "outbound" ? { bcc: m.bcc_addrs } : {}),
    reply_to: m.reply_to,
    subject: m.subject,
    preview: m.preview,
    ...(extra.body
      ? {
          text: extra.body.text ?? null,
          html: extra.body.html ?? null,
          extracted_text: extra.body.extracted_text ?? null,
          extracted_html: extra.body.extracted_html ?? null,
        }
      : {}),
    in_reply_to: m.in_reply_to,
    references: m.references_ids,
    headers: m.headers,
    size: Number(m.size_bytes),
    has_attachments: m.has_attachments,
    ...(extra.attachments ? { attachments: extra.attachments.map(serializeAttachment) } : {}),
    track_opens: m.track_opens,
    opened_at: m.opened_at,
    authentication_results: m.direction === "inbound" ? (m.auth_results ?? {}) : undefined,
    timestamp: m.sent_at ?? m.created_at,
    created_at: m.created_at,
  };
}

export async function loadBody(s: Services, m: { body_key: string | null }): Promise<MessageBody | null> {
  if (!m.body_key) return null;
  try {
    return JSON.parse((await s.blob.get(m.body_key)).toString("utf8"));
  } catch (e) {
    s.log("warn", "message body missing", { key: m.body_key, error: String(e) });
    return null;
  }
}

export async function loadAttachments(s: Services, messageIds: string[]) {
  if (!messageIds.length) return new Map<string, any[]>();
  const rows = await s.db.query<any>(
    "SELECT * FROM attachments WHERE message_id = ANY($1::uuid[]) ORDER BY created_at, id",
    [messageIds],
  );
  const map = new Map<string, any[]>();
  for (const r of rows) map.set(r.message_id, [...(map.get(r.message_id) ?? []), r]);
  return map;
}

/** Full message as the API returns it: metadata, body and attachment list. */
export async function fullMessage(s: Services, m: MessageRow) {
  const [body, atts] = await Promise.all([loadBody(s, m), loadAttachments(s, [m.id])]);
  return serializeMessage(m, { body, attachments: atts.get(m.id) ?? [] });
}

/* ------------------------------------------------------------------ */
/* Reading                                                             */
/* ------------------------------------------------------------------ */

export interface ListQuery {
  limit: number;
  page_token?: string;
  labels: string[];
  before?: Date;
  after?: Date;
  ascending: boolean;
  include_spam: boolean;
  /** Org-wide lists only: restrict to one pod. */
  pod_id?: string;
  meta?: MetadataFilters;
}

export async function listMessages(s: Services, a: Auth, inboxKey: string | null, q: ListQuery) {
  const params: unknown[] = [];
  const where: string[] = [];
  if (inboxKey) {
    const inbox = await findInbox(s, a, inboxKey);
    params.push(inbox.id);
    where.push(`m.inbox_id = $${params.length}::uuid`);
  } else {
    const f = scopeFilter(a, "m", 1);
    params.push(...f.params);
    where.push(f.sql);
    if (q.pod_id) {
      if (!isUuid(q.pod_id)) throw badRequest("pod_id must be a UUID");
      params.push(q.pod_id);
      where.push(`m.pod_id = $${params.length}::uuid`);
    }
  }
  appendListFilters(where, params, q, "m.created_at", "m.labels");
  appendMetadataFilters(where, params, q.meta, "m");
  const cur = decodeCursor(q.page_token);
  if (cur) {
    params.push(cur.t, cur.id);
    const op = q.ascending ? ">" : "<";
    where.push(`(m.created_at, m.id) ${op} ($${params.length - 1}::timestamptz, $${params.length}::uuid)`);
  }
  params.push(q.limit + 1);
  const dir = q.ascending ? "ASC" : "DESC";
  const rows = await s.db.query<MessageRow>(
    `SELECT ${MSG_COLS} FROM messages m JOIN inboxes i ON i.id = m.inbox_id
      WHERE ${where.join(" AND ")} ORDER BY m.created_at ${dir}, m.id ${dir} LIMIT $${params.length}::int`,
    params as any,
  );
  const page = rows.slice(0, q.limit);
  const atts = await loadAttachments(s, page.filter((m) => m.has_attachments).map((m) => m.id));
  return {
    count: page.length,
    messages: page.map((m) => serializeMessage(m, { attachments: atts.get(m.id) ?? [] })),
    next_page_token: rows.length > q.limit ? encodeCursor({ t: page.at(-1)!.created_at, id: page.at(-1)!.id }) : null,
  };
}

export function appendListFilters(where: string[], params: unknown[], q: ListQuery, tsCol: string, labelsCol: string) {
  if (q.labels.length) {
    params.push(q.labels);
    where.push(`${labelsCol} @> $${params.length}::text[]`);
  }
  if (!q.include_spam && !q.labels.includes("spam")) where.push(`NOT ('spam' = ANY(${labelsCol}))`);
  if (q.before) {
    params.push(q.before);
    where.push(`${tsCol} < $${params.length}::timestamptz`);
  }
  if (q.after) {
    params.push(q.after);
    where.push(`${tsCol} > $${params.length}::timestamptz`);
  }
}

/** Accepts our UUID or the RFC Message-ID (with or without angle brackets). */
export async function findMessage(s: Services, a: Auth, inboxKey: string, messageKey: string): Promise<MessageRow> {
  const inbox = await findInbox(s, a, inboxKey);
  const key = decodeURIComponent(messageKey);
  const rfc = key.startsWith("<") ? key : `<${key}>`;
  const m = await s.db.one<MessageRow>(
    `SELECT ${MSG_COLS} FROM messages m JOIN inboxes i ON i.id = m.inbox_id
      WHERE m.inbox_id = $1::uuid AND ${isUuid(key) ? "m.id = $2::uuid" : "(m.rfc_message_id = $2 OR m.alt_message_id = $2)"}`,
    [inbox.id, isUuid(key) ? key : rfc],
  );
  if (!m) throw notFound("Message");
  return m;
}

export async function getMessage(s: Services, a: Auth, inboxKey: string, messageKey: string) {
  return fullMessage(s, await findMessage(s, a, inboxKey, messageKey));
}

const UpdateLabels = z.object({
  add_labels: labelList.optional(),
  remove_labels: labelList.optional(),
  metadata: metadataSchema.optional(),
  mode: metadataMode,
});

export async function updateMessage(s: Services, a: Auth, inboxKey: string, messageKey: string, body: unknown) {
  const m = await findMessage(s, a, inboxKey, messageKey);
  const input = parse(UpdateLabels, body);
  await setLabels(s, [m.id], input.add_labels ?? [], input.remove_labels ?? []);
  if (input.metadata) await updateRowMetadata(s.db, "messages", m.id, input.metadata, input.mode);
  return fullMessage(s, await findMessage(s, a, inboxKey, m.id));
}

export async function setLabels(s: Services, messageIds: string[], add: string[], remove: string[]) {
  if (!messageIds.length) return;
  await s.db.tx(async (db) => {
    const threads = await db.query<{ thread_id: string }>(
      `UPDATE messages SET labels = array(SELECT DISTINCT x FROM unnest(labels || $2::text[]) x WHERE NOT x = ANY($3::text[]) ORDER BY x)
        WHERE id = ANY($1::uuid[]) RETURNING thread_id`,
      [messageIds, add, remove],
    );
    for (const t of new Set(threads.map((r) => r.thread_id))) await db.exec("SELECT refresh_thread($1::uuid)", [t]);
  });
}

export async function getRawMessage(s: Services, a: Auth, inboxKey: string, messageKey: string) {
  const m = await findMessage(s, a, inboxKey, messageKey);
  if (!m.raw_key) throw notFound("Raw message");
  const expires = new Date(s.now().getTime() + 3600_000);
  return {
    message_id: m.id,
    size: Number(m.size_bytes),
    download_url: await s.blob.presign(m.raw_key, 3600, `${m.id}.eml`),
    expires_at: expires.toISOString(),
  };
}

export async function getAttachment(s: Services, a: Auth, inboxKey: string, messageKey: string, attachmentId: string, inline = false) {
  const m = await findMessage(s, a, inboxKey, messageKey);
  if (!isUuid(attachmentId)) throw notFound("Attachment");
  const att = await s.db.one<any>("SELECT * FROM attachments WHERE id = $1::uuid AND message_id = $2::uuid", [attachmentId, m.id]);
  if (!att) throw notFound("Attachment");
  return attachmentDownload(s, att, inline);
}

/** Types a browser may show inline. SVG and HTML can carry script, so they always download. */
const INLINE_TYPES: Record<string, string> = {
  "image/png": "image/png",
  "image/jpeg": "image/jpeg",
  "image/jpg": "image/jpeg",
  "image/pjpeg": "image/jpeg",
  "image/gif": "image/gif",
  "image/webp": "image/webp",
  "application/pdf": "application/pdf",
};
const INLINE_EXTENSIONS: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  pdf: "application/pdf",
};
const GENERIC_TYPES = new Set(["", "application/octet-stream", "binary/octet-stream", "application/x-download"]);

/**
 * The Content-Type to serve an attachment with when shown inline, or null when it must download.
 * A declared type wins; the file extension only decides for a missing or generic declared type.
 */
export function inlineContentType(att: { content_type?: string | null; filename?: string | null }): string | null {
  const declared = (att.content_type ?? "").split(";")[0].trim().toLowerCase();
  if (INLINE_TYPES[declared]) return INLINE_TYPES[declared];
  if (!GENERIC_TYPES.has(declared)) return null;
  const ext = /\.([a-z0-9]+)$/i.exec(att.filename ?? "")?.[1]?.toLowerCase();
  return (ext && INLINE_EXTENSIONS[ext]) || null;
}

/**
 * A presigned link to an attachment. `inline` asks for a link the browser shows rather than saves;
 * it is honoured only for safe image types and PDF (served with a forced Content-Type), and the
 * returned `disposition` says which one the link uses.
 */
export async function attachmentDownload(s: Services, att: any, inline = false) {
  const type = inline ? inlineContentType(att) : null;
  const name = att.filename ?? "attachment";
  return {
    ...serializeAttachment(att),
    download_url: await s.blob.presign(att.s3_key, 3600, name, type ? { inline: true, contentType: type } : {}),
    disposition: type ? ("inline" as const) : ("attachment" as const),
    expires_at: new Date(s.now().getTime() + 3600_000).toISOString(),
  };
}

export async function searchMessages(s: Services, a: Auth, inboxKey: string | null, q: { q: string; limit: number; include_spam: boolean }) {
  if (!q.q?.trim()) throw badRequest("q is required");
  const params: unknown[] = [];
  const where: string[] = [];
  if (inboxKey) {
    const inbox = await findInbox(s, a, inboxKey);
    params.push(inbox.id);
    where.push(`m.inbox_id = $1::uuid`);
  } else {
    const f = scopeFilter(a, "m", 1);
    params.push(...f.params);
    where.push(f.sql);
  }
  if (!q.include_spam) where.push(`NOT ('spam' = ANY(m.labels))`);
  params.push(q.q, q.limit);
  const qi = params.length - 1;
  const rows = await s.db.query<MessageRow & { rank: number }>(
    `SELECT ${MSG_COLS}, ts_rank(m.search_tsv, websearch_to_tsquery('simple', $${qi})) AS rank
       FROM messages m JOIN inboxes i ON i.id = m.inbox_id
      WHERE ${where.join(" AND ")} AND m.search_tsv @@ websearch_to_tsquery('simple', $${qi})
      ORDER BY rank DESC, m.created_at DESC LIMIT $${qi + 1}::int`,
    params as any,
  );
  return { count: rows.length, messages: rows.map((m) => serializeMessage(m)) };
}

/* ------------------------------------------------------------------ */
/* Sending                                                             */
/* ------------------------------------------------------------------ */

const AttachmentInput = z.object({
  filename: z.string().max(255).optional(),
  content: z.string().min(1), // base64
  content_type: z.string().max(255).optional(),
  content_id: z.string().max(255).optional(),
  inline: z.boolean().optional(),
});

const Common = {
  labels: labelList.optional(),
  reply_to: addressList,
  text: z.string().max(10_000_000).optional(),
  html: z.string().max(10_000_000).optional(),
  attachments: z.array(AttachmentInput).max(50).optional(),
  headers: z.record(z.string(), z.string()).optional(),
  track_opens: z.boolean().optional(),
  /** Customer metadata. Saved on the message, merged into the thread; a source key picks the pod. */
  metadata: metadataSchema.optional(),
};

export const SendInput = z.object({
  to: addressList,
  cc: addressList,
  bcc: addressList,
  subject: z.string().max(998).optional(),
  /** Add the message to this existing thread (e.g. a follow-up) instead of starting a new one. */
  thread_id: z.string().optional(),
  ...Common,
});
export const ReplyInput = z.object({ to: addressList, cc: addressList, bcc: addressList, reply_all: z.boolean().optional(), ...Common });
export const ForwardInput = z.object({ to: addressList, cc: addressList, bcc: addressList, subject: z.string().max(998).optional(), ...Common });

export interface Outgoing {
  to: string[];
  cc: string[];
  bcc: string[];
  replyTo: string[];
  subject: string;
  text?: string;
  html?: string;
  labels: string[];
  headers?: Record<string, string>;
  attachments: OutgoingAttachment[];
  trackOpens: boolean;
  parent?: MessageRow;
  metadata?: Metadata;
}

const SYSTEM_LABEL_SENT = "sent";

function decodeAttachments(list: z.infer<typeof AttachmentInput>[] | undefined): OutgoingAttachment[] {
  return (list ?? []).map((x, i) => {
    const content = Buffer.from(x.content, "base64");
    if (!content.length) throw badRequest(`attachments.${i}.content must be base64`);
    return { filename: x.filename, content, contentType: x.content_type, contentId: x.content_id, inline: x.inline };
  });
}

const addrs = (v: string | string[] | undefined) => uniqueAddresses(toList(v).map((x) => parseMailbox(x).address));

export async function sendMessage(s: Services, a: Auth, inboxKey: string, body: unknown) {
  const inbox = await findInbox(s, a, inboxKey);
  const input = parse(SendInput, body);

  // With a thread_id the message joins that thread: it replies to the thread's latest message, so
  // recipients' mail clients thread it too. Without one, a new thread is created.
  let parent: MessageRow | undefined;
  if (input.thread_id) {
    if (!isUuid(input.thread_id)) throw badRequest("thread_id must be a UUID");
    parent =
      (await s.db.one<MessageRow>(
        `SELECT ${MSG_COLS} FROM messages m JOIN inboxes i ON i.id = m.inbox_id
          WHERE m.thread_id = $1::uuid AND m.inbox_id = $2::uuid
          ORDER BY m.created_at DESC, m.id DESC LIMIT 1`,
        [input.thread_id, inbox.id],
      )) ?? undefined;
    if (!parent) throw notFound("Thread");
  }

  return deliver(s, a, inbox, {
    to: addrs(input.to),
    cc: addrs(input.cc),
    bcc: addrs(input.bcc),
    replyTo: addrs(input.reply_to),
    subject: input.subject ?? (parent ? replySubject(parent.subject) : ""),
    text: input.text,
    html: input.html,
    labels: input.labels ?? [],
    headers: input.headers,
    attachments: decodeAttachments(input.attachments),
    trackOpens: input.track_opens ?? false,
    parent,
    metadata: input.metadata,
  });
}

export async function replyToMessage(s: Services, a: Auth, inboxKey: string, messageKey: string, body: unknown, forceReplyAll = false) {
  const parent = await findMessage(s, a, inboxKey, messageKey);
  const inbox = await findInbox(s, a, inboxKey);
  const input = parse(ReplyInput, body);
  const self = inbox.address;
  const isSelf = (x: string) => canonicalRecipient(x) === self;
  const replyAll = forceReplyAll || input.reply_all === true;

  let to = addrs(input.to);
  if (!to.length) {
    to = parent.direction === "inbound" ? (parent.reply_to.length ? parent.reply_to : [parent.from_addr]) : parent.to_addrs;
  }
  let cc = addrs(input.cc);
  if (replyAll && !input.cc) {
    const others = parent.direction === "inbound" ? [...parent.to_addrs, ...parent.cc_addrs] : parent.cc_addrs;
    cc = uniqueAddresses(others).filter((x) => !isSelf(x) && !to.includes(x));
  }
  to = to.filter((x) => !isSelf(x) || parent.direction === "outbound");
  return deliver(s, a, inbox, {
    to,
    cc,
    bcc: addrs(input.bcc),
    replyTo: addrs(input.reply_to),
    subject: replySubject(parent.subject),
    text: input.text,
    html: input.html,
    labels: input.labels ?? [],
    headers: input.headers,
    attachments: decodeAttachments(input.attachments),
    trackOpens: input.track_opens ?? false,
    parent,
    metadata: input.metadata,
  });
}

export async function forwardMessage(s: Services, a: Auth, inboxKey: string, messageKey: string, body: unknown) {
  const original = await findMessage(s, a, inboxKey, messageKey);
  const inbox = await findInbox(s, a, inboxKey);
  const input = parse(ForwardInput, body);
  const origBody = (await loadBody(s, original)) ?? {};
  const date = new Date(original.sent_at ?? original.created_at).toUTCString();
  const headerText =
    `---------- Forwarded message ---------\nFrom: ${original.from_addr}\nDate: ${date}\n` +
    `Subject: ${original.subject ?? ""}\nTo: ${original.to_addrs.join(", ")}\n\n`;
  const origText = origBody.text ?? (origBody.html ? htmlToText(origBody.html) : "");
  const text = `${input.text ?? ""}\n\n${headerText}${origText}`.trim();
  const esc = (x: string) => x.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const html =
    input.html || origBody.html
      ? `${input.html ?? (input.text ? `<p>${esc(input.text)}</p>` : "")}<br><div class="rm_forward">${esc(headerText).replace(/\n/g, "<br>")}${
          origBody.html ?? `<pre>${esc(origText)}</pre>`
        }</div>`
      : undefined;

  const origAtts = (await loadAttachments(s, [original.id])).get(original.id) ?? [];
  const carried: OutgoingAttachment[] = [];
  for (const att of origAtts) {
    carried.push({
      filename: att.filename,
      content: await s.blob.get(att.s3_key),
      contentType: att.content_type,
      contentId: att.content_id,
      inline: att.inline,
    });
  }
  return deliver(s, a, inbox, {
    to: addrs(input.to),
    cc: addrs(input.cc),
    bcc: addrs(input.bcc),
    replyTo: addrs(input.reply_to),
    subject: input.subject ?? forwardSubject(original.subject),
    text,
    html,
    labels: input.labels ?? [],
    headers: input.headers,
    attachments: [...carried, ...decodeAttachments(input.attachments)],
    trackOpens: input.track_opens ?? false,
    metadata: input.metadata,
  });
}

function mapSesError(e: any): never {
  const name = e?.name ?? "";
  const msg = String(e?.message ?? e);
  if (name === "MessageRejected" || name === "BadRequestException") {
    if (/not verified/i.test(msg)) throw unprocessable("domain_not_verified", `Sending identity not verified: ${msg}`, "Verify the inbox's domain.");
    throw new ApiError(400, "message_rejected", `Message rejected: ${msg}`);
  }
  if (name === "TooManyRequestsException" || name === "LimitExceededException" || name === "Throttling") {
    throw new ApiError(429, "rate_limited", "Sending rate exceeded, retry shortly", "Retry with exponential backoff.");
  }
  if (name === "AccountSuspendedException" || name === "SendingPausedException" || name === "MailFromDomainNotVerifiedException") {
    throw new ApiError(503, "sending_unavailable", `Sending is temporarily unavailable: ${msg}`);
  }
  throw e;
}

/**
 * The send pipeline: policy checks → MIME → S3 → SES → one transaction (thread, message as sent,
 * the message.sent event) → respond. Webhooks and WebSockets are published in the background, and
 * delivery, bounces and opens arrive later from SES and update the message on their own.
 *
 * Nothing is written to the database before SES accepts the message, so a rejected send leaves
 * nothing behind but its S3 objects, which are removed. If the database write fails after SES
 * accepted the message, the mail is out: the write is retried in the background and the caller
 * still gets its ids.
 */
export async function deliver(s: Services, a: Auth, inbox: InboxRow, out: Outgoing) {
  assertCanSend(a);
  const recipients = uniqueAddresses([...out.to, ...out.cc, ...out.bcc]);
  if (!recipients.length) throw badRequest("At least one recipient (to, cc or bcc) is required");
  if (recipients.length > 50) throw badRequest("A message can have at most 50 recipients");
  if (!out.text && !out.html && !out.attachments.length) throw badRequest("text, html or attachments is required");
  if (out.trackOpens) {
    if (!s.config.configSetTracked) throw unprocessable("tracking_unavailable", "Open tracking is not configured");
    if (!out.html) throw unprocessable("tracking_requires_html", "Open tracking needs an html body", "Send html alongside text.");
  }
  const attachBytes = out.attachments.reduce((n, x) => n + x.content.length, 0);
  if (attachBytes + (out.text?.length ?? 0) + (out.html?.length ?? 0) > s.config.maxMessageBytes) {
    throw new ApiError(413, "message_too_large", "Message exceeds 30 MB", "Send fewer or smaller attachments.");
  }

  // Before any database work: refuse at once (429) when the database is falling behind or this org
  // already has too many sends in progress. See lib/admission.ts.
  const release = admitSend(s, a.orgId);
  try {
    return await deliverAdmitted(s, a, inbox, out, recipients);
  } finally {
    release();
  }
}

async function deliverAdmitted(s: Services, a: Auth, inbox: InboxRow, out: Outgoing, recipients: string[]) {
  await checkSendPolicy(s, s.db, a, inbox, recipients);
  const parent = out.parent;
  // Pods are per thread: a source key in the metadata picks the thread's pod (never a conflict);
  // otherwise a reply stays in its thread's pod and a new thread takes the inbox's.
  const parentThread = parent?.thread_id
    ? await s.db.one<{ pod_id: string | null; metadata: Metadata }>("SELECT pod_id, metadata FROM threads WHERE id = $1::uuid", [parent.thread_id])
    : null;
  const podId = await podForSend(s, a, inbox, out.metadata ?? {}, parentThread ? parentThread.pod_id : undefined);

  const references = parent
    ? uniqueRefs([...parent.references_ids, ...(parent.alt_message_id && parent.alt_message_id !== parent.rfc_message_id ? [parent.alt_message_id] : []), parent.rfc_message_id])
    : [];
  const domain = domainOf(inbox.address);
  const configurationSet = out.trackOpens ? s.config.configSetTracked : s.config.configSetDefault;
  const { raw, messageId } = await buildMime({
    from: formatMailbox({ name: inbox.display_name ?? undefined, address: inbox.address }),
    to: out.to,
    cc: out.cc,
    bcc: out.bcc,
    replyTo: out.replyTo,
    subject: out.subject,
    text: out.text,
    html: out.html,
    inReplyTo: parent?.rfc_message_id ?? null,
    references,
    headers: out.headers,
    configurationSet,
    attachments: out.attachments,
    messageIdDomain: domain,
    date: s.now(),
  });

  const id = uuid();
  const prefix = `messages/${a.orgId}/${id}`;
  const text = out.text ?? (out.html ? htmlToText(out.html) : "");
  const body: MessageBody = { text: out.text, html: out.html, extracted_text: text, extracted_html: out.html };
  const attRows = out.attachments.map((x, i) => ({ id: uuid(), key: `${prefix}/att/${i}`, x }));
  const blobKeys = [`${prefix}/raw.eml`, `${prefix}/body.json`, ...attRows.map((r) => r.key)];
  await Promise.all([
    s.blob.put(`${prefix}/raw.eml`, raw, "message/rfc822"),
    s.blob.put(`${prefix}/body.json`, JSON.stringify(body), "application/json"),
    ...attRows.map((r) => s.blob.put(r.key, r.x.content, r.x.contentType)),
  ]);

  // A reply joins its parent's thread; a new thread gets its id now, so nothing waits on the database.
  const threadId = parent?.thread_id ?? uuid();
  const isNewThread = !parent?.thread_id;
  const meta: Metadata = out.metadata ? mergeMetadata(parentThread?.metadata, out.metadata) : (parentThread?.metadata ?? {});
  const derived = derivedColumns(meta, out.to[0] ?? out.cc[0] ?? null);

  let sesMessageId: string;
  try {
    const tags: Record<string, string> = { rm_org: inbox.org_id, rm_inbox: inbox.id, rm_message: id };
    if (podId) tags.rm_pod = podId;
    const tenant = await sendingTenant(s, inbox);
    const send = (t: string | undefined) =>
      s.mailer.sendRaw({ from: inbox.address, to: out.to, cc: out.cc, bcc: out.bcc, raw, configurationSet, tags, tenant: t });
    try {
      sesMessageId = (await send(tenant)).sesMessageId;
    } catch (e: any) {
      // A tenant problem (missing, not associated, paused by SES) must not stop the org's mail:
      // send once more without it and leave a trace for the operator.
      if (!tenant || !/tenant/i.test(`${e?.name ?? ""} ${e?.message ?? ""}`)) throw e;
      s.log("warn", "tenant send failed; sent without tenant", { tenant, error: String(e?.message ?? e) });
      sesMessageId = (await send(undefined)).sesMessageId;
    }
  } catch (e) {
    await s.blob.delete(blobKeys).catch(() => undefined);
    mapSesError(e);
  }
  countSend(s, inbox.org_id, recipients.length);

  const now = s.now();
  const rfcId = `<${sesMessageId}@${s.config.sesMessageIdDomain}>`;
  const labels = [...new Set([SYSTEM_LABEL_SENT, ...out.labels])].sort();
  const preview = makePreview(text);
  const row: MessageRow = {
    id,
    org_id: inbox.org_id,
    pod_id: podId,
    inbox_id: inbox.id,
    inbox_address: inbox.address,
    thread_id: threadId,
    direction: "outbound",
    rfc_message_id: rfcId,
    alt_message_id: messageId,
    ses_message_id: sesMessageId,
    from_addr: inbox.address,
    to_addrs: out.to,
    cc_addrs: out.cc,
    bcc_addrs: out.bcc,
    reply_to: out.replyTo,
    subject: out.subject,
    preview,
    labels,
    in_reply_to: parent?.rfc_message_id ?? null,
    references_ids: references,
    headers: {},
    size_bytes: raw.length,
    raw_key: `${prefix}/raw.eml`,
    body_key: `${prefix}/body.json`,
    has_attachments: attRows.length > 0,
    status: "sent",
    delivery_status: null,
    auth_results: null,
    track_opens: out.trackOpens,
    opened_at: null,
    sent_at: now.toISOString(),
    metadata: meta,
    campaign_id: derived.campaign_id,
    lead_email: derived.lead_email,
    created_at: now.toISOString(),
  };

  // Thread totals are updated in place (one more message), instead of recounting the whole thread.
  const record = () =>
    withEvents(s, async (db, emit) => {
      if (isNewThread) {
        await db.exec(
          `INSERT INTO threads (id, org_id, pod_id, inbox_id, subject, preview, senders, recipients, labels, message_count,
             size_bytes, has_attachments, last_message_id, last_message_at, metadata, campaign_id, lead_email)
           VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6, $7::text[], $8::text[], $9::text[], 1, $10::bigint, $11::boolean,
             $12::uuid, $13::timestamptz, $14::jsonb, $15, $16)`,
          [
            threadId, inbox.org_id, podId, inbox.id, out.subject, preview, [inbox.address], sortedUnique([...out.to, ...out.cc]),
            labels, raw.length, attRows.length > 0, id, now, meta, derived.campaign_id, derived.lead_email,
          ],
        );
      } else {
        await db.exec(
          `UPDATE threads SET
             message_count = message_count + 1,
             size_bytes = size_bytes + $2::bigint,
             has_attachments = has_attachments OR $3::boolean,
             labels = array(SELECT DISTINCT x FROM unnest(labels || $4::text[]) x ORDER BY x),
             senders = array(SELECT DISTINCT x FROM unnest(senders || ARRAY[$5::text]) x ORDER BY x),
             recipients = array(SELECT DISTINCT x FROM unnest(recipients || $6::text[]) x ORDER BY x),
             last_message_id = $7::uuid, last_message_at = greatest(last_message_at, $8::timestamptz), preview = $9,
             subject = coalesce(subject, $10)
             ${out.metadata ? ", metadata = $11::jsonb, campaign_id = $12, lead_email = coalesce(lead_email, $13)" : ""}
           WHERE id = $1::uuid`,
          [
            threadId, raw.length, attRows.length > 0, labels, inbox.address, [...out.to, ...out.cc], id, now, preview, out.subject,
            ...(out.metadata ? [meta, derived.campaign_id, derived.lead_email] : []),
          ],
        );
        if (parentThread && parentThread.pod_id !== podId) await setThreadsPod(db, [threadId], podId);
      }
      await db.exec(
        `INSERT INTO messages (id, org_id, pod_id, inbox_id, thread_id, direction, rfc_message_id, alt_message_id, ses_message_id,
           from_addr, to_addrs, cc_addrs, bcc_addrs, reply_to, subject, preview, labels, in_reply_to, references_ids, headers,
           size_bytes, raw_key, body_key, has_attachments, status, track_opens, search_tsv, sent_at, created_at, metadata,
           campaign_id, lead_email)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, 'outbound', $6, $7, $8, $9, $10::text[], $11::text[], $12::text[],
           $13::text[], $14, $15, $16::text[], $17, $18::text[], '{}'::jsonb, $19::bigint, $20, $21, $22::boolean, 'sent',
           $23::boolean, to_tsvector('simple', $24), $25::timestamptz, $25::timestamptz, $26::jsonb, $27, $28)`,
        [
          id, inbox.org_id, podId, inbox.id, threadId, rfcId, messageId, sesMessageId, inbox.address, out.to, out.cc, out.bcc,
          out.replyTo, out.subject, preview, labels, parent?.rfc_message_id ?? null, references, raw.length, row.raw_key,
          row.body_key, attRows.length > 0, out.trackOpens, `${out.subject} ${text}`.slice(0, 100_000), now, meta,
          derived.campaign_id, derived.lead_email,
        ],
      );
      for (const r of attRows) {
        await db.exec(
          `INSERT INTO attachments (id, message_id, org_id, filename, content_type, size_bytes, content_id, inline, s3_key)
           VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6::bigint, $7, $8::boolean, $9)`,
          [r.id, id, inbox.org_id, r.x.filename ?? null, r.x.contentType ?? null, r.x.content.length, r.x.contentId ?? null, !!r.x.inline, r.key],
        );
      }
      await emit({
        org_id: inbox.org_id,
        pod_id: podId,
        inbox_id: inbox.id,
        event_type: "message.sent",
        message_id: id,
        count: recipients.length,
        data: {
          message: serializeMessage(row),
          send: { inbox_id: inbox.address, thread_id: threadId, message_id: id, timestamp: now.toISOString(), recipients },
        },
      });
    });

  try {
    await record();
  } catch (e) {
    // SES already has the message: never report it as failed. Keep trying in the background, and log
    // everything needed to restore the row by hand if this process stops before it succeeds.
    s.log("error", "sent message not saved; retrying in background", { message_id: id, thread_id: threadId, ses_message_id: sesMessageId, error: String((e as Error)?.message ?? e) });
    // Not in the background queue: a retry waits minutes and must not hold up event publishing.
    void retry(s, record, id);
  }
  return { message_id: id, thread_id: threadId, rfc_message_id: rfcId, pod_id: podId, metadata: meta };
}

/** Retry a write that must not be lost: up to 8 tries over about 4 minutes. */
async function retry(s: Services, fn: () => Promise<unknown>, id: string) {
  for (let i = 0; i < 8; i++) {
    await new Promise((r) => setTimeout(r, Math.min(60_000, 1000 * 2 ** i)));
    try {
      await fn();
      s.log("warn", "sent message saved after retry", { message_id: id, attempt: i + 1 });
      return;
    } catch (e) {
      if (/duplicate key/i.test(String((e as Error)?.message))) return; // an earlier try did commit
    }
  }
  s.log("error", "sent message could not be saved", { message_id: id });
}

function sortedUnique(xs: string[]) {
  return [...new Set(xs)].sort();
}

function uniqueRefs(refs: string[]) {
  const seen = new Set<string>();
  return refs.filter((r) => r && !seen.has(r) && seen.add(r));
}

/** The SES tenant for a send: the domain's own tenant, or the org's tenant when tenants are on globally. */
async function sendingTenant(s: Services, inbox: { org_id: string; domain_id: string | null }) {
  if (inbox.domain_id) {
    const d = await sendDomain(s, inbox.domain_id);
    if (d?.ses_tenant) return d.ses_tenant;
  }
  return s.config.sesTenantsEnabled ? tenantName(inbox.org_id) : undefined;
}
