-- tenant: tenant row-level security expansion (PostgreSQL).
-- Numbered 0003: 0002 in this module is the concurrent PG-adapter migration.
-- Wave 14 (SEC-13): RLS expansion. 0001 is NOT edited (checksum drift
-- would block every already-applied database); this migration adds
-- FORCE /
-- policies on top. Contract: the app connects as a NON-OWNER role
-- without BYPASSRLS and sets app.tenant_id per transaction
-- (packages/db withTenant). FORCE also binds the table owner, so
-- pre-context / platform / ops flows named below must use a separate
-- service role with BYPASSRLS -- if that role does not exist yet, those
-- flows fail closed instead of leaking. Unset app.tenant_id matches no
-- tenant row (NULLIF), it never matches all rows.
--
-- FORCE the tables from 0001/0002 (incl. tenant_invites) so even the
-- table owner is subject to
-- the tenant policy. Pre-context flows (create, slug availability,
-- host resolution, list-my-tenants, membership proof) therefore run
-- on the service role with BYPASSRLS, never on the app role -- see
-- docs/security/WAVE14-RLS-AND-PUSH-SCAN.md.
BEGIN;

ALTER TABLE tenant_tenants FORCE ROW LEVEL SECURITY;
ALTER TABLE tenant_memberships FORCE ROW LEVEL SECURITY;
ALTER TABLE tenant_invites FORCE ROW LEVEL SECURITY;


COMMIT;
