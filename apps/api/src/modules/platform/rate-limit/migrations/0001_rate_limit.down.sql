-- Down: drop only what 0001 created. rate_limit_buckets pre-exists
-- (packages/db) and is shared with the server limiter -- never drop.
BEGIN;
DROP TABLE IF EXISTS abuse_events;
DROP TABLE IF EXISTS rate_limit_rules;
COMMIT;
