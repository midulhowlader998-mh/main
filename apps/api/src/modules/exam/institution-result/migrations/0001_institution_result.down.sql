-- Down for 0001_institution_result (steps 266-270).
BEGIN;
DROP TABLE IF EXISTS institution_result_audit;
DROP TABLE IF EXISTS institution_result_corrections;
DROP TABLE IF EXISTS institution_result_entries;
DROP TABLE IF EXISTS institution_result_revisions;
DROP TABLE IF EXISTS institution_result_sheets;
COMMIT;
