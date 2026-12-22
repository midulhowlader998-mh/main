-- Steps 586-590 versioning rollback. NOT applied to any live database.
DROP TABLE IF EXISTS versioning_audit;
DROP TABLE IF EXISTS versioning_installations;
DROP TABLE IF EXISTS versioning_versions;
DROP TABLE IF EXISTS versioning_artifacts;
