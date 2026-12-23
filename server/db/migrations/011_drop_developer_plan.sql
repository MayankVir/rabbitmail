-- The developer plan is retired (replaced by starter). Nobody is on it; anyone who were would fall back to free.
UPDATE organizations SET plan = 'free', updated_at = now() WHERE plan = 'developer';
DELETE FROM plan_limits WHERE plan = 'developer';
