-- notifications: tenant row-level security expansion (PostgreSQL).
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
-- FORCE the four tenant tables from 0001. Kill switches are
-- platform state: app role may read, never write.
BEGIN;

ALTER TABLE notification_preferences FORCE ROW LEVEL SECURITY;
ALTER TABLE notifications FORCE ROW LEVEL SECURITY;
ALTER TABLE notification_deliveries FORCE ROW LEVEL SECURITY;
ALTER TABLE notification_attempts FORCE ROW LEVEL SECURITY;

ALTER TABLE notification_kill_switches ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_kill_switches FORCE ROW LEVEL SECURITY;
CREATE POLICY notification_kill_switches_tenant_read ON notification_kill_switches FOR SELECT
  USING (true);
-- No INSERT/UPDATE/DELETE policy on notification_kill_switches: app-role writes are
-- denied; platform/ops writes use the service role.

COMMIT;
