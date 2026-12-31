/**
 * Remote MCP server (Streamable HTTP transport, stateless, JSON responses) at POST /mcp.
 *
 * It authenticates with the same `Authorization: Bearer rm_…` key as the REST API and turns each
 * tool call into a call on the matching API route, so scoping (org / pod / inbox keys), plan
 * limits, suspension checks and idempotency behave exactly as they do over REST.
 */
import type { Router, Ctx } from "./router";
import { ApiError, isDbUnavailableError, serviceUnavailable } from "../lib/errors";

const SERVER_INFO = { name: "rabbitmail", version: "0.1.0" };
const SUPPORTED_PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"];
/** Tool calls of one JSON-RPC batch that run at the same time. */
const BATCH_CONCURRENCY = 8;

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
const META = (description: string): Json => ({ type: "object", additionalProperties: true, description });
const MODE: Json = {
  type: "string",
  enum: ["merge", "replace"],
  description: "merge (default): add or overwrite keys, a key set to null is removed. replace: the metadata becomes exactly what you send.",
};
const METADATA_HELP =
  "Your own JSON (any shape, up to 16 KB). RabbitMail reads: source_id (or customer_website / site_id / website / domain / source_url) = which " +
  "lead source or website this belongs to, and picks the thread's pod (sending domains can be shared by several pods); source_name; campaign_id; lead_email / lead_name.";
