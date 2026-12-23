-- Billing through Dodo Payments (merchant of record).
-- organizations.plan stays the plan every limit check reads; billing only changes it.
ALTER TABLE organizations ADD COLUMN billing_customer_id text;
ALTER TABLE organizations ADD COLUMN billing_subscription_id text;
ALTER TABLE organizations ADD COLUMN billing_status text;              -- Dodo subscription status
ALTER TABLE organizations ADD COLUMN billing_status_at timestamptz;    -- when the status last changed
ALTER TABLE organizations ADD COLUMN billing_plan text;                -- the plan the subscription pays for
ALTER TABLE organizations ADD COLUMN billing_period_end timestamptz;   -- next billing date
ALTER TABLE organizations ADD COLUMN billing_cancel_at_period_end boolean NOT NULL DEFAULT false;
ALTER TABLE organizations ADD COLUMN billing_addons jsonb NOT NULL DEFAULT '{}'::jsonb;  -- {"sends": 2, "domains": 1, "storage": 0}
ALTER TABLE organizations ADD COLUMN billing_scheduled jsonb;          -- a plan change waiting for the next billing date
CREATE UNIQUE INDEX organizations_billing_subscription ON organizations (billing_subscription_id) WHERE billing_subscription_id IS NOT NULL;

-- Products and add-ons created in Dodo, one row per plan or add-on and mode (test / live).
CREATE TABLE billing_catalog (
  mode        text NOT NULL,
  key         text NOT NULL,   -- "plan:starter", "addon:sends"
  dodo_id     text NOT NULL,
  price_cents int NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (mode, key)
);

-- The webhook Dodo calls, with its signing secret (sealed).
CREATE TABLE billing_settings (
  mode           text PRIMARY KEY,
  webhook_id     text NOT NULL,
  webhook_url    text NOT NULL,
  webhook_secret text NOT NULL,
  updated_at     timestamptz NOT NULL DEFAULT now()
);

-- Every webhook delivery, by its webhook-id, so a retry is handled once.
CREATE TABLE billing_events (
  id           text PRIMARY KEY,
  type         text NOT NULL,
  org_id       uuid,
  payload      jsonb NOT NULL,
  received_at  timestamptz NOT NULL DEFAULT now(),
  error        text
);
CREATE INDEX billing_events_org ON billing_events (org_id, received_at DESC);

-- Storage per plan, in GB. NULL means unlimited.
ALTER TABLE plan_limits ADD COLUMN storage_gb int;

-- The new lineup. Rows for starter, pro and business are created from the code defaults at start.
UPDATE plan_limits SET inboxes = 5, domains = 1, storage_gb = 3, updated_at = now() WHERE plan = 'free';
UPDATE plan_limits SET daily_send = 10000, monthly_send = NULL, inboxes = NULL, domains = 150, pods = NULL, storage_gb = 200, updated_at = now() WHERE plan = 'startup';
UPDATE plan_limits SET storage_gb = 25, updated_at = now() WHERE plan = 'developer';
