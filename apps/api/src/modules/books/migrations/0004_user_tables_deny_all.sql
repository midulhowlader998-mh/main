-- books: user-scoped tables are service-path only (Wave 30).
-- 0001/0002/0003 are NOT edited (checksum drift would block every
-- already-applied database). 0002 put FORCE RLS tenant policies on
-- books/book_chapters/books_settings and deliberately left
-- book_entitlements/book_progress/book_bookmarks/
-- book_library_saves without a tenant policy: they are USER-scoped
-- (no tenant_id, no app.account_id in RLS), so there is no tenant
-- context under which main_app may touch them. Until now that
-- boundary was routing-only -- the platform grant gives main_app
-- table privileges and, with no RLS on these tables, a tenant
-- transaction could read/write another user's entitlement (the
-- paid gate) if any app-path statement ever reached them.
-- Wave 30 routes tenant book/chapter writes through main_app, so
-- the boundary becomes a database rule: ENABLE+FORCE RLS with NO
-- policy = deny-all for main_app (and for the table owner);
-- entitlements/progress/bookmarks/saves stay reachable only on
-- the BYPASSRLS service path, exactly where postgres-store.js
-- already runs them (plain query/transaction). A future
-- app.account_id policy is separate work and would replace this.
BEGIN;

ALTER TABLE book_entitlements ENABLE ROW LEVEL SECURITY;
ALTER TABLE book_entitlements FORCE ROW LEVEL SECURITY;
ALTER TABLE book_progress ENABLE ROW LEVEL SECURITY;
ALTER TABLE book_progress FORCE ROW LEVEL SECURITY;
ALTER TABLE book_bookmarks ENABLE ROW LEVEL SECURITY;
ALTER TABLE book_bookmarks FORCE ROW LEVEL SECURITY;
ALTER TABLE book_library_saves ENABLE ROW LEVEL SECURITY;
ALTER TABLE book_library_saves FORCE ROW LEVEL SECURITY;

COMMIT;
