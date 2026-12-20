-- Rollback for 0001_site_builder_up.sql. Drops only sb_* tables.
BEGIN;
ALTER TABLE sb_sites DROP CONSTRAINT IF EXISTS sb_sites_homepage_fk;
DROP TABLE IF EXISTS sb_audit_log;
DROP TABLE IF EXISTS sb_menus;
DROP TABLE IF EXISTS sb_pages;
DROP TABLE IF EXISTS sb_entry_revisions;
DROP TABLE IF EXISTS sb_entry_terms;
DROP TABLE IF EXISTS sb_entries;
DROP TABLE IF EXISTS sb_content_types;
DROP TABLE IF EXISTS sb_terms;
DROP TABLE IF EXISTS sb_taxonomies;
DROP TABLE IF EXISTS sb_site_members;
DROP TABLE IF EXISTS sb_sites;
COMMIT;
