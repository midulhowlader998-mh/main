-- Rollback for 0002_rls_tenant_isolation.sql (language).
-- Restores the 0001 RLS state exactly; drops no table and no data
-- except the tenant_id column this migration added to audit logs
-- (values written into it after this migration are lost on rollback).
BEGIN;

DROP POLICY language_kill_switches_tenant_read ON language_kill_switches;
ALTER TABLE language_kill_switches NO FORCE ROW LEVEL SECURITY;
ALTER TABLE language_kill_switches DISABLE ROW LEVEL SECURITY;
ALTER TABLE language_events NO FORCE ROW LEVEL SECURITY;
ALTER TABLE language_attempts NO FORCE ROW LEVEL SECURITY;
ALTER TABLE language_drills NO FORCE ROW LEVEL SECURITY;
ALTER TABLE language_cards NO FORCE ROW LEVEL SECURITY;
ALTER TABLE language_frames NO FORCE ROW LEVEL SECURITY;
ALTER TABLE language_vocab NO FORCE ROW LEVEL SECURITY;
ALTER TABLE language_enrollments NO FORCE ROW LEVEL SECURITY;

COMMIT;
