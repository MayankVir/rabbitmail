-- RabbitMail core schema. Bodies, raw MIME and attachments live in S3; this database
-- holds metadata, state and the event log that drives webhooks and metrics.

CREATE TABLE organizations (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name             text NOT NULL,
  plan             text NOT NULL DEFAULT 'free',
  suspended_at     timestamptz,
  suspended_reason text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE pods (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name         text,
  client_id    text,
  suspended_at timestamptz,
  suspended_reason text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, client_id)
);

-- org_id NULL = system domain (the shared domain every org can create inboxes on)
CREATE TABLE domains (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id            uuid REFERENCES organizations(id) ON DELETE CASCADE,
  pod_id            uuid REFERENCES pods(id) ON DELETE CASCADE,
  name              text NOT NULL UNIQUE,
  status            text NOT NULL DEFAULT 'pending',   -- pending | verifying | verified | failed
  dkim_selector     text NOT NULL,
  dkim_public_key   text NOT NULL,
  dkim_status       text,
  mail_from_domain  text NOT NULL,
  mail_from_status  text,
  mx_status         text,
  inbound_enabled   boolean NOT NULL DEFAULT true,
  feedback_enabled  boolean NOT NULL DEFAULT true,
  ses_tenant        text,
  failure_reason    text,
  verified_at       timestamptz,
  last_checked_at   timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX domains_org_idx ON domains (org_id);

CREATE TABLE inboxes (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  address       text NOT NULL UNIQUE,              -- lowercase username@domain
  org_id        uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  pod_id        uuid REFERENCES pods(id) ON DELETE CASCADE,
  domain_id     uuid REFERENCES domains(id) ON DELETE CASCADE,
  display_name  text,
  client_id     text,
  suspended_at  timestamptz,
  suspended_reason text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, client_id)
);
CREATE INDEX inboxes_org_idx ON inboxes (org_id, created_at DESC);
CREATE INDEX inboxes_pod_idx ON inboxes (pod_id, created_at DESC);

