-- Rollback for 0002_rls_tenant_isolation.sql (support).
-- Restores the 0001 RLS state exactly; drops no table and no data
-- except the tenant_id column this migration added to audit logs
-- (values written into it after this migration are lost on rollback).
BEGIN;

DROP POLICY support_audit_log_tenant_isolation ON support_audit_log;
ALTER TABLE support_kill_switch_history NO FORCE ROW LEVEL SECURITY;
ALTER TABLE support_kill_switch_history DISABLE ROW LEVEL SECURITY;
ALTER TABLE support_audit_log NO FORCE ROW LEVEL SECURITY;
ALTER TABLE support_audit_log DISABLE ROW LEVEL SECURITY;
ALTER TABLE support_events NO FORCE ROW LEVEL SECURITY;
ALTER TABLE support_csat NO FORCE ROW LEVEL SECURITY;
ALTER TABLE support_messages NO FORCE ROW LEVEL SECURITY;
ALTER TABLE support_macros NO FORCE ROW LEVEL SECURITY;
ALTER TABLE support_tickets NO FORCE ROW LEVEL SECURITY;
ALTER TABLE support_sla_policies NO FORCE ROW LEVEL SECURITY;

COMMIT;
