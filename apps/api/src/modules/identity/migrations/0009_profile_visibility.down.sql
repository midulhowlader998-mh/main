-- Reverse of 0009_profile_visibility.sql, exact opposite order.
-- WARNING: drops name-change history, update attempts and the profile
-- audit outbox, and the visibility/version columns.
BEGIN;

DROP TABLE IF EXISTS identity_profile_audit_outbox;
DROP TABLE IF EXISTS identity_profile_update_attempts;
DROP TABLE IF EXISTS identity_profile_name_changes;

ALTER TABLE identity_profiles
  DROP COLUMN IF EXISTS version,
  DROP COLUMN IF EXISTS avatar_visibility,
  DROP COLUMN IF EXISTS locale_visibility,
  DROP COLUMN IF EXISTS bio_visibility;

COMMIT;
