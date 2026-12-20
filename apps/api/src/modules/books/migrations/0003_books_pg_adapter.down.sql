-- Rollback for 0003_books_pg_adapter.sql (books).
-- Drops only the column 0003 added; chapter order then falls back to
-- (sort_order, created_at, id) and explicit-order ties may reorder.
BEGIN;

ALTER TABLE book_chapters DROP COLUMN seq;

COMMIT;
