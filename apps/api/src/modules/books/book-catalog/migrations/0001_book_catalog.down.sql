BEGIN;
DROP TABLE IF EXISTS book_catalog_idempotency;
DROP TABLE IF EXISTS book_catalog_audit;
DROP TABLE IF EXISTS book_catalog_versions;
DROP TABLE IF EXISTS book_catalog_publication_reviews;
DROP TABLE IF EXISTS book_catalog_access;
DROP TABLE IF EXISTS book_catalog_chapters;
DROP TABLE IF EXISTS book_catalog_books;
COMMIT;
