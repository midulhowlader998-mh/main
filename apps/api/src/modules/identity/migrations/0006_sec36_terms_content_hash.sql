-- SEC-36 (Wave 25): terms content pinning + named placeholder consent.
--
-- Until now a version with any content_ref string counted as real
-- terms, and acceptance rows carried only a placeholder boolean.
-- This migration adds the SHA-256 pin for the approved text and
-- names each acceptance for what it is. It invents no legal text:
-- the seeded v1 stays a placeholder (content_ref/content_hash NULL)
-- and every existing acceptance of it backfills honestly as
-- 'placeholder-consent'. A real version is an operator action:
-- register content_ref + content_hash, verify the content hashes
-- to the pin, then make it effective as a NEW version — placeholder
-- acceptances never count toward it (re-consent required).
--
-- Operator note: any pre-existing row with placeholder = false has
-- no hash pin yet. The registry refuses to restore such a row
-- (fail-closed) until the operator backfills content_hash with the
-- sha256 of the approved text at content_ref and sets
-- content_verified only after checking the bytes match.
BEGIN;

ALTER TABLE platform_terms_versions
  ADD COLUMN IF NOT EXISTS content_hash TEXT,
  ADD COLUMN IF NOT EXISTS content_verified BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE platform_terms_acceptances
  ADD COLUMN IF NOT EXISTS consent_kind TEXT,
  ADD COLUMN IF NOT EXISTS content_hash TEXT;

-- Backfill from the stored placeholder flag, never upgrading a
-- placeholder acceptance into terms-consent.
UPDATE platform_terms_acceptances
   SET consent_kind = CASE WHEN placeholder
                           THEN 'placeholder-consent'
                           ELSE 'terms-consent' END
 WHERE consent_kind IS NULL;

ALTER TABLE platform_terms_acceptances
  ALTER COLUMN consent_kind SET DEFAULT 'placeholder-consent',
  ALTER COLUMN consent_kind SET NOT NULL;

-- The 0005 unnamed CHECK (placeholder OR content_ref IS NOT NULL)
-- stays; the named constraints below are strictly stronger.
ALTER TABLE platform_terms_versions
  ADD CONSTRAINT platform_terms_versions_content_pin CHECK (
    (placeholder AND content_ref IS NULL AND content_hash IS NULL
       AND NOT content_verified)
    OR (NOT placeholder AND content_ref IS NOT NULL
        AND content_hash IS NOT NULL)
  ),
  ADD CONSTRAINT platform_terms_versions_hash_shape CHECK (
    content_hash IS NULL OR content_hash ~ '^sha256:[0-9a-f]{64}$'
  );

ALTER TABLE platform_terms_acceptances
  ADD CONSTRAINT platform_terms_acceptances_consent_kind CHECK (
    consent_kind IN ('placeholder-consent', 'terms-consent')
  ),
  ADD CONSTRAINT platform_terms_acceptances_kind_matches CHECK (
    (placeholder AND consent_kind = 'placeholder-consent'
       AND content_hash IS NULL)
    OR (NOT placeholder AND consent_kind = 'terms-consent')
  ),
  ADD CONSTRAINT platform_terms_acceptances_hash_shape CHECK (
    content_hash IS NULL OR content_hash ~ '^sha256:[0-9a-f]{64}$'
  );

COMMIT;
