-- Rollback for 0003_subdomain_requests_attempts.sql (domains).
-- Drops only the two tables this migration created, in reverse order.
-- Idempotency/attempt history in them is lost on rollback; slug
-- records in domains_slugs are untouched.
BEGIN;

DROP POLICY domains_subdomain_attempts_tenant_isolation
  ON domains_subdomain_attempts;
ALTER TABLE domains_subdomain_attempts NO FORCE ROW LEVEL SECURITY;
ALTER TABLE domains_subdomain_attempts DISABLE ROW LEVEL SECURITY;
DROP TABLE domains_subdomain_attempts;

DROP POLICY domains_subdomain_requests_tenant_isolation
  ON domains_subdomain_requests;
ALTER TABLE domains_subdomain_requests NO FORCE ROW LEVEL SECURITY;
ALTER TABLE domains_subdomain_requests DISABLE ROW LEVEL SECURITY;
DROP TABLE domains_subdomain_requests;

COMMIT;
