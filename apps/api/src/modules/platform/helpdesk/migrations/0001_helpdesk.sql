-- Steps 941-945 platform helpdesk: a tenant's own queue-based
-- helpdesk. Prefixed names avoid collisions with the platform
-- support desk and the tenant support module. There is
-- deliberately no date/time column anywhere and no
-- resolution-time column: ordering is by sequence, priority only
-- orders the queue, and no response promise is stored or implied.
-- CHECKs keep the honest states honest at rest: resolved implies
-- a resolution summary, a duplicate link implies closed, a rating
-- is 1-5, notification status can only be sent when a connected
-- port confirmed it, and an attachment is verified only when the
-- file verifier confirmed it. NOT applied to any live database.
CREATE TABLE platform_helpdesk_queues (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  category text NOT NULL CHECK (category ~ '^[a-z][a-z0-9-]{1,40}$'),
  name_bn text NOT NULL,
  name_en text NOT NULL,
  default_priority text NOT NULL DEFAULT 'normal'
    CHECK (default_priority IN ('low','normal','high','urgent')),
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active','inactive')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  seq bigint NOT NULL,
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX platform_helpdesk_queues_active_category
  ON platform_helpdesk_queues (tenant_id, category)
  WHERE status = 'active';
CREATE TABLE platform_helpdesk_tickets (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  queue_id text NOT NULL REFERENCES platform_helpdesk_queues (id),
  requester_id text NOT NULL,
  subject text NOT NULL,
  priority text NOT NULL DEFAULT 'normal'
    CHECK (priority IN ('low','normal','high','urgent')),
  status text NOT NULL DEFAULT 'open'
    CHECK (status IN ('open','in_progress','waiting_requester',
                      'resolved','closed','withdrawn')),
  assignee_id text,
  escalated boolean NOT NULL DEFAULT false,
  duplicate_of text REFERENCES platform_helpdesk_tickets (id),
  resolution text,
  close_reason text,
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
CREATE INDEX platform_helpdesk_tickets_queue_status
  ON platform_helpdesk_tickets (tenant_id, queue_id, status, priority);
CREATE INDEX platform_helpdesk_tickets_requester
  ON platform_helpdesk_tickets (tenant_id, requester_id, status);
CREATE TABLE platform_helpdesk_replies (
  ticket_id text NOT NULL REFERENCES platform_helpdesk_tickets (id),
  seq integer NOT NULL CHECK (seq >= 1),
  author_id text NOT NULL,
  author_role text NOT NULL
    CHECK (author_role IN ('member','agent','queue_admin')),
  body text NOT NULL,
  is_internal_note boolean NOT NULL DEFAULT false,
  PRIMARY KEY (ticket_id, seq)
);
CREATE TABLE platform_helpdesk_attachments (
  ticket_id text NOT NULL REFERENCES platform_helpdesk_tickets (id),
  id text NOT NULL,
  file_id text NOT NULL,
  file_name text NOT NULL,
  mime_type text NOT NULL
    CHECK (mime_type IN ('image/png','image/jpeg','image/webp',
                         'application/pdf','text/plain')),
  size_bytes integer NOT NULL
    CHECK (size_bytes >= 1 AND size_bytes <= 5242880),
  content_hash text CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  uploaded_by text NOT NULL,
  verification text NOT NULL DEFAULT 'not_verified'
    CHECK (verification IN ('not_verified','verified','unknown')),
  PRIMARY KEY (ticket_id, id)
);
CREATE TABLE platform_helpdesk_ratings (
  ticket_id text PRIMARY KEY REFERENCES platform_helpdesk_tickets (id),
  requester_id text NOT NULL,
  score integer NOT NULL CHECK (score >= 1 AND score <= 5),
  comment text
);
CREATE TABLE platform_helpdesk_audit (
  seq bigint PRIMARY KEY,
  tenant_id text NOT NULL, actor_id text NOT NULL, role text NOT NULL,
  action text NOT NULL, target_id text NOT NULL,
  outcome text NOT NULL DEFAULT 'ok'
);
-- Row-level security is the production boundary: a session sees
-- only its own tenant's queues and tickets. Staff and observer
-- visibility inside the tenant comes from the membership role the
-- host sets after checking membership (app.helpdesk_role);
-- internal notes stay agent/queue_admin-only even inside the
-- tenant, and the audit log is queue_admin-only. With no setting
-- present, no row matches.
ALTER TABLE platform_helpdesk_queues ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_helpdesk_queues FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_helpdesk_tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_helpdesk_tickets FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_helpdesk_replies ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_helpdesk_replies FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_helpdesk_attachments ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_helpdesk_attachments FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_helpdesk_ratings ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_helpdesk_ratings FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_helpdesk_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_helpdesk_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY platform_helpdesk_queues_tenant
  ON platform_helpdesk_queues
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)
    AND current_setting('app.helpdesk_role', true) = 'queue_admin');
