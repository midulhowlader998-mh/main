-- Rollback for 0002_rls_tenant_isolation.sql (notifications).
-- Restores the 0001 RLS state exactly; drops no table and no data
-- except the tenant_id column this migration added to audit logs
-- (values written into it after this migration are lost on rollback).
BEGIN;

DROP POLICY notification_kill_switches_tenant_read ON notification_kill_switches;
ALTER TABLE notification_kill_switches NO FORCE ROW LEVEL SECURITY;
ALTER TABLE notification_kill_switches DISABLE ROW LEVEL SECURITY;
ALTER TABLE notification_attempts NO FORCE ROW LEVEL SECURITY;
ALTER TABLE notification_deliveries NO FORCE ROW LEVEL SECURITY;
ALTER TABLE notifications NO FORCE ROW LEVEL SECURITY;
ALTER TABLE notification_preferences NO FORCE ROW LEVEL SECURITY;

COMMIT;
