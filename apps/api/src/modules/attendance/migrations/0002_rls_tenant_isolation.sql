-- attendance: tenant row-level security expansion (PostgreSQL).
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
-- scope_id IS the tenant id (routes.js forces scopeId to the bound
-- tenant). Slots inherit through their routine, records through
-- their session.
BEGIN;

ALTER TABLE attendance_audit_log ADD COLUMN tenant_id TEXT;
CREATE INDEX attendance_audit_log_tenant_idx ON attendance_audit_log (tenant_id, created_at);
-- Adapter contract: audit inserts in a tenant transaction MUST set
-- tenant_id to that tenant; NULL is reserved for platform events
-- written by the service role and is invisible to the app role.

ALTER TABLE attendance_routines ENABLE ROW LEVEL SECURITY;
ALTER TABLE attendance_routines FORCE ROW LEVEL SECURITY;
CREATE POLICY attendance_routines_tenant_isolation ON attendance_routines
  USING (scope_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (scope_id = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER TABLE attendance_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE attendance_members FORCE ROW LEVEL SECURITY;
CREATE POLICY attendance_members_tenant_isolation ON attendance_members
  USING (scope_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (scope_id = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER TABLE attendance_leave ENABLE ROW LEVEL SECURITY;
ALTER TABLE attendance_leave FORCE ROW LEVEL SECURITY;
CREATE POLICY attendance_leave_tenant_isolation ON attendance_leave
  USING (scope_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (scope_id = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER TABLE attendance_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE attendance_sessions FORCE ROW LEVEL SECURITY;
CREATE POLICY attendance_sessions_tenant_isolation ON attendance_sessions
  USING (scope_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (scope_id = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER TABLE attendance_slots ENABLE ROW LEVEL SECURITY;
ALTER TABLE attendance_slots FORCE ROW LEVEL SECURITY;
CREATE POLICY attendance_slots_tenant_isolation ON attendance_slots
  USING (EXISTS (SELECT 1 FROM attendance_routines r WHERE r.id = routine_id AND r.scope_id = NULLIF(current_setting('app.tenant_id', true), '')))
  WITH CHECK (EXISTS (SELECT 1 FROM attendance_routines r WHERE r.id = routine_id AND r.scope_id = NULLIF(current_setting('app.tenant_id', true), '')));
ALTER TABLE attendance_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE attendance_records FORCE ROW LEVEL SECURITY;
CREATE POLICY attendance_records_tenant_isolation ON attendance_records
  USING (EXISTS (SELECT 1 FROM attendance_sessions s WHERE s.id = session_id AND s.scope_id = NULLIF(current_setting('app.tenant_id', true), '')))
  WITH CHECK (EXISTS (SELECT 1 FROM attendance_sessions s WHERE s.id = session_id AND s.scope_id = NULLIF(current_setting('app.tenant_id', true), '')));
ALTER TABLE attendance_audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE attendance_audit_log FORCE ROW LEVEL SECURITY;
CREATE POLICY attendance_audit_log_tenant_isolation ON attendance_audit_log
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));

COMMIT;
