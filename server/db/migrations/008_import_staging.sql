-- Imports land in a hidden staging organization first. Applying moves everything into the real
-- organization in one transaction; discarding deletes the staging organization (a full rollback).
ALTER TABLE organizations ADD COLUMN staging_for uuid REFERENCES organizations(id) ON DELETE CASCADE;
CREATE INDEX organizations_staging_idx ON organizations (staging_for) WHERE staging_for IS NOT NULL;
ALTER TABLE imports ADD COLUMN staging_org_id uuid REFERENCES organizations(id) ON DELETE SET NULL;
ALTER TABLE imports ADD COLUMN applied_at timestamptz;
