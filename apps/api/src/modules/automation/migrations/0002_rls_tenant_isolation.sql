-- automation: tenant row-level security expansion (PostgreSQL).
-- Wave 14 (SEC-13): RLS expansion. 0001 is NOT edited (checksum drift
-- would block every already-applied database); this migration adds
-- FORCE /
-- policies on top. Contract: the app connects as a NON-OWNER role
-- without BYPASSRLS and sets app.tenant_id per transaction
-- (packages/db withTenant). FORCE also binds the table owner, so
-- pre-context / platform / ops flows named below must use a separate
-- service role with BYPASSRLS -- if that role does not exist yet, those
-- flows fail closed instead of leaking. Unset app.tenant_id matches no
-- tenant row (NULLIF), it never matches all rows.
--
-- FORCE the tenant tables from 0001 and REPLACE the template policy:
-- its all-command USING (approved OR author) with WITH CHECK (author)
-- let another tenant UPDATE an approved template and reassign it to
-- itself. Split policies keep approved-readable / author-writable
-- without the steal. Kill switches are
-- platform state: app role may read, never write. Audit rows gain
-- tenant_id (NULL = platform event, service role only).
BEGIN;

ALTER TABLE automation_audit_log ADD COLUMN tenant_id TEXT;
CREATE INDEX automation_audit_log_tenant_idx ON automation_audit_log (tenant_id, created_at);
-- Adapter contract: audit inserts in a tenant transaction MUST set
-- tenant_id to that tenant; NULL is reserved for platform events
-- written by the service role and is invisible to the app role.

ALTER TABLE automation_workflows FORCE ROW LEVEL SECURITY;
ALTER TABLE automation_installs FORCE ROW LEVEL SECURITY;
ALTER TABLE automation_runs FORCE ROW LEVEL SECURITY;
ALTER TABLE automation_run_steps FORCE ROW LEVEL SECURITY;
ALTER TABLE automation_quota_usage FORCE ROW LEVEL SECURITY;

ALTER TABLE automation_audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE automation_audit_log FORCE ROW LEVEL SECURITY;
CREATE POLICY automation_audit_log_tenant_isolation ON automation_audit_log
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER TABLE automation_templates FORCE ROW LEVEL SECURITY;
DROP POLICY automation_template_visibility ON automation_templates;
CREATE POLICY automation_templates_tenant_select ON automation_templates FOR SELECT
  USING (status = 'approved' OR author_tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
CREATE POLICY automation_templates_tenant_write ON automation_templates FOR INSERT
  WITH CHECK (author_tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
CREATE POLICY automation_templates_tenant_update ON automation_templates FOR UPDATE
  USING (author_tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (author_tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
CREATE POLICY automation_templates_tenant_delete ON automation_templates FOR DELETE
  USING (author_tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER TABLE automation_kill_switches ENABLE ROW LEVEL SECURITY;
ALTER TABLE automation_kill_switches FORCE ROW LEVEL SECURITY;
CREATE POLICY automation_kill_switches_tenant_read ON automation_kill_switches FOR SELECT
  USING (true);
-- No INSERT/UPDATE/DELETE policy on automation_kill_switches: app-role writes are
-- denied; platform/ops writes use the service role.

COMMIT;
