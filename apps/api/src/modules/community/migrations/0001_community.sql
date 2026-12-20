-- Community module schema (PostgreSQL). Owner: community module only.
-- Mirrors types.ts/store.ts: groups/channels, memberships, invites,
-- posts, comments (one reply level), reactions, Q&A with accepted
-- answers and votes, reports, moderation actions, appeals, warnings,
-- blocks, suspensions, content snapshots and an append-only audit trail.
-- This is group/community space, not a personal feed: there is
-- deliberately no follow/share/feed table (owner-cancelled 2026-12-20).
--
-- Enforced here, not only in the service:
--   * one membership per (group, user), at most one owner membership
--     per group, invite codes unique per group with used <= max uses;
--   * one reaction and one vote per user per target (PK), no self-block,
--     one open report per reporter per target, one appeal per action;
--   * removed posts/comments are tombstones (body blanked) while
--     removed questions/answers keep their body, exactly as posts.ts
--     vs qa.ts behave; an accepted answer must belong to its question
--     (composite FK) and a reply's parent must be on the same post;
--   * moderation coherence: dismissals sanction nobody, suspensions
--     carry their end time, bans name their group, content removal
--     needs a content target, every sanction carries a written note;
--   * the audit trail is append-only (trigger refuses UPDATE/DELETE).
-- Derived counters (member_count, comment_count, reaction_counts,
-- answer_count, score) are stored because the domain types carry them,
-- but the source of truth is always the underlying rows; reputation is
-- computed from evidence and deliberately has no table or balance.
-- What stays in the service: private-group existence hiding, join
-- policy decisions, channel posting rights, edit windows, pin caps
-- (config), rate limits (in-memory window), appeal decider differing
-- from the original moderator, and who may moderate where.
--
-- Platform-level community: no tenant_id in the domain (institution
-- spaces are a separate supervised surface), so tenant RLS does not
-- apply. Tables are reachable only through the community service path,
-- never directly from user APIs; that role separation is
-- server/coordinator work and is not claimed by this migration.
-- Ownership transfer note: demote the old owner before promoting the
-- new one in the same transaction (the one-owner index is immediate).

BEGIN;

CREATE TABLE community_groups (
  id               text PRIMARY KEY,
  slug             text NOT NULL UNIQUE
                     CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$')
                     CHECK (char_length(slug) <= 80),
  name             text NOT NULL
                     CHECK (char_length(btrim(name)) BETWEEN 1 AND 100),
  description      text NOT NULL DEFAULT ''
                     CHECK (char_length(description) <= 2000),
  kind             text NOT NULL DEFAULT 'group'
                     CHECK (kind IN ('group','channel')),
  visibility       text NOT NULL DEFAULT 'public'
                     CHECK (visibility IN ('public','private')),
  join_policy      text NOT NULL DEFAULT 'open'
                     CHECK (join_policy IN ('open','approval','invite_only')),
  comments_enabled boolean NOT NULL DEFAULT true,
  owner_id         text NOT NULL CHECK (char_length(btrim(owner_id)) > 0),
  member_count     integer NOT NULL DEFAULT 1 CHECK (member_count >= 0),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  archived_at      timestamptz,
  CHECK (updated_at >= created_at),
  CHECK (archived_at IS NULL OR archived_at >= created_at)
);
CREATE INDEX community_groups_discovery
  ON community_groups (member_count DESC, created_at DESC)
  WHERE visibility = 'public' AND archived_at IS NULL;
CREATE INDEX community_groups_owner ON community_groups (owner_id);

