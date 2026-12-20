-- Rollback for 0002_rls_tenant_isolation.sql (search).
-- Restores the 0001 RLS state exactly; drops no table and no data
-- except the tenant_id column this migration added to audit logs
-- (values written into it after this migration are lost on rollback).
BEGIN;

DROP POLICY search_settings_tenant_select ON search_settings;
DROP POLICY search_postings_tenant_delete ON search_postings;
DROP POLICY search_postings_tenant_update ON search_postings;
DROP POLICY search_postings_tenant_write ON search_postings;
DROP POLICY search_postings_tenant_select ON search_postings;
DROP POLICY search_documents_tenant_delete ON search_documents;
DROP POLICY search_documents_tenant_update ON search_documents;
DROP POLICY search_documents_tenant_write ON search_documents;
DROP POLICY search_documents_tenant_select ON search_documents;
ALTER TABLE search_settings NO FORCE ROW LEVEL SECURITY;
ALTER TABLE search_settings DISABLE ROW LEVEL SECURITY;
ALTER TABLE search_postings NO FORCE ROW LEVEL SECURITY;
ALTER TABLE search_postings DISABLE ROW LEVEL SECURITY;
ALTER TABLE search_documents NO FORCE ROW LEVEL SECURITY;
ALTER TABLE search_documents DISABLE ROW LEVEL SECURITY;

COMMIT;