CREATE TABLE api_keys (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  pod_id       uuid REFERENCES pods(id) ON DELETE CASCADE,
  inbox_id     uuid REFERENCES inboxes(id) ON DELETE CASCADE,
  name         text NOT NULL,
  prefix       text NOT NULL,
  key_hash     text NOT NULL UNIQUE,
  last_used_at timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX api_keys_org_idx ON api_keys (org_id);

CREATE TABLE threads (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  pod_id           uuid,
  inbox_id         uuid NOT NULL REFERENCES inboxes(id) ON DELETE CASCADE,
  subject          text,
  preview          text,
  senders          text[] NOT NULL DEFAULT '{}',
  recipients       text[] NOT NULL DEFAULT '{}',
  labels           text[] NOT NULL DEFAULT '{}',
  message_count    int NOT NULL DEFAULT 0,
  size_bytes       bigint NOT NULL DEFAULT 0,
  has_attachments  boolean NOT NULL DEFAULT false,
  last_message_id  uuid,
  last_message_at  timestamptz NOT NULL DEFAULT now(),
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX threads_inbox_idx ON threads (inbox_id, last_message_at DESC, id DESC);
CREATE INDEX threads_org_idx ON threads (org_id, last_message_at DESC, id DESC);
CREATE INDEX threads_pod_idx ON threads (pod_id, last_message_at DESC, id DESC);
CREATE INDEX threads_labels_idx ON threads USING gin (labels);

CREATE TABLE messages (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  pod_id           uuid,
  inbox_id         uuid NOT NULL REFERENCES inboxes(id) ON DELETE CASCADE,
  thread_id        uuid NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  direction        text NOT NULL,                 -- inbound | outbound
  rfc_message_id   text NOT NULL,                 -- Message-ID as recipients see it
  alt_message_id   text,                          -- the Message-ID we generated (SES may rewrite it)
  ses_message_id   text,
  from_addr        text NOT NULL,
  to_addrs         text[] NOT NULL DEFAULT '{}',
  cc_addrs         text[] NOT NULL DEFAULT '{}',
  bcc_addrs        text[] NOT NULL DEFAULT '{}',
  reply_to         text[] NOT NULL DEFAULT '{}',
  subject          text,
  preview          text,
  labels           text[] NOT NULL DEFAULT '{}',
  in_reply_to      text,
  references_ids   text[] NOT NULL DEFAULT '{}',
  headers          jsonb NOT NULL DEFAULT '{}',
  size_bytes       bigint NOT NULL DEFAULT 0,
  raw_key          text,
  body_key         text,
  has_attachments  boolean NOT NULL DEFAULT false,
  status           text NOT NULL DEFAULT 'received', -- received | queued | sent | failed
  delivery_status  text,                             -- delivered | bounced | complained | rejected | delayed
  auth_results     jsonb,
  track_opens      boolean NOT NULL DEFAULT false,
  opened_at        timestamptz,
  search_tsv       tsvector,
  sent_at          timestamptz,                      -- Date header / send time
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (inbox_id, rfc_message_id)
);
CREATE INDEX messages_inbox_idx ON messages (inbox_id, created_at DESC, id DESC);
CREATE INDEX messages_thread_idx ON messages (thread_id, created_at);
CREATE INDEX messages_rfc_idx ON messages (rfc_message_id);
CREATE INDEX messages_alt_idx ON messages (alt_message_id) WHERE alt_message_id IS NOT NULL;
CREATE INDEX messages_ses_idx ON messages (ses_message_id) WHERE ses_message_id IS NOT NULL;
CREATE INDEX messages_labels_idx ON messages USING gin (labels);
CREATE INDEX messages_search_idx ON messages USING gin (search_tsv);

CREATE TABLE attachments (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id    uuid NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  org_id        uuid NOT NULL,
  filename      text,
  content_type  text,
  size_bytes    bigint NOT NULL DEFAULT 0,
  content_id    text,
  inline        boolean NOT NULL DEFAULT false,
  s3_key        text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX attachments_message_idx ON attachments (message_id);

CREATE TABLE drafts (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id         uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  pod_id         uuid,
  inbox_id       uuid NOT NULL REFERENCES inboxes(id) ON DELETE CASCADE,
  client_id      text,
  to_addrs       text[] NOT NULL DEFAULT '{}',
  cc_addrs       text[] NOT NULL DEFAULT '{}',
  bcc_addrs      text[] NOT NULL DEFAULT '{}',
  reply_to       text[] NOT NULL DEFAULT '{}',
  subject        text,
  text_body      text,
  html_body      text,
  labels         text[] NOT NULL DEFAULT '{}',
  in_reply_to    uuid,                            -- our message id being replied to
  attachments    jsonb NOT NULL DEFAULT '[]',
  send_at        timestamptz,
  send_status    text,                            -- scheduled | sending | failed
  send_error     text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (inbox_id, client_id)
);
CREATE INDEX drafts_inbox_idx ON drafts (inbox_id, updated_at DESC, id DESC);
CREATE INDEX drafts_due_idx ON drafts (send_at) WHERE send_status = 'scheduled';

-- Allow/block lists. scope: org (pod_id/inbox_id null), pod, or inbox.
CREATE TABLE list_entries (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  pod_id     uuid REFERENCES pods(id) ON DELETE CASCADE,
  inbox_id   uuid REFERENCES inboxes(id) ON DELETE CASCADE,
  direction  text NOT NULL,   -- send | receive
  list_type  text NOT NULL,   -- allow | block
  entry      text NOT NULL,   -- address or domain, lowercase
  reason     text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX list_entries_uniq ON list_entries
  (org_id, coalesce(pod_id, '00000000-0000-0000-0000-000000000000'::uuid),
   coalesce(inbox_id, '00000000-0000-0000-0000-000000000000'::uuid), direction, list_type, entry);

CREATE TABLE suppressions (
  org_id     uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  address    text NOT NULL,
  reason     text NOT NULL,    -- bounce | complaint | manual
  detail     text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, address)
);

CREATE TABLE webhooks (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  url           text NOT NULL,
  secret        text NOT NULL,
  event_types   text[] NOT NULL,
  pod_ids       uuid[] NOT NULL DEFAULT '{}',
  inbox_ids     uuid[] NOT NULL DEFAULT '{}',
  enabled       boolean NOT NULL DEFAULT true,
  client_id     text,
  failing_since timestamptz,
  disabled_reason text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, client_id)
);
CREATE INDEX webhooks_org_idx ON webhooks (org_id) WHERE enabled;

-- Event log = transactional outbox + metrics source.
-- count = recipients affected (message.sent counts per recipient, like AgentMail's rates).
CREATE TABLE events (
  id           text PRIMARY KEY,
  org_id       uuid NOT NULL,
  pod_id       uuid,
  inbox_id     uuid,
  event_type   text NOT NULL,
  message_id   uuid,
  count        int NOT NULL DEFAULT 1,
  deliver      boolean NOT NULL DEFAULT true,  -- false = metric-only (e.g. message.received.spam)
  payload      jsonb NOT NULL,
  published_at timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX events_org_type_idx ON events (org_id, event_type, created_at);
CREATE INDEX events_pod_type_idx ON events (pod_id, event_type, created_at) WHERE pod_id IS NOT NULL;
CREATE INDEX events_inbox_type_idx ON events (inbox_id, event_type, created_at);
CREATE INDEX events_unpublished_idx ON events (created_at) WHERE published_at IS NULL AND deliver;

CREATE TABLE webhook_deliveries (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  webhook_id       uuid NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
  event_id         text NOT NULL,
  attempt          int NOT NULL DEFAULT 0,
  status           text NOT NULL DEFAULT 'pending',  -- pending | succeeded | failed
  next_attempt_at  timestamptz NOT NULL DEFAULT now(),
  last_status_code int,
  last_error       text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (webhook_id, event_id)
);
CREATE INDEX webhook_deliveries_due_idx ON webhook_deliveries (next_attempt_at) WHERE status = 'pending';

CREATE TABLE idempotency_keys (
  org_id       uuid NOT NULL,
  key          text NOT NULL,
  request_hash text NOT NULL,
  status_code  int,
  response     jsonb,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, key)
);

-- Hourly snapshots behind /metrics/usage. scope_type: org | pod | inbox
CREATE TABLE usage_snapshots (
  scope_type  text NOT NULL,
  scope_id    uuid NOT NULL,
  metric      text NOT NULL,
  value       bigint NOT NULL,
  taken_at    timestamptz NOT NULL,
  PRIMARY KEY (scope_type, scope_id, metric, taken_at)
);

-- Recompute a thread's aggregates from its messages (called after any message change).
CREATE FUNCTION refresh_thread(t uuid) RETURNS void LANGUAGE sql AS $$
  UPDATE threads th SET
    message_count   = agg.cnt,
    size_bytes      = agg.size,
    has_attachments = agg.has_att,
    labels          = agg.labels,
    senders         = agg.senders,
    recipients      = agg.recipients,
    last_message_id = agg.last_id,
    last_message_at = coalesce(agg.last_at, th.last_message_at),
    preview         = agg.preview,
    subject         = coalesce(th.subject, agg.first_subject)
  FROM (
    SELECT
      count(*)::int AS cnt,
      coalesce(sum(size_bytes), 0)::bigint AS size,
      coalesce(bool_or(has_attachments), false) AS has_att,
      coalesce(array(SELECT DISTINCT l FROM messages m2, unnest(m2.labels) l WHERE m2.thread_id = t ORDER BY l), '{}') AS labels,
      coalesce(array(SELECT DISTINCT m3.from_addr FROM messages m3 WHERE m3.thread_id = t ORDER BY 1), '{}') AS senders,
      coalesce(array(SELECT DISTINCT r FROM messages m4, unnest(m4.to_addrs || m4.cc_addrs) r WHERE m4.thread_id = t ORDER BY r), '{}') AS recipients,
      (array_agg(id ORDER BY created_at DESC, id DESC))[1] AS last_id,
      max(created_at) AS last_at,
      (array_agg(preview ORDER BY created_at DESC, id DESC))[1] AS preview,
      (array_agg(subject ORDER BY created_at ASC))[1] AS first_subject
    FROM messages WHERE thread_id = t
  ) agg
  WHERE th.id = t;
$$;

CREATE TABLE schema_migrations (
  name       text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);
