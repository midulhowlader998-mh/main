-- Down migration for 0001_files.sql. Drops files-module tables only.
-- WARNING: this deletes file metadata/quota/audit state; bytes in host object
-- storage are NOT deleted by this script and must be purged separately.
BEGIN;
DROP TABLE IF EXISTS files_link_redemptions;
DROP TABLE IF EXISTS files_link_revocations;
DROP TABLE IF EXISTS files_audit_log;
DROP TABLE IF EXISTS files_kill_switches;
DROP TABLE IF EXISTS files_quota_usage;
DROP TABLE IF EXISTS files_files;
COMMIT;
