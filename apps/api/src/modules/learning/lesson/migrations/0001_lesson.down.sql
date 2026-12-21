BEGIN;
DROP TABLE IF EXISTS lesson_idempotency;
DROP TABLE IF EXISTS lesson_audit;
DROP TABLE IF EXISTS lesson_versions;
DROP TABLE IF EXISTS lesson_progress_records;
DROP TABLE IF EXISTS lesson_prerequisites;
DROP TABLE IF EXISTS lesson_content_blocks;
DROP TABLE IF EXISTS lesson_experiences;
COMMIT;
