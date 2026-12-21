-- Steps 486-490 forum rollback. NOT applied to any live database.
ALTER TABLE forum_topics DROP CONSTRAINT IF EXISTS forum_topics_accepted_fk;
DROP TABLE IF EXISTS forum_idempotency;
DROP TABLE IF EXISTS forum_events;
DROP TABLE IF EXISTS forum_safety_flags;
DROP TABLE IF EXISTS forum_appeals;
DROP TABLE IF EXISTS forum_reports;
DROP TABLE IF EXISTS forum_edit_history;
DROP TABLE IF EXISTS forum_votes;
DROP TABLE IF EXISTS forum_replies;
DROP TABLE IF EXISTS forum_topics;
DROP TABLE IF EXISTS forum_categories;
