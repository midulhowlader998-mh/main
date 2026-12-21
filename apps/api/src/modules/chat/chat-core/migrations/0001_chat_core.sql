-- Steps 491-495 chat core. Prefixed names avoid collisions with the
-- existing institution chat module. Delivery/read/unread are derived in
-- service queries from receipt rows: there is deliberately no delivered
-- flag, read flag or unread counter a client or seed could fill.
-- NOT applied to any live database by this change.
CREATE TABLE chat_core_conversations (
  tenant_id text NOT NULL, id text NOT NULL,
  context_type text NOT NULL CHECK (context_type IN ('order','contract','classroom','group','support')),
  context_id text NOT NULL, signature text NOT NULL,
  context_label_bn text, context_label_en text,
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open','archived')),
  has_minor boolean NOT NULL DEFAULT false, seq bigint NOT NULL,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, context_type, context_id, signature)
);
CREATE TABLE chat_core_participants (
  tenant_id text NOT NULL, conversation_id text NOT NULL, user_id text NOT NULL,
  role text NOT NULL CHECK (role IN ('buyer','seller','client','freelancer',
    'student','teacher','guardian','member','support_agent')),
  age_band text NOT NULL CHECK (age_band IN ('adult','minor','unknown')),
  last_read_seq bigint NOT NULL DEFAULT 0 CHECK (last_read_seq >= 0),
  PRIMARY KEY (tenant_id, conversation_id, user_id),
  FOREIGN KEY (tenant_id, conversation_id) REFERENCES chat_core_conversations (tenant_id, id),
  -- Minors (and unknown age, not proven adult) hold only student/member roles.
  CHECK (age_band = 'adult' OR role IN ('student','member'))
);
-- Verified guardian/teacher relations as proven by the host context port;
-- every adult-minor pair in a conversation must have one (service-enforced,
-- to be re-proven against real PostgreSQL before any live claim).
CREATE TABLE chat_core_verified_relations (
  tenant_id text NOT NULL, conversation_id text NOT NULL,
  adult_id text NOT NULL, minor_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('guardian','teacher')),
  PRIMARY KEY (tenant_id, conversation_id, adult_id, minor_id),
  FOREIGN KEY (tenant_id, conversation_id) REFERENCES chat_core_conversations (tenant_id, id)
);
CREATE TABLE chat_core_messages (
  tenant_id text NOT NULL, id text NOT NULL, conversation_id text NOT NULL,
  sender_id text NOT NULL, body_bn text, body_en text,
  client_message_id text, warnings text[] NOT NULL DEFAULT '{}',
  hidden boolean NOT NULL DEFAULT false, hidden_reason text,
  deleted boolean NOT NULL DEFAULT false,
  delivery_status text NOT NULL DEFAULT 'stored' CHECK (delivery_status IN
    ('stored','not_connected','delivered','partially_delivered','delivery_failed_retryable')),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1), seq bigint NOT NULL,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, conversation_id) REFERENCES chat_core_conversations (tenant_id, id),
  CHECK (body_bn IS NOT NULL OR body_en IS NOT NULL OR client_message_id IS NOT NULL),
  CHECK (NOT hidden OR hidden_reason IS NOT NULL)
);
CREATE UNIQUE INDEX chat_core_messages_idem ON chat_core_messages
  (tenant_id, conversation_id, sender_id, client_message_id)
  WHERE client_message_id IS NOT NULL;
