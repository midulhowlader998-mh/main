-- Down migration for 0001_publishing.sql (steps 411-415).
BEGIN;
DROP TABLE IF EXISTS creator_publication_idempotency;
DROP TABLE IF EXISTS creator_publication_audit;
DROP TABLE IF EXISTS creator_publication_appeals;
DROP TABLE IF EXISTS creator_publication_reviews;
DROP TABLE IF EXISTS creator_publication_versions;
DROP TABLE IF EXISTS creator_publications;
COMMIT;
