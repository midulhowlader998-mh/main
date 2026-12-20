-- Rollback for 0005_tenant_invite_blind.sql. Pre-production only:
-- dropping these columns makes identifier invites indistinguishable
-- from account invites again (the SEC-37 list oracle returns), so
-- revoke pending identifier invites through the service first.
BEGIN;
ALTER TABLE tenant_invites
  DROP CONSTRAINT tenant_invites_identifier_shape,
  DROP COLUMN source,
  DROP COLUMN identifier,
  DROP COLUMN blind;
COMMIT;
