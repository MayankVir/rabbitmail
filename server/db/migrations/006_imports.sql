-- Imports from another email provider (AgentMail): the full account, history included.
-- A background worker moves each import through its phases in small leased steps, so it can stop
-- and resume anywhere; every copied record is recorded in import_id_map, so re-runs never duplicate.

CREATE TABLE imports (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  source        text NOT NULL,                      -- agentmail
  api_base      text NOT NULL,
  -- The source API key, AES-256-GCM encrypted. Cleared when the import is finished or cancelled.
  secret_enc    text,
  key_hint      text,                               -- last 4 characters, for display
  options       jsonb NOT NULL DEFAULT '{}',
  status        text NOT NULL DEFAULT 'running',    -- running | paused | completed | failed | cancelled
  phase         text NOT NULL DEFAULT 'setup',      -- setup | history | verify | done
  -- Catch-up runs only list mail newer than this (minus a margin).
  sync_after    timestamptz,
  sync_count    int NOT NULL DEFAULT 0,
  report        jsonb NOT NULL DEFAULT '{}',
  error         text,
  lease_until   timestamptz,
  next_run_at   timestamptz,
  created_by    text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  started_at    timestamptz NOT NULL DEFAULT now(),
  finished_at   timestamptz
);
CREATE INDEX imports_org_idx ON imports (org_id, created_at DESC);
CREATE INDEX imports_runnable_idx ON imports (status, next_run_at) WHERE status = 'running';

-- One row per source inbox: where the history copy has got to and how it went.
CREATE TABLE import_inboxes (
  import_id        uuid NOT NULL REFERENCES imports(id) ON DELETE CASCADE,
  source_inbox_id  text NOT NULL,
  inbox_id         uuid REFERENCES inboxes(id) ON DELETE SET NULL,
  address          text,
  status           text NOT NULL DEFAULT 'pending', -- pending | messages | drafts | done | failed | skipped
  page_token       text,
  listed           int NOT NULL DEFAULT 0,          -- messages seen at the source
  imported         int NOT NULL DEFAULT 0,          -- copied in this import
  existing         int NOT NULL DEFAULT 0,          -- already here (earlier run, or same Message-ID)
  failed           int NOT NULL DEFAULT 0,
  drafts           int NOT NULL DEFAULT 0,
  bytes            bigint NOT NULL DEFAULT 0,
  failures         jsonb NOT NULL DEFAULT '[]',     -- [{source_id, error}], capped
  error            text,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (import_id, source_inbox_id)
);

-- Source id → our id, per org. Makes every step idempotent and lets customers translate old ids.
CREATE TABLE import_id_map (
  org_id      uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  source      text NOT NULL,
  kind        text NOT NULL,                          -- pod | domain | inbox | thread | message | draft | webhook
  source_id   text NOT NULL,
  target_id   text NOT NULL,
  import_id   uuid REFERENCES imports(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, source, kind, source_id)
);
CREATE INDEX import_id_map_target_idx ON import_id_map (org_id, kind, target_id);
