-- Steps 576-580 review queue. Prefixed names avoid collisions with the
-- existing developer tables (chunk names review_queue_items etc. map to
-- these). There is deliberately no SLA, due-time or deadline column:
-- ordering is priority tier, then round, then arrival sequence, and no
-- time promise is stored or shown. There is also no publish column or
-- state: approval is the end of this module, publishing lives elsewhere,
-- so no path here can publish around review.
-- NOT applied to any live database by this change.
CREATE TABLE developer_review_items (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  submitter_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('theme','plugin','vendor_application')),
  submission_ref text NOT NULL CHECK (submission_ref ~ '^[a-z][a-z0-9-]{2,79}$'),
  version_ref text NOT NULL,
  title_bn text, title_en text,
  security_sensitive boolean NOT NULL DEFAULT false,
  automated_check_ref text NOT NULL,
  state text NOT NULL DEFAULT 'queued'
    CHECK (state IN ('queued','in_review','second_opinion',
                     'changes_requested','approved','rejected','withdrawn')),
  priority_tier text NOT NULL DEFAULT 'normal'
    CHECK (priority_tier IN ('urgent','high','normal','low')),
  round integer NOT NULL DEFAULT 1 CHECK (round >= 1),
  queue_seq bigint NOT NULL,
  assignee_id text,
  assignee_role text CHECK (assignee_role IN ('reviewer','senior_reviewer','super_admin')),
  first_reviewer_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (title_bn IS NOT NULL OR title_en IS NOT NULL),
  -- Four-eyes in the database too: the submitter is never the assignee
  -- and never the first reviewer whose opinion is being seconded.
  CHECK (assignee_id IS NULL OR assignee_id <> submitter_id),
  CHECK (first_reviewer_id IS NULL OR first_reviewer_id <> submitter_id),
  CHECK (state NOT IN ('in_review') OR assignee_id IS NOT NULL),
  CHECK (state NOT IN ('queued','changes_requested','approved','rejected','withdrawn')
         OR assignee_id IS NULL)
);
-- One open item per submission per submitter: a second version cannot
-- enter while an earlier one is still open (service enforces the same).
CREATE UNIQUE INDEX developer_review_items_one_open
  ON developer_review_items (tenant_id, submitter_id, submission_ref)
  WHERE state IN ('queued','in_review','second_opinion','changes_requested');
CREATE INDEX developer_review_items_order
  ON developer_review_items (state, priority_tier, round, queue_seq);
CREATE TABLE developer_review_assignments (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  item_id text NOT NULL REFERENCES developer_review_items (id),
  tenant_id text NOT NULL,
  action text NOT NULL CHECK (action IN
    ('claimed','assigned','reassigned','released','escalated_second_opinion')),
  reviewer_id text NOT NULL,
  actor_id text NOT NULL,
  reason text,
  round integer NOT NULL CHECK (round >= 1),
  at timestamptz NOT NULL DEFAULT now(),
  CHECK (action NOT IN ('reassigned','released') OR reason IS NOT NULL)
);
CREATE TABLE developer_review_coi_declarations (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  item_id text NOT NULL REFERENCES developer_review_items (id),
  tenant_id text NOT NULL,
  reviewer_id text NOT NULL,
  declaration text NOT NULL CHECK (declaration IN ('none','conflict')),
  detail text,
  at timestamptz NOT NULL DEFAULT now(),
  CHECK (declaration <> 'conflict' OR detail IS NOT NULL)
);
CREATE TABLE developer_review_decisions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  item_id text NOT NULL REFERENCES developer_review_items (id),
  tenant_id text NOT NULL,
  round integer NOT NULL CHECK (round >= 1),
  decision text NOT NULL CHECK (decision IN ('approved','rejected','changes_requested')),
  -- Every decision carries a reason, approval included.
  reason text NOT NULL CHECK (char_length(trim(reason)) >= 3),
  reviewer_id text NOT NULL,
  reviewer_role text NOT NULL
    CHECK (reviewer_role IN ('reviewer','senior_reviewer','super_admin')),
  provisional boolean NOT NULL DEFAULT false,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE developer_review_checklists (
  decision_id bigint NOT NULL REFERENCES developer_review_decisions (id),
  item_id text NOT NULL REFERENCES developer_review_items (id),
  tenant_id text NOT NULL,
  checklist_key text NOT NULL,
  result text NOT NULL CHECK (result IN ('pass','fail')),
  PRIMARY KEY (decision_id, checklist_key)
);
CREATE TABLE developer_review_comments (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  item_id text NOT NULL REFERENCES developer_review_items (id),
  tenant_id text NOT NULL,
  visibility text NOT NULL CHECK (visibility IN ('developer','internal')),
  author_id text NOT NULL,
  author_role text NOT NULL,
  round integer NOT NULL CHECK (round >= 1),
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
  at timestamptz NOT NULL DEFAULT now()
);
-- Notification honesty at rest: not_sent is a stored fact, never upgraded
-- to sent without a delivery reference from the notification port.
CREATE TABLE developer_review_notifications (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  item_id text NOT NULL REFERENCES developer_review_items (id),
  tenant_id text NOT NULL,
  event text NOT NULL,
  recipient_type text NOT NULL CHECK (recipient_type IN ('submitter','assignee')),
  status text NOT NULL CHECK (status IN ('sent','not_sent')),
  reason text,
  delivery_ref text,
  at timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'not_sent' OR reason IS NOT NULL)
);
CREATE TABLE developer_review_audit (
  seq bigint PRIMARY KEY,
  tenant_id text NOT NULL, actor_id text NOT NULL, role text NOT NULL,
  action text NOT NULL, detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  at timestamptz NOT NULL DEFAULT now()
);
-- Row-level security is the production tenant boundary for the submitter
-- side: the host sets app.tenant_id per request. Reviewer queue reads run
-- through the service grant check (kind-scoped) on a platform role; an
-- unset tenant matches nothing on these policies.
ALTER TABLE developer_review_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE developer_review_items FORCE ROW LEVEL SECURITY;
CREATE POLICY developer_review_items_tenant ON developer_review_items
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER TABLE developer_review_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE developer_review_assignments FORCE ROW LEVEL SECURITY;
CREATE POLICY developer_review_assignments_tenant ON developer_review_assignments
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER TABLE developer_review_coi_declarations ENABLE ROW LEVEL SECURITY;
ALTER TABLE developer_review_coi_declarations FORCE ROW LEVEL SECURITY;
CREATE POLICY developer_review_coi_tenant ON developer_review_coi_declarations
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER TABLE developer_review_decisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE developer_review_decisions FORCE ROW LEVEL SECURITY;
CREATE POLICY developer_review_decisions_tenant ON developer_review_decisions
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER TABLE developer_review_checklists ENABLE ROW LEVEL SECURITY;
ALTER TABLE developer_review_checklists FORCE ROW LEVEL SECURITY;
CREATE POLICY developer_review_checklists_tenant ON developer_review_checklists
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER TABLE developer_review_comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE developer_review_comments FORCE ROW LEVEL SECURITY;
CREATE POLICY developer_review_comments_tenant ON developer_review_comments
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER TABLE developer_review_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE developer_review_notifications FORCE ROW LEVEL SECURITY;
CREATE POLICY developer_review_notifications_tenant ON developer_review_notifications
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER TABLE developer_review_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE developer_review_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY developer_review_audit_tenant ON developer_review_audit
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
