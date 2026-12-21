-- Down migration for 0001_review.sql (steps 426-430).
BEGIN;
DROP TABLE IF EXISTS creator_review_reputation_outbox;
DROP TABLE IF EXISTS creator_review_idempotency;
DROP TABLE IF EXISTS creator_review_audit;
DROP TABLE IF EXISTS creator_review_helpful_votes;
DROP TABLE IF EXISTS creator_review_edits;
DROP TABLE IF EXISTS creator_review_reports;
DROP TABLE IF EXISTS creator_review_responses;
DROP TABLE IF EXISTS creator_product_reviews;
COMMIT;
