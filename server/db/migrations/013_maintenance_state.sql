-- Progress markers for background maintenance (e.g. how far event payloads have been trimmed), so a
-- job resumes where it stopped instead of rescanning the table. See domain/retention.ts.
CREATE TABLE maintenance_state (
  key        text PRIMARY KEY,
  value      text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
