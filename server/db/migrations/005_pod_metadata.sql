-- Free-form metadata from the customer's own system (lead source, campaign, lead ...).
-- Stored exactly as sent; a few keys are extracted so pods can be created and mail filtered.
--   pods.client_id   = the normalized source id (one pod per lead source / website)
--   campaign_id      = the campaign key, on threads and messages
--   lead_email       = the lead this mail is about, on threads and messages

ALTER TABLE pods     ADD COLUMN metadata jsonb NOT NULL DEFAULT '{}';
ALTER TABLE pods     ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE domains  ADD COLUMN metadata jsonb NOT NULL DEFAULT '{}';
ALTER TABLE inboxes  ADD COLUMN metadata jsonb NOT NULL DEFAULT '{}';
ALTER TABLE threads  ADD COLUMN metadata jsonb NOT NULL DEFAULT '{}';
ALTER TABLE threads  ADD COLUMN campaign_id text;
ALTER TABLE threads  ADD COLUMN lead_email text;
ALTER TABLE messages ADD COLUMN metadata jsonb NOT NULL DEFAULT '{}';
ALTER TABLE messages ADD COLUMN campaign_id text;
ALTER TABLE messages ADD COLUMN lead_email text;

CREATE INDEX threads_metadata_idx  ON threads  USING gin (metadata jsonb_path_ops);
CREATE INDEX messages_metadata_idx ON messages USING gin (metadata jsonb_path_ops);
CREATE INDEX threads_campaign_idx  ON threads  (org_id, campaign_id, last_message_at DESC) WHERE campaign_id IS NOT NULL;
CREATE INDEX threads_lead_idx      ON threads  (org_id, lead_email) WHERE lead_email IS NOT NULL;
CREATE INDEX messages_campaign_idx ON messages (org_id, campaign_id, created_at DESC) WHERE campaign_id IS NOT NULL;
CREATE INDEX messages_lead_idx     ON messages (org_id, lead_email) WHERE lead_email IS NOT NULL;
CREATE INDEX messages_pod_idx      ON messages (pod_id, created_at DESC) WHERE pod_id IS NOT NULL;
