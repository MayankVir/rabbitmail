-- Discarded imports keep nothing: drop the report and per-inbox counts of ones discarded before this was the rule.
DELETE FROM import_inboxes WHERE import_id IN (SELECT id FROM imports WHERE status = 'discarded');
UPDATE imports SET report = '{}'::jsonb WHERE status = 'discarded';
