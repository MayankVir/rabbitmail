import type { Services } from "../lib/services";
import { type Auth, scopeFilter } from "./auth";
import { badRequest, notFound } from "../lib/errors";
import { decodeCursor, encodeCursor, isUuid } from "../lib/ids";
import { labelList, parse, z } from "../lib/validate";
import { findInbox } from "./inboxes";
import {
  appendListFilters,
  attachmentDownload,
  loadAttachments,
  loadBody,
  MSG_COLS,
  serializeMessage,
  setLabels,
  type ListQuery,
  type MessageRow,
} from "./messages";
import { appendMetadataFilters, metadataMode, metadataSchema, podThreadFromMetadata, updateRowMetadata, type MetadataFilters } from "./metadata";

export function serializeThread(t: any) {
  return {
    thread_id: t.id,
    inbox_id: t.inbox_address,
    pod_id: t.pod_id,
    campaign_id: t.campaign_id ?? null,
    lead_email: t.lead_email ?? null,
    metadata: t.metadata ?? {},
    labels: t.labels,
    subject: t.subject,
    preview: t.preview,
    senders: t.senders,
    recipients: t.recipients,
    message_count: t.message_count,
    size: Number(t.size_bytes),
    has_attachments: t.has_attachments,
    last_message_id: t.last_message_id,
    ...(t.last_direction !== undefined ? { last_direction: t.last_direction } : {}),
    // Conversation shape, on list and detail responses: our emails (the first one plus follow-ups) and replies.
    ...(t.outbound_count !== undefined
      ? {
          outbound_count: t.outbound_count ?? 0,
          inbound_count: t.inbound_count ?? 0,
          followup_count: Math.max(0, (t.outbound_before_reply ?? t.outbound_count ?? 0) - 1),
          first_reply_at: t.first_reply_at ?? null,
          last_outbound_at: t.last_outbound_at ?? null,
        }
      : {}),
    timestamp: t.last_message_at,
    created_at: t.created_at,
  };
}

/** Per-thread conversation counts; `t` is the thread alias. Spam never counts as a reply. */
const THREAD_STATS = `
  SELECT count(*) FILTER (WHERE sm.direction = 'outbound')::int AS outbound_count,
         count(*) FILTER (WHERE sm.direction = 'inbound' AND NOT ('spam' = ANY(sm.labels)))::int AS inbound_count,
         min(sm.created_at) FILTER (WHERE sm.direction = 'inbound' AND NOT ('spam' = ANY(sm.labels))) AS first_reply_at,
         max(sm.created_at) FILTER (WHERE sm.direction = 'outbound') AS last_outbound_at,
         count(*) FILTER (WHERE sm.direction = 'outbound' AND NOT EXISTS (
           SELECT 1 FROM messages r WHERE r.thread_id = sm.thread_id AND r.direction = 'inbound'
              AND NOT ('spam' = ANY(r.labels)) AND r.created_at < sm.created_at))::int AS outbound_before_reply
    FROM messages sm WHERE sm.thread_id = t.id`;

export interface ThreadFilters {
  /** Domain name of the inbox, e.g. "mail.example.com". */
  domain?: string;
  domain_id?: string;
  inbox_id?: string;
  /** Several inbox addresses at once: threads from all of them, merged by last activity. */
  inbox_ids?: string[];
  pod_id?: string;
  /** true = only threads that received at least one inbound message (i.e. a reply). */
  replied?: boolean;
  /** true = only threads where we sent more than one email before any reply (follow-ups). */
  followups?: boolean;
  meta?: MetadataFilters;
}

/**
 * List threads for one inbox, one pod, or the whole scope of the key.
 * `q.before` / `q.after` bound the thread's last activity (the date range).
 */
