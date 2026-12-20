-- Rollback for 0001_exam.sql. Drops only exam_* objects.
-- WARNING: this permanently deletes all exams, attempts, answers and marks.
BEGIN;
DROP TABLE IF EXISTS exam_kill_switch_history;
DROP TABLE IF EXISTS exam_marking_audit;
DROP TABLE IF EXISTS exam_cq_marks;
DROP TABLE IF EXISTS exam_answers;
DROP TABLE IF EXISTS exam_attempts;
DROP TABLE IF EXISTS exam_questions;
DROP TABLE IF EXISTS exam_exams;
COMMIT;
