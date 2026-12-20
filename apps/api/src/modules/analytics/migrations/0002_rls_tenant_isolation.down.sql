-- Rollback for 0002_rls_tenant_isolation.sql (analytics).
-- Restores the 0001 RLS state exactly; drops no table and no data
-- except the tenant_id column this migration added to audit logs
-- (values written into it after this migration are lost on rollback).
BEGIN;

ALTER TABLE analytics_kill_switch_history NO FORCE ROW LEVEL SECURITY;
ALTER TABLE analytics_kill_switch_history DISABLE ROW LEVEL SECURITY;

COMMIT;
