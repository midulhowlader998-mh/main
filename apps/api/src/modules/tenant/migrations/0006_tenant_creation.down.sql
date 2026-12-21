-- Rollback for 0006_tenant_creation.sql. Pre-production only: dropping
-- these tables loses idempotency records (a retry could then create a
-- duplicate tenant), the attempt log, settings seeds and creation
-- audit outbox rows. Tenants and memberships themselves are untouched.
BEGIN;
DROP TRIGGER tenant_tenants_creator_immutable ON tenant_tenants;
DROP FUNCTION tenant_guard_creator_immutable();
DROP TABLE tenant_creation_audit_outbox;
DROP TABLE tenant_creation_attempts;
DROP TABLE tenant_creation_requests;
DROP TABLE tenant_settings;
COMMIT;
