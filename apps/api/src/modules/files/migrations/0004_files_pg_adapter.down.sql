-- Down for 0004_files_pg_adapter: drop issued-link records.
-- WARNING: revoke-all-per-file and download caps for links issued
-- before a restart stop being reconstructable again.
BEGIN;

DROP TABLE files_issued_links;

COMMIT;
