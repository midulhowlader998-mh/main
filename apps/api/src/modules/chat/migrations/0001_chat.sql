-- Chat module schema (PostgreSQL). Owner: chat module only.
-- Institution/community chat: tenant_id + RLS on every tenant table.
-- There is deliberately no public-feed / follower / discovery table:
-- conversations exist only inside a tenant, between tenant members.
-- Membership facts (tenant + community groups) are owned by the
-- identity/tenant/community modules; chat stores ids, not copies of
-- membership truth, and the service checks the directory before writes.
--
-- Honesty in the schema: a message is 'visible' only with visible_at;
-- 'held'/'rejected' messages are never returned to participants by the
-- service; read receipts are rows created only by a real mark-read.

BEGIN;

CREATE TABLE chat_conversations (
  id              text PRIMARY KEY,
  tenant_id       text NOT NULL,
  kind            text NOT NULL CHECK (kind IN ('direct', 'group')),
  name            text CHECK (kind = 'group' OR name IS NULL),
  shared_group_id text,  -- community group that authorised a direct chat
  direct_key      text,  -- sorted "userA:userB", direct chats only
  created_by      text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  archived_at     timestamptz,
  archived_by     text,
  last_seq        bigint NOT NULL DEFAULT 0 CHECK (last_seq >= 0),
  last_message_at timestamptz,
  CHECK (kind <> 'direct' OR direct_key IS NOT NULL),
  CHECK (kind <> 'group' OR (name IS NOT NULL AND direct_key IS NULL)),
  CHECK ((archived_at IS NULL) = (archived_by IS NULL))
);
-- One direct conversation per pair per tenant, ever (dedupe on open).
CREATE UNIQUE INDEX chat_direct_once
  ON chat_conversations (tenant_id, direct_key) WHERE kind = 'direct';
CREATE INDEX chat_conversations_tenant
  ON chat_conversations (tenant_id, last_message_at DESC NULLS LAST);

CREATE TABLE chat_participants (
  conversation_id text NOT NULL REFERENCES chat_conversations(id),
  tenant_id       text NOT NULL,
  user_id         text NOT NULL,
  role            text NOT NULL DEFAULT 'member'
                    CHECK (role IN ('owner', 'admin', 'member')),
  joined_at       timestamptz NOT NULL DEFAULT now(),
  left_at         timestamptz,
  joined_seq      bigint NOT NULL DEFAULT 0 CHECK (joined_seq >= 0),
  last_read_seq   bigint NOT NULL DEFAULT 0 CHECK (last_read_seq >= joined_seq),
  last_read_at    timestamptz,
  muted           boolean NOT NULL DEFAULT false,
  PRIMARY KEY (conversation_id, user_id)
);
CREATE INDEX chat_participants_user
  ON chat_participants (tenant_id, user_id) WHERE left_at IS NULL;
-- At most one active owner per group.
CREATE UNIQUE INDEX chat_one_active_owner
  ON chat_participants (conversation_id)
  WHERE role = 'owner' AND left_at IS NULL;

CREATE TABLE chat_messages (
  id                text PRIMARY KEY,
  conversation_id   text NOT NULL REFERENCES chat_conversations(id),
  tenant_id         text NOT NULL,
  seq               bigint NOT NULL CHECK (seq >= 1),
  author_id         text NOT NULL,
  -- Retained server-side after delete/reject for moderation/audit;
  -- participant-facing views tombstone it (body = NULL in API output).
  body              text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 4000),
  status            text NOT NULL DEFAULT 'visible'
                      CHECK (status IN ('visible', 'held', 'rejected', 'deleted')),
  hold_reason       text CHECK (hold_reason IS NULL OR hold_reason IN
                      ('term_match', 'sender_hold', 'report_threshold', 'moderator_hold')),
  client_message_id text,
  reply_to_id       text REFERENCES chat_messages(id),
  created_at        timestamptz NOT NULL DEFAULT now(),
  visible_at        timestamptz,
  edited_at         timestamptz,
  edit_count        integer NOT NULL DEFAULT 0 CHECK (edit_count >= 0),
  edit_history      jsonb NOT NULL DEFAULT '[]',  -- moderators only
  deleted_at        timestamptz,
  deleted_by        text,
  UNIQUE (conversation_id, seq),
  CHECK (status <> 'visible' OR visible_at IS NOT NULL),
  CHECK (status <> 'held' OR hold_reason IS NOT NULL),
  CHECK ((status = 'deleted') = (deleted_at IS NOT NULL)),
  CHECK (reply_to_id IS NULL OR reply_to_id <> id)
);
-- Idempotent send: one message per client id per sender per conversation.
CREATE UNIQUE INDEX chat_client_message_once
  ON chat_messages (conversation_id, author_id, client_message_id)
  WHERE client_message_id IS NOT NULL;