/** Filters shared by the thread and message lists. */
const META_FILTERS = {
  pod_id: str("Only this pod"),
  campaign_id: str("Only this campaign_id (from metadata)"),
  lead_email: str("Only this lead_email (from metadata, or the counterpart address)"),
  metadata: META("Exact match on top-level metadata keys, e.g. {\"source_id\": \"jenna-site\"}"),
};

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
  metadata: META(`${METADATA_HELP} Saved on the message and merged into the thread; replies inherit it.`),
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
      domain: str("Domain name, e.g. mail.example.com"),
      inbox_count: int("Inboxes to create on the domain (default 5, capped by your plan's inboxes-per-domain limit)"),
      inbox_usernames: strList("Local parts for the new inboxes (within your plan's per-domain limit); remaining ones up to inbox_count get random names"),
      pod_id: str("Pod (client) that owns the domain and its inboxes"),
      metadata: META(`${METADATA_HELP} Without pod_id, its source_id (else the domain's root domain) picks the pod.`),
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
      metadata: META(`${METADATA_HELP} Applied to every domain in the call.`),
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
      pod_id: str("Pod that owns the inbox (defaults to its domain's pod)"),
      client_id: str("Your own idempotent id for this inbox"),
      metadata: META(METADATA_HELP),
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
      "existing thread as a follow-up (it threads correctly in the recipient's mail client). The message is queued and sent " +
      "within seconds (status \"queued\"); its status changes to \"sent\", or \"failed\" if it could not be sent, and the " +
      "message.sent / message.failed webhooks report the same. For more than a few messages use send_messages_batch.",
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
    name: "send_messages_batch",
    description:
      "Send up to 100 emails in one call: new emails and replies, each from its own inbox. Use this instead of many " +
      "send_message / reply_to_message calls when sending or replying to many leads at once: the whole batch is checked and saved in one " +
      "database write, then queued and sent at the account's sending rate. Each message is checked on its own: the result " +
      "lists every message by index as \"queued\" (with message_id and thread_id) or \"rejected\" (with the error, e.g. a " +
      "suppressed recipient); rejected ones were not saved and the rest are unaffected. If the call itself fails (e.g. " +
      "service_unavailable with retryable: true), nothing was saved: repeat it with the same idempotency_key.",
    method: "POST",
    path: "/v0/messages/send-batch",
    properties: {
      messages: {
        type: "array",
        minItems: 1,
        maxItems: 100,
        description: "The messages (at most 100, 40 MB of content together).",
        items: {
          type: "object",
          properties: {
            inbox_id: str("Sending inbox email address"),
            reply_to_message_id: str("Reply to this message (in its thread). Recipients default to its sender"),
            reply_all: bool("With reply_to_message_id: reply to everyone"),
            thread_id: str("New email into this existing thread of the inbox (not with reply_to_message_id)"),
            subject: str("Subject (new emails; replies use 'Re: <subject>')"),
            ...MESSAGE_BODY,
          },
          required: ["inbox_id"],
        },
      },
      ...IDEMPOTENCY,
    },
    required: ["messages"],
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
      "List threads, newest activity first. Each thread includes outbound_count, followup_count, inbound_count (replies), " +
      "first_reply_at, campaign_id, lead_email and metadata. Filter by domain, inbox, pod, campaign, lead, metadata, " +
      "replies, follow-ups and a date range on the thread's last activity.",
    method: "GET",
    path: "/v0/threads",
    properties: {
      domain: str("Only threads of inboxes on this domain name"),
      domain_id: str("Only threads of inboxes on this domain id"),
      inbox_id: str("Only threads of this inbox"),
      ...META_FILTERS,
      replied: bool("true = only threads that received a reply, false = only threads with no reply yet"),
      followups: bool("true = only threads where more than one email was sent before any reply"),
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

  {
    name: "list_all_messages",
    description: "List messages across every inbox, newest first. Filter by pod, campaign, lead, metadata, labels and date.",
    method: "GET",
    path: "/v0/messages",
    properties: {
      ...META_FILTERS,
      labels: strList("Only messages with all of these labels (e.g. sent, received, bounced, opened)"),
      after: str("After this ISO 8601 timestamp"),
      before: str("Before this ISO 8601 timestamp"),
      ascending: bool("Oldest first"),
      ...PAGE,
    },
  },

  /* ---- pods (one per lead source / website) and metadata ---- */
  {
    name: "resolve_pod",
    description:
      "Find or create the pod for a lead source. Send the source's metadata (source_id, or site_id / website / source_url); " +
      "the same source always returns the same pod. Safe to call repeatedly.",
    method: "POST",
    path: "/v0/pods/resolve",
    properties: {
      metadata: META(METADATA_HELP),
      domain: str("Fallback when metadata has no source key: the pod is named after this domain's root domain"),
    },
    required: ["metadata"],
  },
  {
    name: "create_pod",
    description: "Create a pod. Prefer resolve_pod, which reuses the pod for a source instead of creating duplicates.",
    method: "POST",
    path: "/v0/pods",
    properties: { name: str("Pod name"), client_id: str("Source id / your own idempotent id for this pod"), metadata: META(METADATA_HELP) },
  },
  {
    name: "list_pods",
    description: "List pods with source_id, metadata, domain_count, inbox_count and thread_count.",
    method: "GET",
    path: "/v0/pods",
    properties: { ...PAGE },
  },
  {
    name: "get_pod",
    description: "Get one pod with its metadata and domain/inbox counts.",
    method: "GET",
    path: "/v0/pods/{pod_id}",
    properties: { pod_id: str("Pod id") },
    required: ["pod_id"],
  },
  {
    name: "update_pod",
    description: "Rename a pod or update its metadata.",
    method: "PATCH",
    path: "/v0/pods/{pod_id}",
    properties: { pod_id: str("Pod id"), name: str("New name"), metadata: META("Metadata for the pod"), mode: MODE },
    required: ["pod_id"],
  },
  {
    name: "auto_assign_pods",
    description: "Put every domain that has no pod into a pod named after its root domain (amber.example.com → example.com). Safe to repeat.",
    method: "POST",
    path: "/v0/pods/auto-assign",
  },
  {
    name: "regroup_pods",
    description:
      "Regroup existing threads (and their messages) into pods by the source key in their metadata " +
      "(customer_website, source_id, site_id, website ...): one pod per source, created if new, even when sources share a sending domain. Safe to repeat.",
    method: "POST",
    path: "/v0/pods/regroup",
  },
  /* ---- importing from AgentMail ---- */
  {
    name: "start_agentmail_import",
    description:
      "Copy a whole AgentMail account into this organization: pods, domains, inboxes, allow/block lists, webhooks (created disabled, new secrets), " +
      "every message with attachments (sent, received, spam, trash), threads, drafts, bounce suppressions and metrics history. Nothing is sent. " +
      "Runs in the background into a hidden staging area; follow it with get_import. When it is ready, apply_import moves it in, " +
      "discard_import rolls it back. One import at a time per organization.",
    method: "POST",
    path: "/v0/imports",
    properties: {
      api_key: str("An AgentMail organization API key. Stored encrypted, removed by finish_import."),
      region: { type: "string", enum: ["us", "eu"], description: "AgentMail region: us (api.agentmail.to, default) or eu" },
      options: {
        type: "object",
        description: "inboxes: only these AgentMail inbox addresses; drafts / webhooks / lists: false to skip",
        properties: { inboxes: strList("AgentMail inbox addresses"), drafts: bool("Copy drafts"), webhooks: bool("Copy webhooks"), lists: bool("Copy allow/block lists") },
      },
    },
    required: ["api_key"],
  },
  { name: "list_imports", description: "List imports with status and phase.", method: "GET", path: "/v0/imports" },
  {
    name: "get_import",
    description: "One import: phase, totals, per-inbox counts (listed / imported / already here / failed), report (domains to verify, readdressed inboxes, webhooks, API keys to recreate) and verification.",
    method: "GET",
    path: "/v0/imports/{import_id}",
    properties: { import_id: str("Import id") },
    required: ["import_id"],
  },
  {
    name: "sync_import",
    description: "Catch-up run on a completed import: copies new inboxes and mail that arrived at AgentMail since. Run it after moving MX records to RabbitMail.",
    method: "POST",
    path: "/v0/imports/{import_id}/sync",
    properties: { import_id: str("Import id") },
    required: ["import_id"],
  },
  {
    name: "apply_import",
    description: "Confirm a finished import (status ready): moves everything it copied into the organization in one step. Until then nothing it copied is visible or active.",
    method: "POST",
    path: "/v0/imports/{import_id}/apply",
    properties: { import_id: str("Import id") },
    required: ["import_id"],
  },
  {
    name: "discard_import",
    description: "Roll an import back: stops it and removes everything it copied (domains, inboxes, mail, lists). The organization is left as it was before the import.",
    method: "POST",
    path: "/v0/imports/{import_id}/discard",
    properties: { import_id: str("Import id") },
    required: ["import_id"],
  },
  {
    name: "finish_import",
    description: "Done with AgentMail: deletes the stored AgentMail key. Imported data stays.",
    method: "POST",
    path: "/v0/imports/{import_id}/finish",
    properties: { import_id: str("Import id") },
    required: ["import_id"],
  },
  {
    name: "lookup_imported_ids",
    description: "Translate AgentMail ids into RabbitMail ids (up to 1000 at a time). Inboxes come back as addresses.",
    method: "POST",
    path: "/v0/imports/lookup",
    properties: {
      kind: { type: "string", enum: ["pod", "domain", "inbox", "thread", "message", "draft", "webhook"], description: "What the ids are" },
      ids: strList("AgentMail ids"),
    },
    required: ["kind", "ids"],
  },
  {
    name: "update_domain_metadata",
    description:
      "Update a domain's metadata. A source_id in it assigns the domain (and its inboxes and mail) to that source's pod. " +
      "If the domain is already in a different pod this fails with pod_conflict unless move is true.",
    method: "PATCH",
    path: "/v0/domains/{domain_id}",
    properties: { domain_id: str("Domain id"), metadata: META(METADATA_HELP), mode: MODE, move: bool("Allow moving the domain out of another pod") },
    required: ["domain_id", "metadata"],
  },
  {
    name: "move_domain",
    description: "Move a domain with its inboxes, threads, messages and events into a pod. Give pod_id, or metadata naming the source. pod_id null removes it from every pod.",
    method: "POST",
    path: "/v0/domains/{domain_id}/move",
    properties: { domain_id: str("Domain id"), pod_id: { type: ["string", "null"], description: "Target pod id, or null for no pod" }, metadata: META("Metadata naming the target source") },
    required: ["domain_id"],
  },
  {
    name: "update_inbox",
    description: "Change an inbox's display name or metadata.",
    method: "PATCH",
    path: "/v0/inboxes/{inbox_id}",
    properties: { inbox_id: str("Inbox email address"), display_name: str("Display name shown in From"), metadata: META(METADATA_HELP), mode: MODE },
    required: ["inbox_id"],
  },
  {
    name: "update_thread",
    description: "Update a thread's metadata (e.g. campaign_id, stage) and/or labels. campaign_id and lead_email are re-read from the metadata.",
    method: "PATCH",
    path: "/v0/threads/{thread_id}",
    properties: {
      thread_id: str("Thread id"),
      metadata: META(METADATA_HELP),
      mode: MODE,
      add_labels: strList("Labels to add to every message in the thread"),
      remove_labels: strList("Labels to remove"),
    },
    required: ["thread_id"],
  },
  {
    name: "update_message",
    description: "Update one message's metadata and/or labels.",
    method: "PATCH",
    path: "/v0/inboxes/{inbox_id}/messages/{message_id}",
    properties: {
      inbox_id: str("Inbox email address"),
      message_id: str("Message id or RFC Message-ID"),
      metadata: META(METADATA_HELP),
      mode: MODE,
      add_labels: strList("Labels to add"),
      remove_labels: strList("Labels to remove"),
    },
    required: ["inbox_id", "message_id"],
  },
  {
    name: "sync_metadata",
    description:
      "Bulk-update metadata on existing records from your own system, up to 500 items per call. Identify each record the way " +
      "you know it. Each item succeeds or fails on its own; the result lists every item.",
    method: "POST",
    path: "/v0/metadata/sync",
    properties: {
      items: {
        type: "array",
        maxItems: 500,
        description: "Records to update",
        items: {
          type: "object",
          properties: {
            type: { type: "string", enum: ["pod", "domain", "inbox", "thread", "message", "lead"], description: "What to update" },
            domain: str("domain: the domain name"),
            address: str("inbox: the inbox email address"),
            id: str("Our id (uuid) for a pod, domain, inbox, thread or message"),
            rfc_message_id: str("message: the RFC Message-ID"),
            lead_email: str("lead: updates every thread with this lead_email"),
            source_id: str("pod: the pod's source id"),
            metadata: META(METADATA_HELP),
            mode: MODE,
            move: bool("domain: allow moving it out of another pod"),
          },
          required: ["type", "metadata"],
        },
      },
    },
    required: ["items"],
  },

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
      if (k === "metadata" && typeof v === "object" && !Array.isArray(v)) {
        for (const [mk, mv] of Object.entries(v as Json)) if (mv !== undefined && mv !== null) query[`metadata.${mk}`] = String(mv);
        continue;
      }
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
          "RabbitMail: email inboxes for AI agents. Register domains with add_domain (5 inboxes are created per " +
          "domain), publish the returned DNS records, then send with send_message. Use thread_id to send follow-ups in the " +
          "same thread. Check get_domain_reputation to watch bounce rates. Attach your own metadata (source_id, campaign_id, " +
          "lead_email, …) when adding domains and sending: source_id puts the domain in that lead source's pod, and replies " +
          "inherit the thread's metadata. Use sync_metadata to backfill existing domains, inboxes, threads and leads.",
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
        // A database blip answers this one tool call with a retryable error, not the whole request with a 503.
        const err = e instanceof ApiError ? e : isDbUnavailableError(e) ? serviceUnavailable() : null;
        if (!err) throw e;
        const body: Json = err.toJSON() as Json;
        // Busy or rate limited: nothing was saved or sent, so the same call (same idempotency_key) is safe to repeat.
        if (err.status === 429 || err.status === 503) {
          body.retryable = true;
          body.retry_after_sec = (err.extra?.retry_after_sec as number | undefined) ?? (err.status === 503 ? 5 : 2);
        }
        return rpcResult(m.id, { isError: true, content: [{ type: "text", text: JSON.stringify(body, null, 2) }] });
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
      // A batch (e.g. hundreds of send_message calls) runs a few at a time, in order: the same total
      // time as all at once, without hundreds of sends holding memory and waiting for a slot.
      const out: unknown[] = new Array(body.length);
      let next = 0;
      await Promise.all(
        Array.from({ length: Math.min(BATCH_CONCURRENCY, body.length) }, async () => {
          while (next < body.length) {
            const i = next++;
            out[i] = await handleMessage(router, c, body[i] as RpcMessage);
          }
        }),
      );
      const answers = out.filter((x) => x !== null && x !== undefined);
      return answers.length ? { status: 200, body: answers } : { status: 202, body: undefined };
    }
    const out = await handleMessage(router, c, body as RpcMessage);
    return out === null ? { status: 202, body: undefined } : { status: 200, body: out };
  };
}
