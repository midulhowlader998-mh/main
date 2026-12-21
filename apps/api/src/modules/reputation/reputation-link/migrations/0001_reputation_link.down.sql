BEGIN;
DROP TABLE IF EXISTS reputation_link_idempotency;
DROP TABLE IF EXISTS reputation_link_audit;
DROP TABLE IF EXISTS reputation_link_corrections;
DROP TABLE IF EXISTS reputation_link_appeals;
DROP TABLE IF EXISTS reputation_link_events;
COMMIT;
