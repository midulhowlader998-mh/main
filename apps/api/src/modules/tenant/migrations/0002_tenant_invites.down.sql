-- Rollback for 0002_tenant_invites.sql. Pre-production only: dropping
-- this table destroys every pending invitation (memberships themselves
-- are untouched). Revoke/expire invites through the service instead.
BEGIN;
DROP TABLE IF EXISTS tenant_invites;
COMMIT;
