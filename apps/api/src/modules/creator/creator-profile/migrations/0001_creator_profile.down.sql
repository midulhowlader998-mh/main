-- Down migration for 0001_creator_profile.sql (steps 406-410).
BEGIN;
DROP TABLE IF EXISTS creator_profile_idempotency;
DROP TABLE IF EXISTS creator_profile_audit;
DROP TABLE IF EXISTS creator_profile_slug_history;
DROP TABLE IF EXISTS creator_profile_verifications;
DROP TABLE IF EXISTS creator_profile_skills;
DROP TABLE IF EXISTS creator_profile_profiles;
COMMIT;
