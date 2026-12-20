-- Rollback for 0001_miniapps.sql. WARNING: drops installs, consent history
-- and the audit log. Pre-production only; in production use the platform
-- kill-switch instead of dropping records.
BEGIN;
DROP TABLE IF EXISTS miniapps_audit_log;
DROP TABLE IF EXISTS miniapps_platform_kill_switch;
DROP TABLE IF EXISTS miniapps_consent_history;
DROP TABLE IF EXISTS miniapps_installs;
ALTER TABLE IF EXISTS miniapps_apps DROP CONSTRAINT IF EXISTS miniapps_current_version_fk;
DROP TABLE IF EXISTS miniapps_versions;
DROP TABLE IF EXISTS miniapps_apps;
COMMIT;
