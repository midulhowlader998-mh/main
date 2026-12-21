-- Down for 0001_institution_exam.sql (steps 261-265). Drops only this
-- topic's tables, children first.
BEGIN;
DROP TABLE IF EXISTS institution_exam_audit;
DROP TABLE IF EXISTS institution_exam_mark_history;
DROP TABLE IF EXISTS institution_exam_marks;
DROP TABLE IF EXISTS institution_exam_candidates;
DROP TABLE IF EXISTS institution_exam_subjects;
DROP TABLE IF EXISTS institution_exams;
COMMIT;
