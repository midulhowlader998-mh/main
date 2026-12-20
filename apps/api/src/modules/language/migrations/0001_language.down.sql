-- Down migration for 0001_language.sql. Drops every language_* table
-- (learner progress and content included) — take a backup first.
BEGIN;

DROP TABLE IF EXISTS language_attempts;
DROP TABLE IF EXISTS language_drills;
DROP TABLE IF EXISTS language_cards;
DROP TABLE IF EXISTS language_frames;
DROP TABLE IF EXISTS language_vocab;
DROP TABLE IF EXISTS language_enrollments;
DROP TABLE IF EXISTS language_events;
DROP TABLE IF EXISTS language_kill_switches;

COMMIT;