CREATE TABLE community_memberships (
  group_id   text NOT NULL
               REFERENCES community_groups(id) ON DELETE RESTRICT,
  user_id    text NOT NULL CHECK (char_length(btrim(user_id)) > 0),
  role       text NOT NULL DEFAULT 'member'
               CHECK (role IN ('owner','admin','member')),
  status     text NOT NULL DEFAULT 'active'
               CHECK (status IN ('active','pending','banned')),
  joined_at  timestamptz NOT NULL DEFAULT now(),
  decided_by text,
  ban_reason text NOT NULL DEFAULT '',
  PRIMARY KEY (group_id, user_id),
  CHECK (status <> 'banned'
         OR char_length(btrim(ban_reason)) BETWEEN 1 AND 500),
  CHECK (status = 'banned' OR ban_reason = '')
);
-- At most one owner membership per group, ever.
CREATE UNIQUE INDEX community_memberships_one_owner
  ON community_memberships (group_id) WHERE role = 'owner';
CREATE INDEX community_memberships_user
  ON community_memberships (user_id, status, joined_at DESC);
CREATE INDEX community_memberships_group_status
  ON community_memberships (group_id, status, joined_at);

CREATE TABLE community_invites (
  id          text PRIMARY KEY,
  group_id    text NOT NULL
                REFERENCES community_groups(id) ON DELETE RESTRICT,
  code        text NOT NULL CHECK (char_length(btrim(code)) > 0),
  created_by  text NOT NULL CHECK (char_length(btrim(created_by)) > 0),
  max_uses    integer CHECK (max_uses >= 1),
  used_count  integer NOT NULL DEFAULT 0 CHECK (used_count >= 0),
  expires_at  timestamptz NOT NULL,
  revoked_at  timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (group_id, code),
  CHECK (expires_at > created_at),
  CHECK (max_uses IS NULL OR used_count <= max_uses),
  CHECK (revoked_at IS NULL OR revoked_at >= created_at)
);
CREATE INDEX community_invites_group
  ON community_invites (group_id, created_at DESC);

CREATE TABLE community_posts (
  id              text PRIMARY KEY,
  group_id        text NOT NULL
                    REFERENCES community_groups(id) ON DELETE RESTRICT,
  author_id       text NOT NULL CHECK (char_length(btrim(author_id)) > 0),
  body            text NOT NULL CHECK (char_length(body) <= 10000),
  pinned          boolean NOT NULL DEFAULT false,
  edit_count      integer NOT NULL DEFAULT 0 CHECK (edit_count >= 0),
  comment_count   integer NOT NULL DEFAULT 0 CHECK (comment_count >= 0),
  reaction_counts jsonb NOT NULL DEFAULT '{}'::jsonb
                    CHECK (jsonb_typeof(reaction_counts) = 'object'),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  removed_at      timestamptz,
  removed_by      text,
  removal_reason  text NOT NULL DEFAULT '',
  UNIQUE (id, group_id),
  CHECK (updated_at >= created_at),
  -- Tombstone rule (posts.ts): live posts have a body; removed posts
  -- have it blanked, are unpinned, and name who removed them.
  CHECK ((removed_at IS NULL AND char_length(btrim(body)) > 0
          AND removed_by IS NULL)
         OR (removed_at IS NOT NULL AND body = '' AND NOT pinned
             AND removed_by IS NOT NULL))
);
CREATE INDEX community_posts_group_page
  ON community_posts (group_id, pinned DESC, created_at DESC);
CREATE INDEX community_posts_author
  ON community_posts (author_id, created_at DESC);

CREATE TABLE community_comments (
  id                text PRIMARY KEY,
  post_id           text NOT NULL,
  group_id          text NOT NULL,
  author_id         text NOT NULL CHECK (char_length(btrim(author_id)) > 0),
  parent_comment_id text,
  body              text NOT NULL CHECK (char_length(body) <= 5000),
  edit_count        integer NOT NULL DEFAULT 0 CHECK (edit_count >= 0),
  reaction_counts   jsonb NOT NULL DEFAULT '{}'::jsonb
                      CHECK (jsonb_typeof(reaction_counts) = 'object'),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  removed_at        timestamptz,
  removed_by        text,
  removal_reason    text NOT NULL DEFAULT '',
  UNIQUE (post_id, id),
  -- The comment's group must be its post's group.
  FOREIGN KEY (post_id, group_id)
    REFERENCES community_posts (id, group_id) ON DELETE RESTRICT,
  -- A reply's parent must be a comment on the same post.
  FOREIGN KEY (post_id, parent_comment_id)
    REFERENCES community_comments (post_id, id) ON DELETE RESTRICT,
  CHECK (updated_at >= created_at),
  CHECK (parent_comment_id IS NULL OR parent_comment_id <> id),
  CHECK ((removed_at IS NULL AND char_length(btrim(body)) > 0
          AND removed_by IS NULL)
         OR (removed_at IS NOT NULL AND body = ''
             AND removed_by IS NOT NULL))
);
CREATE INDEX community_comments_post
  ON community_comments (post_id, created_at);
