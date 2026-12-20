-- Down for 0001_db_roles_grants: remove the grants, the shared
-- rate-limit table and the group roles, in that order.
--
-- Honest limits: DROP ROLE fails while login users are still members
-- of a group role or the role owns objects / holds privileges
-- elsewhere — that failure is deliberate (revoke memberships first,
-- consciously), not something to paper over with CASCADE. PUBLIC
-- privileges are NOT restored: re-granting PUBLIC CREATE/DML on
-- rollback would silently widen access past the pre-migration
-- hardened state ops may already rely on. Default privileges are
-- removed for the role running this down migration; run it as the
-- same owner that ran the up migration.
BEGIN;

ALTER DEFAULT PRIVILEGES IN SCHEMA public
  REVOKE SELECT, INSERT, UPDATE, DELETE ON TABLES FROM main_app, main_service;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  REVOKE USAGE, SELECT ON SEQUENCES FROM main_app, main_service;

REVOKE SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public
  FROM main_app, main_service;
REVOKE USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public
  FROM main_app, main_service;
REVOKE USAGE ON SCHEMA public FROM main_app, main_service;
REVOKE USAGE, CREATE ON SCHEMA public FROM main_migrator;

DROP TABLE IF EXISTS rate_limit_buckets;

DROP ROLE IF EXISTS main_service;
DROP ROLE IF EXISTS main_app;
DROP ROLE IF EXISTS main_migrator;

COMMIT;
