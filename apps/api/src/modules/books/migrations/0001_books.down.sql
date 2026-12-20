-- Down migration for 0001_books.sql. Drops only book*/books_* tables, in
-- reverse dependency order. DESTROYS catalog, entitlements (financial
-- records), progress and bookmarks — backup first; entitlements may be
-- legally required for refund/audit history.
BEGIN;
DROP TABLE IF EXISTS books_settings;
DROP TABLE IF EXISTS book_library_saves;
DROP TABLE IF EXISTS book_bookmarks;
DROP TABLE IF EXISTS book_progress;
DROP TABLE IF EXISTS book_entitlements;
DROP TABLE IF EXISTS book_chapters;
DROP TABLE IF EXISTS books;
COMMIT;
