# RabbitMail

Email inboxes for AI agents, built on Amazon SES. Agents get real addresses that send, receive,
reply in-thread, and push events to your app, with analytics and per-tenant reputation control.
The API follows AgentMail's v0 shape.

```
rabbitmail/
├── src/            API + workers (TypeScript)
│   ├── api/        HTTP router and every route
│   ├── domain/     business logic: inboxes, messages, threads, drafts, domains, webhooks, metrics …
│   ├── inbound/    SES receipt → parse → route → thread → store
│   ├── handlers/   Lambda entry points
│   ├── lib/        db (PGlite / pg / RDS Data API), AWS adapters, in-memory fakes
│   └── local/      local dev server (no AWS needed)
├── db/migrations/  Postgres schema
├── infra/          AWS CDK stack
├── test/           unit + end-to-end tests (PGlite, strict Data API typing)
├── scripts/        bootstrap after deploy
└── web/            console: Next.js + Tailwind + shadcn/ui
```

## How it works

| Flow | Path |
|---|---|
| Send | API → policy checks (scope, suspension, plan quota, allow/block lists, suppression, Idempotency-Key) → MIME → S3 → message saved as `queued` + `send_queue` row → `202 queued`. The sender (worker) sends at `RM_SEND_RATE` recipients/s overall and each plan's `sendPerSecond`, immediate mail first → SES v2 `SendEmail` with config set + tags → `message.sent`. Temporary failures retry (9 attempts over ~55 min); permanent ones and the last retry go to `send_dead_letters` → `message.failed` (replay: `POST /admin/send-dead-letters/{id}/replay`). Console sends are sent during the request and answer `200` |
| Delivery events | SES config set → default EventBridge bus → SQS → worker → delivered / bounced / complained / rejected / opened, suppression list, reputation guard |
| Receive | MX → `inbound-smtp.<region>.amazonaws.com` → catch-all receipt rule → S3 + SNS → SQS → worker: drop viruses and DMARC-enforced failures, label spam / unauthenticated, route `user+tag@` to inboxes, thread on In-Reply-To/References, extract reply text |
| Events | Transactional outbox in Postgres → custom EventBridge bus → SQS → fan-out to webhooks (Standard Webhooks / Svix-compatible signatures, retries at 5s, 5m, 30m, 2h, 5h, 10h, 10h) and WebSockets |
| Analytics | `events` table → `/v0/metrics/events` (bucketed counts), `/rates` (rolling bounce/complaint), `/usage` (hourly snapshots) at org, pod or inbox scope |

AWS pieces: API Gateway (HTTP + WebSocket), Lambda (Node 22, arm64), Aurora PostgreSQL Serverless v2
through the RDS Data API (no NAT, Lambdas outside the VPC, scales to zero), S3, SQS + DLQs,
EventBridge, DynamoDB (rate limits, WebSocket connections), SES, Secrets Manager.

## Run locally

```bash
cd server && npm install
npm test                 # unit + full mail loop on in-process Postgres
npm run dev              # API on http://localhost:3001, prints an API key

cd ../web && npm install
npx next dev -p 3100     # console on http://localhost:3100
```

The local server simulates SES: sends are marked delivered after a second, and mail to any
`@agents.localhost.dev` inbox loops back through the real inbound pipeline. Simulate outside mail:

```bash
curl -X POST localhost:3001/local/inbound -H 'content-type: application/json' \
  -d '{"from":"dana@example.com","to":"support@agents.localhost.dev","subject":"Hi","text":"Hello"}'
```

## Deploy to AWS

You need a domain (or subdomain) for free inboxes whose DNS you control, e.g. `agents.yourco.com`.

```bash
npx cdk bootstrap aws://<account>/ap-south-1          # once per account/region
npx cdk deploy -c sharedDomain=agents.yourco.com      # ~15 min first time (Aurora)

RM_API_URL=<ApiUrl output> \
RM_ADMIN_TOKEN=$(aws secretsmanager get-secret-value --secret-id <AdminTokenSecretArn output> --query SecretString --output text) \
npm run bootstrap:org -- "Your Org" startup
```

`bootstrap:org` registers the shared domain with SES (BYODKIM 1024-bit key, `mail.` MAIL FROM) and
prints its DNS records: MX → SES inbound, MX + SPF on `mail.`, the DKIM TXT, and DMARC. Publish
them; the domain verifies within minutes (checked every minute by the cron Lambda).

Notes:
- **Receiving:** the stack activates its own SES receipt rule set. Only one rule set can be active
  per account and region; pass `-c activateReceiving=false` if another project needs its own.
- **SES tenants:** `-c sesTenants=true` gives each organization its own SES tenant so one tenant's
  reputation can't pause the others.
- **Production access:** SES in ap-south-1 is already out of the sandbox on this account.
- **Credentials:** deploy with a scoped IAM user or role, not root keys.

## API quick reference

All routes take `Authorization: Bearer rm_…`. Keys can be scoped to the org, a pod, or one inbox.

