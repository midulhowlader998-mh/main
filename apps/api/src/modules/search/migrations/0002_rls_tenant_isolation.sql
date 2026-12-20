-- search: tenant row-level security expansion (PostgreSQL).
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
-- Tenant boundary only: read published-public documents or own-
-- tenant tenant-visibility documents (and their postings); write
-- own-tenant only. Private/shared/owner documents and public
-- indexing run on the service role after canView() -- there is no
-- app.account_id setting yet, so RLS cannot express owner/shared,
-- and pretending otherwise would leak private rows to the tenant.
-- Settings: global sentinel + own row readable, writes ops only.
BEGIN;

ALTER TABLE search_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE search_documents FORCE ROW LEVEL SECURITY;
CREATE POLICY search_documents_tenant_select ON search_documents FOR SELECT
  USING ((status = 'published' AND visibility = 'public') OR (visibility = 'tenant' AND tenant_id = (CASE WHEN NULLIF(current_setting('app.tenant_id', true), '') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN NULLIF(current_setting('app.tenant_id', true), '')::uuid END)));
CREATE POLICY search_documents_tenant_write ON search_documents FOR INSERT
  WITH CHECK (tenant_id = (CASE WHEN NULLIF(current_setting('app.tenant_id', true), '') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN NULLIF(current_setting('app.tenant_id', true), '')::uuid END));
CREATE POLICY search_documents_tenant_update ON search_documents FOR UPDATE
  USING (tenant_id = (CASE WHEN NULLIF(current_setting('app.tenant_id', true), '') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN NULLIF(current_setting('app.tenant_id', true), '')::uuid END))
  WITH CHECK (tenant_id = (CASE WHEN NULLIF(current_setting('app.tenant_id', true), '') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN NULLIF(current_setting('app.tenant_id', true), '')::uuid END));
CREATE POLICY search_documents_tenant_delete ON search_documents FOR DELETE
  USING (tenant_id = (CASE WHEN NULLIF(current_setting('app.tenant_id', true), '') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN NULLIF(current_setting('app.tenant_id', true), '')::uuid END));
ALTER TABLE search_postings ENABLE ROW LEVEL SECURITY;
ALTER TABLE search_postings FORCE ROW LEVEL SECURITY;
CREATE POLICY search_postings_tenant_select ON search_postings FOR SELECT
  USING (EXISTS (SELECT 1 FROM search_documents d WHERE d.id = document_id AND ((d.status = 'published' AND d.visibility = 'public') OR (d.visibility = 'tenant' AND d.tenant_id = (CASE WHEN NULLIF(current_setting('app.tenant_id', true), '') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN NULLIF(current_setting('app.tenant_id', true), '')::uuid END)))));
CREATE POLICY search_postings_tenant_write ON search_postings FOR INSERT
  WITH CHECK (EXISTS (SELECT 1 FROM search_documents d WHERE d.id = document_id AND d.tenant_id = (CASE WHEN NULLIF(current_setting('app.tenant_id', true), '') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN NULLIF(current_setting('app.tenant_id', true), '')::uuid END)));
CREATE POLICY search_postings_tenant_update ON search_postings FOR UPDATE
  USING (EXISTS (SELECT 1 FROM search_documents d WHERE d.id = document_id AND d.tenant_id = (CASE WHEN NULLIF(current_setting('app.tenant_id', true), '') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN NULLIF(current_setting('app.tenant_id', true), '')::uuid END)))
  WITH CHECK (EXISTS (SELECT 1 FROM search_documents d WHERE d.id = document_id AND d.tenant_id = (CASE WHEN NULLIF(current_setting('app.tenant_id', true), '') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN NULLIF(current_setting('app.tenant_id', true), '')::uuid END)));
CREATE POLICY search_postings_tenant_delete ON search_postings FOR DELETE
  USING (EXISTS (SELECT 1 FROM search_documents d WHERE d.id = document_id AND d.tenant_id = (CASE WHEN NULLIF(current_setting('app.tenant_id', true), '') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN NULLIF(current_setting('app.tenant_id', true), '')::uuid END)));
ALTER TABLE search_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE search_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY search_settings_tenant_select ON search_settings FOR SELECT
  USING (tenant_id = '00000000-0000-0000-0000-000000000000'::uuid OR tenant_id = (CASE WHEN NULLIF(current_setting('app.tenant_id', true), '') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN NULLIF(current_setting('app.tenant_id', true), '')::uuid END));

COMMIT;
