-- Steps 486-490 forum. Prefixed names avoid collisions with other
-- modules. Counts/scores/solved are derived in service queries: there is
-- deliberately no view/like/activity/score column a client or seed
-- could fill. NOT applied to any live database by this change.
CREATE TABLE forum_categories (
  tenant_id text NOT NULL, id text NOT NULL, slug text NOT NULL,
  title_bn text, title_en text, description_bn text, description_en text,
  visibility text NOT NULL CHECK (visibility IN ('public','members','private_group')),
  group_id text, archived boolean NOT NULL DEFAULT false, seq bigint NOT NULL,
  PRIMARY KEY (tenant_id, id), UNIQUE (tenant_id, slug),
  CHECK (title_bn IS NOT NULL OR title_en IS NOT NULL),
  CHECK ((visibility = 'private_group') = (group_id IS NOT NULL))
);
CREATE TABLE forum_topics (
  tenant_id text NOT NULL, id text NOT NULL, category_id text NOT NULL,
  author_id text NOT NULL, title_bn text, title_en text, body_bn text, body_en text,
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open','closed','merged')),
  pinned boolean NOT NULL DEFAULT false, accepted_reply_id text, merged_into_id text,
  hidden boolean NOT NULL DEFAULT false, hidden_reason text,
  deleted boolean NOT NULL DEFAULT false,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1), seq bigint NOT NULL,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, category_id) REFERENCES forum_categories (tenant_id, id),
  FOREIGN KEY (tenant_id, merged_into_id) REFERENCES forum_topics (tenant_id, id),
  CHECK (title_bn IS NOT NULL OR title_en IS NOT NULL),
  CHECK (body_bn IS NOT NULL OR body_en IS NOT NULL),
  CHECK ((state = 'merged') = (merged_into_id IS NOT NULL)),
  CHECK (merged_into_id IS NULL OR merged_into_id <> id),
  CHECK (NOT hidden OR hidden_reason IS NOT NULL),
  CHECK (NOT deleted OR NOT pinned)
);
CREATE INDEX forum_topics_category ON forum_topics (tenant_id, category_id, pinned, seq)
  WHERE NOT deleted AND NOT hidden AND state <> 'merged';
CREATE TABLE forum_replies (
  tenant_id text NOT NULL, id text NOT NULL, topic_id text NOT NULL,
  original_topic_id text NOT NULL, author_id text NOT NULL,
  body_bn text, body_en text, hidden boolean NOT NULL DEFAULT false, hidden_reason text,
  deleted boolean NOT NULL DEFAULT false, edited_after_accept boolean NOT NULL DEFAULT false,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1), seq bigint NOT NULL,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, topic_id) REFERENCES forum_topics (tenant_id, id),
  CHECK (body_bn IS NOT NULL OR body_en IS NOT NULL),
  CHECK (NOT hidden OR hidden_reason IS NOT NULL)
);
CREATE INDEX forum_replies_topic ON forum_replies (tenant_id, topic_id, seq)
  WHERE NOT deleted AND NOT hidden;
-- Accepted reply must belong to the same tenant; that it belongs to this
-- topic and is not the asker's own reply is enforced in the service and
-- must be re-proven against real PostgreSQL before any live claim.
ALTER TABLE forum_topics ADD CONSTRAINT forum_topics_accepted_fk
  FOREIGN KEY (tenant_id, accepted_reply_id) REFERENCES forum_replies (tenant_id, id);
