-- domains: tenant row-level security expansion (PostgreSQL).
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
-- Slugs/custom domains belong to one tenant. Host resolution and
-- slug-availability across tenants are pre-context service-role
-- flows (like tenant host resolution); a tenant-context claim that
-- collides surfaces as the slug unique violation, which the adapter
-- maps to SLUG_TAKEN. Reserved names are a public list: read-only.
-- Audit rows with tenant_id NULL are platform events (service role).
BEGIN;

ALTER TABLE domains_slugs ENABLE ROW LEVEL SECURITY;
ALTER TABLE domains_slugs FORCE ROW LEVEL SECURITY;
CREATE POLICY domains_slugs_tenant_isolation ON domains_slugs
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER TABLE domains_custom_domains ENABLE ROW LEVEL SECURITY;
ALTER TABLE domains_custom_domains FORCE ROW LEVEL SECURITY;
CREATE POLICY domains_custom_domains_tenant_isolation ON domains_custom_domains
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER TABLE domains_audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE domains_audit_log FORCE ROW LEVEL SECURITY;
CREATE POLICY domains_audit_log_tenant_isolation ON domains_audit_log
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER TABLE domains_reserved_names ENABLE ROW LEVEL SECURITY;
ALTER TABLE domains_reserved_names FORCE ROW LEVEL SECURITY;
CREATE POLICY domains_reserved_names_tenant_read ON domains_reserved_names FOR SELECT
  USING (true);
-- No INSERT/UPDATE/DELETE policy on domains_reserved_names: app-role writes are
-- denied; platform/ops writes use the service role.
ALTER TABLE domains_kill_switch ENABLE ROW LEVEL SECURITY;
ALTER TABLE domains_kill_switch FORCE ROW LEVEL SECURITY;
CREATE POLICY domains_kill_switch_tenant_read ON domains_kill_switch FOR SELECT
  USING (true);
-- No INSERT/UPDATE/DELETE policy on domains_kill_switch: app-role writes are
-- denied; platform/ops writes use the service role.

COMMIT;
