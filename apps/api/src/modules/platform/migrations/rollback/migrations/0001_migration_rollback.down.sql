-- Down for 0001_migration_rollback (steps 186-190): drops only this
-- topic's own tables, in dependency order. It touches no ledger,
-- audit, permission or schema_migrations table. Dropping these
-- records loses rollback history, so this down step itself is
-- classified reversible_with_data_loss and needs a verified backup
-- plus approval under the release gate in ../service.js.
DROP TABLE IF EXISTS migration_rollback_runs;
DROP TABLE IF EXISTS migration_rollback_steps;
DROP TABLE IF EXISTS migration_rollback_plans;
