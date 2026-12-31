# RabbitMail API and MCP

Base URL: `https://api.rabbitmail.cc`

Every domain is your own: there is no shared domain, so every inbox is created on a domain you registered and verified.

Every call except `GET /health` needs an API key. The key is shown once, when it is created. It looks like `rm_...`.

## Headers

| Header | Required | Value |
|---|---|---|
| `Authorization` | Yes | `Bearer rm_...` |
| `Content-Type` | Yes, when there is a body | `application/json` |
| `Idempotency-Key` | On sends, if you retry | A string you choose, max 255 characters |
| `Accept` | No | `application/json` |

`Authorization` may also be the raw key with no `Bearer ` prefix. Prefer the `Bearer` form.

A send that is repeated with the same `Idempotency-Key` and the same body returns the first response and does not send again. The same key with a different body is rejected. The key is forgotten after 24 hours. A `429` or a `5xx` frees the key so the same request can be retried.

When the server is over its request limit it responds `429` and sets `Retry-After` to a number of seconds. Wait that long, then send the same request again.

Sends are queued. The API saves the message and answers `202` with `"status": "queued"`. The message then goes out within seconds, at your plan's per-second rate (see Limits) and a platform-wide rate shared by all customers. Sending faster than that is not an error: messages wait their turn. A message's `status` becomes `sent`, or `failed` if it could not be sent after retries, and the `message.sent` and `message.failed` webhooks report the same. `rfc_message_id` is set once the message is sent. If the API is too busy to save a send, it answers `429` or `503` with `Retry-After`. Nothing was saved, so repeat the same request.

## REST

### Register a domain

```bash
curl -sS https://api.rabbitmail.cc/v0/domains \
  -H "Authorization: Bearer $RABBITMAIL_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"domain":"mail.example.com"}'
```

The response includes the new inboxes and the DNS records to publish. One of the records is the receive MX (`purpose: "receiving"`). Replies bounce until that record is live.

#### Choose the inbox names

By default five inboxes with random names are created (fewer, if your plan allows fewer per domain). Name them yourself with `inbox_usernames`, and set how many with `inbox_count`:

```bash
curl -sS https://api.rabbitmail.cc/v0/domains \
  -H "Authorization: Bearer $RABBITMAIL_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"domain":"mail.example.com","inbox_usernames":["hello","sales","support"]}'
```

| You send | You get |
|---|---|
| nothing | 5 inboxes with random names |
| `inbox_usernames` only | exactly those inboxes, no random ones |
| `inbox_usernames` and a larger `inbox_count` | your names, then random ones up to the count |
| `inbox_count: 0` | no inboxes |

A domain holds at most the **inboxes per domain** allowed by your plan (see Limits). `inbox_count` and `inbox_usernames` above it are rejected with `403 limit_exceeded`, and so is any later inbox beyond it (see Create an inbox). Names must be lowercase letters, digits, `.`, `_`, `-`, and cannot contain `+`. Duplicates in one request are rejected.

`POST /v0/domains/bulk` takes `inbox_count` only, so bulk-registered domains always get random names. Add named inboxes afterwards.

Publish those records, then check them:

```bash
curl -sS -X POST https://api.rabbitmail.cc/v0/domains/DOMAIN_ID/publish-dns \
  -H "Authorization: Bearer $RABBITMAIL_API_KEY"

curl -sS -X POST https://api.rabbitmail.cc/v0/domains/DOMAIN_ID/verify \
  -H "Authorization: Bearer $RABBITMAIL_API_KEY"
```

`publish-dns` writes the records into the Spaceship zone. `verify` checks whether they are live. `status` becomes `verified` only after DKIM and the receive MX both succeed.

### Create an inbox

```bash
curl -sS https://api.rabbitmail.cc/v0/inboxes \
  -H "Authorization: Bearer $RABBITMAIL_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"username":"jane","domain":"mail.example.com","display_name":"Jane"}'
```

