-- attendance: kill-switch history RLS classification (Wave 19).
-- 0003 is NOT edited (checksum drift would block every
-- already-applied database). 0003 added a SELECT USING (true) policy
-- (attendance_kill_switch_tenant_read) -- that is the read-only pattern for kill-switch
-- *current-state* tables, not for history. History rows carry
-- actor_id + reason for platform/ops flips; like
-- analytics/audit/exam/support/payments *_kill_switch_history, this
-- table is ENABLE+FORCE with NO policy: deny-all for the app role,
-- host/service role (BYPASSRLS) only, which is also how
-- postgres-store.js already reads/writes it (plain connection).
BEGIN;
DROP POLICY attendance_kill_switch_tenant_read ON attendance_kill_switch_history;
COMMIT;
