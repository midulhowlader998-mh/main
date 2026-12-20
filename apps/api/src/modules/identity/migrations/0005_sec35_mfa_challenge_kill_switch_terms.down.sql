-- Rollback for 0005_sec35_mfa_challenge_kill_switch_terms.sql
-- (identity): drops only what it created, children first. MFA login
-- falls back to the pre-SEC-35 shape only if the code is rolled back
-- too; kill-switch state falls back to in-memory defaults; terms
-- acceptance history is lost with its table (export it first if it
-- must survive a rollback).
BEGIN;
DROP TABLE IF EXISTS platform_terms_acceptances;
DROP TABLE IF EXISTS platform_terms_versions;
DROP TABLE IF EXISTS identity_kill_switch_history;
DROP TABLE IF EXISTS identity_mfa_challenges;
COMMIT;
