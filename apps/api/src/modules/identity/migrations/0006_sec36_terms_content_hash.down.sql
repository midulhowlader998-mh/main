-- Rollback for 0006_sec36_terms_content_hash.sql (identity): drops
-- only the SEC-36 columns/constraints. Acceptance history itself
-- stays (0005 shape); the placeholder boolean remains, so a
-- placeholder acceptance still cannot be read as approved-text
-- consent after rollback — but the hash pin and consent_kind
-- naming are lost, so export them first if they must survive.
BEGIN;
ALTER TABLE platform_terms_acceptances
  DROP CONSTRAINT IF EXISTS platform_terms_acceptances_hash_shape,
  DROP CONSTRAINT IF EXISTS platform_terms_acceptances_kind_matches,
  DROP CONSTRAINT IF EXISTS platform_terms_acceptances_consent_kind,
  DROP COLUMN IF EXISTS content_hash,
  DROP COLUMN IF EXISTS consent_kind;
ALTER TABLE platform_terms_versions
  DROP CONSTRAINT IF EXISTS platform_terms_versions_hash_shape,
  DROP CONSTRAINT IF EXISTS platform_terms_versions_content_pin,
  DROP COLUMN IF EXISTS content_verified,
  DROP COLUMN IF EXISTS content_hash;
COMMIT;
