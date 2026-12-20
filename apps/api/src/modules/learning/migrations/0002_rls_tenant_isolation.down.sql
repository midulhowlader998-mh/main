-- Rollback for 0002_rls_tenant_isolation.sql (learning).
-- Restores the 0001 RLS state exactly; drops no table and no data
-- except the tenant_id column this migration added to audit logs
-- (values written into it after this migration are lost on rollback).
BEGIN;

DROP POLICY learning_events_tenant_isolation ON learning_events;
ALTER TABLE learning_events NO FORCE ROW LEVEL SECURITY;
CREATE POLICY learning_events_tenant_isolation ON learning_events
  USING (tenant_id = current_setting('app.tenant_id', true)::uuid);
DROP POLICY learning_idempotency_keys_tenant_isolation ON learning_idempotency_keys;
ALTER TABLE learning_idempotency_keys NO FORCE ROW LEVEL SECURITY;
CREATE POLICY learning_idempotency_keys_tenant_isolation ON learning_idempotency_keys
  USING (tenant_id = current_setting('app.tenant_id', true)::uuid);
DROP POLICY learning_srs_cards_tenant_isolation ON learning_srs_cards;
ALTER TABLE learning_srs_cards NO FORCE ROW LEVEL SECURITY;
CREATE POLICY learning_srs_cards_tenant_isolation ON learning_srs_cards
  USING (tenant_id = current_setting('app.tenant_id', true)::uuid);
DROP POLICY learning_course_reviews_tenant_isolation ON learning_course_reviews;
ALTER TABLE learning_course_reviews NO FORCE ROW LEVEL SECURITY;
CREATE POLICY learning_course_reviews_tenant_isolation ON learning_course_reviews
  USING (tenant_id = current_setting('app.tenant_id', true)::uuid);
DROP POLICY learning_paths_tenant_isolation ON learning_paths;
ALTER TABLE learning_paths NO FORCE ROW LEVEL SECURITY;
CREATE POLICY learning_paths_tenant_isolation ON learning_paths
  USING (tenant_id = current_setting('app.tenant_id', true)::uuid);
DROP POLICY learning_certificates_tenant_isolation ON learning_certificates;
ALTER TABLE learning_certificates NO FORCE ROW LEVEL SECURITY;
CREATE POLICY learning_certificates_tenant_isolation ON learning_certificates
  USING (tenant_id = current_setting('app.tenant_id', true)::uuid);
DROP POLICY learning_quiz_attempts_tenant_isolation ON learning_quiz_attempts;
ALTER TABLE learning_quiz_attempts NO FORCE ROW LEVEL SECURITY;
CREATE POLICY learning_quiz_attempts_tenant_isolation ON learning_quiz_attempts
  USING (tenant_id = current_setting('app.tenant_id', true)::uuid);
DROP POLICY learning_quizzes_tenant_isolation ON learning_quizzes;
ALTER TABLE learning_quizzes NO FORCE ROW LEVEL SECURITY;
CREATE POLICY learning_quizzes_tenant_isolation ON learning_quizzes
  USING (tenant_id = current_setting('app.tenant_id', true)::uuid);
DROP POLICY learning_enrollments_tenant_isolation ON learning_enrollments;
ALTER TABLE learning_enrollments NO FORCE ROW LEVEL SECURITY;
CREATE POLICY learning_enrollments_tenant_isolation ON learning_enrollments
  USING (tenant_id = current_setting('app.tenant_id', true)::uuid);
DROP POLICY learning_lessons_tenant_isolation ON learning_lessons;
ALTER TABLE learning_lessons NO FORCE ROW LEVEL SECURITY;
CREATE POLICY learning_lessons_tenant_isolation ON learning_lessons
  USING (tenant_id = current_setting('app.tenant_id', true)::uuid);
DROP POLICY learning_courses_tenant_isolation ON learning_courses;
ALTER TABLE learning_courses NO FORCE ROW LEVEL SECURITY;
CREATE POLICY learning_courses_tenant_isolation ON learning_courses
  USING (tenant_id = current_setting('app.tenant_id', true)::uuid);

COMMIT;
