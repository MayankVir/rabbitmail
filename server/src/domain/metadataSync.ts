/**
 * POST /v0/metadata/sync: the customer's system pushes metadata for records it already has,
 * identified however it knows them (our ids, domain names, addresses, RFC Message-IDs, lead email).
 * Each item succeeds or fails on its own.
 */
import type { Services } from "../lib/services";
import { type Auth, requireOrgKey, scopeFilter } from "./auth";
import { ApiError, badRequest, notFound } from "../lib/errors";
import { isUuid } from "../lib/ids";
import { parse, z } from "../lib/validate";
import { findInbox } from "./inboxes";
import { findThread } from "./threads";
import { assignDomainPod, metadataMode, metadataSchema, normalizeSource, podThreadFromMetadata, updateRowMetadata } from "./metadata";

const MAX_ITEMS = 500;
const MAX_THREADS_PER_LEAD = 1000;

const Item = z.object({
  type: z.enum(["pod", "domain", "inbox", "thread", "message", "lead"]),
  /** Our id for the record (uuid), or for a domain its name, for an inbox its address. */
  id: z.string().max(998).optional(),
  domain: z.string().max(253).optional(),
  address: z.string().max(320).optional(),
  rfc_message_id: z.string().max(998).optional(),
  lead_email: z.string().max(320).optional(),
  source_id: z.string().max(256).optional(),
  metadata: metadataSchema,
  mode: metadataMode,
  /** domain only: move it to the pod its metadata names even if it is in another pod. */
  move: z.boolean().optional(),
});

const Sync = z.object({ items: z.array(Item).min(1).max(MAX_ITEMS) });

type ItemInput = z.infer<typeof Item>;

async function syncOne(s: Services, a: Auth, it: ItemInput): Promise<Record<string, unknown>> {
  const mode = it.mode ?? "merge";
  switch (it.type) {
    case "pod": {
      const key = it.id ?? it.source_id;
      if (!key) throw badRequest("pod items need id or source_id");
      const p = isUuid(key)
        ? await s.db.one<{ id: string }>("SELECT id FROM pods WHERE id = $1::uuid AND org_id = $2::uuid", [key, a.orgId])
        : await s.db.one<{ id: string }>("SELECT id FROM pods WHERE client_id = $1 AND org_id = $2::uuid", [normalizeSource(key), a.orgId]);
      if (!p) throw notFound("Pod");
      await updateRowMetadata(s.db, "pods", p.id, it.metadata, mode);
      return { pod_id: p.id };
    }
    case "domain": {
      const key = (it.domain ?? it.id ?? "").toLowerCase();
      if (!key) throw badRequest("domain items need domain or id");
      const f = scopeFilter({ ...a, inboxId: null }, "d", 2);
      const d = await s.db.one<any>(
        `SELECT * FROM domains d WHERE ${isUuid(key) ? "d.id = $1::uuid" : "d.name = $1"} AND ${f.sql}`,
        [key, ...f.params],
      );
      if (!d) throw notFound("Domain");
      await updateRowMetadata(s.db, "domains", d.id, it.metadata, mode);
      const { pod, moved } = await assignDomainPod(s, a, d, it.metadata, it.move === true);
      return { domain_id: d.id, pod_id: pod?.id ?? d.pod_id, pod_changed: moved };
    }
    case "inbox": {
      const key = it.address ?? it.id;
      if (!key) throw badRequest("inbox items need address or id");
      const inbox = await findInbox(s, a, key);
      await updateRowMetadata(s.db, "inboxes", inbox.id, it.metadata, mode);
      return { inbox_id: inbox.address };
    }
    case "thread": {
      if (!it.id) throw badRequest("thread items need id");
      const t = await findThread(s, a, it.id);
      const row = await updateRowMetadata(s.db, "threads", t.id, it.metadata, mode);
      const podId = await podThreadFromMetadata(s, a, t, (row as any).metadata);
      return { thread_id: t.id, pod_id: podId };
    }
    case "message": {
      const key = it.id ?? it.rfc_message_id;
      if (!key) throw badRequest("message items need id or rfc_message_id");
      const f = scopeFilter(a, "m", 2);
      const rfc = key.startsWith("<") ? key : `<${key}>`;
      const m = await s.db.one<{ id: string; thread_id: string }>(
        `SELECT m.id, m.thread_id FROM messages m
          WHERE ${isUuid(key) ? "m.id = $1::uuid" : "(m.rfc_message_id = $1 OR m.alt_message_id = $1)"} AND ${f.sql}
          ORDER BY m.created_at DESC LIMIT 1`,
        [isUuid(key) ? key : rfc, ...f.params],
      );
      if (!m) throw notFound("Message");
      await updateRowMetadata(s.db, "messages", m.id, it.metadata, mode);
      return { message_id: m.id, thread_id: m.thread_id };
    }
    case "lead": {
      const email = it.lead_email?.toLowerCase();
      if (!email) throw badRequest("lead items need lead_email");
      const f = scopeFilter(a, "t", 2);
      const threads = await s.db.query<{ id: string; pod_id: string | null }>(
        `SELECT t.id, t.pod_id FROM threads t WHERE t.lead_email = $1 AND ${f.sql} ORDER BY t.last_message_at DESC LIMIT ${MAX_THREADS_PER_LEAD}`,
        [email, ...f.params],
      );
      for (const t of threads) {
        const row = await updateRowMetadata(s.db, "threads", t.id, it.metadata, mode);
        await podThreadFromMetadata(s, a, t, (row as any).metadata);
      }
      return { lead_email: email, threads: threads.length };
    }
  }
}

export async function syncMetadata(s: Services, a: Auth, body: unknown) {
  requireOrgKey(a);
  const input = parse(Sync, body);
  const results: Record<string, unknown>[] = [];
  for (const [index, it] of input.items.entries()) {
    try {
      results.push({ index, type: it.type, ok: true, ...(await syncOne(s, a, it)) });
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      results.push({ index, type: it.type, ok: false, error: { code: e.code, message: e.message } });
    }
  }
  const updated = results.filter((r) => r.ok).length;
  return { count: results.length, updated, failed: results.length - updated, results };
}