`domain` is required and must be one of your registered domains that is `verified` or `verifying`. `username` is random when omitted. If the domain already has the plan's maximum inboxes the call fails with `403` and `code: "limit_exceeded"`. Delete an inbox to free a slot. The plan limit on total inboxes still applies.

### List inboxes

```bash
curl -sS "https://api.rabbitmail.cc/v0/inboxes?domain=mail.example.com" \
  -H "Authorization: Bearer $RABBITMAIL_API_KEY"
```

Use the inbox email address, such as `jane@mail.example.com`, as `inbox_id` in the calls below.

### Send

```bash
curl -sS https://api.rabbitmail.cc/v0/inboxes/jane@mail.example.com/messages/send \
  -H "Authorization: Bearer $RABBITMAIL_API_KEY" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: campaign-42-lead-18-step-1" \
  -d '{
    "to": ["ada@example.com"],
    "subject": "Hello",
    "text": "Plain text body"
  }'
```

The response has `message_id` and `thread_id`. A follow-up in that thread:

```bash
curl -sS https://api.rabbitmail.cc/v0/inboxes/jane@mail.example.com/messages/send \
  -H "Authorization: Bearer $RABBITMAIL_API_KEY" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: campaign-42-lead-18-step-2" \
  -d '{
    "to": ["ada@example.com"],
    "thread_id": "THREAD_ID",
    "text": "Following up"
  }'
```

`thread_id` sets `In-Reply-To` and a `Re:` subject. A message has at most 50 recipients.

### Send several messages in one request

`POST /v0/messages/send-batch` takes up to 100 messages, 40 MB of content in total. Each message names its own `inbox_id`. It can be a new email, a follow-up (`thread_id`), or a reply (`reply_to_message_id`, optionally with `reply_all`). The other fields are the same as for a single send.

```bash
curl -sS https://api.rabbitmail.cc/v0/messages/send-batch \
  -H "Authorization: Bearer $RABBITMAIL_API_KEY" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: replies-2026-12-31-run-1" \
  -d '{
    "messages": [
      { "inbox_id": "jane@mail.example.com", "to": ["ada@example.com"], "subject": "Hello", "text": "Hi Ada" },
      { "inbox_id": "sam@mail.example.com", "reply_to_message_id": "MESSAGE_ID", "text": "Thanks, Thursday works." }
    ]
  }'
```

Each message is checked on its own. The response (`202`) lists every message by `index`, either `"queued"` with its `message_id` and `thread_id`, or `"rejected"` with the `error` (for example a suppressed recipient or an unknown inbox). Rejected messages were not saved, and the others are not affected. The batch counts against your daily and monthly quota as a whole. Accepted messages are saved together, so a batch is either saved or not: if the request fails, nothing was saved and the same request can be repeated.

### Read replies

```bash
curl -sS https://api.rabbitmail.cc/v0/threads/THREAD_ID \
  -H "Authorization: Bearer $RABBITMAIL_API_KEY"
```

List threads for one inbox:

```bash
curl -sS "https://api.rabbitmail.cc/v0/inboxes/jane@mail.example.com/threads" \
  -H "Authorization: Bearer $RABBITMAIL_API_KEY"
```