CREATE INDEX chat_messages_page
  ON chat_messages (conversation_id, seq DESC);
CREATE INDEX chat_messages_held_queue
  ON chat_messages (tenant_id, created_at) WHERE status = 'held';

CREATE TABLE chat_reactions (
  message_id      text NOT NULL REFERENCES chat_messages(id),
  conversation_id text NOT NULL REFERENCES chat_conversations(id),
  tenant_id       text NOT NULL,
  user_id         text NOT NULL,
  emoji           text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (message_id, user_id, emoji)
);

-- One row per (message, reader), written only by an explicit mark-read.
CREATE TABLE chat_read_receipts (
  message_id text NOT NULL REFERENCES chat_messages(id),
  tenant_id  text NOT NULL,
  user_id    text NOT NULL,
  read_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (message_id, user_id)
);

CREATE TABLE chat_blocks (
  tenant_id  text NOT NULL,
  blocker_id text NOT NULL,
  blocked_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, blocker_id, blocked_id),
  CHECK (blocker_id <> blocked_id)
);

CREATE TABLE chat_reports (
  id               text PRIMARY KEY,
  tenant_id        text NOT NULL,
  conversation_id  text NOT NULL REFERENCES chat_conversations(id),
  message_id       text NOT NULL REFERENCES chat_messages(id),
  reporter_id      text NOT NULL,
  reported_user_id text NOT NULL,
  reason           text NOT NULL CHECK (reason IN
                     ('spam', 'harassment', 'hate', 'sexual', 'violence',
                      'misinformation', 'other')),
  details          text CHECK (details IS NULL OR char_length(details) <= 1000),
  status           text NOT NULL DEFAULT 'open'
                     CHECK (status IN ('open', 'resolved', 'dismissed')),
  created_at       timestamptz NOT NULL DEFAULT now(),
  resolved_by      text,
  resolved_at      timestamptz,
  resolution_note  text,
  CHECK (reporter_id <> reported_user_id),
  CHECK ((status = 'open') = (resolved_at IS NULL))
);
-- One open report per reporter per message (dedupe; closed ones are history).
CREATE UNIQUE INDEX chat_report_once_open
  ON chat_reports (message_id, reporter_id) WHERE status = 'open';
CREATE INDEX chat_reports_queue
  ON chat_reports (tenant_id, created_at) WHERE status = 'open';

-- Senders under moderation hold: every new message is held for review.
CREATE TABLE chat_sender_holds (
  tenant_id  text NOT NULL,
  user_id    text NOT NULL,
  reason     text,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id)
);

-- Append-only moderation/ops audit (incl. cross-tenant ops reads).
CREATE TABLE chat_audit_events (
  id          text PRIMARY KEY,
  tenant_id   text NOT NULL,
  actor_id    text NOT NULL,
  action      text NOT NULL,
  target_type text NOT NULL,
  target_id   text NOT NULL,
  reason      text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX chat_audit_tenant ON chat_audit_events (tenant_id, created_at);

-- Kill-switch: scope 'module' or a feature flag. While disabled,
-- mutations fail honestly; reads/history stay available.
CREATE TABLE chat_kill_switches (
  scope      text PRIMARY KEY CHECK (scope IN
               ('module', 'directMessages', 'groups', 'sending', 'reactions', 'reports')),
  enabled    boolean NOT NULL DEFAULT true,
  updated_by text,
  reason     text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO chat_kill_switches (scope) VALUES
  ('module'), ('directMessages'), ('groups'), ('sending'), ('reactions'), ('reports');

ALTER TABLE chat_conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_participants  ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_messages      ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_reactions     ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_read_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_blocks        ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_reports       ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_sender_holds  ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_audit_events  ENABLE ROW LEVEL SECURITY;
-- chat_kill_switches is platform ops state, not tenant data;
-- reachable only through the ops/admin path, never user APIs.

CREATE POLICY chat_tenant_isolation ON chat_conversations
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY chat_tenant_isolation ON chat_participants
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY chat_tenant_isolation ON chat_messages
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY chat_tenant_isolation ON chat_reactions
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY chat_tenant_isolation ON chat_read_receipts
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY chat_tenant_isolation ON chat_blocks
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY chat_tenant_isolation ON chat_reports
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY chat_tenant_isolation ON chat_sender_holds
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY chat_tenant_isolation ON chat_audit_events
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

COMMIT;
