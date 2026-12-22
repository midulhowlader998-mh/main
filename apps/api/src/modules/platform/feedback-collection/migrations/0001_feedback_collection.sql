-- Steps 811-815 feedback collection. Prefixed names avoid collisions.
-- Feedback is bound to a screen/action; there is no column for a
-- public wall, rating, vote, password/token, contact address or a
-- child's personal information, so none can exist at rest. No
-- date/time columns by design; ordering is by seq/revision only.
-- Attachments store private metadata only (no file bytes, no URL);
-- scan_status stays 'unverified' until an upload/scan port exists.
-- NOT applied to any live database by this change.
CREATE TABLE feedback_collection_items (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  reporter_id text NOT NULL,
  child_account boolean NOT NULL DEFAULT false,
  category text NOT NULL
    CHECK (category IN ('bug','confusion','suggestion','complaint','other')),
  status text NOT NULL DEFAULT 'submitted'
    CHECK (status IN ('submitted','triaged','in_progress','answered',
                      'reopened','closed','duplicate','withdrawn')),
  screen_key text NOT NULL CHECK (screen_key ~ '^[a-z][a-z0-9_-]{0,79}$'),
  action_key text CHECK (action_key IS NULL
    OR action_key ~ '^[a-z][a-z0-9_-]{0,79}$'),
  description text NOT NULL DEFAULT ''
    CHECK (char_length(description) <= 2000
           AND description !~ '[<>]'),
  locale text NOT NULL DEFAULT 'bn' CHECK (locale IN ('bn','en')),
  contact_consent boolean NOT NULL DEFAULT false,
  context jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(context) = 'object'
           AND NOT (context ?| ARRAY['password','token','apiKey',
                                     'secret','email','phone'])),
  fingerprint text NOT NULL,
  occurrence_count integer NOT NULL DEFAULT 1
    CHECK (occurrence_count >= 1),
  priority text CHECK (priority IN ('low','normal','high','urgent')),
  assignee_id text,
  triage_note text CHECK (triage_note IS NULL
    OR (char_length(triage_note) <= 1000 AND triage_note !~ '[<>]')),
  duplicate_of_id text REFERENCES feedback_collection_items (id),
  close_reason text CHECK (close_reason IN
    ('resolved','not_reproducible','wont_fix','needs_info')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  CHECK (NOT child_account OR NOT contact_consent),
  CHECK (status <> 'withdrawn' OR description = ''),
  CHECK (status <> 'closed' OR close_reason IS NOT NULL),
  CHECK (status <> 'duplicate' OR duplicate_of_id IS NOT NULL),
  CHECK (duplicate_of_id IS NULL OR duplicate_of_id <> id)
);
CREATE INDEX feedback_collection_items_tenant_status
  ON feedback_collection_items (tenant_id, status);
CREATE INDEX feedback_collection_items_reporter
  ON feedback_collection_items (tenant_id, reporter_id);
CREATE INDEX feedback_collection_items_fingerprint
  ON feedback_collection_items (tenant_id, reporter_id, fingerprint);
CREATE TABLE feedback_collection_attachments (
  feedback_id text NOT NULL
    REFERENCES feedback_collection_items (id),
  attachment_id text NOT NULL,
  mime text NOT NULL
    CHECK (mime IN ('image/png','image/jpeg','image/webp')),
  size_bytes integer NOT NULL
    CHECK (size_bytes >= 1 AND size_bytes <= 5242880),
  is_private boolean NOT NULL DEFAULT true CHECK (is_private),
  scan_status text NOT NULL DEFAULT 'unverified'
    CHECK (scan_status IN ('unverified','clean','rejected')),
  PRIMARY KEY (feedback_id, attachment_id)
);
CREATE TABLE feedback_collection_responses (
  feedback_id text NOT NULL
    REFERENCES feedback_collection_items (id),
  seq integer NOT NULL CHECK (seq >= 1),
  author_kind text NOT NULL CHECK (author_kind IN ('reporter','staff')),
  body text NOT NULL
    CHECK (char_length(body) BETWEEN 3 AND 2000 AND body !~ '[<>]'),
  notification_status text NOT NULL DEFAULT 'not_sent'
    CHECK (notification_status IN ('sent','not_sent')),
  notification_reason text NOT NULL DEFAULT 'not_applicable',
  CHECK (notification_status <> 'sent'
         OR notification_reason = 'delivered'),
  PRIMARY KEY (feedback_id, seq)
);
CREATE TABLE feedback_collection_audit (
  seq bigint PRIMARY KEY,
  tenant_id text NOT NULL, actor_id text NOT NULL, role text NOT NULL,
  action text NOT NULL, target_id text,
  outcome text NOT NULL DEFAULT 'ok'
);
-- Row-level security is the production boundary: a session sees only
-- its own tenant; within it, reporters see only their own items,
-- staff (host-set grant flag) see the tenant queue. With no setting
-- present, no row matches. Cross-tenant reads return nothing.
ALTER TABLE feedback_collection_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE feedback_collection_items FORCE ROW LEVEL SECURITY;
ALTER TABLE feedback_collection_attachments ENABLE ROW LEVEL SECURITY;
ALTER TABLE feedback_collection_attachments FORCE ROW LEVEL SECURITY;
ALTER TABLE feedback_collection_responses ENABLE ROW LEVEL SECURITY;
ALTER TABLE feedback_collection_responses FORCE ROW LEVEL SECURITY;
ALTER TABLE feedback_collection_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE feedback_collection_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY feedback_collection_items_access
  ON feedback_collection_items
  USING (tenant_id = current_setting('app.tenant_id', true)
    AND (reporter_id = current_setting('app.actor_id', true)
         OR current_setting('app.feedback_collection_staff', true)
            = 'true'))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)
    AND (reporter_id = current_setting('app.actor_id', true)
         OR current_setting('app.feedback_collection_staff', true)
            = 'true'));
CREATE POLICY feedback_collection_attachments_access
  ON feedback_collection_attachments
  USING (EXISTS (SELECT 1 FROM feedback_collection_items i
    WHERE i.id = feedback_id
      AND i.tenant_id = current_setting('app.tenant_id', true)
      AND (i.reporter_id = current_setting('app.actor_id', true)
           OR current_setting('app.feedback_collection_staff', true)
              = 'true')))
  WITH CHECK (EXISTS (SELECT 1 FROM feedback_collection_items i
    WHERE i.id = feedback_id
      AND i.tenant_id = current_setting('app.tenant_id', true)
      AND (i.reporter_id = current_setting('app.actor_id', true)
           OR current_setting('app.feedback_collection_staff', true)
              = 'true')));
CREATE POLICY feedback_collection_responses_access
  ON feedback_collection_responses
  USING (EXISTS (SELECT 1 FROM feedback_collection_items i
    WHERE i.id = feedback_id
      AND i.tenant_id = current_setting('app.tenant_id', true)
      AND (i.reporter_id = current_setting('app.actor_id', true)
           OR current_setting('app.feedback_collection_staff', true)
              = 'true')))
  WITH CHECK (EXISTS (SELECT 1 FROM feedback_collection_items i
    WHERE i.id = feedback_id
      AND i.tenant_id = current_setting('app.tenant_id', true)
      AND (i.reporter_id = current_setting('app.actor_id', true)
           OR current_setting('app.feedback_collection_staff', true)
              = 'true')));
CREATE POLICY feedback_collection_audit_staff
  ON feedback_collection_audit
  USING (tenant_id = current_setting('app.tenant_id', true)
    AND current_setting('app.feedback_collection_staff', true) = 'true')
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)
    AND current_setting('app.feedback_collection_staff', true) = 'true');
