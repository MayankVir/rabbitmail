# Migrate from AgentMail

RabbitMail follows AgentMail's v0 API. The paths, error shape and webhook signatures are the same, so your code mostly needs a new base URL and API key. The importer copies your whole account, every conversation since day one included, while your agents keep running on AgentMail until you switch.

## What comes over

| From AgentMail | In RabbitMail |
|---|---|
| Pods | Pods with the same name and `client_id` |
| Custom domains | Domains, pending until you publish our DNS records |
| Inboxes on your domains | The same addresses, display names and metadata |
| Inboxes on `agentmail.to` | The same username on our shared domain, with their full history. AgentMail owns its domain, so those addresses can't move. |
| Every message: sent, received, spam, blocked and trash | Stored from the original source with its Message-ID, date, labels and attachments |
| Threads | Grouped exactly as AgentMail grouped them |
| Drafts and scheduled sends | Drafts, still scheduled |
| Allow and block lists | Send and receive lists. `reply` lists have no equivalent and are listed in the report. |
| Bounced and complained recipients | Suppressions, so you never mail them again |
| Message history | Analytics history (sent, received, delivered, bounced) |
| Webhooks | Webhooks with new signing secrets, created **switched off** |
| API keys | Listed by name in the report. AgentMail never shows a key twice, so create new ones here. |

Nothing is sent during an import and no webhook fires for imported mail.

**Replies keep threading.** Because every message keeps its original Message-ID, a lead who answers an email you sent through AgentMail months ago lands in the right thread here.

**Old ids still work.** Every imported message and thread has `metadata.agentmail_message_id` / `metadata.agentmail_thread_id`, and inboxes have `metadata.agentmail_inbox_id`. You can filter on them (`/v0/threads?metadata.agentmail_thread_id=…`) or translate in bulk with `POST /v0/imports/lookup`.

## Run it

In the console, open **Migrate**, paste an AgentMail API key and click **Start import**. Or use the API with an organization API key:

```bash
curl -X POST https://api.rabbitmail.cc/v0/imports \
  -H "Authorization: Bearer $RABBITMAIL_API_KEY" -H "Content-Type: application/json" \
  -d '{"api_key": "<agentmail key>", "region": "us"}'
```

| Field | |
|---|---|
| `api_key` | An AgentMail organization key. Stored encrypted and deleted when you finish. |
| `region` | `us` (api.agentmail.to, default) or `eu` (api.agentmail.eu) |
| `options.inboxes` | Only these AgentMail inbox addresses. Default: all. |
| `options.drafts`, `options.webhooks`, `options.lists` | `false` to skip |

The import runs in the background in four phases: **setup** (pods, domains, inboxes, lists, webhooks), **history** (each inbox, page by page), **verify** (retries failures, compares counts) and **done**.

Everything is copied into a holding area, not into your organization. Half-copied data never mixes with what you already have. When the import reaches `status: ready`, review the report, then:

- **Apply** (`POST /v0/imports/{id}/apply`) moves everything into your organization in one step.
- **Discard** (`POST /v0/imports/{id}/discard`) removes everything the import copied and leaves your organization as it was. You can discard at any point before applying, including halfway through. It saves its place as it goes, so it survives restarts. If AgentMail rate-limits it, it waits and continues. If the key is revoked, it pauses until you resume it with a new one.

Follow it with `GET /v0/imports/{id}`:

```json
{
  "status": "running",
  "phase": "history",
  "eta_seconds": 7800,
  "messages_per_minute": 950,
  "totals": { "inboxes": 42, "inboxes_done": 17, "messages_listed": 18340, "messages_imported": 18322, "messages_existing": 18, "messages_failed": 0, "drafts": 6, "bytes": 912003311 },
  "report": { "domains": [...], "inboxes": { "readdressed": [...] }, "webhooks": [...], "api_keys_to_recreate": [...], "verification": {...} },
  "inboxes": [{ "inbox_id": "support@acme.com", "status": "done", "listed": 512, "imported": 512, "existing": 0, "failed": 0 }]
}
```

`eta_seconds` estimates the time left while history is copying, from the recent speed and the size of the inboxes finished so far. It is `null` until there is enough to go on. The importer copies several inboxes at once and adjusts its pace to AgentMail's rate limits by itself.

`verification.ok` is true when every message AgentMail listed is here.

## Switch over

1. **Import.** Wait for `status: ready`, review the report and apply it.
2. **Verify your domains.** Publish the DNS records shown for each domain on the Domains page. They can sit next to AgentMail's records.
3. **Move MX.** Point your domains' MX records at RabbitMail. New mail now arrives here.
4. **Catch up.** `POST /v0/imports/{id}/sync` (**Catch up** in the console) copies anything that reached AgentMail during the DNS change, plus any inboxes created since. Nothing is duplicated. Apply it when it's ready.
5. **Switch your code.** Use `https://api.rabbitmail.cc` as the base URL and a RabbitMail API key.
6. **Webhooks.** Put the new signing secret in your endpoint, then switch the imported webhooks on.
7. **Finish.** `POST /v0/imports/{id}/finish` deletes the AgentMail key. Keep your AgentMail account for a couple of weeks as a fallback.

## Endpoints

| Endpoint | MCP tool | |
|---|---|---|
| `POST /v0/imports` | `start_agentmail_import` | Start. One import at a time per organization. |
| `GET /v0/imports` | `list_imports` | Imports, newest first |
| `GET /v0/imports/{id}` | `get_import` | Progress, totals, per-inbox counts, report |
| `POST /v0/imports/{id}/pause` · `/resume` | | Pause; resume (pass `api_key` if it was removed or revoked) |
| `POST /v0/imports/{id}/apply` | `apply_import` | Move a `ready` import into your organization |
| `POST /v0/imports/{id}/discard` | `discard_import` | Stop and remove everything the import copied. Your organization is left as it was. |
| `POST /v0/imports/{id}/sync` | `sync_import` | Catch-up run on a completed import |
| `POST /v0/imports/{id}/finish` | `finish_import` | Delete the stored AgentMail key |
| `POST /v0/imports/lookup` `{kind, ids}` | `lookup_imported_ids` | AgentMail ids → RabbitMail ids. `kind`: pod, domain, inbox, thread, message, draft, webhook. |

Cold email isn't allowed on RabbitMail, and that includes imported accounts.
