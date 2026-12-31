import MailComposer from "nodemailer/lib/mail-composer";
import { uuid } from "../lib/ids";

export interface OutgoingAttachment {
  filename?: string;
  content: Buffer;
  contentType?: string;
  contentId?: string;
  inline?: boolean;
}

export interface MimeInput {
  from: string; // formatted mailbox
  to: string[];
  cc: string[];
  bcc: string[];
  replyTo: string[];
  subject: string;
  text?: string;
  html?: string;
  inReplyTo?: string | null;
  references?: string[];
  headers?: Record<string, string>;
  /** Named on the raw message so SES publishes delivery and bounce events for this send. */
  configurationSet?: string;
  attachments?: OutgoingAttachment[];
  messageIdDomain: string;
  date?: Date;
}

/** Headers callers may not override: they would break threading, auth or routing. */
const RESERVED_HEADERS = new Set([
  "from", "to", "cc", "bcc", "reply-to", "subject", "message-id", "in-reply-to", "references", "date",
  "mime-version", "content-type", "content-transfer-encoding", "return-path", "dkim-signature", "sender",
]);

export function sanitizeHeaders(h: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(h ?? {})) {
    if (!/^[A-Za-z0-9-]{1,76}$/.test(k)) continue;
    if (RESERVED_HEADERS.has(k.toLowerCase())) continue;
    out[k] = String(v).replace(/[\r\n]+/g, " ").slice(0, 998);
  }
  return out;
}

/**
 * Build the raw RFC 5322 message. We generate our own Message-ID and also append it to
 * References: SES may replace Message-ID, but it leaves References alone, so replies still
 * carry an id we know.
 */
export async function buildMime(input: MimeInput): Promise<{ raw: Buffer; messageId: string }> {
  const messageId = `<${uuid()}@${input.messageIdDomain}>`;
  const references = [...(input.references ?? []), messageId];
  const mc = new MailComposer({
    from: input.from,
    to: input.to,
    cc: input.cc.length ? input.cc : undefined,
    bcc: input.bcc.length ? input.bcc : undefined,
    replyTo: input.replyTo.length ? input.replyTo : undefined,
    subject: input.subject,
    text: input.text ?? (input.html ? undefined : ""),
    html: input.html,
    messageId,
    inReplyTo: input.inReplyTo ?? undefined,
    references,
    date: input.date ?? new Date(),
    headers: {
      ...sanitizeHeaders(input.headers),
      ...(input.configurationSet && /^[A-Za-z0-9_-]{1,64}$/.test(input.configurationSet)
        ? { "X-SES-CONFIGURATION-SET": input.configurationSet }
        : {}),
    },
    attachments: (input.attachments ?? []).map((a) => ({
      filename: a.filename,
      content: a.content,
      contentType: a.contentType,
      cid: a.contentId,
      contentDisposition: a.inline ? ("inline" as const) : ("attachment" as const),
    })),
  });
  const raw: Buffer = await mc.compile().build();
  return { raw, messageId };
}

export function replySubject(subject: string | null | undefined) {
  const s = (subject ?? "").trim();
  return /^re:/i.test(s) ? s : `Re: ${s}`.trim();
}

export function forwardSubject(subject: string | null | undefined) {
  const s = (subject ?? "").trim();
  return /^(fwd?|fw):/i.test(s) ? s : `Fwd: ${s}`.trim();
}

export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6]|tr|blockquote)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function makePreview(text: string | undefined | null, max = 200): string {
  return (text ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

/**
 * Characters of a message (subject, sender, text) put into its full-text search vector. Enough for
 * any real message and its quoted replies; a cap keeps one huge email from bloating the messages
 * table and its search index.
 */
export const SEARCH_TEXT_CHARS = 20_000;
