-- An inbox's history is complete once one unfiltered pass over it finished. Catch-up runs only list
-- recent mail for those; inboxes added in a later run (e.g. after a plan upgrade) get their full history.
ALTER TABLE import_inboxes ADD COLUMN history_complete boolean NOT NULL DEFAULT false;
UPDATE import_inboxes SET history_complete = true WHERE status IN ('drafts', 'done');
