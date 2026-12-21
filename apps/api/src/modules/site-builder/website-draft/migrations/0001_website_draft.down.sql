-- Down for 0001_website_draft: drops only this topic's tables.
-- Reversible with data loss (draft/publish history); run only under
-- the rollback gate (steps 186-190) with a verified backup.
BEGIN;
DROP TABLE IF EXISTS site_draft_audit;
DROP TABLE IF EXISTS site_preview_tokens;
DROP TABLE IF EXISTS site_published_snapshots;
DROP TABLE IF EXISTS site_publish_requests;
DROP TABLE IF EXISTS site_draft_revisions;
DROP TABLE IF EXISTS site_draft_media;
DROP TABLE IF EXISTS site_pages;
DROP TABLE IF EXISTS site_theme_settings;
DROP TABLE IF EXISTS site_drafts;
COMMIT;
