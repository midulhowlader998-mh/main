-- Down for 0001_migration_runs (steps 181-185). Dropping the run
-- record is itself destructive: only for a disposable/copy database
-- or a reviewed rollback (steps 186-190 own that flow). It never
-- touches schema_migrations or any applied schema.
BEGIN;
DROP TABLE IF EXISTS migration_runs;
COMMIT;
