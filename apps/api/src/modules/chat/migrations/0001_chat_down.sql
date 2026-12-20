-- Rollback for 0001_chat_up.sql. Pre-production only: in production,
-- messages/reports/audit rows are the record proving what was sent,
-- held, reported and moderated — disable chat with the kill-switch
-- instead of dropping them.
BEGIN;
DROP TABLE IF EXISTS chat_kill_switches;
DROP TABLE IF EXISTS chat_audit_events;
DROP TABLE IF EXISTS chat_sender_holds;
DROP TABLE IF EXISTS chat_reports;
DROP TABLE IF EXISTS chat_blocks;
DROP TABLE IF EXISTS chat_read_receipts;
DROP TABLE IF EXISTS chat_reactions;
DROP TABLE IF EXISTS chat_messages;
DROP TABLE IF EXISTS chat_participants;
DROP TABLE IF EXISTS chat_conversations;
COMMIT;
