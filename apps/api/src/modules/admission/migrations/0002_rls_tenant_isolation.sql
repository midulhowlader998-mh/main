-- admission: tenant row-level security expansion (PostgreSQL).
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
-- Cycles belong to an institution (= tenant; routes.js forces
-- institutionId to the bound tenant). Child rows inherit the tenant
-- through their cycle. Applicants are not tenant members: the adapter
-- sets app.tenant_id to the TARGET cycle's institution for applicant
-- transactions (after the service own-application check), and open
-- cycles are readable as a catalog. Staff transactions use the bound
-- tenant as usual.
BEGIN;

ALTER TABLE admission_audit_log ADD COLUMN tenant_id TEXT;
CREATE INDEX admission_audit_log_tenant_idx ON admission_audit_log (tenant_id, created_at);
-- Adapter contract: audit inserts in a tenant transaction MUST set
-- tenant_id to that tenant; NULL is reserved for platform events
-- written by the service role and is invisible to the app role.

ALTER TABLE admission_applications ENABLE ROW LEVEL SECURITY;
ALTER TABLE admission_applications FORCE ROW LEVEL SECURITY;
CREATE POLICY admission_applications_tenant_isolation ON admission_applications
  USING (EXISTS (SELECT 1 FROM admission_cycles c WHERE c.id = cycle_id AND c.institution_id = NULLIF(current_setting('app.tenant_id', true), '')))
  WITH CHECK (EXISTS (SELECT 1 FROM admission_cycles c WHERE c.id = cycle_id AND c.institution_id = NULLIF(current_setting('app.tenant_id', true), '')));
ALTER TABLE admission_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE admission_documents FORCE ROW LEVEL SECURITY;
CREATE POLICY admission_documents_tenant_isolation ON admission_documents
  USING (EXISTS (SELECT 1 FROM admission_cycles c WHERE c.id = cycle_id AND c.institution_id = NULLIF(current_setting('app.tenant_id', true), '')))
  WITH CHECK (EXISTS (SELECT 1 FROM admission_cycles c WHERE c.id = cycle_id AND c.institution_id = NULLIF(current_setting('app.tenant_id', true), '')));
ALTER TABLE admission_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE admission_reviews FORCE ROW LEVEL SECURITY;
CREATE POLICY admission_reviews_tenant_isolation ON admission_reviews
  USING (EXISTS (SELECT 1 FROM admission_cycles c WHERE c.id = cycle_id AND c.institution_id = NULLIF(current_setting('app.tenant_id', true), '')))
  WITH CHECK (EXISTS (SELECT 1 FROM admission_cycles c WHERE c.id = cycle_id AND c.institution_id = NULLIF(current_setting('app.tenant_id', true), '')));
ALTER TABLE admission_audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE admission_audit_log FORCE ROW LEVEL SECURITY;
CREATE POLICY admission_audit_log_tenant_isolation ON admission_audit_log
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER TABLE admission_cycles ENABLE ROW LEVEL SECURITY;
ALTER TABLE admission_cycles FORCE ROW LEVEL SECURITY;
CREATE POLICY admission_cycles_tenant_select ON admission_cycles FOR SELECT
  USING (status = 'open' OR institution_id = NULLIF(current_setting('app.tenant_id', true), ''));
CREATE POLICY admission_cycles_tenant_write ON admission_cycles FOR INSERT
  WITH CHECK (institution_id = NULLIF(current_setting('app.tenant_id', true), ''));
CREATE POLICY admission_cycles_tenant_update ON admission_cycles FOR UPDATE
  USING (institution_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (institution_id = NULLIF(current_setting('app.tenant_id', true), ''));
CREATE POLICY admission_cycles_tenant_delete ON admission_cycles FOR DELETE
  USING (institution_id = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER TABLE admission_cycle_reviewers ENABLE ROW LEVEL SECURITY;
ALTER TABLE admission_cycle_reviewers FORCE ROW LEVEL SECURITY;
CREATE POLICY admission_cycle_reviewers_tenant_select ON admission_cycle_reviewers FOR SELECT
  USING (EXISTS (SELECT 1 FROM admission_cycles c WHERE c.id = cycle_id AND c.institution_id = NULLIF(current_setting('app.tenant_id', true), '')));
CREATE POLICY admission_cycle_reviewers_tenant_write ON admission_cycle_reviewers FOR INSERT
  WITH CHECK (EXISTS (SELECT 1 FROM admission_cycles c WHERE c.id = cycle_id AND c.institution_id = NULLIF(current_setting('app.tenant_id', true), '')));
CREATE POLICY admission_cycle_reviewers_tenant_update ON admission_cycle_reviewers FOR UPDATE
  USING (EXISTS (SELECT 1 FROM admission_cycles c WHERE c.id = cycle_id AND c.institution_id = NULLIF(current_setting('app.tenant_id', true), '')))
  WITH CHECK (EXISTS (SELECT 1 FROM admission_cycles c WHERE c.id = cycle_id AND c.institution_id = NULLIF(current_setting('app.tenant_id', true), '')));
CREATE POLICY admission_cycle_reviewers_tenant_delete ON admission_cycle_reviewers FOR DELETE
  USING (EXISTS (SELECT 1 FROM admission_cycles c WHERE c.id = cycle_id AND c.institution_id = NULLIF(current_setting('app.tenant_id', true), '')));
ALTER TABLE admission_required_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE admission_required_documents FORCE ROW LEVEL SECURITY;
CREATE POLICY admission_required_documents_tenant_select ON admission_required_documents FOR SELECT
  USING (EXISTS (SELECT 1 FROM admission_cycles c WHERE c.id = cycle_id AND (c.status = 'open' OR c.institution_id = NULLIF(current_setting('app.tenant_id', true), ''))));
CREATE POLICY admission_required_documents_tenant_write ON admission_required_documents FOR INSERT
  WITH CHECK (EXISTS (SELECT 1 FROM admission_cycles c WHERE c.id = cycle_id AND c.institution_id = NULLIF(current_setting('app.tenant_id', true), '')));
CREATE POLICY admission_required_documents_tenant_update ON admission_required_documents FOR UPDATE
  USING (EXISTS (SELECT 1 FROM admission_cycles c WHERE c.id = cycle_id AND c.institution_id = NULLIF(current_setting('app.tenant_id', true), '')))
  WITH CHECK (EXISTS (SELECT 1 FROM admission_cycles c WHERE c.id = cycle_id AND c.institution_id = NULLIF(current_setting('app.tenant_id', true), '')));
CREATE POLICY admission_required_documents_tenant_delete ON admission_required_documents FOR DELETE
  USING (EXISTS (SELECT 1 FROM admission_cycles c WHERE c.id = cycle_id AND c.institution_id = NULLIF(current_setting('app.tenant_id', true), '')));

COMMIT;
