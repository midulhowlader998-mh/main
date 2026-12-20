-- Rollback for 0002_rls_tenant_isolation.sql (attendance).
-- Restores the 0001 RLS state exactly; drops no table and no data
-- except the tenant_id column this migration added to audit logs
-- (values written into it after this migration are lost on rollback).
BEGIN;

DROP POLICY attendance_audit_log_tenant_isolation ON attendance_audit_log;
DROP POLICY attendance_records_tenant_isolation ON attendance_records;
DROP POLICY attendance_slots_tenant_isolation ON attendance_slots;
DROP POLICY attendance_sessions_tenant_isolation ON attendance_sessions;
DROP POLICY attendance_leave_tenant_isolation ON attendance_leave;
DROP POLICY attendance_members_tenant_isolation ON attendance_members;
DROP POLICY attendance_routines_tenant_isolation ON attendance_routines;
ALTER TABLE attendance_audit_log NO FORCE ROW LEVEL SECURITY;
ALTER TABLE attendance_audit_log DISABLE ROW LEVEL SECURITY;
ALTER TABLE attendance_records NO FORCE ROW LEVEL SECURITY;
ALTER TABLE attendance_records DISABLE ROW LEVEL SECURITY;
ALTER TABLE attendance_slots NO FORCE ROW LEVEL SECURITY;
ALTER TABLE attendance_slots DISABLE ROW LEVEL SECURITY;
ALTER TABLE attendance_sessions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE attendance_sessions DISABLE ROW LEVEL SECURITY;
ALTER TABLE attendance_leave NO FORCE ROW LEVEL SECURITY;
ALTER TABLE attendance_leave DISABLE ROW LEVEL SECURITY;
ALTER TABLE attendance_members NO FORCE ROW LEVEL SECURITY;
ALTER TABLE attendance_members DISABLE ROW LEVEL SECURITY;
ALTER TABLE attendance_routines NO FORCE ROW LEVEL SECURITY;
ALTER TABLE attendance_routines DISABLE ROW LEVEL SECURITY;
DROP INDEX IF EXISTS attendance_audit_log_tenant_idx;
ALTER TABLE attendance_audit_log DROP COLUMN IF EXISTS tenant_id;

COMMIT;
