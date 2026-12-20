-- Rollback for 0001_sso_up.sql. Drops only sso_* tables.
-- WARNING: dropping sso_tokens/sso_authorization_codes invalidates every
-- live third-party session immediately (which is also the emergency use).
BEGIN;
DROP TABLE IF EXISTS sso_audit_log;
DROP TABLE IF EXISTS sso_tokens;
DROP TABLE IF EXISTS sso_consents;
DROP TABLE IF EXISTS sso_authorization_codes;
DROP TABLE IF EXISTS sso_clients;
COMMIT;
