/**
 * A small client for AgentMail's v0 API, enough to copy an account out of it.
 * Retries 429/5xx a few times (honouring Retry-After); a longer wait surfaces as SourceRateLimited
 * so the import pauses itself instead of holding the worker.
 */
import type { Services } from "../../lib/services";

export const AGENTMAIL_BASES = ["https://api.agentmail.to", "https://api.agentmail.eu"] as const;

export class SourceError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export class SourceRateLimited extends Error {
  constructor(readonly retryAfterSec: number) {
    super(`Rate limited by AgentMail, retrying in ${retryAfterSec}s`);
  }
}

export interface Page<T> {
  items: T[];
  next: string | null;
}

export interface AmInbox {
  inbox_id: string;
  email?: string;
  pod_id?: string | null;
  display_name?: string | null;
  client_id?: string | null;
  metadata?: Record<string, unknown> | null;
  created_at?: string;
}

export interface AmAttachment {
  attachment_id: string;
  size?: number;
  filename?: string | null;
  content_type?: string | null;
  content_disposition?: string | null;
  content_id?: string | null;
}

export interface AmMessage {
  inbox_id: string;
  thread_id: string;
  message_id: string;
  labels: string[];
  timestamp: string;
  from: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  reply_to?: string[];
  subject?: string | null;
  preview?: string | null;
  text?: string | null;
  html?: string | null;
  attachments?: AmAttachment[];
  in_reply_to?: string | null;
  references?: string[];
  headers?: Record<string, string>;
  size?: number;
  created_at?: string;
}

export interface AmDraft {
  inbox_id: string;
  draft_id: string;
  labels?: string[];
  to?: string[];
  cc?: string[];
  bcc?: string[];
  reply_to?: string[];
  subject?: string | null;
  text?: string | null;
  html?: string | null;
  attachments?: AmAttachment[];
  in_reply_to?: string | null;
  send_status?: string | null;
  send_at?: string | null;
  client_id?: string | null;
}

export interface AmDomain {
  domain_id: string;
  domain: string;
  pod_id?: string | null;
  feedback_enabled?: boolean;
  inbound_enabled?: boolean;
  client_id?: string | null;
}

export interface AmPod {
  pod_id: string;
  name: string;
  client_id?: string | null;
}

export interface AmWebhook {
  webhook_id: string;
  url: string;
  enabled: boolean;
  event_types?: string[];
  pod_ids?: string[];
  inbox_ids?: string[];
  client_id?: string | null;
  description?: string | null;
}

export interface AmListEntry {
  entry: string;
  direction: string;
  list_type: string;
  reason?: string | null;
}

const MAX_TRIES = 4;
const INLINE_WAIT_LIMIT_SEC = 20;

