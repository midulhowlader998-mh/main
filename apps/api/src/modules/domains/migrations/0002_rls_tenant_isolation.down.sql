-- Rollback for 0002_rls_tenant_isolation.sql (domains).
-- Restores the 0001 RLS state exactly; drops no table and no data
-- except the tenant_id column this migration added to audit logs
-- (values written into it after this migration are lost on rollback).
BEGIN;

DROP POLICY domains_kill_switch_tenant_read ON domains_kill_switch;
DROP POLICY domains_reserved_names_tenant_read ON domains_reserved_names;
DROP POLICY domains_audit_log_tenant_isolation ON domains_audit_log;
DROP POLICY domains_custom_domains_tenant_isolation ON domains_custom_domains;
DROP POLICY domains_slugs_tenant_isolation ON domains_slugs;
ALTER TABLE domains_kill_switch NO FORCE ROW LEVEL SECURITY;
ALTER TABLE domains_kill_switch DISABLE ROW LEVEL SECURITY;
ALTER TABLE domains_reserved_names NO FORCE ROW LEVEL SECURITY;
ALTER TABLE domains_reserved_names DISABLE ROW LEVEL SECURITY;
ALTER TABLE domains_audit_log NO FORCE ROW LEVEL SECURITY;
ALTER TABLE domains_audit_log DISABLE ROW LEVEL SECURITY;
ALTER TABLE domains_custom_domains NO FORCE ROW LEVEL SECURITY;
ALTER TABLE domains_custom_domains DISABLE ROW LEVEL SECURITY;
ALTER TABLE domains_slugs NO FORCE ROW LEVEL SECURITY;
ALTER TABLE domains_slugs DISABLE ROW LEVEL SECURITY;

COMMIT;
