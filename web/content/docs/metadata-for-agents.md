# RabbitMail: pods and metadata (guide for your agent)

RabbitMail can store your own data, such as lead source, campaign and lead, on every domain, inbox, thread and message. It groups your domains into **pods**, one per lead source or website. This guide covers what to send, how to backfill what already exists, and how to read it back.

You can use the MCP tools or the REST API. Both use your existing API key, and the examples show both.

```
MCP:   POST https://api.rabbitmail.cc/mcp
REST:  https://api.rabbitmail.cc/v0/...
Auth:  Authorization: Bearer rm_...
```

---

## 1. The metadata object

`metadata` is any JSON object you like, up to 16 KB. It is stored exactly as sent and returned on every read. RabbitMail reads only these keys:

| Meaning | Send it as | What RabbitMail does with it |
|---|---|---|
| **Lead source / website** (required for pods) | `source_id` or `customer_website` | Picks the thread's **pod**. The same source always gets the same pod, and the pod is created the first time it is seen. |
| Source name | `source_name` | The pod's display name |
| Campaign | `campaign_id` | Stored on threads and messages, and filterable |
| Lead | `lead_email`, `lead_name` | `lead_email` is stored on threads and messages, and filterable |
| Anything else | any key | Stored and returned, and filterable by exact match |

The keys can be messy:
- Case and separators don't matter: `source_id`, `sourceId` and `Source-ID` all work.
- Aliases are accepted: `site_id`, `website_id`, `website`, `site`, `domain` and `source_url` for the source, and `campaign` for the campaign.
- One level of nesting works: `{"source": {"id": "x"}}`, `{"lead": {"email": "a@b.com"}}`.
- URLs and domains become the bare hostname, so `https://www.MyselfJenna.me/landing` turns into `myselfjenna.me`.
- A plain `source` key is **ignored**, because it usually means an ad or UTM source. Use `source_id`.

Recommended shape:

```json
{
  "source_id": "jenna-site",
  "source_name": "Jenna",
  "campaign_id": "spring-launch",
  "lead_email": "ceo@acme.com",
  "lead_name": "Ada",
  "crm_lead_id": "L-1842"
}
```

### Rules
- **Pods are per thread.** A sending domain can be shared by several websites. Each thread, with its messages and replies, goes into the pod of the `source_id` / `customer_website` in its metadata, even if the inbox is in another pod. Sends are never refused for this.
- A domain itself belongs to one pod. Domain metadata that names a different `source_id` for a domain already in a pod fails with `409 pod_conflict`. Move the domain explicitly with `move_domain`, or pass `move: true`.
- Updates **merge** by default: new keys are added, existing keys are overwritten, and a key set to `null` is removed. Pass `mode: "replace"` to overwrite the whole object.
- If metadata has no source key, a new domain goes into the pod for its **root domain**: `amber.myselfjenna.me` goes into `myselfjenna.me`.

---

## 2. Send metadata going forward

Add `metadata` to these calls:

| Action | MCP tool | REST |
|---|---|---|
| Register domains | `add_domain`, `add_domains_bulk` | `POST /v0/domains`, `POST /v0/domains/bulk` |
| Create an inbox | `create_inbox` | `POST /v0/inboxes` |
| Send the first email or a follow-up | `send_message` (pass `thread_id` for a follow-up) | `POST /v0/inboxes/{inbox}/messages/send` |
| Reply | `reply_to_message` | `POST /v0/inboxes/{inbox}/messages/{id}/reply` |
| Many emails or replies at once (up to 100, each with its own `metadata`) | `send_messages_batch` | `POST /v0/messages/send-batch` |

- The thread and its messages go into the source's pod. If the inbox has no pod yet, its domain and inboxes join that pod too.
- Message metadata is saved on the message and **merged into the thread**. Send `source_id`, `campaign_id` and `lead_email` on the first email, and later sends in that thread don't need to repeat them.
- **Incoming replies inherit the thread's metadata.** Your `message.received` webhook carries your `campaign_id`, `lead_email` and `metadata`.

MCP example: the first email of a campaign.

```json
{
  "jsonrpc": "2.0", "id": 1, "method": "tools/call",
  "params": {
    "name": "send_message",
    "arguments": {
      "inbox_id": "jane@amber.myselfjenna.me",
      "to": ["ceo@acme.com"],
      "subject": "Quick question",
      "text": "Hi Ada, ...",
      "metadata": { "source_id": "jenna-site", "campaign_id": "spring-launch", "lead_email": "ceo@acme.com", "crm_lead_id": "L-1842" },
      "idempotency_key": "spring-launch-L-1842-step-1"
    }
  }
}
```

A follow-up in the same thread:

```json
{ "name": "send_message", "arguments": { "inbox_id": "jane@amber.myselfjenna.me", "thread_id": "THREAD_ID", "to": ["ceo@acme.com"], "text": "Bumping this up" } }
```

---

## 3. Backfill what already exists

Your existing domains are currently grouped by root domain into two pods, `myselfjenna.me` and `myselfmorgan.me`. Existing threads have no campaign or lead data yet. Use **`sync_metadata`** (REST: `POST /v0/metadata/sync`) to push your data, **up to 500 items per call**. Identify each record the way you know it:

