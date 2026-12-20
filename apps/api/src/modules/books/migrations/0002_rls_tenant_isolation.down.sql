-- Rollback for 0002_rls_tenant_isolation.sql (books).
-- Restores the 0001 RLS state exactly; drops no table and no data
-- except the tenant_id column this migration added to audit logs
-- (values written into it after this migration are lost on rollback).
BEGIN;

DROP POLICY books_settings_tenant_select ON books_settings;
DROP POLICY book_chapters_tenant_delete ON book_chapters;
DROP POLICY book_chapters_tenant_update ON book_chapters;
DROP POLICY book_chapters_tenant_write ON book_chapters;
DROP POLICY book_chapters_tenant_select ON book_chapters;
DROP POLICY books_tenant_delete ON books;
DROP POLICY books_tenant_update ON books;
DROP POLICY books_tenant_write ON books;
DROP POLICY books_tenant_select ON books;
ALTER TABLE books_settings NO FORCE ROW LEVEL SECURITY;
ALTER TABLE books_settings DISABLE ROW LEVEL SECURITY;
ALTER TABLE book_chapters NO FORCE ROW LEVEL SECURITY;
ALTER TABLE book_chapters DISABLE ROW LEVEL SECURITY;
ALTER TABLE books NO FORCE ROW LEVEL SECURITY;
ALTER TABLE books DISABLE ROW LEVEL SECURITY;

COMMIT;
