-- Down for 0001_student_dashboard.sql (steps 346-350).
BEGIN;
DROP TABLE IF EXISTS student_dashboard_audit;
DROP TABLE IF EXISTS enrollment_summaries;
DROP TABLE IF EXISTS student_widgets;
DROP TABLE IF EXISTS next_lesson_suggestions;
DROP TABLE IF EXISTS student_dashboard_cache;
COMMIT;
