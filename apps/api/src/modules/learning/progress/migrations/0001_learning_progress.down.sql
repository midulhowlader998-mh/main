BEGIN;
DROP TABLE IF EXISTS learning_progress_idempotency;
DROP TABLE IF EXISTS learning_progress_audit;
DROP TABLE IF EXISTS learning_progress_recalculation_jobs;
DROP TABLE IF EXISTS learning_progress_course_snapshots;
DROP TABLE IF EXISTS learning_progress_lesson_progress;
DROP TABLE IF EXISTS learning_progress_events;
COMMIT;
