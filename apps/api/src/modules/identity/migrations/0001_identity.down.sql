-- Rollback for 0001_identity.sql. Drops only identity_* tables (their
-- indexes and constraints go with them), children before the account table
-- they reference. Every up column goes with its table, including the login
-- columns lockout_level and last_failed_login_at on identity_accounts and
-- device_label on identity_sessions (login design 2.8) and the whole
-- identity_trusted_devices table (login design 7.1); no column is left
-- behind because no table survives.
-- WARNING: this deletes every account, profile, contact, session,
-- trusted-device record and token hash. There is no undo and no export
-- step in this file; whoever runs it owns having a backup first.
BEGIN;
DROP TABLE IF EXISTS identity_trusted_devices;
DROP TABLE IF EXISTS identity_verification_requests;
DROP TABLE IF EXISTS identity_backup_codes;
DROP TABLE IF EXISTS identity_recovery_tokens;
DROP TABLE IF EXISTS identity_email_verifications;
DROP TABLE IF EXISTS identity_sessions;
DROP TABLE IF EXISTS identity_contacts;
DROP TABLE IF EXISTS identity_profiles;
DROP TABLE IF EXISTS identity_accounts;
COMMIT;
