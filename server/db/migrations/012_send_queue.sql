-- Outbound send queue. The API saves a message as 'queued' and adds a row here; the sender (the
-- worker, or the API itself when no worker runs) sends rows to SES at a steady rate, highest
-- priority first, and deletes the row once SES has accepted the message. See domain/sendQueue.ts.
CREATE TABLE send_queue (
  message_id      uuid PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  org_id          uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  priority        smallint NOT NULL DEFAULT 1,          -- 0 = immediate (console, one-off), 1 = bulk
  envelope        jsonb NOT NULL,                       -- from, to, cc, bcc, configuration set, tags, recipient count
  attempts        int NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL,
  locked_until    timestamptz,                          -- a sender's claim; another may take the row after it passes
  last_error      text,
  errors          jsonb NOT NULL DEFAULT '[]',          -- one entry per failed attempt
  created_at      timestamptz NOT NULL
);
CREATE INDEX send_queue_due_idx ON send_queue (priority, next_attempt_at);
CREATE INDEX send_queue_org_idx ON send_queue (org_id);

-- Sends that failed for good (a permanent SES error, or every retry used up). The message is
-- marked 'failed' and message.failed is emitted; a row here can be replayed into the queue.
CREATE TABLE send_dead_letters (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id    uuid NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  org_id        uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  priority      smallint NOT NULL,
  envelope      jsonb NOT NULL,
  attempts      int NOT NULL,
  error_code    text NOT NULL,
  error_message text NOT NULL,
  errors        jsonb NOT NULL DEFAULT '[]',
  failed_at     timestamptz NOT NULL,
  replayed_at   timestamptz
);
CREATE INDEX send_dead_letters_failed_idx ON send_dead_letters (failed_at DESC);
CREATE INDEX send_dead_letters_org_idx ON send_dead_letters (org_id, failed_at DESC);
CREATE INDEX send_dead_letters_message_idx ON send_dead_letters (message_id);
