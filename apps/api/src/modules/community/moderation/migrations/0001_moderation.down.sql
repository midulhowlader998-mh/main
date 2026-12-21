-- Steps 496-500 unified moderation rollback. NOT applied to any live database.
DROP TABLE IF EXISTS moderation_idempotency;
DROP TABLE IF EXISTS moderation_events;
DROP TABLE IF EXISTS moderation_appeals;
DROP TABLE IF EXISTS moderation_actions;
DROP TABLE IF EXISTS moderation_reports;
DROP TABLE IF EXISTS moderation_cases;
