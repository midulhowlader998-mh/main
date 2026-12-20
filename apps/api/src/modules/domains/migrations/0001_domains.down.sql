-- Rollback for 0001_domains.sql. Drops only domains_* tables.
-- WARNING: dropping domains_slugs / domains_custom_domains destroys reuse-ban
-- tombstones; released names could then be re-claimed by a different tenant.
BEGIN;
DROP TABLE IF EXISTS domains_kill_switch;
DROP TABLE IF EXISTS domains_audit_log;
DROP TABLE IF EXISTS domains_reserved_names;
DROP TABLE IF EXISTS domains_custom_domains;
DROP TABLE IF EXISTS domains_slugs;
COMMIT;
