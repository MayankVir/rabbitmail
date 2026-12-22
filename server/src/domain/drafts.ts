/**
 * Drafts: an agent writes, a human (or a schedule) sends. A draft is deleted when sent, so a
 * send can only ever succeed once.
 */
import type { Services } from "../lib/services";
import { type Auth, scopeFilter } from "./auth";
import { badRequest, conflict, notFound } from "../lib/errors";
import { decodeCursor, encodeCursor, isUuid } from "../lib/ids";
import { parseMailbox, toList, uniqueAddresses } from "../lib/addresses";
import { addressList, clientId, labelList, parse, z } from "../lib/validate";
import { findInbox } from "./inboxes";
import { deliver, findMessage, type MessageRow, MSG_COLS, setLabels } from "./messages";
import { makePreview, replySubject } from "./mime";
import { authForOrg } from "./internalAuth";
import { json } from "../lib/db";

const AttachmentInput = z.object({
  filename: z.string().max(255).optional(),
  content: z.string().min(1),
  content_type: z.string().max(255).optional(),
  content_id: z.string().max(255).optional(),
  inline: z.boolean().optional(),
});

const DraftFields = {
  to: addressList,
  cc: addressList,
  bcc: addressList,
  reply_to: addressList,
  subject: z.string().max(998).optional(),
  text: z.string().max(10_000_000).optional(),
  html: z.string().max(10_000_000).optional(),
  labels: labelList.optional(),
  attachments: z.array(AttachmentInput).max(50).optional(),
  send_at: z.string().datetime({ offset: true }).nullable().optional(),
};

const CreateDraft = z.object({ ...DraftFields, in_reply_to: z.string().optional(), client_id: clientId });
const UpdateDraft = z.object(DraftFields);
const SendDraft = z.object({ add_labels: labelList.optional(), remove_labels: labelList.optional() });

const addrs = (v: string | string[] | undefined) => uniqueAddresses(toList(v).map((x) => parseMailbox(x).address));

function serialize(d: any) {
  return {
    draft_id: d.id,
    inbox_id: d.inbox_address,
    pod_id: d.pod_id,
    client_id: d.client_id,
    to: d.to_addrs,
    cc: d.cc_addrs,
    bcc: d.bcc_addrs,
    reply_to: d.reply_to,
    subject: d.subject,
    text: d.text_body,
    html: d.html_body,
    preview: makePreview(d.text_body),
    labels: d.labels,
    in_reply_to: d.in_reply_to,
    attachments: (d.attachments ?? []).map((x: any, i: number) => ({ index: i, filename: x.filename, content_type: x.content_type, size: x.size })),
    send_at: d.send_at,
    send_status: d.send_status,
    send_error: d.send_error,
    created_at: d.created_at,
    updated_at: d.updated_at,
  };
}

const DRAFT_SELECT = "SELECT d.*, i.address AS inbox_address FROM drafts d JOIN inboxes i ON i.id = d.inbox_id";

function prepAttachments(list: z.infer<typeof AttachmentInput>[] | undefined) {
  return (list ?? []).map((x) => ({ ...x, size: Buffer.from(x.content, "base64").length }));
}

function sendAt(v: string | null | undefined, now: Date): string | null {
  if (!v) return null;
  const d = new Date(v);
  if (d.getTime() < now.getTime() - 60_000) throw badRequest("send_at must be in the future");
  return d.toISOString();
}

