-- Down migration for 0001_guardian_link.sql (steps 336-340).
-- Drops in dependency order. NOT YET RUN against a live PostgreSQL.
BEGIN;
DROP TABLE IF EXISTS guardian_link_audit;
DROP TABLE IF EXISTS guardian_link_access_logs;
DROP TABLE IF EXISTS guardian_link_consents;
DROP TABLE IF EXISTS guardian_link_links;
DROP TABLE IF EXISTS guardian_link_invites;
COMMIT;
