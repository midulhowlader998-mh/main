-- Down migration for 0001_learning.sql. Drops only learning_* tables,
-- in reverse dependency order. Destroys learning data — backup first.
BEGIN;
DROP TABLE IF EXISTS learning_events;
DROP TABLE IF EXISTS learning_idempotency_keys;
DROP TABLE IF EXISTS learning_srs_cards;
DROP TABLE IF EXISTS learning_course_reviews;
DROP TABLE IF EXISTS learning_paths;
DROP TABLE IF EXISTS learning_certificates;
DROP TABLE IF EXISTS learning_quiz_attempts;
DROP TABLE IF EXISTS learning_quizzes;
DROP TABLE IF EXISTS learning_enrollments;
DROP TABLE IF EXISTS learning_lessons;
DROP TABLE IF EXISTS learning_courses;
COMMIT;