export async function listThreads(
  s: Services,
  a: Auth,
  scope: { inbox?: string; podId?: string },
  q: ListQuery,
  filters: ThreadFilters = {},
) {
  if (!scope.inbox && filters.inbox_id) scope = { ...scope, inbox: filters.inbox_id };
  if (!scope.podId && filters.pod_id) scope = { ...scope, podId: filters.pod_id };
  const params: unknown[] = [];
  const where: string[] = ["t.message_count > 0"];
  if (scope.inbox) {
    const inbox = await findInbox(s, a, scope.inbox);
    params.push(inbox.id);
    where.push(`t.inbox_id = $${params.length}::uuid`);
  } else {
    const f = scopeFilter(a, "t", 1);
    params.push(...f.params);
    where.push(f.sql);
    if (scope.podId) {
      if (!isUuid(scope.podId) || (a.podId && a.podId !== scope.podId)) throw notFound("Pod");
      params.push(scope.podId);
      where.push(`t.pod_id = $${params.length}::uuid`);
    }
  }
  if (filters.inbox_ids?.length) {
    // Each address goes through findInbox so keys scoped to a pod or inbox cannot reach outside their scope.
    const rows = await Promise.all([...new Set(filters.inbox_ids)].map((k) => findInbox(s, a, k)));
    params.push(rows.map((r) => r.id));
    where.push(`t.inbox_id = ANY($${params.length}::uuid[])`);
  }
  if (filters.domain) {
    params.push(filters.domain.toLowerCase());
    where.push(`split_part(i.address, '@', 2) = $${params.length}`);
  }
  if (filters.domain_id) {
    if (!isUuid(filters.domain_id)) throw badRequest("domain_id must be a UUID");
    params.push(filters.domain_id);
    where.push(`i.domain_id = $${params.length}::uuid`);
  }
  if (filters.replied !== undefined) {
    const has = `EXISTS (SELECT 1 FROM messages rm WHERE rm.thread_id = t.id AND rm.direction = 'inbound' AND NOT ('spam' = ANY(rm.labels)))`;
    where.push(filters.replied ? has : `NOT ${has}`);
  }
  if (filters.followups !== undefined) where.push(filters.followups ? "st.outbound_before_reply >= 2" : "st.outbound_before_reply < 2");
  appendListFilters(where, params, q, "t.last_message_at", "t.labels");
  appendMetadataFilters(where, params, filters.meta, "t");
  const cur = decodeCursor(q.page_token);
  if (cur) {
    params.push(cur.t, cur.id);
    where.push(`(t.last_message_at, t.id) ${q.ascending ? ">" : "<"} ($${params.length - 1}::timestamptz, $${params.length}::uuid)`);
  }
  params.push(q.limit + 1);
  const dir = q.ascending ? "ASC" : "DESC";
  const rows = await s.db.query<any>(
    `SELECT t.*, i.address AS inbox_address, lm.direction AS last_direction, st.*
       FROM threads t JOIN inboxes i ON i.id = t.inbox_id LEFT JOIN messages lm ON lm.id = t.last_message_id
       LEFT JOIN LATERAL (${THREAD_STATS}) st ON true
      WHERE ${where.join(" AND ")} ORDER BY t.last_message_at ${dir}, t.id ${dir} LIMIT $${params.length}::int`,
    params as any,
  );
  const page = rows.slice(0, q.limit);
  return {
    count: page.length,
    threads: page.map(serializeThread),
    next_page_token: rows.length > q.limit ? encodeCursor({ t: page.at(-1)!.last_message_at, id: page.at(-1)!.id }) : null,
  };
}

export async function findThread(s: Services, a: Auth, threadId: string, inboxKey?: string) {
  if (!isUuid(threadId)) throw notFound("Thread");
  const params: unknown[] = [threadId];
  let cond = "";
  if (inboxKey) {
    const inbox = await findInbox(s, a, inboxKey);
    params.push(inbox.id);
    cond = ` AND t.inbox_id = $2::uuid`;
  } else {
    const f = scopeFilter(a, "t", 2);
    params.push(...f.params);
    cond = ` AND ${f.sql}`;
  }
  const t = await s.db.one<any>(
    `SELECT t.*, i.address AS inbox_address, st.* FROM threads t JOIN inboxes i ON i.id = t.inbox_id
       LEFT JOIN LATERAL (${THREAD_STATS}) st ON true WHERE t.id = $1::uuid${cond}`,
    params as any,
  );
  if (!t) throw notFound("Thread");
  return t;
}

