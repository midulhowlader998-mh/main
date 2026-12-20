-- Rollback for 0002 (SEC-25). WARNING: restores plaintext invite
-- storage; roll back only together with the groups.ts change.
-- Hashes become the stored "code" values, so previously issued
-- invites will NOT redeem after rollback — issue fresh ones.
BEGIN;
ALTER TABLE community_invites ALTER COLUMN max_uses DROP NOT NULL;
ALTER TABLE community_invites
  DROP CONSTRAINT IF EXISTS community_invites_code_hash_shape;
ALTER TABLE community_invites RENAME COLUMN code_hash TO code;
COMMIT;
