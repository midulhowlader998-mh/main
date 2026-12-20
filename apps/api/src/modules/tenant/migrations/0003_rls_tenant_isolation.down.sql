-- Rollback for 0003_rls_tenant_isolation.sql (tenant).
-- Restores the 0001 RLS state exactly; drops no table and no data
-- except the tenant_id column this migration added to audit logs
-- (values written into it after this migration are lost on rollback).
BEGIN;

ALTER TABLE tenant_invites NO FORCE ROW LEVEL SECURITY;
ALTER TABLE tenant_memberships NO FORCE ROW LEVEL SECURITY;
ALTER TABLE tenant_tenants NO FORCE ROW LEVEL SECURITY;

COMMIT;