/** Thread with every message, oldest first, including bodies. */
export async function getThread(s: Services, a: Auth, threadId: string, inboxKey?: string, includeSpam = true) {
  const t = await findThread(s, a, threadId, inboxKey);
  const msgs = await s.db.query<MessageRow>(
    `SELECT ${MSG_COLS} FROM messages m JOIN inboxes i ON i.id = m.inbox_id
      WHERE m.thread_id = $1::uuid ${includeSpam ? "" : "AND NOT ('spam' = ANY(m.labels))"}
      ORDER BY m.created_at ASC, m.id ASC`,
    [t.id],
  );
  const [bodies, atts] = await Promise.all([Promise.all(msgs.map((m) => loadBody(s, m))), loadAttachments(s, msgs.map((m) => m.id))]);
  return {
    ...serializeThread(t),
    messages: msgs.map((m, i) => serializeMessage(m, { body: bodies[i], attachments: atts.get(m.id) ?? [] })),
  };
}

const UpdateThread = z.object({
  add_labels: labelList.optional(),
  remove_labels: labelList.optional(),
  metadata: metadataSchema.optional(),
  mode: metadataMode,
});

/** Labels on a thread are the union of its messages' labels, so updates apply to every message. */
export async function updateThread(s: Services, a: Auth, threadId: string, body: unknown, inboxKey?: string) {
  const t = await findThread(s, a, threadId, inboxKey);
  const input = parse(UpdateThread, body);
  const ids = await s.db.query<{ id: string }>("SELECT id FROM messages WHERE thread_id = $1::uuid", [t.id]);
  await setLabels(s, ids.map((r) => r.id), input.add_labels ?? [], input.remove_labels ?? []);
  if (input.metadata) {
    const row = await updateRowMetadata(s.db, "threads", t.id, input.metadata, input.mode);
    // A source key (source_id, customer_website, ...) moves the thread and its mail to that pod.
    if (row) await podThreadFromMetadata(s, a, t, (row as any).metadata);
  }
  return serializeThread(await findThread(s, a, threadId, inboxKey));
}

export async function deleteThread(s: Services, a: Auth, threadId: string, inboxKey?: string) {
  const t = await findThread(s, a, threadId, inboxKey);
  const keys = await s.db.query<{ k: string }>(
    `SELECT m.body_key AS k FROM messages m WHERE m.thread_id = $1::uuid AND m.body_key IS NOT NULL
     UNION ALL
     SELECT m.raw_key AS k FROM messages m WHERE m.thread_id = $1::uuid AND m.raw_key IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM messages m2 WHERE m2.raw_key = m.raw_key AND m2.thread_id <> $1::uuid)`,
    [t.id],
  );
  await s.db.exec("DELETE FROM threads WHERE id = $1::uuid", [t.id]);
  await s.blob.delete(keys.map((r) => r.k)).catch(() => undefined);
}

export async function getThreadAttachment(s: Services, a: Auth, threadId: string, attachmentId: string, inboxKey?: string, inline = false) {
  const t = await findThread(s, a, threadId, inboxKey);
  if (!isUuid(attachmentId)) throw notFound("Attachment");
  const att = await s.db.one<any>(
    `SELECT a.* FROM attachments a JOIN messages m ON m.id = a.message_id WHERE a.id = $1::uuid AND m.thread_id = $2::uuid`,
    [attachmentId, t.id],
  );
  if (!att) throw notFound("Attachment");
  return attachmentDownload(s, att, inline);
}
