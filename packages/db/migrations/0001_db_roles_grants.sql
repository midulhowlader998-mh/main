-- Wave 21 (SEC-13 tail): database roles + grants + shared rate-limit
-- buckets. Until now every RLS migration assumed "the app connects as
-- a NON-OWNER role without BYPASSRLS" and "a separate service role
-- with BYPASSRLS", but no migration created those roles or granted
-- anything — the contract existed only in comments.
--
-- Roles are NOLOGIN group roles. No password ever appears in a
-- migration: ops creates login users out of band and grants
-- membership, e.g.
--   CREATE ROLE main_app_login LOGIN PASSWORD '<from secret store>';
--   GRANT main_app TO main_app_login;
--   CREATE ROLE main_service_login LOGIN PASSWORD '<from secret store>';
--   GRANT main_service TO main_service_login;
-- BYPASSRLS is a role attribute, not inherited through membership:
-- the service connection must SET ROLE main_service (or ops gives
-- the login role BYPASSRLS directly). The app connection must never
-- SET ROLE main_service.
--
-- Apply order: AFTER all module migrations (scope per module), as
-- the migration owner / a superuser (creating a BYPASSRLS role
-- requires superuser; on managed PostgreSQL use the provider's
-- admin role — if the provider refuses BYPASSRLS, this migration
-- fails honestly instead of pretending isolation exists). Re-running
-- is safe: role creation is guarded, ALTER ROLE re-asserts the
-- attributes, grants/revokes are idempotent. Default privileges are
-- recorded for the role running this migration, so future tables
-- created by that same migration owner inherit the grants; if the
-- migration owner changes, re-run this file as the new owner.
--
-- What each role may do:
--   main_migrator  DDL owner group: CREATE on schema public. Owns
--                  nothing by itself; tables stay owned by the login
--                  role that ran the module migrations.
--   main_app       SELECT/INSERT/UPDATE/DELETE on all tables,
--                  USAGE/SELECT on sequences. RLS (ENABLE+FORCE +
--                  policies, deny-all where no policy) is what
--                  scopes rows; grants alone never widen a policy.
--                  No UPDATE/DELETE on audit tables (append-only),
--                  no access to schema_migrations.
--   main_service   Same DML grants + BYPASSRLS for cross-tenant
--                  hydrate/sweeps and deny-all tables (kill-switch
--                  history, webhook dedupe). No schema_migrations.
--   PUBLIC         Nothing: schema CREATE and all table/sequence
--                  privileges revoked.
BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'main_migrator') THEN
    CREATE ROLE main_migrator NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'main_app') THEN
    CREATE ROLE main_app NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'main_service') THEN
    CREATE ROLE main_service NOLOGIN;
  END IF;
END $$;

-- Re-assert least-privilege attributes even if a role pre-existed
-- with wider powers (a pre-existing main_app with SUPERUSER would
-- silently void every RLS policy in the fleet).
ALTER ROLE main_migrator NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
  NOREPLICATION NOBYPASSRLS;
ALTER ROLE main_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
  NOREPLICATION NOBYPASSRLS;
ALTER ROLE main_service NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
  NOREPLICATION BYPASSRLS;

-- Shared rate-limit counters (server rate-limit.js
-- createPostgresRateLimitStore). Platform table, no tenant column:
-- bucket_key is a SHA-256 of the logical key (IP/account/email are
-- never stored raw). No RLS: access is grant-scoped to app/service
-- only and PUBLIC is revoked below; a compromised app role could
-- reset its own counters, which is why the app login must still be
-- treated as a credential, not a public identity.
CREATE TABLE IF NOT EXISTS rate_limit_buckets (
  bucket_key   text NOT NULL CHECK (bucket_key ~ '^[0-9a-f]{64}$'),
  window_start timestamptz NOT NULL,
  hit_count    integer NOT NULL CHECK (hit_count >= 1),
  reset_at     timestamptz NOT NULL,
  PRIMARY KEY (bucket_key, window_start)
);
CREATE INDEX IF NOT EXISTS rate_limit_buckets_reset_at_idx
  ON rate_limit_buckets (reset_at);

-- Schema: PUBLIC loses CREATE (PostgreSQL <15 default) and USAGE is
-- explicit per role.
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO main_app, main_service;
GRANT USAGE, CREATE ON SCHEMA public TO main_migrator;

-- Existing objects.
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public
  TO main_app, main_service;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public
  TO main_app, main_service;

-- Future objects created by this migration owner.
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  REVOKE ALL ON TABLES FROM PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO main_app, main_service;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  REVOKE ALL ON SEQUENCES FROM PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO main_app, main_service;

-- Narrowing exceptions, after the blanket grants above:
-- migration bookkeeping is migrator-only, audit is append-only for
-- the app role (the audit trigger is the second line, not the only).
DO $$
BEGIN
  IF to_regclass('public.schema_migrations') IS NOT NULL THEN
    REVOKE ALL ON TABLE schema_migrations FROM main_app, main_service;
  END IF;
  IF to_regclass('public.audit_entries') IS NOT NULL THEN
    REVOKE UPDATE, DELETE ON TABLE audit_entries FROM main_app;
  END IF;
  IF to_regclass('public.audit_anchors') IS NOT NULL THEN
    REVOKE UPDATE, DELETE ON TABLE audit_anchors FROM main_app;
  END IF;
  IF to_regclass('public.audit_legal_holds') IS NOT NULL THEN
    REVOKE UPDATE, DELETE ON TABLE audit_legal_holds FROM main_app;
  END IF;
END $$;

COMMIT;
