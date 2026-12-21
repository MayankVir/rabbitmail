/**
 * Remote MCP server (Streamable HTTP transport, stateless, JSON responses) at POST /mcp.
 *
 * It authenticates with the same `Authorization: Bearer rm_…` key as the REST API and turns each
 * tool call into a call on the matching API route, so scoping (org / pod / inbox keys), plan
 * limits, suspension checks and idempotency behave exactly as they do over REST.
 */
import type { Router, Ctx } from "./router";
import { ApiError } from "../lib/errors";

const SERVER_INFO = { name: "rabbitmail", version: "0.1.0" };
const SUPPORTED_PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"];

type Json = Record<string, unknown>;

interface ToolDef {
  name: string;
  description: string;
  method: "GET" | "POST" | "PATCH" | "DELETE";
  /** API path; `{name}` segments are filled from the tool arguments. */
  path: string;
  properties?: Record<string, Json>;
  required?: string[];
}

const str = (description: string): Json => ({ type: "string", description });
const int = (description: string): Json => ({ type: "integer", description });
const bool = (description: string): Json => ({ type: "boolean", description });
const strList = (description: string): Json => ({ type: "array", items: { type: "string" }, description });

const PAGE = {
  limit: int("Page size (1-100)"),
  page_token: str("next_page_token from the previous page"),
};
const IDEMPOTENCY = {
  idempotency_key: str("Optional. Repeating a send with the same key never sends twice."),
};
const MESSAGE_BODY = {
  to: strList("Recipient address(es)"),
  cc: strList("CC addresses"),
  bcc: strList("BCC addresses"),
  reply_to: strList("Reply-To addresses"),
  text: str("Plain-text body"),
  html: str("HTML body"),
  labels: strList("Labels to put on the sent message"),
  track_opens: bool("Track opens (needs html)"),
  headers: { type: "object", additionalProperties: { type: "string" }, description: "Extra headers, e.g. List-Unsubscribe" },
  metadata: {
    type: "object",
    description: "Your own JSON (e.g. source_id, campaign_id, lead_email). Saved on the message and thread; source_id picks the pod.",
  },
};