| | |
|---|---|
| Inboxes | `GET/POST /v0/inboxes`, `GET/PATCH/DELETE /v0/inboxes/{address}` |
| Send | `POST /v0/inboxes/{address}/messages/send` (Idempotency-Key supported) |
| Send several | `POST /v0/messages/send-batch`: up to 100 messages (new, `thread_id` follow-ups, `reply_to_message_id` replies), each checked on its own, all saved in one transaction; MCP `send_messages_batch` |
| Reply / forward | `POST …/messages/{id}/reply`, `/reply-all`, `/forward` |
| Read | `GET …/messages`, `…/messages/{id}`, `…/messages/{id}/raw`, `…/attachments/{id}`, `…/messages/search?q=` |
| Threads | `GET /v0/threads`, `GET/PATCH/DELETE /v0/threads/{id}`, per inbox under `/v0/inboxes/{address}/threads` |
| Drafts | `GET/POST /v0/inboxes/{address}/drafts`, `PATCH/DELETE …/{id}`, `POST …/{id}/send` (`send_at` schedules) |
| Domains | `GET/POST /v0/domains`, `POST /v0/domains/{id}/verify`, `GET …/zone-file` |
| Webhooks | `GET/POST /v0/webhooks`, `GET/PATCH/DELETE /v0/webhooks/{id}` |
| Lists | `GET/POST /v0/lists`, `DELETE /v0/lists/{id}`, `GET /v0/suppressions` |
| Pods & keys | `/v0/pods`, `/v0/pods/{id}/inboxes|threads|domains|metrics/*`, `/v0/api-keys` |
| Metrics | `GET /v0/metrics/events|rates|usage` (also under pods and inboxes) |
| WebSocket | connect `wss://…/live?api_key=rm_…`, send `{"type":"subscribe","inbox_ids":[…],"event_types":[…]}` |

## Integration (API + MCP)

RabbitMail is meant to be consumed by another app (contacts, workflows and follow-up
scheduling live there). It adds these on top of the AgentMail-style API:

- **Domains are flat.** Whatever domain or subdomain you submit is its own independent domain.
  `POST /v0/domains {"domain": "mail.example.com"}` returns the DNS records and **creates 5
  inboxes on it** (`inbox_count`, `inbox_usernames` to override). `POST /v0/domains/bulk` registers up
  to 50 at once; each succeeds or fails on its own.
- **Filters.** `GET /v0/inboxes?domain=&dns_verified=&domain_status=&pod_id=&after=&before=`,
  `GET /v0/domains?status=&dns_verified=&suspended=&pod_id=` (paginated),
  `GET /v0/threads?domain=&inbox_id=&pod_id=&replied=&after=&before=` (the date range is the thread's
  last activity). `GET /v0/threads/{id}` returns every message of a thread.
- **Follow-ups.** `POST /v0/inboxes/{address}/messages/send` with `thread_id` adds the message to that
  thread (replying to its latest message so mail clients thread it; subject defaults to `Re: …`).
  Without `thread_id` a new thread is created.
- **Per-domain reputation.** Each domain is judged on its own (permanent bounces / sent, over
  `RM_DOMAIN_REP_WINDOW_HOURS`, default 168, once at least `RM_DOMAIN_REP_MIN_SENT`=50 were sent). An
  email goes out as the bounce rate crosses **3, 3.5, 4 and 4.5%**, and at **5%** sending from that
  domain is suspended (`domain_suspended`, receiving keeps working, other domains are unaffected).
  Webhook events `domain.reputation_alert` and `domain.suspended` fire too.
  `GET /v0/domains/{id}/reputation` shows the current numbers. An operator lifts a suspension with
  `POST /admin/domains/{id}/unsuspend`. Alerts are emailed from `alerts@<RM_SHARED_DOMAIN>` to the
  **email on the API key that registered the domain** (`POST /v0/api-keys {"email": …}`), falling back to
  the organization's contact email (`POST /admin/organizations {"email": …}`).
- **MCP server.** `POST /mcp` speaks MCP (Streamable HTTP, stateless) with the same
  `Authorization: Bearer rm_…` key, so pod and inbox scoping apply. Tools: `add_domain`,
  `add_domains_bulk`, `list_domains`, `get_domain`, `verify_domain`, `get_domain_reputation`,
  `delete_domain`, `list_inboxes`, `get_inbox`, `create_inbox`, `delete_inbox`, `send_message`, `send_messages_batch`,
  `reply_to_message`, `list_messages`, `get_message`, `list_threads`, `get_thread`, `create_pod`,
  `list_pods`, `get_rates`, `list_suppressions`, `create_webhook`, `list_webhooks`, `delete_webhook`.
  Client config: `{"url": "https://<api>/mcp", "headers": {"Authorization": "Bearer rm_…"}}`.

## Not built yet

IMAP/SMTP gateway, semantic (embedding) search (full-text search works), Agent Armor
prompt-injection scanning, attachment text extraction, calendar, a Files API for attachments over
~4 MB (API Gateway and Lambda cap request size), custom open-tracking domains (opens use SES's
tracking domain), a web sign-up flow (organizations are created with the admin API).
