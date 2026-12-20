-- Rollback for 0003_exam_pg_adapter.sql (exam).
-- Drops only the column 0003 added; question author order is then
-- unrecoverable from the database (definition JSONB is untouched).
BEGIN;

ALTER TABLE exam_questions DROP COLUMN position;

COMMIT;