export async function createDraft(s: Services, a: Auth, inboxKey: string, body: unknown) {
  const inbox = await findInbox(s, a, inboxKey);
  const input = parse(CreateDraft, body);
  if (input.client_id) {
    const existing = await s.db.one(`${DRAFT_SELECT} WHERE d.inbox_id = $1::uuid AND d.client_id = $2`, [inbox.id, input.client_id]);
    if (existing) return { status: 200, body: serialize(existing) };
  }
  let parent: MessageRow | null = null;
  if (input.in_reply_to) parent = await findMessage(s, a, inbox.address, input.in_reply_to);
  const to = input.to ? addrs(input.to) : parent ? (parent.direction === "inbound" ? (parent.reply_to.length ? parent.reply_to : [parent.from_addr]) : parent.to_addrs) : [];
  const at = sendAt(input.send_at, s.now());
  const row = await s.db.one(
    `INSERT INTO drafts (org_id, pod_id, inbox_id, client_id, to_addrs, cc_addrs, bcc_addrs, reply_to, subject, text_body,
                         html_body, labels, in_reply_to, attachments, send_at, send_status)
     VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5::text[], $6::text[], $7::text[], $8::text[], $9, $10, $11, $12::text[],
             $13::uuid, $14::jsonb, $15::timestamptz, $16)
     RETURNING *, $17::text AS inbox_address`,
    [
      inbox.org_id, inbox.pod_id, inbox.id, input.client_id ?? null, to, addrs(input.cc), addrs(input.bcc), addrs(input.reply_to),
      input.subject ?? (parent ? replySubject(parent.subject) : null), input.text ?? null, input.html ?? null, input.labels ?? [],
      parent?.id ?? null, json(prepAttachments(input.attachments)), at, at ? "scheduled" : null, inbox.address,
    ],
  );
  return { status: 201, body: serialize(row) };
}

async function findDraft(s: Services, a: Auth, draftId: string, inboxKey?: string) {
  if (!isUuid(draftId)) throw notFound("Draft");
  const f = scopeFilter(a, "d", 2);
  const d = await s.db.one<any>(`${DRAFT_SELECT} WHERE d.id = $1::uuid AND ${f.sql}`, [draftId, ...f.params]);
  if (!d) throw notFound("Draft");
  if (inboxKey && d.inbox_address !== decodeURIComponent(inboxKey).toLowerCase()) throw notFound("Draft");
  return d;
}

export async function getDraft(s: Services, a: Auth, draftId: string, inboxKey?: string) {
  return serialize(await findDraft(s, a, draftId, inboxKey));
}

export async function listDrafts(s: Services, a: Auth, scope: { inbox?: string; podId?: string }, q: { limit: number; page_token?: string; labels: string[] }) {
  const params: unknown[] = [];
  const where: string[] = [];
  if (scope.inbox) {
    const inbox = await findInbox(s, a, scope.inbox);
    params.push(inbox.id);
    where.push("d.inbox_id = $1::uuid");
  } else {
    const f = scopeFilter(a, "d", 1);
    params.push(...f.params);
    where.push(f.sql);
    if (scope.podId) {
      params.push(scope.podId);
      where.push(`d.pod_id = $${params.length}::uuid`);
    }
  }
  if (q.labels.length) {
    params.push(q.labels);
    where.push(`d.labels @> $${params.length}::text[]`);
  }
  const cur = decodeCursor(q.page_token);
  if (cur) {
    params.push(cur.t, cur.id);
    where.push(`(d.updated_at, d.id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`);
  }
  params.push(q.limit + 1);
  const rows = await s.db.query<any>(
    `${DRAFT_SELECT} WHERE ${where.join(" AND ")} ORDER BY d.updated_at DESC, d.id DESC LIMIT $${params.length}::int`,
    params as any,
  );
  const page = rows.slice(0, q.limit);
  return {
    count: page.length,
    drafts: page.map(serialize),
    next_page_token: rows.length > q.limit ? encodeCursor({ t: page.at(-1)!.updated_at, id: page.at(-1)!.id }) : null,
  };
}

export async function updateDraft(s: Services, a: Auth, draftId: string, body: unknown, inboxKey?: string) {
  const d = await findDraft(s, a, draftId, inboxKey);
  if (d.send_status === "sending") throw conflict("draft_sending", "This draft is being sent");
  const input = parse(UpdateDraft, body);
  const at = input.send_at === undefined ? d.send_at : sendAt(input.send_at, s.now());
  const row = await s.db.one(
    `UPDATE drafts SET
       to_addrs = $2::text[], cc_addrs = $3::text[], bcc_addrs = $4::text[], reply_to = $5::text[], subject = $6,
       text_body = $7, html_body = $8, labels = $9::text[], attachments = $10::jsonb, send_at = $11::timestamptz,
       send_status = $12, send_error = NULL, updated_at = now()
     WHERE id = $1::uuid RETURNING *, $13::text AS inbox_address`,
    [
      d.id,
      input.to !== undefined ? addrs(input.to) : d.to_addrs,
      input.cc !== undefined ? addrs(input.cc) : d.cc_addrs,
      input.bcc !== undefined ? addrs(input.bcc) : d.bcc_addrs,
      input.reply_to !== undefined ? addrs(input.reply_to) : d.reply_to,
      input.subject !== undefined ? input.subject : d.subject,
      input.text !== undefined ? input.text : d.text_body,
      input.html !== undefined ? input.html : d.html_body,
      input.labels ?? d.labels,
      json(input.attachments !== undefined ? prepAttachments(input.attachments) : d.attachments),
      at,
      at ? "scheduled" : null,
      d.inbox_address,
    ],
  );
  return serialize(row);
}

