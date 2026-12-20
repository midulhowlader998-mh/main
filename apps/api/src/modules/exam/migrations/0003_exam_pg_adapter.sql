-- exam: PostgreSQL adapter round-trip column (Wave 15).
-- 0001/0002 are NOT edited (checksum drift would block every
-- already-applied database).
--
-- Question order is part of the exam definition (student view and
-- marking follow it), but exam_questions has no ordering column:
-- primary-key order is not author order. Persist position so the
-- definition round-trips exactly through postgres-store.js hydrate.
BEGIN;

ALTER TABLE exam_questions ADD COLUMN position INT NOT NULL DEFAULT 0;

COMMIT;