CREATE TABLE forum_votes (
  tenant_id text NOT NULL, reply_id text NOT NULL, voter_id text NOT NULL,
  value smallint NOT NULL CHECK (value IN (-1, 1)), seq bigint NOT NULL,
  PRIMARY KEY (tenant_id, reply_id, voter_id),
  FOREIGN KEY (tenant_id, reply_id) REFERENCES forum_replies (tenant_id, id) ON DELETE CASCADE
);
CREATE TABLE forum_edit_history (
  tenant_id text NOT NULL, seq bigint NOT NULL, topic_id text, reply_id text,
  editor_id text NOT NULL, title_bn text, title_en text, body_bn text, body_en text,
  PRIMARY KEY (tenant_id, seq),
  CHECK ((topic_id IS NULL) <> (reply_id IS NULL))
);
CREATE TABLE forum_reports (
  tenant_id text NOT NULL, id text NOT NULL, reporter_id text NOT NULL,
  topic_id text NOT NULL, reply_id text, category_id text NOT NULL,
  reason text NOT NULL CHECK (reason IN ('spam','harassment','personal_info','child_safety','misinformation','other')),
  detail text, status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','decided')),
  decision text CHECK (decision IN ('dismiss','hide','close_topic')),
  decided_by text, seq bigint NOT NULL,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, topic_id) REFERENCES forum_topics (tenant_id, id),
  FOREIGN KEY (tenant_id, reply_id) REFERENCES forum_replies (tenant_id, id),
  CHECK ((status = 'decided') = (decision IS NOT NULL))
);
CREATE TABLE forum_appeals (
  tenant_id text NOT NULL, id text NOT NULL, report_id text NOT NULL,
  appellant_id text NOT NULL, grounds text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','decided')),
  outcome text CHECK (outcome IN ('uphold','overturn')), decided_by text, seq bigint NOT NULL,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, report_id) REFERENCES forum_reports (tenant_id, id),
  CHECK ((status = 'decided') = (outcome IS NOT NULL))
);
-- Child-safety flags keep no copy of the blocked content.
CREATE TABLE forum_safety_flags (
  tenant_id text NOT NULL, id text NOT NULL, actor_id text NOT NULL,
  category_id text, kind text NOT NULL CHECK (kind = 'child_safety_blocked'),
  seq bigint NOT NULL, PRIMARY KEY (tenant_id, id)
);
CREATE TABLE forum_events (
  tenant_id text NOT NULL, seq bigint NOT NULL, action text NOT NULL,
  actor_id text NOT NULL, topic_id text, reply_id text, category_id text, reason text,
  message_bn text NOT NULL, message_en text NOT NULL,
  PRIMARY KEY (tenant_id, seq)
);
CREATE TABLE forum_idempotency (
  tenant_id text NOT NULL, actor_id text NOT NULL, idem_key text NOT NULL,
  topic_id text, reply_id text, PRIMARY KEY (tenant_id, actor_id, idem_key),
  CHECK ((topic_id IS NULL) <> (reply_id IS NULL))
);
ALTER TABLE forum_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE forum_categories FORCE ROW LEVEL SECURITY;
ALTER TABLE forum_topics ENABLE ROW LEVEL SECURITY;
ALTER TABLE forum_topics FORCE ROW LEVEL SECURITY;
ALTER TABLE forum_replies ENABLE ROW LEVEL SECURITY;
ALTER TABLE forum_replies FORCE ROW LEVEL SECURITY;
ALTER TABLE forum_votes ENABLE ROW LEVEL SECURITY;
ALTER TABLE forum_votes FORCE ROW LEVEL SECURITY;
ALTER TABLE forum_edit_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE forum_edit_history FORCE ROW LEVEL SECURITY;
ALTER TABLE forum_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE forum_reports FORCE ROW LEVEL SECURITY;
ALTER TABLE forum_appeals ENABLE ROW LEVEL SECURITY;
ALTER TABLE forum_appeals FORCE ROW LEVEL SECURITY;
ALTER TABLE forum_safety_flags ENABLE ROW LEVEL SECURITY;
ALTER TABLE forum_safety_flags FORCE ROW LEVEL SECURITY;
ALTER TABLE forum_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE forum_events FORCE ROW LEVEL SECURITY;
ALTER TABLE forum_idempotency ENABLE ROW LEVEL SECURITY;
ALTER TABLE forum_idempotency FORCE ROW LEVEL SECURITY;
-- Host sets app.tenant_id per request; category visibility, membership,
-- age band and moderator checks stay in the service (and must be
-- re-proven against real PostgreSQL before any live claim).
CREATE POLICY tenant_isolation ON forum_categories USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON forum_topics USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON forum_replies USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON forum_votes USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON forum_edit_history USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON forum_reports USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON forum_appeals USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON forum_safety_flags USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON forum_events USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON forum_idempotency USING (tenant_id = current_setting('app.tenant_id', true));
