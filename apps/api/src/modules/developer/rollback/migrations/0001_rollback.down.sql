-- Steps 591-595 rollback reversal. NOT applied to any live database.
DROP TABLE IF EXISTS rollback_audit;
DROP TABLE IF EXISTS rollback_executions;
DROP TABLE IF EXISTS rollback_deployments;
DROP TABLE IF EXISTS rollback_releases;