export async function deleteDraft(s: Services, a: Auth, draftId: string, inboxKey?: string) {
  const d = await findDraft(s, a, draftId, inboxKey);
  await s.db.exec("DELETE FROM drafts WHERE id = $1::uuid", [d.id]);
}

/** Claim the draft (so a concurrent send loses), deliver it, then delete it. */
async function sendDraftRow(s: Services, a: Auth, d: any, add: string[] = [], remove: string[] = []) {
  const claimed = await s.db.exec(
    "UPDATE drafts SET send_status = 'sending', updated_at = now() WHERE id = $1::uuid AND send_status IS DISTINCT FROM 'sending'",
    [d.id],
  );
  if (!claimed) throw conflict("draft_sending", "This draft is already being sent");
  try {
    const inbox = await findInbox(s, a, d.inbox_id);
    let parent: MessageRow | undefined;
    if (d.in_reply_to) {
      parent =
        (await s.db.one<MessageRow>(`SELECT ${MSG_COLS} FROM messages m JOIN inboxes i ON i.id = m.inbox_id WHERE m.id = $1::uuid`, [d.in_reply_to])) ??
        undefined;
    }
    const result = await deliver(s, a, inbox, {
      to: d.to_addrs,
      cc: d.cc_addrs,
      bcc: d.bcc_addrs,
      replyTo: d.reply_to,
      subject: d.subject ?? "",
      text: d.text_body ?? undefined,
      html: d.html_body ?? undefined,
      labels: d.labels,
      attachments: (d.attachments ?? []).map((x: any) => ({
        filename: x.filename,
        content: Buffer.from(x.content, "base64"),
        contentType: x.content_type,
        contentId: x.content_id,
        inline: x.inline,
      })),
      trackOpens: false,
      parent,
    });
    if (add.length || remove.length) await setLabels(s, [result.message_id], add, remove);
    await s.db.exec("DELETE FROM drafts WHERE id = $1::uuid", [d.id]);
    return result;
  } catch (e: any) {
    await s.db.exec("UPDATE drafts SET send_status = 'failed', send_error = $2, updated_at = now() WHERE id = $1::uuid", [
      d.id,
      String(e?.message ?? e).slice(0, 500),
    ]);
    throw e;
  }
}

export async function sendDraft(s: Services, a: Auth, draftId: string, body: unknown, inboxKey?: string) {
  const d = await findDraft(s, a, draftId, inboxKey);
  const input = parse(SendDraft, body);
  return sendDraftRow(s, a, d, input.add_labels, input.remove_labels);
}

/** Scheduled: send drafts whose send_at has passed. Failed sends are not retried (like AgentMail). */
export async function sendDueDrafts(s: Services, limit = 25) {
  const due = await s.db.query<any>(
    `${DRAFT_SELECT} WHERE d.send_status = 'scheduled' AND d.send_at <= $1::timestamptz
       AND NOT EXISTS (SELECT 1 FROM organizations o WHERE o.id = d.org_id AND o.staging_for IS NOT NULL)
     ORDER BY d.send_at LIMIT $2::int`,
    [s.now(), limit],
  );
  let sent = 0;
  for (const d of due) {
    try {
      await sendDraftRow(s, await authForOrg(s, d.org_id), d);
      sent++;
    } catch (e) {
      s.log("warn", "scheduled draft failed", { draftId: d.id, error: String(e) });
    }
  }
  return sent;
}
