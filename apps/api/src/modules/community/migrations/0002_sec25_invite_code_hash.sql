-- community: SEC-25 invite codes stored as SHA-256 hashes.
-- 0001 stored the plaintext code, so a DB read yielded usable
-- invites. The column is renamed to code_hash and existing rows are
-- REVOKED rather than converted: their plaintext was exposed at
-- rest, so they must not remain redeemable in any form. Group
-- admins issue fresh invites (256-bit code, shown once, default
-- 25 uses / 7 days, capped 1000 uses / 30 days in groups.ts).
BEGIN;

ALTER TABLE community_invites RENAME COLUMN code TO code_hash;
ALTER TABLE community_invites
  ADD CONSTRAINT community_invites_code_hash_shape
  CHECK (code_hash ~ '^[0-9a-f]{64}$') NOT VALID;
-- Pre-existing plaintext rows fail the shape check and are revoked
-- in the same transaction; NOT VALID + validate after cleanup so
-- the constraint ends up fully enforced.
-- Their plaintext was at rest in the DB, so they are deleted
-- (invalidated), not converted.
DELETE FROM community_invites WHERE code_hash !~ '^[0-9a-f]{64}$';
ALTER TABLE community_invites
  VALIDATE CONSTRAINT community_invites_code_hash_shape;
-- Unlimited invites are no longer issuable; make the DB agree.
UPDATE community_invites SET max_uses = 1000 WHERE max_uses IS NULL;
ALTER TABLE community_invites ALTER COLUMN max_uses SET NOT NULL;

COMMIT;
