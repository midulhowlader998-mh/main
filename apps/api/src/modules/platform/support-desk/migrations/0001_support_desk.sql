-- Steps 791-795 platform support desk. Prefixed names avoid collisions
-- with the tenant helpdesk (modules/support) and developer forum.
-- There is deliberately no date/time column anywhere: ordering is by
-- sequence, and no response-time promise is stored or implied.
-- CHECKs keep the honest states honest at rest: resolved implies a
-- resolution summary, a duplicate link implies closed, a stored
-- attachment implies a storage reference and a not-stored one has
-- none, a published article passed the bilingual gate. Notification
-- status can only be sent when a connected port confirmed it; the
-- column has no default that claims delivery.
-- NOT applied to any live database by this change.
CREATE TABLE support_desk_tickets (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  requester_id text NOT NULL,
  category text NOT NULL
    CHECK (category IN ('account','billing','technical','content',
                        'safety','other')),
  queue text NOT NULL,
  priority text NOT NULL DEFAULT 'normal'
    CHECK (priority IN ('low','normal','high','urgent')),
  status text NOT NULL DEFAULT 'open'
    CHECK (status IN ('open','in_progress','waiting_requester',
                      'resolved','closed','withdrawn')),
  subject text NOT NULL,
  assignee_id text,
  escalated boolean NOT NULL DEFAULT false,
  duplicate_of text REFERENCES support_desk_tickets (id),
  resolution text,
  close_reason text,
  anonymized boolean NOT NULL DEFAULT false,
  notification_event text,
  notification_status text NOT NULL DEFAULT 'not_sent'
    CHECK (notification_status IN ('not_sent','sent','unknown')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  seq bigint NOT NULL,
  CHECK (status <> 'resolved' OR resolution IS NOT NULL),
  CHECK (duplicate_of IS NULL OR status = 'closed'),
  CHECK (duplicate_of IS NULL OR duplicate_of <> id),
  UNIQUE (tenant_id, id)
);
CREATE INDEX support_desk_tickets_tenant_status
  ON support_desk_tickets (tenant_id, status, priority);
CREATE INDEX support_desk_tickets_requester
  ON support_desk_tickets (tenant_id, requester_id, status);
CREATE TABLE support_desk_messages (
  ticket_id text NOT NULL REFERENCES support_desk_tickets (id),
  seq integer NOT NULL CHECK (seq >= 1),
  kind text NOT NULL CHECK (kind IN ('public','internal')),
  author_id text NOT NULL,
  author_role text NOT NULL,
  body text NOT NULL,
  PRIMARY KEY (ticket_id, seq)
);
CREATE TABLE support_desk_attachments (
  ticket_id text NOT NULL REFERENCES support_desk_tickets (id),
  id text NOT NULL,
  file_name text NOT NULL,
  mime_type text NOT NULL
    CHECK (mime_type IN ('image/png','image/jpeg','image/webp',
                         'application/pdf','text/plain')),
  size_bytes integer NOT NULL
    CHECK (size_bytes >= 1 AND size_bytes <= 5242880),
  content_hash text CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  uploaded_by text NOT NULL,
  status text NOT NULL DEFAULT 'not_stored'
    CHECK (status IN ('not_stored','stored','unknown')),
  storage_ref text,
  PRIMARY KEY (ticket_id, id),
  CHECK ((status = 'stored') = (storage_ref IS NOT NULL))
);
CREATE TABLE support_desk_ratings (
  ticket_id text PRIMARY KEY REFERENCES support_desk_tickets (id),
  score integer NOT NULL CHECK (score >= 1 AND score <= 5),
  comment text
);
CREATE TABLE support_desk_articles (
  slug text PRIMARY KEY CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,80}$'),
  category text NOT NULL
    CHECK (category IN ('account','billing','technical','content',
                        'safety','other')),
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','published','withdrawn')),
  title_bn text NOT NULL DEFAULT '',
  title_en text NOT NULL DEFAULT '',
  body_bn text NOT NULL DEFAULT '',
  body_en text NOT NULL DEFAULT '',
  gate_ok boolean NOT NULL DEFAULT false,
  helpful integer NOT NULL DEFAULT 0 CHECK (helpful >= 0),
  not_helpful integer NOT NULL DEFAULT 0 CHECK (not_helpful >= 0),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  CHECK (status <> 'published' OR gate_ok)
);
CREATE TABLE support_desk_article_feedback (
  slug text NOT NULL REFERENCES support_desk_articles (slug),
  tenant_id text NOT NULL,
  actor_id text NOT NULL,
  helpful boolean NOT NULL,
  PRIMARY KEY (slug, tenant_id, actor_id)
);
CREATE TABLE support_desk_audit (
  seq bigint PRIMARY KEY,
  tenant_id text NOT NULL, actor_id text NOT NULL, role text NOT NULL,
  action text NOT NULL, target_id text NOT NULL,
  outcome text NOT NULL DEFAULT 'ok'
);
-- Row-level security is the production boundary: a session sees its
-- own tenant's tickets; platform staff only when the host marks the
-- session after checking a real staff grant (app.support_desk_staff).
-- Internal notes are staff-only even inside the tenant. Published
-- articles are readable by any session, drafts staff-only. With no
-- setting present, no ticket, message or audit row matches.
ALTER TABLE support_desk_tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_desk_tickets FORCE ROW LEVEL SECURITY;
ALTER TABLE support_desk_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_desk_messages FORCE ROW LEVEL SECURITY;
ALTER TABLE support_desk_attachments ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_desk_attachments FORCE ROW LEVEL SECURITY;
ALTER TABLE support_desk_ratings ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_desk_ratings FORCE ROW LEVEL SECURITY;
ALTER TABLE support_desk_articles ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_desk_articles FORCE ROW LEVEL SECURITY;
ALTER TABLE support_desk_article_feedback ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_desk_article_feedback FORCE ROW LEVEL SECURITY;
ALTER TABLE support_desk_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_desk_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY support_desk_tickets_tenant ON support_desk_tickets
  USING (tenant_id = current_setting('app.tenant_id', true)
    OR current_setting('app.support_desk_staff', true) = 'true')
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)
    OR current_setting('app.support_desk_staff', true) = 'true');
