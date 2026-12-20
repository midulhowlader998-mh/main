-- Rollback for 0001_support.sql. Drops only support_* objects.
-- WARNING: this permanently deletes all tickets, messages, macros and
-- CSAT ratings. Export first if any of it must be kept.
BEGIN;
DROP TABLE IF EXISTS support_audit_log;
DROP TABLE IF EXISTS support_kill_switch_history;
DROP TABLE IF EXISTS support_events;
DROP TABLE IF EXISTS support_csat;
DROP TABLE IF EXISTS support_messages;
DROP TABLE IF EXISTS support_macros;
DROP TABLE IF EXISTS support_tickets;
DROP TABLE IF EXISTS support_sla_policies;
DROP FUNCTION IF EXISTS support_events_append_only();
COMMIT;