List threads from several inboxes merged into one list, newest activity first (comma-separated, up to 100;
an address outside the key's scope returns 404). Each thread carries `last_direction` (`inbound` or `outbound`):

```bash
curl -sS "https://api.rabbitmail.cc/v0/threads?inbox_ids=jane@mail.example.com,sam@mail.example.com&limit=50" \
  -H "Authorization: Bearer $RABBITMAIL_API_KEY"
```

`GET /v0/inboxes` also returns `last_sent_at`, `last_sent_subject`, `last_sent_to` and `last_received_at` for each inbox.

Replies also arrive as `message.received` if a webhook is registered:

```bash
curl -sS https://api.rabbitmail.cc/v0/webhooks \
  -H "Authorization: Bearer $RABBITMAIL_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"url":"https://your-app.example/hooks/rabbitmail","event_types":["message.received","message.bounced","message.complained"]}'
```

The webhook URL must be HTTPS.

### Reputation

```bash
curl -sS https://api.rabbitmail.cc/v0/domains/DOMAIN_ID/reputation \
  -H "Authorization: Bearer $RABBITMAIL_API_KEY"
```

Permanent bounces on a domain are warned at 3%, 3.5%, 4%, and 4.5%. Sending from that domain stops at 5%. Receiving continues.

Each warning is an email sent **from `alerts@` on the domain that crossed the threshold**, for example `alerts@mail.example.com`. No inbox is created for that address, and it does not appear in your inbox list. The alert goes to the email on the API key that registered the domain, or to the organization's contact email if the key has none. Use an address outside the domain. If neither email is set, no alert is sent and the server only logs it.

## Pods and metadata

A **pod** is one lead source inside an organization, usually one website and the domains it sends from. You don't have to create pods yourself. Send your own JSON as `metadata`, and RabbitMail creates or finds the pod from its source key.

### Metadata

Any JSON object up to 16 KB. It is stored exactly as you send it. RabbitMail reads only these keys. Matching ignores case and separators (`source_id`, `sourceId` and `Source-ID` are the same key), and it looks one level into nested objects (`{"source": {"id": "x"}}` counts as `source_id`):

| Field | Keys accepted | Used for |
|---|---|---|
| source | `source_id`, `customer_website`, `site_id`, `website_id`, `site`, `website`, `domain`, `source_url`, `website_url` | The pod. URLs and domains are reduced to the hostname without `www.`. A bare `source` is ignored, because it is usually an ad source. |
| source name | `source_name`, `site_name`, `brand` | The pod's name when the pod is created |
| campaign | `campaign_id`, `campaign` | `campaign_id` on threads and messages |
| lead | `lead_email`, `contact_email`, `email`, `lead_name`, `name` | `lead_email` on threads and messages |

```json
"metadata": { "source_id": "jenna-site", "source_name": "Jenna", "campaign_id": "spring-launch",
              "lead": { "email": "x@acme.com", "name": "X" }, "anything": "else" }
```

When metadata has no source key, a new domain goes into the pod for its root domain: `amber.myselfjenna.me` goes into the `myselfjenna.me` pod.

### Where to send it

| Call | Effect |
|---|---|
| `POST /v0/domains` and `/v0/domains/bulk` with `metadata` | The domain and its inboxes go into the pod. The metadata is saved on the domain. |
| `POST .../messages/send`, `.../reply`, `.../forward` with `metadata` | The metadata is saved on the message and merged into the thread. Its source key puts the thread and its messages into that source's pod, even if the inbox is in another pod. If the inbox has no pod yet, its domain joins that pod too. |
| Inbound replies | Inherit their thread's metadata, pod, campaign and lead. |

Every pod, domain, inbox, thread and message response includes `metadata`. Threads and messages also include `campaign_id` and `lead_email`. Webhook payloads include `pod_id` at the top level, and the message, thread and bounce/delivery objects include `pod_id`, `campaign_id`, `lead_email` and `metadata`.

**Pods are per thread.** One sending domain can serve several websites: each thread goes into the pod of the source in its metadata, and a send is never refused because of the inbox's pod. A domain itself still belongs to one pod. Domain metadata that names a different source for a domain already in a pod is refused with `409 pod_conflict`. Move the domain explicitly instead (below).

### Endpoints

| Endpoint | What it does |
|---|---|
| `GET /v0/pods` | Pods with `source_id`, `metadata`, `domain_count`, `inbox_count` and `thread_count` |
| `POST /v0/pods/resolve` `{metadata, domain?}` | Finds or creates the pod for this metadata (`201` new, `200` existing) |
| `PATCH /v0/pods/{id}` `{name?, metadata?, mode?}` | Renames the pod or updates its metadata |
| `POST /v0/pods/auto-assign` | Puts every domain without a pod into a pod named after its root domain. Safe to repeat. |
| `POST /v0/pods/regroup` | Moves every existing thread, with its messages, into the pod for the source key in its metadata (`customer_website`, `source_id`, ...). Creates pods as needed. Safe to repeat. |
| `PATCH /v0/domains/{id}` `{metadata, mode?, move?}` | Updates the domain's metadata. A source key assigns the pod. `move: true` allows moving it out of another pod. |
| `POST /v0/domains/{id}/move` `{pod_id}` or `{metadata}` | Moves the domain, its inboxes, threads, messages and events into a pod. Threads placed in another pod by their metadata stay there. `pod_id: null` takes it out of every pod. |
| `PATCH /v0/inboxes/{inbox}`, `/v0/threads/{id}`, `/v0/inboxes/{inbox}/messages/{id}` | Accept `metadata` and `mode` |
| `POST /v0/metadata/sync` | Bulk update from your system (below) |

`mode` is `merge` (the default: keys are added or overwritten, and a key set to `null` is removed) or `replace`.

These endpoints need an organization-level key. In the console they need the owner or admin role.

### Bulk sync

Update up to 500 records in one call, each identified the way your system knows it. Each item succeeds or fails on its own.

```bash
curl -sS -X POST $RABBITMAIL_API/v0/metadata/sync \
  -H "Authorization: Bearer $RABBITMAIL_API_KEY" -H "Content-Type: application/json" \
  -d '{"items":[
    {"type":"domain",  "domain":"amber.myselfjenna.me", "metadata":{"source_id":"jenna-site"}},
    {"type":"inbox",   "address":"jane@amber.myselfjenna.me", "metadata":{"persona":"Jane"}},
    {"type":"message", "rfc_message_id":"<...@mail.example.com>", "metadata":{"step":2}},
    {"type":"thread",  "id":"THREAD_ID", "metadata":{"stage":"interested"}},
    {"type":"lead",    "lead_email":"x@acme.com", "metadata":{"campaign_id":"spring-launch"}},
    {"type":"pod",     "source_id":"jenna-site", "metadata":{"owner":"kushal"}}
  ]}'
```

The response is `{count, updated, failed, results: [{index, type, ok, ...ids | error}]}`. A `lead` item updates every thread with that `lead_email`, up to 1,000. A `domain` item that names a different pod fails with `pod_conflict` unless it sets `"move": true`.

### Filters

`GET /v0/threads` and `GET /v0/messages` accept `pod_id`, `campaign_id`, `lead_email`, and `metadata.<key>=<value>` for an exact match on a top-level key, for example `/v0/threads?metadata.source_id=jenna-site`.

## Migrating from AgentMail

`/v0/imports` copies a whole AgentMail account, with every conversation, into your organization. See [Migrate from AgentMail](/docs/migrate-from-agentmail).

## Console users and organizations

API keys (`rm_…`) are for agents and code. People sign in to the console with a username and password,
and get a session token (`rms_…`, valid 30 days) that works on the same `/v0` routes.

| Route | What it does |
|---|---|
| `POST /auth/signup` `{username, password, organization_name?, email?}` | Creates the user and an organization they own (free plan). Off when `RM_SIGNUP=closed`. |
| `POST /auth/login` `{username, password}` | Returns `{token, user, organizations}`. 10 tries per username and 30 per IP every 15 minutes. |
| `GET /auth/me` | The user and every organization they can open. |
| `POST /auth/password` `{current_password, new_password}` | Changes the password and signs out other sessions. |
| `POST /auth/logout` | Ends this session. |
| `POST /auth/organizations` `{name}` | Creates another organization owned by the caller. |

A session acts on one organization at a time. Send `X-Org-Id: <organization_id>`; without it the
user's first organization is used. An organization the user does not belong to answers 404.

Roles per organization: **owner** (everything), **admin** (everything except changing owners),
**member** (reads and sends mail; cannot manage API keys, webhooks, domains, inboxes, lists or members: 403).

| Route | |
|---|---|
| `PATCH /v0/organizations` `{name?, contact_email?}` | Rename, or set the main email that gets bounce and suspension alerts. Plans cannot be changed here. |
| `GET /v0/members` | Members and their roles. |
| `POST /v0/members` `{username, role}` | Add an existing user. |
| `PATCH /v0/members/{user_id}` `{role}` / `DELETE /v0/members/{user_id}` | Change a role or remove. The last owner cannot be removed. |

<!-- internal -->
A **superadmin** can open every organization and call the `/admin` routes with their session, as well as
with the `RM_ADMIN_TOKEN`: `GET /admin/organizations` (all orgs with counts), `PATCH /admin/organizations/{id}`
`{name?, plan?, contact_email?}`, `POST /admin/organizations/{id}/suspend`, `DELETE /admin/organizations/{id}`
(only when it has no domains, inboxes or messages), `GET /admin/users`, and
`POST /admin/users` `{username, password, email?, is_superadmin?, organization_id?, role?}`.

<!-- /internal -->

## MCP

MCP is `POST /mcp`. It is stateless JSON-RPC 2.0. There is no session. Use the same `Authorization` header as the REST API. Each tool runs the matching REST route, so limits and idempotency are the same.

Point an MCP client at:

```json
{
  "mcpServers": {
    "rabbitmail": {
      "url": "https://api.rabbitmail.cc/mcp",
      "headers": {
        "Authorization": "Bearer rm_..."
      }
    }
  }
}
```

### Initialize

```bash
curl -sS https://api.rabbitmail.cc/mcp \
  -H "Authorization: Bearer $RABBITMAIL_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "jsonrpc": "2.0",
    "id": 1,
    "method": "initialize",
    "params": { "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": { "name": "kushal", "version": "1.0.0" } }
  }'
```

Accepted protocol versions: `2025-06-18`, `2025-03-26`, `2024-11-05`. An unknown version falls back to `2025-06-18`.

### List tools

```bash
curl -sS https://api.rabbitmail.cc/mcp \
  -H "Authorization: Bearer $RABBITMAIL_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'
```

### Call a tool

`add_domain` takes `inbox_usernames` and `inbox_count` as described above. `add_domains_bulk` takes `inbox_count` only. `create_inbox` needs `domain`. `publish-dns` has no MCP tool, so call the REST route.

Path arguments (`inbox_id`, `domain_id`, `thread_id`, `message_id`) fill the URL. Other arguments are the JSON body for `POST`, or the query string for `GET` and `DELETE`.

`idempotency_key` is not sent as a body field. The server copies it to the `Idempotency-Key` header of the underlying REST call.

```bash
curl -sS https://api.rabbitmail.cc/mcp \
  -H "Authorization: Bearer $RABBITMAIL_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "jsonrpc": "2.0",
    "id": 3,
    "method": "tools/call",
    "params": {
      "name": "send_message",
      "arguments": {
        "inbox_id": "jane@mail.example.com",
        "to": ["ada@example.com"],
        "subject": "Hello",
        "text": "Plain text body",
        "idempotency_key": "campaign-42-lead-18-step-1"
      }
    }
  }'
```

A successful tool result is:

```json
{
  "jsonrpc": "2.0",
  "id": 3,
  "result": {
    "content": [{ "type": "text", "text": "{ ...JSON from the REST call... }" }]
  }
}
```

An API error is still a JSON-RPC result, with `isError: true`. The text is the REST error JSON (`code`, `message`). A broken JSON-RPC request is a JSON-RPC `error` (`-32700` parse, `-32600` invalid, `-32601` unknown method, `-32602` bad tool arguments).

### Tools

| Tool | REST |
|---|---|
| `add_domain` | `POST /v0/domains` |
| `add_domains_bulk` | `POST /v0/domains/bulk` |
| `list_domains` | `GET /v0/domains` |
| `get_domain` | `GET /v0/domains/{domain_id}` |
| `verify_domain` | `POST /v0/domains/{domain_id}/verify` |
| `get_domain_reputation` | `GET /v0/domains/{domain_id}/reputation` |
| `delete_domain` | `DELETE /v0/domains/{domain_id}` |
| `list_inboxes` | `GET /v0/inboxes` |
| `get_inbox` | `GET /v0/inboxes/{inbox_id}` |
| `create_inbox` | `POST /v0/inboxes` |
| `delete_inbox` | `DELETE /v0/inboxes/{inbox_id}` |
| `send_message` | `POST /v0/inboxes/{inbox_id}/messages/send` |
| `reply_to_message` | `POST /v0/inboxes/{inbox_id}/messages/{message_id}/reply` |
| `send_messages_batch` | `POST /v0/messages/send-batch` |
| `list_messages` | `GET /v0/inboxes/{inbox_id}/messages` |
| `get_message` | `GET /v0/inboxes/{inbox_id}/messages/{message_id}` |
| `update_message` | `PATCH /v0/inboxes/{inbox_id}/messages/{message_id}` |
| `list_all_messages` | `GET /v0/messages` |
| `list_threads` | `GET /v0/threads` |
| `get_thread` | `GET /v0/threads/{thread_id}` |
| `update_thread` | `PATCH /v0/threads/{thread_id}` |
| `update_inbox` | `PATCH /v0/inboxes/{inbox_id}` |
| `create_api_key` | `POST /v0/api-keys` |
| `list_api_keys` | `GET /v0/api-keys` |
| `rotate_api_key` | `POST /v0/api-keys/{api_key_id}/rotate` |
| `delete_api_key` | `DELETE /v0/api-keys/{api_key_id}` |
| `create_webhook` | `POST /v0/webhooks` |
| `list_webhooks` | `GET /v0/webhooks` |
| `delete_webhook` | `DELETE /v0/webhooks/{webhook_id}` |
| `get_rates` | `GET /v0/metrics/rates` |
| `list_suppressions` | `GET /v0/suppressions` |
| `resolve_pod` | `POST /v0/pods/resolve` |
| `create_pod` | `POST /v0/pods` |
| `list_pods` | `GET /v0/pods` |
| `get_pod` | `GET /v0/pods/{pod_id}` |
| `regroup_pods` | `POST /v0/pods/regroup` |
| `start_agentmail_import` | `POST /v0/imports` |
| `list_imports` | `GET /v0/imports` |
| `get_import` | `GET /v0/imports/{id}` |
| `sync_import` | `POST /v0/imports/{id}/sync` |
| `finish_import` | `POST /v0/imports/{id}/finish` |
| `lookup_imported_ids` | `POST /v0/imports/lookup` |
| `update_pod` | `PATCH /v0/pods/{pod_id}` |
| `auto_assign_pods` | `POST /v0/pods/auto-assign` |
| `update_domain_metadata` | `PATCH /v0/domains/{domain_id}` |
| `move_domain` | `POST /v0/domains/{domain_id}/move` |
| `sync_metadata` | `POST /v0/metadata/sync` |

`add_domain`, `add_domains_bulk`, `create_inbox`, `create_pod`, `send_message`, `send_messages_batch` (per message) and `reply_to_message` accept `metadata`. `list_threads` and `list_all_messages` accept `pod_id`, `campaign_id`, `lead_email` and a `metadata` object, which matches top-level keys exactly. `list_threads` also accepts `replied` and `followups`. See [Pods and metadata](#pods-and-metadata). The guide to give an agent is [the agent guide](metadata-for-agents.md).

`list_api_keys` returns the key id and prefix, never the secret. `rotate_api_key` returns a new secret once and the old secret stops working immediately.

## Limits

Every organization is on a plan, and each plan has these limits. Where a limit is blank, there is none. You can read your own on `GET /v0/organizations` under `limits`.

| Limit | Meaning | Error when exceeded |
|---|---|---|
| `dailySend` | Emails in a rolling 24 hours | `403 send_limit_exceeded` |
| `monthlySend` | Emails in a calendar month | `403 send_limit_exceeded` |
| `sendPerSecond` | Emails per second | `429 send_rate_exceeded` |
| `domains` | Custom domains | `403 limit_exceeded` |
| `inboxes` | Inboxes across all domains | `403 limit_exceeded` |
| `inboxesPerDomain` | Inboxes on one domain | `403 limit_exceeded` |
| `pods` | Pods | `403 limit_exceeded` |
| `apiRps` | API requests per second | `429 rate_limited` |
| `storageGb` | Stored mail, in GB. Mail keeps arriving when it is full; sending stops | `403 storage_limit_exceeded` |

| Plan | Price | Inboxes | Domains | Emails | Storage |
|---|---|---|---|---|---|
| Starter | $12 / month | 100 | 25 | 20,000 a month, up to 1,000 a day | 25 GB |
| Pro | $24 / month | 250 | 50 | 50,000 a month, up to 2,500 a day | 50 GB |
| Business | $49 / month | 500 | 100 | 100,000 a month, up to 5,000 a day | 100 GB |
| Startup | $149 / month | Unlimited | 150 | 10,000 a day, no monthly cap | 200 GB |
| Enterprise | Custom | Unlimited | By agreement | By agreement | By agreement |

Receiving is unlimited on every plan. Add-ons raise a paid plan's limits: **extra sends** ($1 a month: 1,000 more emails a month and 100 more a day), **extra domain** ($1 a month) and **extra storage** ($2 a month for 50 GB). New organizations start with a small free allowance. Change your plan and add-ons in the console under **Billing**.

## Billing

Owners and admins manage billing in the console under **Billing**, or with these routes. Payment happens on a hosted checkout page; card details never reach RabbitMail.

| Route | |
|---|---|
| `GET /v0/billing` | Plan, limits with add-ons, usage (inboxes, domains, emails today and this month, storage), the subscription, and the plans and add-ons on sale. |
| `POST /v0/billing/checkout` `{plan, addons?}` | Without a subscription, returns `{checkout_url}`: send the customer there to pay. With one, changes it: a dearer plan or more add-ons apply at once and the difference is charged for the rest of the month; a cheaper one applies at the next bill. `addons` is like `{"sends": 2, "domains": 1, "storage": 0}`. |
| `POST /v0/billing/cancel` / `POST /v0/billing/resume` | Stop at the end of the paid month, or keep the plan after all. At the end the organization moves to the free allowance; nothing is deleted. |
| `DELETE /v0/billing/scheduled-change` | Keep the current plan instead of a downgrade that is waiting for the next bill. |
| `POST /v0/billing/portal` | Returns `{url}` for invoices and the card on file. |
| `POST /v0/billing/refresh` `{subscription_id?}` | Re-read the subscription now. The console calls it on return from checkout. |

If a renewal payment fails, the plan stays for 7 days while the card is updated, then the organization moves to the free allowance.

<!-- internal -->
The platform operator changes them in the console under **Configuration**, or with the admin token (this is not available to organization API keys):

```bash
curl -sS https://api.rabbitmail.cc/admin/limits \
  -H "Authorization: Bearer $RM_ADMIN_TOKEN"

curl -sS -X PATCH https://api.rabbitmail.cc/admin/limits \
  -H "Authorization: Bearer $RM_ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"plans":{"enterprise":{"dailySend":40000,"sendPerSecond":10,"domains":100,"inboxesPerDomain":50}}}'
```

`PATCH` takes only the fields you send. `null` means no limit. Changes apply at once and are stored in the `plan_limits` table. Lowering a limit never deletes anything that exists already. It only blocks new ones.

<!-- /internal -->

## Errors

| HTTP | Meaning |
|---|---|
| `401` | Missing or unknown API key |
| `403` | Not allowed, such as `limit_exceeded` (a plan limit, such as inboxes per domain or domains), `send_limit_exceeded` (daily or monthly sends), `domain_not_verified`, or a suspended account |
| `404` | The id is not in this key's scope |
| `409` | Conflict, such as a domain that already exists, or an idempotency key still in progress |
| `422` | The body is invalid, or the idempotency key was reused for a different request |
| `429` | Slow down: `rate_limited` (API requests per second) or `send_rate_exceeded` (emails per second). Read `Retry-After` |
| `500` | The server failed. Retry the same `Idempotency-Key` |
