-- Rollback for reserved-names/0001: drops audit first, then names.
BEGIN;

DROP TABLE IF EXISTS tenant_reserved_names_audit;
DROP TABLE IF EXISTS tenant_reserved_names;

COMMIT;
