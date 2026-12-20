-- Rollback for 0002_rls_tenant_isolation.sql (automation).
-- Restores the 0001 RLS state exactly; drops no table and no data
-- except the tenant_id column this migration added to audit logs
-- (values written into it after this migration are lost on rollback).
BEGIN;

DROP POLICY automation_kill_switches_tenant_read ON automation_kill_switches;
DROP POLICY automation_templates_tenant_delete ON automation_templates;
DROP POLICY automation_templates_tenant_update ON automation_templates;
DROP POLICY automation_templates_tenant_write ON automation_templates;
DROP POLICY automation_templates_tenant_select ON automation_templates;
DROP POLICY automation_audit_log_tenant_isolation ON automation_audit_log;
ALTER TABLE automation_kill_switches NO FORCE ROW LEVEL SECURITY;
ALTER TABLE automation_kill_switches DISABLE ROW LEVEL SECURITY;
CREATE POLICY automation_template_visibility ON automation_templates
  USING (status = 'approved' OR author_tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (author_tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE automation_templates NO FORCE ROW LEVEL SECURITY;
ALTER TABLE automation_audit_log NO FORCE ROW LEVEL SECURITY;
ALTER TABLE automation_audit_log DISABLE ROW LEVEL SECURITY;
ALTER TABLE automation_quota_usage NO FORCE ROW LEVEL SECURITY;
ALTER TABLE automation_run_steps NO FORCE ROW LEVEL SECURITY;
ALTER TABLE automation_runs NO FORCE ROW LEVEL SECURITY;
ALTER TABLE automation_installs NO FORCE ROW LEVEL SECURITY;
ALTER TABLE automation_workflows NO FORCE ROW LEVEL SECURITY;
DROP INDEX IF EXISTS automation_audit_log_tenant_idx;
ALTER TABLE automation_audit_log DROP COLUMN IF EXISTS tenant_id;

COMMIT;