CREATE INDEX chat_core_messages_conv ON chat_core_messages (tenant_id, conversation_id, seq);
-- Delivered only where the host delivery port confirmed that recipient.
CREATE TABLE chat_core_delivery_receipts (
  tenant_id text NOT NULL, message_id text NOT NULL, recipient_id text NOT NULL,
  seq bigint NOT NULL,
  PRIMARY KEY (tenant_id, message_id, recipient_id),
  FOREIGN KEY (tenant_id, message_id) REFERENCES chat_core_messages (tenant_id, id)
);
CREATE TABLE chat_core_attachments (
  tenant_id text NOT NULL, message_id text NOT NULL, file_id text NOT NULL,
  name text NOT NULL, mime text NOT NULL CHECK (mime IN ('image/png','image/jpeg',
    'image/webp','application/pdf','text/plain','application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document')),
  size_bytes bigint NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 10485760),
  removed boolean NOT NULL DEFAULT false,
  PRIMARY KEY (tenant_id, message_id),
  FOREIGN KEY (tenant_id, message_id) REFERENCES chat_core_messages (tenant_id, id)
);
CREATE TABLE chat_core_edit_history (
  tenant_id text NOT NULL, seq bigint NOT NULL, message_id text NOT NULL,
  editor_id text NOT NULL, body_bn text, body_en text,
  PRIMARY KEY (tenant_id, seq),
  FOREIGN KEY (tenant_id, message_id) REFERENCES chat_core_messages (tenant_id, id)
);
CREATE TABLE chat_core_blocks (
  tenant_id text NOT NULL, blocker_id text NOT NULL, blocked_id text NOT NULL,
  seq bigint NOT NULL,
  PRIMARY KEY (tenant_id, blocker_id, blocked_id),
  CHECK (blocker_id <> blocked_id)
);
CREATE TABLE chat_core_reports (
  tenant_id text NOT NULL, id text NOT NULL, reporter_id text NOT NULL,
  conversation_id text NOT NULL, message_id text NOT NULL,
  reason text NOT NULL CHECK (reason IN ('spam','harassment','personal_info',
    'child_safety','fraud','other')),
  detail text, status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','decided')),
  decision text CHECK (decision IN ('dismiss','hide','restore')), decided_by text,
  seq bigint NOT NULL,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, message_id) REFERENCES chat_core_messages (tenant_id, id),
  CHECK ((status = 'decided') = (decision IS NOT NULL))
);
CREATE TABLE chat_core_mediator_grants (
  tenant_id text NOT NULL, conversation_id text NOT NULL, mediator_id text NOT NULL,
  dispute_id text NOT NULL, granted_by text NOT NULL,
  active boolean NOT NULL DEFAULT true, seq bigint NOT NULL,
  PRIMARY KEY (tenant_id, conversation_id, mediator_id),
  FOREIGN KEY (tenant_id, conversation_id) REFERENCES chat_core_conversations (tenant_id, id)
);
-- Child-safety flags keep no copy of the blocked content.
CREATE TABLE chat_core_safety_flags (
  tenant_id text NOT NULL, id text NOT NULL, actor_id text NOT NULL,
  conversation_id text, kind text NOT NULL CHECK (kind = 'child_safety_blocked'),
  seq bigint NOT NULL, PRIMARY KEY (tenant_id, id)
);
CREATE TABLE chat_core_events (
  tenant_id text NOT NULL, seq bigint NOT NULL, action text NOT NULL,
  actor_id text NOT NULL, conversation_id text, message_id text, reason text,
  message_bn text NOT NULL, message_en text NOT NULL,
  PRIMARY KEY (tenant_id, seq)
);
ALTER TABLE chat_core_conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_core_conversations FORCE ROW LEVEL SECURITY;
ALTER TABLE chat_core_participants ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_core_participants FORCE ROW LEVEL SECURITY;
ALTER TABLE chat_core_verified_relations ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_core_verified_relations FORCE ROW LEVEL SECURITY;
ALTER TABLE chat_core_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_core_messages FORCE ROW LEVEL SECURITY;
ALTER TABLE chat_core_delivery_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_core_delivery_receipts FORCE ROW LEVEL SECURITY;
ALTER TABLE chat_core_attachments ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_core_attachments FORCE ROW LEVEL SECURITY;
ALTER TABLE chat_core_edit_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_core_edit_history FORCE ROW LEVEL SECURITY;
ALTER TABLE chat_core_blocks ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_core_blocks FORCE ROW LEVEL SECURITY;
ALTER TABLE chat_core_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_core_reports FORCE ROW LEVEL SECURITY;
ALTER TABLE chat_core_mediator_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_core_mediator_grants FORCE ROW LEVEL SECURITY;
ALTER TABLE chat_core_safety_flags ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_core_safety_flags FORCE ROW LEVEL SECURITY;
ALTER TABLE chat_core_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_core_events FORCE ROW LEVEL SECURITY;
-- Host sets app.tenant_id per request; participant, age-band, mediator and
-- moderator checks stay in the service (and must be re-proven against real
-- PostgreSQL before any live claim).
CREATE POLICY tenant_isolation ON chat_core_conversations USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON chat_core_participants USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON chat_core_verified_relations USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON chat_core_messages USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON chat_core_delivery_receipts USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON chat_core_attachments USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON chat_core_edit_history USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON chat_core_blocks USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON chat_core_reports USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON chat_core_mediator_grants USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON chat_core_safety_flags USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON chat_core_events USING (tenant_id = current_setting('app.tenant_id', true));
