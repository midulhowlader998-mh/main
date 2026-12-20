-- Rollback for 0002_site_builder_pg_adapter.sql (site-builder).
-- Drops only what 0002 added; suspension/domain-attach/kill-switch
-- state then no longer round-trips through postgres-store.js.
BEGIN;

DROP TABLE IF EXISTS sb_kill_switch_history;
ALTER TABLE sb_sites DROP CONSTRAINT IF EXISTS sb_sites_suspension_coherent;
ALTER TABLE sb_sites DROP COLUMN IF EXISTS domain_attached_at;
ALTER TABLE sb_sites DROP COLUMN IF EXISTS status_before_suspension;
ALTER TABLE sb_sites DROP COLUMN IF EXISTS suspension;

COMMIT;
