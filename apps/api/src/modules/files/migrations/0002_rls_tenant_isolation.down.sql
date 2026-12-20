-- Rollback for 0002_rls_tenant_isolation.sql (files).
-- Restores the 0001 RLS state exactly; drops no table and no data
-- except the tenant_id column this migration added to audit logs
-- (values written into it after this migration are lost on rollback).
BEGIN;

DROP POLICY files_kill_switches_tenant_read ON files_kill_switches;
DROP POLICY files_audit_log_tenant_isolation ON files_audit_log;
ALTER TABLE files_kill_switches NO FORCE ROW LEVEL SECURITY;
ALTER TABLE files_kill_switches DISABLE ROW LEVEL SECURITY;
ALTER TABLE files_audit_log NO FORCE ROW LEVEL SECURITY;
ALTER TABLE files_audit_log DISABLE ROW LEVEL SECURITY;
ALTER TABLE files_link_redemptions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE files_link_revocations NO FORCE ROW LEVEL SECURITY;
ALTER TABLE files_quota_usage NO FORCE ROW LEVEL SECURITY;
ALTER TABLE files_files NO FORCE ROW LEVEL SECURITY;

COMMIT;
