-- Rollback for 0001_developer.sql. Pre-production only: in production
-- the version rows are the immutable marketplace record and the key
-- hashes are live credentials; dropping them breaks every installed
-- theme/plugin's provenance. Yank versions and revoke keys instead.
BEGIN;
DROP TABLE IF EXISTS developer_api_keys;
DROP TABLE IF EXISTS developer_listing_publications;
ALTER TABLE developer_listings
  DROP CONSTRAINT IF EXISTS developer_listings_current_version_fk;
DROP TABLE IF EXISTS developer_listing_versions;
DROP TABLE IF EXISTS developer_listings;
DROP TABLE IF EXISTS developer_developers;
DROP FUNCTION IF EXISTS developer_guard_version_delete();
DROP FUNCTION IF EXISTS developer_guard_version_update();
COMMIT;