export function agentmail(s: Services, base: string, apiKey: string) {
  const root = base.replace(/\/+$/, "") + "/v0";
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  /** 429s seen so far. The importer reads it to slow down before AgentMail has to push back harder. */
  const stats = { throttled: 0 };

  async function call(path: string, query: Record<string, string | number | boolean | undefined> = {}, auth = true): Promise<Response> {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== "") qs.set(k, String(v));
    const url = path.startsWith("https://") ? path : `${root}${path}${qs.size ? `?${qs}` : ""}`;
    for (let attempt = 1; ; attempt++) {
      let res: Response;
      try {
        res = await s.fetch(url, { method: "GET", headers: auth ? { authorization: `Bearer ${apiKey}`, accept: "application/json" } : {} });
      } catch (e: any) {
        if (attempt >= MAX_TRIES) throw new SourceError(`AgentMail unreachable: ${e?.message ?? e}`, 0);
        await sleep(500 * attempt);
        continue;
      }
      if (res.status === 429 || res.status >= 500) {
        if (res.status === 429) stats.throttled++;
        const retryAfter = Number(res.headers.get("retry-after")) || 2 ** attempt;
        if (attempt >= MAX_TRIES || retryAfter > INLINE_WAIT_LIMIT_SEC) {
          if (res.status === 429) throw new SourceRateLimited(Math.max(retryAfter, 30));
          throw new SourceError(`AgentMail returned ${res.status} for ${path}`, res.status);
        }
        await sleep(retryAfter * 1000);
        continue;
      }
      return res;
    }
  }

  async function json<T>(path: string, query?: Record<string, string | number | boolean | undefined>): Promise<T> {
    const res = await call(path, query);
    if (!res.ok) {
      let detail = "";
      try {
        const b: any = await res.json();
        detail = b?.message ?? b?.error ?? "";
      } catch {
        /* no body */
      }
      throw new SourceError(`AgentMail ${res.status} on ${path.split("?")[0]}${detail ? `: ${detail}` : ""}`, res.status);
    }
    return (await res.json()) as T;
  }

  async function page<T>(path: string, key: string, query: Record<string, string | number | boolean | undefined>): Promise<Page<T>> {
    const b = await json<any>(path, query);
    return { items: (b?.[key] ?? []) as T[], next: b?.next_page_token || null };
  }

  async function all<T>(path: string, key: string, query: Record<string, string | number | boolean | undefined> = {}): Promise<T[]> {
    const out: T[] = [];
    let token: string | undefined;
    for (let i = 0; i < 1000; i++) {
      const p = await page<T>(path, key, { ...query, limit: 100, page_token: token });
      out.push(...p.items);
      if (!p.next) break;
      token = p.next;
    }
    return out;
  }

  /** Signed CDN URLs carry their own auth; never send our bearer token to them. */
  async function download(url: string): Promise<Buffer> {
    const res = await call(url, {}, false);
    if (!res.ok) throw new SourceError(`Download failed with ${res.status}`, res.status);
    return Buffer.from(await res.arrayBuffer());
  }

  const enc = encodeURIComponent;
  const HISTORY_FLAGS = { include_spam: true, include_blocked: true, include_unauthenticated: true, include_trash: true };

  return {
    stats,
    /** Cheap call that proves the key works. */
    check: () => json<any>("/inboxes", { limit: 1 }),
    pods: () => all<AmPod>("/pods", "pods"),
    domains: () => all<AmDomain>("/domains", "domains"),
    inboxes: () => all<AmInbox>("/inboxes", "inboxes"),
    webhooks: () => all<AmWebhook>("/webhooks", "webhooks"),
    apiKeys: () => all<any>("/api-keys", "api_keys"),
    list: (direction: string, type: string) => all<AmListEntry>(`/lists/${enc(direction)}/${enc(type)}`, "entries"),
    /** Oldest first, so threads build up in order. */
    messagesPage: (inbox: string, pageToken: string | null, after?: string | null) =>
      page<AmMessage>(`/inboxes/${enc(inbox)}/messages`, "messages", {
        limit: 100,
        page_token: pageToken ?? undefined,
        ascending: true,
        after: after ?? undefined,
        ...HISTORY_FLAGS,
      }),
    message: (inbox: string, id: string) => json<AmMessage>(`/inboxes/${enc(inbox)}/messages/${enc(id)}`),
    raw: async (inbox: string, id: string) => {
      const r = await json<{ download_url: string }>(`/inboxes/${enc(inbox)}/messages/${enc(id)}/raw`);
      return download(r.download_url);
    },
    attachment: async (inbox: string, messageId: string, attachmentId: string) => {
      const r = await json<{ download_url: string }>(`/inboxes/${enc(inbox)}/messages/${enc(messageId)}/attachments/${enc(attachmentId)}`);
      return download(r.download_url);
    },
    drafts: (inbox: string) => all<AmDraft>(`/inboxes/${enc(inbox)}/drafts`, "drafts"),
    draft: (inbox: string, id: string) => json<AmDraft>(`/inboxes/${enc(inbox)}/drafts/${enc(id)}`),
    draftAttachment: async (inbox: string, draftId: string, attachmentId: string) => {
      const r = await json<{ download_url: string }>(`/inboxes/${enc(inbox)}/drafts/${enc(draftId)}/attachments/${enc(attachmentId)}`);
      return download(r.download_url);
    },
  };
}

export type AgentMailClient = ReturnType<typeof agentmail>;