export const TOOLS: ToolDef[] = [
  /* ---- domains ---- */
  {
    name: "add_domain",
    description:
      "Register a sending/receiving domain (a subdomain is just another domain) and get the DNS records to publish. " +
      "By default 5 inboxes are created on the domain automatically.",
    method: "POST",
    path: "/v0/domains",
    properties: {
      domain: str("Domain name, e.g. outreach.example.com"),
      inbox_count: int("Inboxes to create on the domain (default 5, capped by your plan's inboxes-per-domain limit)"),
      inbox_usernames: strList("Local parts for the new inboxes (within your plan's per-domain limit); remaining ones up to inbox_count get random names"),
      pod_id: str("Pod (client) that owns the domain and its inboxes"),
    },
    required: ["domain"],
  },
  {
    name: "add_domains_bulk",
    description: "Register up to 50 domains at once. Each domain succeeds or fails on its own; the result lists DNS records per domain.",
    method: "POST",
    path: "/v0/domains/bulk",
    properties: {
      domains: strList("Domain names"),
      inbox_count: int("Inboxes to create per domain (default 5, capped by your plan's inboxes-per-domain limit)"),
      pod_id: str("Pod (client) that owns the domains and their inboxes"),
    },
    required: ["domains"],
  },
  {
    name: "list_domains",
    description: "List domains, with DNS verification state and reputation status.",
    method: "GET",
    path: "/v0/domains",
    properties: {
      status: { type: "string", enum: ["pending", "verifying", "verified", "failed"], description: "DNS verification status" },
      dns_verified: bool("true = only fully verified domains, false = the rest"),
      suspended: bool("true = only suspended domains (bounce-rate ban), false = only active ones"),
      pod_id: str("Only domains of this pod"),
      ...PAGE,
    },
  },
  {
    name: "get_domain",
    description: "Get one domain with its DNS records and reputation status.",
    method: "GET",
    path: "/v0/domains/{domain_id}",
    properties: { domain_id: str("Domain id") },
    required: ["domain_id"],
  },
  {
    name: "verify_domain",
    description: "Check the domain's DNS records now and update its verification status.",
    method: "POST",
    path: "/v0/domains/{domain_id}/verify",
    properties: { domain_id: str("Domain id") },
    required: ["domain_id"],
  },
  {
    name: "get_domain_reputation",
    description:
      "Sent / bounced / complained counts and rates for a domain, its warning level, and whether sending is suspended. " +
      "Warnings go out by email at 3, 3.5, 4 and 4.5% bounce rate; sending is suspended at 5%.",
    method: "GET",
    path: "/v0/domains/{domain_id}/reputation",
    properties: { domain_id: str("Domain id") },
    required: ["domain_id"],
  },
  {
    name: "delete_domain",
    description: "Delete a domain. Delete its inboxes first.",
    method: "DELETE",
    path: "/v0/domains/{domain_id}",
    properties: { domain_id: str("Domain id") },
    required: ["domain_id"],
  },

  /* ---- inboxes ---- */
  {
    name: "list_inboxes",
    description: "List inboxes. Filter by domain, DNS verification, pod or creation date.",
    method: "GET",
    path: "/v0/inboxes",
    properties: {
      domain: str("Only inboxes on this domain name"),
      domain_id: str("Only inboxes on this domain id"),
      dns_verified: bool("true = only inboxes whose domain is DNS-verified, false = the rest"),
      domain_status: { type: "string", enum: ["pending", "verifying", "verified", "failed"], description: "Domain verification status" },
      pod_id: str("Only inboxes of this pod"),
      suspended: bool("Filter by inbox suspension"),
      after: str("Created after this ISO 8601 timestamp"),
      before: str("Created before this ISO 8601 timestamp"),
      ...PAGE,
    },
  },
  {
    name: "get_inbox",
    description: "Get one inbox by its email address.",
    method: "GET",
    path: "/v0/inboxes/{inbox_id}",
    properties: { inbox_id: str("Inbox email address") },
    required: ["inbox_id"],
  },
  {
    name: "create_inbox",
    description: "Create one more inbox on a verified domain.",
    method: "POST",
    path: "/v0/inboxes",
    properties: {
      username: str("Local part; random if omitted"),
      domain: str("A domain registered with add_domain"),
      display_name: str("Display name shown in From"),
      pod_id: str("Pod that owns the inbox"),
      client_id: str("Your own idempotent id for this inbox"),
    },
    required: ["domain"],
  },
  {
    name: "delete_inbox",
    description: "Delete an inbox and everything in it.",
    method: "DELETE",
    path: "/v0/inboxes/{inbox_id}",
    properties: { inbox_id: str("Inbox email address") },
    required: ["inbox_id"],
  },

  /* ---- messages ---- */
  {
    name: "send_message",
    description:
      "Send an email from an inbox. Without thread_id a new thread is created; with thread_id the message is added to that " +
      "existing thread as a follow-up (it threads correctly in the recipient's mail client).",
    method: "POST",
    path: "/v0/inboxes/{inbox_id}/messages/send",
    properties: {
      inbox_id: str("Sending inbox email address"),
      subject: str("Subject; defaults to 'Re: <thread subject>' when thread_id is given"),
      thread_id: str("Existing thread of this inbox to add the message to"),
      ...MESSAGE_BODY,
      ...IDEMPOTENCY,
    },
    required: ["inbox_id", "to"],
  },
  {
    name: "reply_to_message",
    description: "Reply to a message in its thread.",
    method: "POST",
    path: "/v0/inboxes/{inbox_id}/messages/{message_id}/reply",
    properties: {
      inbox_id: str("Inbox email address"),
      message_id: str("Message id to reply to"),
      reply_all: bool("Reply to everyone"),
      ...MESSAGE_BODY,
      ...IDEMPOTENCY,
    },
    required: ["inbox_id", "message_id"],
  },
  {
    name: "list_messages",
    description: "List messages in an inbox, newest first.",
    method: "GET",
    path: "/v0/inboxes/{inbox_id}/messages",
    properties: {
      inbox_id: str("Inbox email address"),
      labels: strList("Only messages with all of these labels (e.g. sent, received, bounced, opened)"),
      after: str("After this ISO 8601 timestamp"),
      before: str("Before this ISO 8601 timestamp"),
      ascending: bool("Oldest first"),
      ...PAGE,
    },
    required: ["inbox_id"],
  },
  {
    name: "get_message",
    description: "Get one message with its full body, delivery status and attachments.",
    method: "GET",
    path: "/v0/inboxes/{inbox_id}/messages/{message_id}",
    properties: { inbox_id: str("Inbox email address"), message_id: str("Message id") },
    required: ["inbox_id", "message_id"],
  },

  /* ---- threads ---- */
  {
    name: "list_threads",
    description:
      "List threads, newest activity first. Filter by domain, inbox, pod, whether the thread got a reply, and a date range " +
      "on the thread's last activity.",
    method: "GET",
    path: "/v0/threads",
    properties: {
      domain: str("Only threads of inboxes on this domain name"),
      domain_id: str("Only threads of inboxes on this domain id"),
      inbox_id: str("Only threads of this inbox"),
      pod_id: str("Only threads of this pod"),
      replied: bool("true = only threads that received a reply, false = only threads with no reply yet"),
      after: str("Last activity after this ISO 8601 timestamp"),
      before: str("Last activity before this ISO 8601 timestamp"),
      labels: strList("Only threads with all of these labels"),
      ascending: bool("Oldest first"),
      ...PAGE,
    },
  },
  {
    name: "get_thread",
    description: "Get a thread with all of its messages, oldest first, including bodies.",
    method: "GET",
    path: "/v0/threads/{thread_id}",
    properties: { thread_id: str("Thread id") },
    required: ["thread_id"],
  },

  /* ---- pods (clients) ---- */
  {
    name: "create_pod",
    description: "Create a pod, a group of domains and inboxes for one of your clients. Keys and metrics can be scoped to a pod.",
    method: "POST",
    path: "/v0/pods",
    properties: { name: str("Pod name"), client_id: str("Your own idempotent id for this pod") },
  },
  { name: "list_pods", description: "List pods.", method: "GET", path: "/v0/pods", properties: { ...PAGE } },

  /* ---- api keys ---- */
  {
    name: "create_api_key",
    description:
      "Create an API key at or below your own scope (organization, pod or single inbox). The secret is returned once and cannot be read back later; use rotate_api_key to replace a lost one.",
    method: "POST",
    path: "/v0/api-keys",
    properties: {
      name: str("Label for the key"),
      pod_id: str("Limit the key to one pod (client)"),
      inbox_id: str("Limit the key to one inbox (address or id)"),
      email: str("Who gets bounce-rate alerts for domains registered with this key"),
    },
    required: ["name"],
  },
  { name: "list_api_keys", description: "List API keys (prefix only, never the secret).", method: "GET", path: "/v0/api-keys" },
  {
    name: "rotate_api_key",
    description: "Issue a new secret for an existing key. Same scope, name and alert email; the old secret stops working immediately.",
    method: "POST",
    path: "/v0/api-keys/{api_key_id}/rotate",
    properties: { api_key_id: str("API key id") },
    required: ["api_key_id"],
  },
  {
    name: "delete_api_key",
    description: "Revoke an API key.",
    method: "DELETE",
    path: "/v0/api-keys/{api_key_id}",
    properties: { api_key_id: str("API key id") },
    required: ["api_key_id"],
  },

  /* ---- deliverability ---- */
  {
    name: "get_rates",
    description: "Rolling bounce / complaint / delivery rates over time, for the whole account.",
    method: "GET",
    path: "/v0/metrics/rates",
    properties: {
      rate_types: strList("bounce, complaint, delivery, open"),
      start: str("ISO 8601 start"),
      end: str("ISO 8601 end"),
      period: int("Bucket size in seconds"),
      window: int("Rolling window in seconds"),
    },
  },
  {
    name: "list_suppressions",
    description: "Addresses we will no longer send to (hard bounces and complaints).",
    method: "GET",
    path: "/v0/suppressions",
    properties: { limit: int("Max results"), reason: { type: "string", enum: ["bounce", "complaint", "manual"] } },
  },
  {
    name: "create_webhook",
    description: "Get notified of events (message.received, message.bounced, domain.reputation_alert, domain.suspended, …).",
    method: "POST",
    path: "/v0/webhooks",
    properties: {
      url: str("HTTPS endpoint"),
      event_types: strList("Event types to deliver"),
      pod_ids: strList("Only events of these pods"),
      inbox_ids: strList("Only events of these inboxes"),
    },
    required: ["url", "event_types"],
  },
  { name: "list_webhooks", description: "List webhooks.", method: "GET", path: "/v0/webhooks" },
  {
    name: "delete_webhook",
    description: "Delete a webhook.",
    method: "DELETE",
    path: "/v0/webhooks/{webhook_id}",
    properties: { webhook_id: str("Webhook id") },
    required: ["webhook_id"],
  },
];