| `type` | Identify it by | Effect |
|---|---|---|
| `domain` | `domain` (name) or `id` | Sets the domain's metadata. A `source_id` moves the domain, with its inboxes and mail, into that source's pod. |
| `inbox` | `address` or `id` | Sets the inbox's metadata |
| `thread` | `id` | Sets the thread's metadata. `campaign_id` and `lead_email` are re-read from it, and a `source_id` / `customer_website` moves the thread and its messages into that pod. |
| `message` | `rfc_message_id` or `id` | Sets one message's metadata |
| `lead` | `lead_email` | Updates **every thread** with that lead, up to 1,000 |
| `pod` | `source_id` or `id` | Sets the pod's metadata |

Suggested order:
1. **Domains → sources.** Send one `domain` item per domain with its `source_id`, and `source_name` if you have it. Domains are already in a root-domain pod, so add `"move": true` to put them into the pod for your own source id.
2. **Leads → campaigns.** Send one `lead` item per lead email with `campaign_id` and anything else you track.
3. **Optional:** add `inbox` items (persona and so on) and `thread` items (stage and so on).

```json
{
  "jsonrpc": "2.0", "id": 2, "method": "tools/call",
  "params": {
    "name": "sync_metadata",
    "arguments": {
      "items": [
        { "type": "domain", "domain": "amber.myselfjenna.me", "metadata": { "source_id": "jenna-site", "source_name": "Jenna" }, "move": true },
        { "type": "domain", "domain": "ask.myselfmorgan.me", "metadata": { "source_id": "morgan-site", "source_name": "Morgan" }, "move": true },
        { "type": "lead", "lead_email": "ceo@acme.com", "metadata": { "campaign_id": "spring-launch", "crm_lead_id": "L-1842" } },
        { "type": "inbox", "address": "jane@amber.myselfjenna.me", "metadata": { "persona": "Jane" } }
      ]
    }
  }
}
```

The result lists every item, so retry only the ones that failed:

```json
{ "count": 4, "updated": 3, "failed": 1,
  "results": [
    { "index": 0, "type": "domain", "ok": true, "domain_id": "…", "pod_id": "…", "pod_changed": true },
    { "index": 3, "type": "inbox", "ok": false, "error": { "code": "not_found", "message": "Inbox not found" } }
  ] }
```

To get the list of domains to map, call `list_domains` (`limit` up to 500) or `list_inboxes`.

---

## 4. Pods

| Tool | REST | Use |
|---|---|---|
| `resolve_pod` `{metadata}` | `POST /v0/pods/resolve` | Find or create the pod for a source. Safe to repeat. |
| `list_pods` | `GET /v0/pods` | Every pod with `source_id`, `metadata`, `domain_count`, `inbox_count`, `thread_count` |
| `get_pod` `{pod_id}` | `GET /v0/pods/{id}` | One pod |
| `update_pod` `{pod_id, name?, metadata?, mode?}` | `PATCH /v0/pods/{id}` | Rename a pod or update its metadata |
| `update_domain_metadata` `{domain_id, metadata, mode?, move?}` | `PATCH /v0/domains/{id}` | Domain metadata. A `source_id` assigns the pod. |
| `move_domain` `{domain_id, pod_id \| metadata}` | `POST /v0/domains/{id}/move` | Move a domain with all its mail into a pod. `pod_id: null` takes it out of every pod. |
| `auto_assign_pods` | `POST /v0/pods/auto-assign` | Put domains that have no pod into root-domain pods |
| `regroup_pods` | `POST /v0/pods/regroup` | Move every existing thread, with its messages, into the pod for the `customer_website` / `source_id` in its metadata. Safe to repeat. |

**Don't delete a pod to regroup.** Deleting a pod deletes its domains and mail. Use `move_domain` instead.

---

## 5. Read it back

Every pod, domain, inbox, thread and message includes `metadata`, plus `pod_id`. Threads and messages also have `campaign_id` and `lead_email`.

Threads also describe the conversation:

| Field | Meaning |
|---|---|
| `outbound_count` | Emails you sent in the thread |
| `followup_count` | Follow-ups sent before the first reply. The first email isn't counted. |
| `inbound_count` | Replies received. Spam isn't counted. |
| `first_reply_at` | When the lead first replied |
| `last_outbound_at` | Your latest send |

Filters:

| Tool | REST | Filters |
|---|---|---|
| `list_threads` | `GET /v0/threads` | `pod_id`, `campaign_id`, `lead_email`, `metadata` (object, exact match on top-level keys), `replied`, `followups`, `after`/`before`, `labels`, `domain`, `inbox_id` |
| `list_all_messages` | `GET /v0/messages` | `pod_id`, `campaign_id`, `lead_email`, `metadata`, `labels`, `after`/`before` |

Over REST, a metadata filter is a query parameter per key: `/v0/threads?metadata.crm_lead_id=L-1842`.

Example: replies in a campaign since yesterday.

```json
{ "name": "list_threads", "arguments": { "campaign_id": "spring-launch", "replied": true, "after": "2026-12-20T00:00:00Z" } }
```

### Webhooks
Every webhook payload has a top-level `pod_id`. The `message`, `thread`, `bounce`, `delivery` and similar objects include `pod_id`, `campaign_id`, `lead_email` and `metadata`. Use them to route an event to the right lead in your system without extra lookups.

---

## 6. Errors

| Code | When | What to do |
|---|---|---|
| `409 pod_conflict` | Domain metadata names a different source for a domain already in a pod (sends never fail this way) | Use `move_domain`, or `"move": true` on a domain item |
| `400` | Metadata over 16 KB, not an object, or `resolve_pod` without a source key | Fix the request |
| `404 not_found` | The record isn't in your account | Check the id, address or domain |

MCP errors come back as a tool result with `isError: true`, and the text holds the REST error JSON (`code`, `message`).