CREATE POLICY support_desk_messages_visible ON support_desk_messages
  USING (current_setting('app.support_desk_staff', true) = 'true'
    OR (kind = 'public' AND EXISTS (
      SELECT 1 FROM support_desk_tickets t
      WHERE t.id = ticket_id
        AND t.tenant_id = current_setting('app.tenant_id', true))))
  WITH CHECK (current_setting('app.support_desk_staff', true) = 'true'
    OR EXISTS (
      SELECT 1 FROM support_desk_tickets t
      WHERE t.id = ticket_id
        AND t.tenant_id = current_setting('app.tenant_id', true)));
CREATE POLICY support_desk_attachments_tenant ON support_desk_attachments
  USING (current_setting('app.support_desk_staff', true) = 'true'
    OR EXISTS (
      SELECT 1 FROM support_desk_tickets t
      WHERE t.id = ticket_id
        AND t.tenant_id = current_setting('app.tenant_id', true)))
  WITH CHECK (current_setting('app.support_desk_staff', true) = 'true'
    OR EXISTS (
      SELECT 1 FROM support_desk_tickets t
      WHERE t.id = ticket_id
        AND t.tenant_id = current_setting('app.tenant_id', true)));
CREATE POLICY support_desk_ratings_tenant ON support_desk_ratings
  USING (current_setting('app.support_desk_staff', true) = 'true'
    OR EXISTS (
      SELECT 1 FROM support_desk_tickets t
      WHERE t.id = ticket_id
        AND t.tenant_id = current_setting('app.tenant_id', true)))
  WITH CHECK (EXISTS (
      SELECT 1 FROM support_desk_tickets t
      WHERE t.id = ticket_id
        AND t.tenant_id = current_setting('app.tenant_id', true)
        AND t.requester_id = current_setting('app.actor_id', true)));
CREATE POLICY support_desk_articles_read ON support_desk_articles
  FOR SELECT USING (status = 'published'
    OR current_setting('app.support_desk_staff', true) = 'true');
CREATE POLICY support_desk_articles_write ON support_desk_articles
  FOR ALL USING (current_setting('app.support_desk_staff', true) = 'true')
  WITH CHECK (current_setting('app.support_desk_staff', true) = 'true');
CREATE POLICY support_desk_feedback_own ON support_desk_article_feedback
  USING (tenant_id = current_setting('app.tenant_id', true)
    AND actor_id = current_setting('app.actor_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)
    AND actor_id = current_setting('app.actor_id', true));
CREATE POLICY support_desk_audit_staff ON support_desk_audit
  USING (current_setting('app.support_desk_staff', true) = 'true')
  WITH CHECK (current_setting('app.support_desk_staff', true) = 'true');
