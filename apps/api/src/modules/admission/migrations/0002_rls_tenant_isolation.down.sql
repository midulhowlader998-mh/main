-- Rollback for 0002_rls_tenant_isolation.sql (admission).
-- Restores the 0001 RLS state exactly; drops no table and no data
-- except the tenant_id column this migration added to audit logs
-- (values written into it after this migration are lost on rollback).
BEGIN;

DROP POLICY admission_required_documents_tenant_delete ON admission_required_documents;
DROP POLICY admission_required_documents_tenant_update ON admission_required_documents;
DROP POLICY admission_required_documents_tenant_write ON admission_required_documents;
DROP POLICY admission_required_documents_tenant_select ON admission_required_documents;
DROP POLICY admission_cycle_reviewers_tenant_delete ON admission_cycle_reviewers;
DROP POLICY admission_cycle_reviewers_tenant_update ON admission_cycle_reviewers;
DROP POLICY admission_cycle_reviewers_tenant_write ON admission_cycle_reviewers;
DROP POLICY admission_cycle_reviewers_tenant_select ON admission_cycle_reviewers;
DROP POLICY admission_cycles_tenant_delete ON admission_cycles;
DROP POLICY admission_cycles_tenant_update ON admission_cycles;
DROP POLICY admission_cycles_tenant_write ON admission_cycles;
DROP POLICY admission_cycles_tenant_select ON admission_cycles;
DROP POLICY admission_audit_log_tenant_isolation ON admission_audit_log;
DROP POLICY admission_reviews_tenant_isolation ON admission_reviews;
DROP POLICY admission_documents_tenant_isolation ON admission_documents;
DROP POLICY admission_applications_tenant_isolation ON admission_applications;
ALTER TABLE admission_required_documents NO FORCE ROW LEVEL SECURITY;
ALTER TABLE admission_required_documents DISABLE ROW LEVEL SECURITY;
ALTER TABLE admission_cycle_reviewers NO FORCE ROW LEVEL SECURITY;
ALTER TABLE admission_cycle_reviewers DISABLE ROW LEVEL SECURITY;
ALTER TABLE admission_cycles NO FORCE ROW LEVEL SECURITY;
ALTER TABLE admission_cycles DISABLE ROW LEVEL SECURITY;
ALTER TABLE admission_audit_log NO FORCE ROW LEVEL SECURITY;
ALTER TABLE admission_audit_log DISABLE ROW LEVEL SECURITY;
ALTER TABLE admission_reviews NO FORCE ROW LEVEL SECURITY;
ALTER TABLE admission_reviews DISABLE ROW LEVEL SECURITY;
ALTER TABLE admission_documents NO FORCE ROW LEVEL SECURITY;
ALTER TABLE admission_documents DISABLE ROW LEVEL SECURITY;
ALTER TABLE admission_applications NO FORCE ROW LEVEL SECURITY;
ALTER TABLE admission_applications DISABLE ROW LEVEL SECURITY;
DROP INDEX IF EXISTS admission_audit_log_tenant_idx;
ALTER TABLE admission_audit_log DROP COLUMN IF EXISTS tenant_id;

COMMIT;
