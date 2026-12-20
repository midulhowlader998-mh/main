-- files: PG adapter gap (PostgreSQL). Wave 16.
-- Signed links are stateless HMAC tokens; 0001 persists only
-- revocations/redemptions. That loses two things on restart: which
-- jtis belong to a file (revokeAllForFile on quarantine/delete
-- would miss links issued before the restart) and each link's
-- max_downloads (redemption counting cannot enforce the cap
-- atomically). Record issued links (metadata only, never the token
-- or signing secret) so both survive.
BEGIN;

CREATE TABLE files_issued_links (
  jti           text PRIMARY KEY,
  tenant_id     text NOT NULL,
  file_id       text NOT NULL REFERENCES files_files(id),
  purpose       text NOT NULL CHECK (purpose IN ('download','preview')),
  max_downloads integer CHECK (max_downloads IS NULL OR max_downloads >= 1),
  expires_at    timestamptz NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX files_issued_links_file ON files_issued_links (tenant_id, file_id);

ALTER TABLE files_issued_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE files_issued_links FORCE ROW LEVEL SECURITY;
CREATE POLICY files_tenant_isolation ON files_issued_links
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));

COMMIT;
