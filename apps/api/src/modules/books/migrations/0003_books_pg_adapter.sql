-- books: PostgreSQL adapter round-trip column (Wave 15).
-- 0001/0002 are NOT edited (checksum drift would block every
-- already-applied database).
--
-- The service orders chapters by (order, seq) where seq is the
-- insertion sequence; sort_order alone cannot break ties between
-- chapters given the same explicit order, and created_at is identical
-- for chapters inserted in one transaction. Persist seq so reading
-- order round-trips exactly through postgres-store.js hydrate.
BEGIN;

ALTER TABLE book_chapters ADD COLUMN seq BIGINT NOT NULL DEFAULT 0;

COMMIT;
