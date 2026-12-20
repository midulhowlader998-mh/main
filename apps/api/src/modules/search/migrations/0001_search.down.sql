-- Down migration for 0001_search.sql. Drops only search_* tables,
-- in reverse dependency order. Destroys the search index (rebuildable
-- from source documents) — backup first if settings matter.
BEGIN;
DROP TABLE IF EXISTS search_settings;
DROP TABLE IF EXISTS search_postings;
DROP TABLE IF EXISTS search_documents;
COMMIT;
