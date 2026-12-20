-- Rollback for 0001_tenant.sql. Pre-production only: in production these
-- rows ARE the tenant registry and every membership; dropping them
-- orphans all tenant-scoped data in every other module. Close tenants
-- through the service instead.
BEGIN;
DROP TABLE IF EXISTS tenant_memberships;
DROP TABLE IF EXISTS tenant_tenants;
DROP FUNCTION IF EXISTS tenant_guard_last_owner();
DROP FUNCTION IF EXISTS tenant_guard_membership_insert();
COMMIT;
