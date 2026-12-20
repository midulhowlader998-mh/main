-- Rollback for 0002_rls_tenant_isolation.sql (institution).
-- Restores the 0001 RLS state exactly; drops no table and no data
-- except the tenant_id column this migration added to audit logs
-- (values written into it after this migration are lost on rollback).
BEGIN;

DROP POLICY institution_kill_switch_tenant_read ON institution_kill_switch;
ALTER TABLE institution_kill_switch NO FORCE ROW LEVEL SECURITY;
ALTER TABLE institution_kill_switch DISABLE ROW LEVEL SECURITY;

COMMIT;
