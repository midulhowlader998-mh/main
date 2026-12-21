-- Rollback for 0004_user_tables_deny_all.sql (books).
-- Restores exactly the 0003 state: no RLS on the user-scoped
-- tables (routing-only service-path boundary).
BEGIN;

ALTER TABLE book_library_saves NO FORCE ROW LEVEL SECURITY;
ALTER TABLE book_library_saves DISABLE ROW LEVEL SECURITY;
ALTER TABLE book_bookmarks NO FORCE ROW LEVEL SECURITY;
ALTER TABLE book_bookmarks DISABLE ROW LEVEL SECURITY;
ALTER TABLE book_progress NO FORCE ROW LEVEL SECURITY;
ALTER TABLE book_progress DISABLE ROW LEVEL SECURITY;
ALTER TABLE book_entitlements NO FORCE ROW LEVEL SECURITY;
ALTER TABLE book_entitlements DISABLE ROW LEVEL SECURITY;

COMMIT;