CREATE INDEX community_comments_author
  ON community_comments (author_id, created_at DESC);

-- One reply level (posts.ts): a parent comment must itself be top-level.
-- Cross-row, so a trigger; the composite FK above already pins the post.
CREATE OR REPLACE FUNCTION community_guard_comment_depth() RETURNS trigger AS $$
DECLARE
  parent_parent text;
BEGIN
  IF NEW.parent_comment_id IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT parent_comment_id INTO parent_parent
    FROM community_comments WHERE id = NEW.parent_comment_id;
  IF parent_parent IS NOT NULL THEN
    RAISE EXCEPTION 'replies nest one level deep'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER community_comments_depth
  BEFORE INSERT OR UPDATE OF parent_comment_id ON community_comments
  FOR EACH ROW EXECUTE FUNCTION community_guard_comment_depth();

-- Polymorphic target (post|comment): no FK is possible, so existence
-- and membership checks stay in the service (react() in posts.ts).
CREATE TABLE community_reactions (
  target_type text NOT NULL CHECK (target_type IN ('post','comment')),
  target_id   text NOT NULL,
  user_id     text NOT NULL CHECK (char_length(btrim(user_id)) > 0),
  type        text NOT NULL CHECK (type IN
                ('like','love','insightful','celebrate','support')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (target_type, target_id, user_id)
);
CREATE INDEX community_reactions_user ON community_reactions (user_id);

CREATE TABLE community_questions (
  id                 text PRIMARY KEY,
  group_id           text NOT NULL
                       REFERENCES community_groups(id) ON DELETE RESTRICT,
  author_id          text NOT NULL CHECK (char_length(btrim(author_id)) > 0),
  title              text NOT NULL
                       CHECK (char_length(btrim(title)) BETWEEN 1 AND 200),
  body               text NOT NULL DEFAULT ''
                       CHECK (char_length(body) <= 10000),
  tags               text[] NOT NULL DEFAULT '{}'
                       CHECK (cardinality(tags) <= 5),
  accepted_answer_id text,
  answer_count       integer NOT NULL DEFAULT 0 CHECK (answer_count >= 0),
  score              integer NOT NULL DEFAULT 0,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  removed_at         timestamptz,
  removed_by         text,
  UNIQUE (id, group_id),
  CHECK (updated_at >= created_at),
  -- qa.ts removal keeps the body but clears the accepted mark.
  CHECK ((removed_at IS NULL) = (removed_by IS NULL)),
  CHECK (removed_at IS NULL OR accepted_answer_id IS NULL)
);
CREATE INDEX community_questions_group_page
  ON community_questions (group_id, created_at DESC) WHERE removed_at IS NULL;
CREATE INDEX community_questions_author
  ON community_questions (author_id, created_at DESC);
CREATE INDEX community_questions_tags
  ON community_questions USING gin (tags);

CREATE TABLE community_answers (
  id         text PRIMARY KEY,
  question_id text NOT NULL,
  group_id   text NOT NULL,
  author_id  text NOT NULL CHECK (char_length(btrim(author_id)) > 0),
  body       text NOT NULL
               CHECK (char_length(btrim(body)) BETWEEN 1 AND 10000),
  score      integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  removed_at timestamptz,
  removed_by text,
  UNIQUE (question_id, id),
  -- The answer's group must be its question's group.
  FOREIGN KEY (question_id, group_id)
    REFERENCES community_questions (id, group_id) ON DELETE RESTRICT,
  CHECK (updated_at >= created_at),
  CHECK ((removed_at IS NULL) = (removed_by IS NULL))
);
CREATE INDEX community_answers_question
  ON community_answers (question_id, score DESC, created_at)
  WHERE removed_at IS NULL;
CREATE INDEX community_answers_author
  ON community_answers (author_id, created_at DESC);

-- The accepted answer must be an answer to this very question.
ALTER TABLE community_questions
  ADD CONSTRAINT community_questions_accepted_answer_fk
  FOREIGN KEY (id, accepted_answer_id)
  REFERENCES community_answers (question_id, id)
  ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;

-- Polymorphic target (question|answer), as with reactions.
CREATE TABLE community_votes (
  target_type text NOT NULL CHECK (target_type IN ('question','answer')),
  target_id   text NOT NULL,
  user_id     text NOT NULL CHECK (char_length(btrim(user_id)) > 0),
  value       smallint NOT NULL CHECK (value IN (1, -1)),
  PRIMARY KEY (target_type, target_id, user_id)
);
CREATE INDEX community_votes_user ON community_votes (user_id);

CREATE TABLE community_reports (
  id            text PRIMARY KEY,
  reporter_id   text NOT NULL CHECK (char_length(btrim(reporter_id)) > 0),
  target_type   text NOT NULL CHECK (target_type IN
                  ('post','comment','question','answer','user')),
  target_id     text NOT NULL,
  group_id      text REFERENCES community_groups(id) ON DELETE RESTRICT,
  reason        text NOT NULL CHECK (reason IN (
                  'spam','harassment','hate','sexual_content','violence',
                  'scam_fraud','misinformation','copyright','other')),
  detail        text NOT NULL DEFAULT ''
                  CHECK (char_length(detail) <= 2000),
  status        text NOT NULL DEFAULT 'open'
                  CHECK (status IN ('open','dismissed','actioned')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  decided_by    text,
  decided_at    timestamptz,
  decision_note text NOT NULL DEFAULT '',
  CHECK ((status = 'open') = (decided_at IS NULL)),
  CHECK (status = 'open' OR decided_by IS NOT NULL),
  CHECK (target_type <> 'user' OR reporter_id <> target_id)
);
-- Duplicate open reports from one reporter are idempotent (moderation.ts).
CREATE UNIQUE INDEX community_reports_one_open
  ON community_reports (reporter_id, target_type, target_id)
  WHERE status = 'open';
CREATE INDEX community_reports_queue
  ON community_reports (group_id, created_at) WHERE status = 'open';

CREATE TABLE community_moderation_actions (
  id                 text PRIMARY KEY,
  report_id          text REFERENCES community_reports(id) ON DELETE RESTRICT,
  moderator_id       text NOT NULL
                       CHECK (char_length(btrim(moderator_id)) > 0),
  kind               text NOT NULL CHECK (kind IN (
                       'dismiss','remove_content','warn_user','suspend_user',
                       'ban_from_group')),
  target_type        text NOT NULL CHECK (target_type IN
                       ('post','comment','question','answer','user')),
  target_id          text NOT NULL,
  sanctioned_user_id text,
  group_id           text REFERENCES community_groups(id) ON DELETE RESTRICT,
  note               text NOT NULL
                       CHECK (char_length(btrim(note)) BETWEEN 1 AND 1000),
  suspend_until      timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  overturned_at      timestamptz,
  overturned_by      text,
  -- A dismissal sanctions nobody; every other action names its user.
  CHECK ((kind = 'dismiss') = (sanctioned_user_id IS NULL)),
  CHECK ((kind = 'suspend_user') = (suspend_until IS NOT NULL)),
  CHECK (kind <> 'ban_from_group' OR group_id IS NOT NULL),
  CHECK (kind <> 'remove_content' OR target_type <> 'user'),
  CHECK ((overturned_at IS NULL) = (overturned_by IS NULL)),
  CHECK (overturned_at IS NULL OR overturned_at >= created_at)
);
CREATE INDEX community_moderation_sanctioned
  ON community_moderation_actions (sanctioned_user_id, created_at DESC)
  WHERE sanctioned_user_id IS NOT NULL;
CREATE INDEX community_moderation_group
  ON community_moderation_actions (group_id, created_at DESC)
  WHERE group_id IS NOT NULL;

-- Removed-content body kept so an overturned appeal can restore it.
-- Moderator-only data: never returned by member-facing reads.
CREATE TABLE community_content_snapshots (
  action_id text PRIMARY KEY
              REFERENCES community_moderation_actions(id) ON DELETE RESTRICT,
  body      text NOT NULL
);

CREATE TABLE community_appeals (
  id            text PRIMARY KEY,
  action_id     text NOT NULL UNIQUE
                  REFERENCES community_moderation_actions(id)
                  ON DELETE RESTRICT,
  appellant_id  text NOT NULL CHECK (char_length(btrim(appellant_id)) > 0),
  grounds       text NOT NULL
                  CHECK (char_length(btrim(grounds)) BETWEEN 1 AND 2000),
  status        text NOT NULL DEFAULT 'open'
                  CHECK (status IN ('open','upheld','overturned')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  decided_by    text,
  decided_at    timestamptz,
  decision_note text NOT NULL DEFAULT '',
  CHECK ((status = 'open') = (decided_at IS NULL)),
  CHECK (status = 'open'
         OR (decided_by IS NOT NULL
             AND char_length(btrim(decision_note)) BETWEEN 1 AND 1000))
);
CREATE INDEX community_appeals_appellant
  ON community_appeals (appellant_id, created_at DESC);
CREATE INDEX community_appeals_queue
  ON community_appeals (created_at) WHERE status = 'open';

CREATE TABLE community_warnings (
  id           text PRIMARY KEY,
  user_id      text NOT NULL CHECK (char_length(btrim(user_id)) > 0),
  moderator_id text NOT NULL CHECK (char_length(btrim(moderator_id)) > 0),
  note         text NOT NULL
                 CHECK (char_length(btrim(note)) BETWEEN 1 AND 1000),
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX community_warnings_user
  ON community_warnings (user_id, created_at DESC);

CREATE TABLE community_blocks (
  blocker_id text NOT NULL CHECK (char_length(btrim(blocker_id)) > 0),
  blocked_id text NOT NULL CHECK (char_length(btrim(blocked_id)) > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (blocker_id, blocked_id),
  CHECK (blocker_id <> blocked_id)
);
CREATE INDEX community_blocks_blocked ON community_blocks (blocked_id);

-- Community-wide suspension: one live end-time per user (the latest
-- sanction wins, moderation.ts); expired rows are simply inert.
CREATE TABLE community_suspensions (
  user_id         text PRIMARY KEY CHECK (char_length(btrim(user_id)) > 0),
  suspended_until timestamptz NOT NULL,
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE community_audit_entries (
  id          text PRIMARY KEY,
  group_id    text REFERENCES community_groups(id) ON DELETE RESTRICT,
  actor_id    text NOT NULL CHECK (char_length(btrim(actor_id)) > 0),
  action      text NOT NULL CHECK (char_length(btrim(action)) > 0),
  target_type text NOT NULL CHECK (char_length(btrim(target_type)) > 0),
  target_id   text NOT NULL,
  detail      text NOT NULL DEFAULT '',
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX community_audit_group
  ON community_audit_entries (group_id, created_at DESC)
  WHERE group_id IS NOT NULL;
CREATE INDEX community_audit_actor
  ON community_audit_entries (actor_id, created_at DESC);

CREATE OR REPLACE FUNCTION community_guard_audit_append_only()
RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'community audit trail is append-only'
    USING ERRCODE = 'check_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER community_audit_append_only
  BEFORE UPDATE OR DELETE ON community_audit_entries
  FOR EACH ROW EXECUTE FUNCTION community_guard_audit_append_only();

COMMIT;
