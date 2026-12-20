-- books: tenant row-level security expansion (PostgreSQL).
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
-- books.tenant_id is NULL for the public catalogue and set for
-- tenant books. App role: read published-public or own-tenant
-- books/chapters, write own-tenant only; public catalogue writes
-- run on the service role after the owner check. The paid gate
-- (entitlement/preview) stays a service/SQL predicate as 0001 says:
-- RLS here is the tenant boundary, not the paywall.
-- book_entitlements/progress/bookmarks/library_saves are USER-scoped,
-- not tenant tables, and deliberately get no tenant policy (future
-- app.account_id policy is separate work); they stay reachable only
-- through the service path. Settings: global sentinel + own row are
-- readable, writes are ops/service only so a tenant cannot un-kill
-- itself.
BEGIN;

ALTER TABLE books ENABLE ROW LEVEL SECURITY;
ALTER TABLE books FORCE ROW LEVEL SECURITY;
CREATE POLICY books_tenant_select ON books FOR SELECT
  USING ((status = 'published' AND visibility = 'public') OR tenant_id = (CASE WHEN NULLIF(current_setting('app.tenant_id', true), '') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN NULLIF(current_setting('app.tenant_id', true), '')::uuid END));
CREATE POLICY books_tenant_write ON books FOR INSERT
  WITH CHECK (tenant_id = (CASE WHEN NULLIF(current_setting('app.tenant_id', true), '') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN NULLIF(current_setting('app.tenant_id', true), '')::uuid END));
CREATE POLICY books_tenant_update ON books FOR UPDATE
  USING (tenant_id = (CASE WHEN NULLIF(current_setting('app.tenant_id', true), '') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN NULLIF(current_setting('app.tenant_id', true), '')::uuid END))
  WITH CHECK (tenant_id = (CASE WHEN NULLIF(current_setting('app.tenant_id', true), '') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN NULLIF(current_setting('app.tenant_id', true), '')::uuid END));
CREATE POLICY books_tenant_delete ON books FOR DELETE
  USING (tenant_id = (CASE WHEN NULLIF(current_setting('app.tenant_id', true), '') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN NULLIF(current_setting('app.tenant_id', true), '')::uuid END));
ALTER TABLE book_chapters ENABLE ROW LEVEL SECURITY;
ALTER TABLE book_chapters FORCE ROW LEVEL SECURITY;
CREATE POLICY book_chapters_tenant_select ON book_chapters FOR SELECT
  USING (EXISTS (SELECT 1 FROM books b WHERE b.id = book_id AND ((b.status = 'published' AND b.visibility = 'public') OR b.tenant_id = (CASE WHEN NULLIF(current_setting('app.tenant_id', true), '') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN NULLIF(current_setting('app.tenant_id', true), '')::uuid END))));
CREATE POLICY book_chapters_tenant_write ON book_chapters FOR INSERT
  WITH CHECK (EXISTS (SELECT 1 FROM books b WHERE b.id = book_id AND b.tenant_id = (CASE WHEN NULLIF(current_setting('app.tenant_id', true), '') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN NULLIF(current_setting('app.tenant_id', true), '')::uuid END)));
CREATE POLICY book_chapters_tenant_update ON book_chapters FOR UPDATE
  USING (EXISTS (SELECT 1 FROM books b WHERE b.id = book_id AND b.tenant_id = (CASE WHEN NULLIF(current_setting('app.tenant_id', true), '') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN NULLIF(current_setting('app.tenant_id', true), '')::uuid END)))
  WITH CHECK (EXISTS (SELECT 1 FROM books b WHERE b.id = book_id AND b.tenant_id = (CASE WHEN NULLIF(current_setting('app.tenant_id', true), '') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN NULLIF(current_setting('app.tenant_id', true), '')::uuid END)));
CREATE POLICY book_chapters_tenant_delete ON book_chapters FOR DELETE
  USING (EXISTS (SELECT 1 FROM books b WHERE b.id = book_id AND b.tenant_id = (CASE WHEN NULLIF(current_setting('app.tenant_id', true), '') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN NULLIF(current_setting('app.tenant_id', true), '')::uuid END)));
ALTER TABLE books_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE books_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY books_settings_tenant_select ON books_settings FOR SELECT
  USING (tenant_id = '00000000-0000-0000-0000-000000000000'::uuid OR tenant_id = (CASE WHEN NULLIF(current_setting('app.tenant_id', true), '') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN NULLIF(current_setting('app.tenant_id', true), '')::uuid END));

COMMIT;
