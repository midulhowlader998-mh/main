-- learning: tenant row-level security expansion (PostgreSQL).
-- Wave 14 (SEC-13): RLS expansion. 0001 is NOT edited (checksum drift
-- would block every already-applied database); this migration adds
-- FORCE /
-- policies on top. Contract: the app connects as a NON-OWNER role
-- without BYPASSRLS and sets app.tenant_id per transaction
-- (packages/db withTenant). FORCE also binds the table owner, so
-- pre-context / platform / ops flows named below must use a separate
-- service role with BYPASSRLS -- if that role does not exist yet, those
-- flows fail closed instead of leaking. Unset app.tenant_id matches no
-- tenant row (NULLIF), it never matches all rows.
--
-- FORCE all eleven tenant tables and replace the 0001 policy: it had
-- no WITH CHECK and cast the setting straight to uuid, so an unset
-- or non-uuid app.tenant_id raised instead of returning no rows.
-- The replacement is NULLIF + uuid-shape guard + explicit check.
BEGIN;

DROP POLICY learning_courses_tenant_isolation ON learning_courses;
ALTER TABLE learning_courses FORCE ROW LEVEL SECURITY;
CREATE POLICY learning_courses_tenant_isolation ON learning_courses
  USING (tenant_id = (CASE WHEN NULLIF(current_setting('app.tenant_id', true), '') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN NULLIF(current_setting('app.tenant_id', true), '')::uuid END))
  WITH CHECK (tenant_id = (CASE WHEN NULLIF(current_setting('app.tenant_id', true), '') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN NULLIF(current_setting('app.tenant_id', true), '')::uuid END));
DROP POLICY learning_lessons_tenant_isolation ON learning_lessons;
ALTER TABLE learning_lessons FORCE ROW LEVEL SECURITY;
CREATE POLICY learning_lessons_tenant_isolation ON learning_lessons
  USING (tenant_id = (CASE WHEN NULLIF(current_setting('app.tenant_id', true), '') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN NULLIF(current_setting('app.tenant_id', true), '')::uuid END))
  WITH CHECK (tenant_id = (CASE WHEN NULLIF(current_setting('app.tenant_id', true), '') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN NULLIF(current_setting('app.tenant_id', true), '')::uuid END));
DROP POLICY learning_enrollments_tenant_isolation ON learning_enrollments;
ALTER TABLE learning_enrollments FORCE ROW LEVEL SECURITY;
CREATE POLICY learning_enrollments_tenant_isolation ON learning_enrollments
  USING (tenant_id = (CASE WHEN NULLIF(current_setting('app.tenant_id', true), '') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN NULLIF(current_setting('app.tenant_id', true), '')::uuid END))
  WITH CHECK (tenant_id = (CASE WHEN NULLIF(current_setting('app.tenant_id', true), '') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN NULLIF(current_setting('app.tenant_id', true), '')::uuid END));
DROP POLICY learning_quizzes_tenant_isolation ON learning_quizzes;
ALTER TABLE learning_quizzes FORCE ROW LEVEL SECURITY;
CREATE POLICY learning_quizzes_tenant_isolation ON learning_quizzes
  USING (tenant_id = (CASE WHEN NULLIF(current_setting('app.tenant_id', true), '') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN NULLIF(current_setting('app.tenant_id', true), '')::uuid END))
  WITH CHECK (tenant_id = (CASE WHEN NULLIF(current_setting('app.tenant_id', true), '') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN NULLIF(current_setting('app.tenant_id', true), '')::uuid END));
DROP POLICY learning_quiz_attempts_tenant_isolation ON learning_quiz_attempts;
ALTER TABLE learning_quiz_attempts FORCE ROW LEVEL SECURITY;
CREATE POLICY learning_quiz_attempts_tenant_isolation ON learning_quiz_attempts
  USING (tenant_id = (CASE WHEN NULLIF(current_setting('app.tenant_id', true), '') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN NULLIF(current_setting('app.tenant_id', true), '')::uuid END))
  WITH CHECK (tenant_id = (CASE WHEN NULLIF(current_setting('app.tenant_id', true), '') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN NULLIF(current_setting('app.tenant_id', true), '')::uuid END));