CREATE POLICY platform_helpdesk_tickets_tenant
  ON platform_helpdesk_tickets
  USING (tenant_id = current_setting('app.tenant_id', true)
    AND (requester_id = current_setting('app.actor_id', true)
      OR current_setting('app.helpdesk_role', true)
        IN ('agent','queue_admin','observer')))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_helpdesk_replies_visible
  ON platform_helpdesk_replies
  USING (EXISTS (
      SELECT 1 FROM platform_helpdesk_tickets t
      WHERE t.id = ticket_id
        AND t.tenant_id = current_setting('app.tenant_id', true)
        AND (t.requester_id = current_setting('app.actor_id', true)
          OR current_setting('app.helpdesk_role', true)
            IN ('agent','queue_admin','observer')))
    AND (NOT is_internal_note
      OR current_setting('app.helpdesk_role', true)
        IN ('agent','queue_admin')))
  WITH CHECK (EXISTS (
      SELECT 1 FROM platform_helpdesk_tickets t
      WHERE t.id = ticket_id
        AND t.tenant_id = current_setting('app.tenant_id', true))
    AND (NOT is_internal_note
      OR current_setting('app.helpdesk_role', true)
        IN ('agent','queue_admin')));
CREATE POLICY platform_helpdesk_attachments_tenant
  ON platform_helpdesk_attachments
  USING (EXISTS (
      SELECT 1 FROM platform_helpdesk_tickets t
      WHERE t.id = ticket_id
        AND t.tenant_id = current_setting('app.tenant_id', true)
        AND (t.requester_id = current_setting('app.actor_id', true)
          OR current_setting('app.helpdesk_role', true)
            IN ('agent','queue_admin'))))
  WITH CHECK (EXISTS (
      SELECT 1 FROM platform_helpdesk_tickets t
      WHERE t.id = ticket_id
        AND t.tenant_id = current_setting('app.tenant_id', true)));
CREATE POLICY platform_helpdesk_ratings_tenant
  ON platform_helpdesk_ratings
  USING (EXISTS (
      SELECT 1 FROM platform_helpdesk_tickets t
      WHERE t.id = ticket_id
        AND t.tenant_id = current_setting('app.tenant_id', true)
        AND (t.requester_id = current_setting('app.actor_id', true)
          OR current_setting('app.helpdesk_role', true)
            IN ('agent','queue_admin'))))
  WITH CHECK (requester_id = current_setting('app.actor_id', true)
    AND EXISTS (
      SELECT 1 FROM platform_helpdesk_tickets t
      WHERE t.id = ticket_id
        AND t.tenant_id = current_setting('app.tenant_id', true)
        AND t.requester_id = current_setting('app.actor_id', true)));
CREATE POLICY platform_helpdesk_audit_admin
  ON platform_helpdesk_audit
  USING (tenant_id = current_setting('app.tenant_id', true)
    AND current_setting('app.helpdesk_role', true) = 'queue_admin')
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
