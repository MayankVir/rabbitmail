-- Editable plan limits. One row per plan. NULL means unlimited.
-- Rows are created from the code defaults on first start; after that this table is the source of truth.
CREATE TABLE plan_limits (
  plan               text PRIMARY KEY,
  daily_send         int,           -- emails per rolling 24 hours, per organization
  monthly_send       int,           -- emails per calendar month, per organization
  send_per_second    int,           -- emails per second, per organization
  domains            int,           -- custom domains per organization
  inboxes            int,           -- inboxes per organization, all domains together
  inboxes_per_domain int,           -- inboxes on any single domain
  pods               int,           -- pods per organization
  api_rps            int NOT NULL,  -- API requests per second, per organization
  updated_at         timestamptz NOT NULL DEFAULT now()
);