DROP POLICY learning_certificates_tenant_isolation ON learning_certificates;
ALTER TABLE learning_certificates FORCE ROW LEVEL SECURITY;
CREATE POLICY learning_certificates_tenant_isolation ON learning_certificates
  USING (tenant_id = (CASE WHEN NULLIF(current_setting('app.tenant_id', true), '') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN NULLIF(current_setting('app.tenant_id', true), '')::uuid END))
  WITH CHECK (tenant_id = (CASE WHEN NULLIF(current_setting('app.tenant_id', true), '') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN NULLIF(current_setting('app.tenant_id', true), '')::uuid END));
DROP POLICY learning_paths_tenant_isolation ON learning_paths;
ALTER TABLE learning_paths FORCE ROW LEVEL SECURITY;
CREATE POLICY learning_paths_tenant_isolation ON learning_paths
  USING (tenant_id = (CASE WHEN NULLIF(current_setting('app.tenant_id', true), '') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN NULLIF(current_setting('app.tenant_id', true), '')::uuid END))
  WITH CHECK (tenant_id = (CASE WHEN NULLIF(current_setting('app.tenant_id', true), '') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN NULLIF(current_setting('app.tenant_id', true), '')::uuid END));
DROP POLICY learning_course_reviews_tenant_isolation ON learning_course_reviews;
ALTER TABLE learning_course_reviews FORCE ROW LEVEL SECURITY;
CREATE POLICY learning_course_reviews_tenant_isolation ON learning_course_reviews
  USING (tenant_id = (CASE WHEN NULLIF(current_setting('app.tenant_id', true), '') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN NULLIF(current_setting('app.tenant_id', true), '')::uuid END))
  WITH CHECK (tenant_id = (CASE WHEN NULLIF(current_setting('app.tenant_id', true), '') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN NULLIF(current_setting('app.tenant_id', true), '')::uuid END));
DROP POLICY learning_srs_cards_tenant_isolation ON learning_srs_cards;
ALTER TABLE learning_srs_cards FORCE ROW LEVEL SECURITY;
CREATE POLICY learning_srs_cards_tenant_isolation ON learning_srs_cards
  USING (tenant_id = (CASE WHEN NULLIF(current_setting('app.tenant_id', true), '') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN NULLIF(current_setting('app.tenant_id', true), '')::uuid END))
  WITH CHECK (tenant_id = (CASE WHEN NULLIF(current_setting('app.tenant_id', true), '') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN NULLIF(current_setting('app.tenant_id', true), '')::uuid END));
DROP POLICY learning_idempotency_keys_tenant_isolation ON learning_idempotency_keys;
ALTER TABLE learning_idempotency_keys FORCE ROW LEVEL SECURITY;
CREATE POLICY learning_idempotency_keys_tenant_isolation ON learning_idempotency_keys
  USING (tenant_id = (CASE WHEN NULLIF(current_setting('app.tenant_id', true), '') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN NULLIF(current_setting('app.tenant_id', true), '')::uuid END))
  WITH CHECK (tenant_id = (CASE WHEN NULLIF(current_setting('app.tenant_id', true), '') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN NULLIF(current_setting('app.tenant_id', true), '')::uuid END));
DROP POLICY learning_events_tenant_isolation ON learning_events;
ALTER TABLE learning_events FORCE ROW LEVEL SECURITY;
CREATE POLICY learning_events_tenant_isolation ON learning_events
  USING (tenant_id = (CASE WHEN NULLIF(current_setting('app.tenant_id', true), '') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN NULLIF(current_setting('app.tenant_id', true), '')::uuid END))
  WITH CHECK (tenant_id = (CASE WHEN NULLIF(current_setting('app.tenant_id', true), '') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN NULLIF(current_setting('app.tenant_id', true), '')::uuid END));


COMMIT;
