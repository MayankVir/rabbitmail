-- Per-domain reputation, alert emails, and filter support for the list APIs.

-- Who gets reputation alerts: the email on the API key that registered the domain,
-- falling back to the organization's contact email.
ALTER TABLE organizations ADD COLUMN contact_email text;
ALTER TABLE api_keys ADD COLUMN email text;

ALTER TABLE domains ADD COLUMN suspended_at timestamptz;
ALTER TABLE domains ADD COLUMN suspended_reason text;
-- 0 = healthy, 1..4 = alerted at the 1st..4th warning threshold (3 / 3.5 / 4 / 4.5% bounce), 5 = suspended
ALTER TABLE domains ADD COLUMN reputation_level int NOT NULL DEFAULT 0;
-- Rates only count events after this moment (set when an operator lifts a suspension)
ALTER TABLE domains ADD COLUMN reputation_reset_at timestamptz;
ALTER TABLE domains ADD COLUMN created_by_key_id uuid REFERENCES api_keys(id) ON DELETE SET NULL;

CREATE INDEX inboxes_domain_idx ON inboxes (domain_id);
CREATE INDEX domains_pod_idx ON domains (pod_id);
