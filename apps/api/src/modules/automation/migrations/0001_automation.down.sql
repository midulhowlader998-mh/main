-- Rollback for 0001_automation.sql. Pre-production only: in production, run /
-- step / audit rows are the record of what actually executed and what quota
-- was charged — disable executions with the kill-switch instead of dropping.
BEGIN;
DROP TABLE IF EXISTS automation_audit_log;
DROP TABLE IF EXISTS automation_kill_switches;
DROP TABLE IF EXISTS automation_quota_usage;
DROP TABLE IF EXISTS automation_run_steps;
DROP TABLE IF EXISTS automation_runs;
DROP TABLE IF EXISTS automation_installs;
DROP TABLE IF EXISTS automation_templates;
DROP TABLE IF EXISTS automation_workflows;
COMMIT;