const byName = new Map(TOOLS.map((t) => [t.name, t]));

function inputSchema(t: ToolDef) {
  return { type: "object", properties: t.properties ?? {}, ...(t.required?.length ? { required: t.required } : {}) };
}

/** Turn tool arguments into an API call: `{x}` path params, the rest as query (GET/DELETE) or body. */
export function toApiCall(t: ToolDef, args: Json) {
  const rest: Json = { ...args };
  const path = t.path.replace(/\{(\w+)\}/g, (_, k: string) => {
    const v = rest[k];
    delete rest[k];
    if (typeof v !== "string" || !v) throw new ApiError(400, "invalid_arguments", `${k} is required`);
    return encodeURIComponent(v);
  });
  const headers: Record<string, string> = {};
  if (typeof rest.idempotency_key === "string") headers["idempotency-key"] = rest.idempotency_key;
  delete rest.idempotency_key;

  if (t.method === "GET" || t.method === "DELETE") {
    const query: Record<string, string> = {};
    for (const [k, v] of Object.entries(rest)) {
      if (v === undefined || v === null) continue;
      query[k] = Array.isArray(v) ? v.join(",") : String(v);
    }
    return { method: t.method, path, query, json: undefined, headers };
  }
  return { method: t.method, path, query: {}, json: rest, headers };
}

