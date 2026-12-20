-- support: tenant row-level security expansion (PostgreSQL).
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
-- FORCE the six tenant tables from 0001, scope the audit log
-- (tenant_id NULL = platform event, service role only). Kill-switch
-- history is ops state: deny-all for the app role.
BEGIN;

ALTER TABLE support_sla_policies FORCE ROW LEVEL SECURITY;
ALTER TABLE support_tickets FORCE ROW LEVEL SECURITY;
ALTER TABLE support_macros FORCE ROW LEVEL SECURITY;
ALTER TABLE support_messages FORCE ROW LEVEL SECURITY;
ALTER TABLE support_csat FORCE ROW LEVEL SECURITY;
ALTER TABLE support_events FORCE ROW LEVEL SECURITY;

ALTER TABLE support_audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_audit_log FORCE ROW LEVEL SECURITY;
CREATE POLICY support_audit_log_tenant_isolation ON support_audit_log
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER TABLE support_kill_switch_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_kill_switch_history FORCE ROW LEVEL SECURITY;
-- No policy on support_kill_switch_history at all: deny-all for the app role (and the
-- owner, via FORCE). Service role with BYPASSRLS only.

COMMIT;
