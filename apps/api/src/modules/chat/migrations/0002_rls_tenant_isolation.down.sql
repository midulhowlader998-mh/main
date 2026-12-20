-- Rollback for 0002_rls_tenant_isolation.sql (chat).
-- Restores the 0001 RLS state exactly; drops no table and no data
-- except the tenant_id column this migration added to audit logs
-- (values written into it after this migration are lost on rollback).
BEGIN;

DROP POLICY chat_kill_switches_tenant_read ON chat_kill_switches;
ALTER TABLE chat_kill_switches NO FORCE ROW LEVEL SECURITY;
ALTER TABLE chat_kill_switches DISABLE ROW LEVEL SECURITY;
ALTER TABLE chat_audit_events NO FORCE ROW LEVEL SECURITY;
ALTER TABLE chat_sender_holds NO FORCE ROW LEVEL SECURITY;
ALTER TABLE chat_reports NO FORCE ROW LEVEL SECURITY;
ALTER TABLE chat_blocks NO FORCE ROW LEVEL SECURITY;
ALTER TABLE chat_read_receipts NO FORCE ROW LEVEL SECURITY;
ALTER TABLE chat_reactions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE chat_messages NO FORCE ROW LEVEL SECURITY;
ALTER TABLE chat_participants NO FORCE ROW LEVEL SECURITY;
ALTER TABLE chat_conversations NO FORCE ROW LEVEL SECURITY;

COMMIT;
