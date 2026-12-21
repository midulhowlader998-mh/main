-- Rollback for 0007_passkey.sql. Pre-production only: dropping these
-- tables destroys every registered passkey credential and outstanding
-- challenge, so all passkey sign-in stops and users fall back to
-- password login. Never run this over live credentials without
-- accepting that loss.
BEGIN;

DROP TABLE identity_webauthn_challenges;
DROP TABLE identity_passkey_credentials;
DROP TABLE identity_passkey_user_handles;

COMMIT;