interface RpcMessage {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Json;
}

const rpcError = (id: RpcMessage["id"], code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
const rpcResult = (id: RpcMessage["id"], result: unknown) => ({ jsonrpc: "2.0", id: id ?? null, result });

async function handleMessage(router: Router, c: Ctx, m: RpcMessage): Promise<unknown | null> {
  const isNotification = m.id === undefined || m.id === null;
  if (typeof m.method !== "string") return isNotification ? null : rpcError(m.id, -32600, "Invalid request");

  switch (m.method) {
    case "initialize": {
      const asked = typeof m.params?.protocolVersion === "string" ? m.params.protocolVersion : "";
      return rpcResult(m.id, {
        protocolVersion: SUPPORTED_PROTOCOLS.includes(asked) ? asked : SUPPORTED_PROTOCOLS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions:
          "RabbitMail: email infrastructure for cold outreach. Register domains with add_domain (5 inboxes are created per " +
          "domain), publish the returned DNS records, then send with send_message. Use thread_id to send follow-ups in the " +
          "same thread. Check get_domain_reputation to watch bounce rates.",
      });
    }
    case "ping":
      return rpcResult(m.id, {});
    case "tools/list":
      return rpcResult(m.id, { tools: TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: inputSchema(t) })) });
    case "tools/call": {
      const name = m.params?.name;
      const tool = typeof name === "string" ? byName.get(name) : undefined;
      if (!tool) return rpcError(m.id, -32602, `Unknown tool: ${String(name)}`);
      const args = (m.params?.arguments ?? {}) as Json;
      try {
        const call = toApiCall(tool, args);
        const r = await router.invoke(c.s, c.auth, call);
        return rpcResult(m.id, {
          content: [{ type: "text", text: r.body === undefined ? "OK" : JSON.stringify(r.body, null, 2) }],
        });
      } catch (e) {
        if (!(e instanceof ApiError)) throw e;
        return rpcResult(m.id, { isError: true, content: [{ type: "text", text: JSON.stringify(e.toJSON(), null, 2) }] });
      }
    }
    default:
      return isNotification ? null : rpcError(m.id, -32601, `Method not found: ${m.method}`);
  }
}

/** Route handler for POST /mcp. `getRouter` is a thunk because the router registers this very route. */
export function mcpHandler(getRouter: () => Router) {
  return async (c: Ctx) => {
    const body = c.json;
    if (body === undefined || body === null || typeof body !== "object") {
      return { status: 400, body: rpcError(null, -32700, "Request body must be a JSON-RPC message") };
    }
    const router = getRouter();
    if (Array.isArray(body)) {
      const out = (await Promise.all(body.map((m) => handleMessage(router, c, m as RpcMessage)))).filter((x) => x !== null);
      return out.length ? { status: 200, body: out } : { status: 202, body: undefined };
    }
    const out = await handleMessage(router, c, body as RpcMessage);
    return out === null ? { status: 202, body: undefined } : { status: 200, body: out };
  };
}
