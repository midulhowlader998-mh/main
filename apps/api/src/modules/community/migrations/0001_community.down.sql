-- Rollback for 0001_community.sql. Pre-production only: in production
-- posts/reports/moderation/appeals/audit rows are the record proving
-- what was said, sanctioned and overturned. Archive groups and suspend
-- through moderation instead of dropping history.
BEGIN;
DROP TABLE IF EXISTS community_audit_entries;
DROP TABLE IF EXISTS community_suspensions;
DROP TABLE IF EXISTS community_blocks;
DROP TABLE IF EXISTS community_warnings;
DROP TABLE IF EXISTS community_appeals;
DROP TABLE IF EXISTS community_content_snapshots;
DROP TABLE IF EXISTS community_moderation_actions;
DROP TABLE IF EXISTS community_reports;
DROP TABLE IF EXISTS community_votes;
ALTER TABLE community_questions
  DROP CONSTRAINT IF EXISTS community_questions_accepted_answer_fk;
DROP TABLE IF EXISTS community_answers;
DROP TABLE IF EXISTS community_questions;
DROP TABLE IF EXISTS community_reactions;
DROP TABLE IF EXISTS community_comments;
DROP TABLE IF EXISTS community_posts;
DROP TABLE IF EXISTS community_invites;
DROP TABLE IF EXISTS community_memberships;
DROP TABLE IF EXISTS community_groups;
DROP FUNCTION IF EXISTS community_guard_audit_append_only();
DROP FUNCTION IF EXISTS community_guard_comment_depth();
COMMIT;
