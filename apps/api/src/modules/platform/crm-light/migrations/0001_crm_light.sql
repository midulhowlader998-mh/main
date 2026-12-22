-- Steps 946-950 light CRM. Prefixed names avoid collisions with
-- other modules (chunk names crm_contacts, crm_deals, crm_notes,
-- crm_tasks, crm_stage_history map onto these). Raw email/phone
-- are never stored: only masked forms plus internal duplicate
-- fingerprints, and only while consent is granted. There is no
-- bulk-message or data-sale path, no numeric value column (value
-- is a text label only, so no sales total can be built), and no
-- date/time column, so no backdated contact, deal or message can
-- be claimed at rest.
-- NOT applied to any live database by this change.
CREATE TABLE platform_crm_light_contacts (
  tenant_id text NOT NULL,
  id text NOT NULL,
  name_bn text NOT NULL, name_en text NOT NULL,
  category text NOT NULL DEFAULT 'lead'
    CHECK (category IN ('lead','customer','partner','other')),
  source_label text NOT NULL,
  consent_status text NOT NULL DEFAULT 'unknown'
    CHECK (consent_status IN
      ('unknown','granted','declined','withdrawn')),
  email_masked text,
  phone_masked text,
  email_fingerprint text,
  phone_fingerprint text,
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active','withdrawn')),
  created_by text NOT NULL,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, id),
  CHECK (consent_status = 'granted'
    OR (email_masked IS NULL AND phone_masked IS NULL
      AND email_fingerprint IS NULL
      AND phone_fingerprint IS NULL))
);
CREATE UNIQUE INDEX platform_crm_light_contacts_email_fp
  ON platform_crm_light_contacts (tenant_id, email_fingerprint)
  WHERE email_fingerprint IS NOT NULL;
CREATE UNIQUE INDEX platform_crm_light_contacts_phone_fp
  ON platform_crm_light_contacts (tenant_id, phone_fingerprint)
  WHERE phone_fingerprint IS NOT NULL;
CREATE TABLE platform_crm_light_deals (
  tenant_id text NOT NULL,
  id text NOT NULL,
  contact_id text,
  title_bn text NOT NULL, title_en text NOT NULL,
  stage text NOT NULL DEFAULT 'new'
    CHECK (stage IN ('new','contacted','qualified','proposal',
      'negotiation','won','lost')),
  value_label text
    CHECK (value_label IS NULL
      OR value_label !~ '[0-9০-৯৳$€£%]'),
  owner_id text NOT NULL,
  outcome_note text,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, contact_id)
    REFERENCES platform_crm_light_contacts (tenant_id, id)
    ON DELETE SET NULL,
  CHECK (stage NOT IN ('won','lost') OR outcome_note IS NOT NULL)
);
CREATE INDEX platform_crm_light_deals_stage
  ON platform_crm_light_deals (tenant_id, stage, owner_id);
CREATE TABLE platform_crm_light_stage_history (
  tenant_id text NOT NULL,
  deal_id text NOT NULL,
  seq integer NOT NULL CHECK (seq >= 1),
  from_stage text
    CHECK (from_stage IS NULL OR from_stage IN
      ('new','contacted','qualified','proposal','negotiation',
       'won','lost')),
  to_stage text NOT NULL
    CHECK (to_stage IN ('new','contacted','qualified','proposal',
      'negotiation','won','lost')),
  actor_id text NOT NULL,
  reason text,
  PRIMARY KEY (tenant_id, deal_id, seq),
  FOREIGN KEY (tenant_id, deal_id)
    REFERENCES platform_crm_light_deals (tenant_id, id)
    ON DELETE CASCADE
);
CREATE TABLE platform_crm_light_notes (
  tenant_id text NOT NULL,
  id text NOT NULL,
  contact_id text NOT NULL,
  author_id text NOT NULL,
  body text NOT NULL,
  visibility text NOT NULL DEFAULT 'team'
    CHECK (visibility IN ('team','private')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, contact_id)
    REFERENCES platform_crm_light_contacts (tenant_id, id)
    ON DELETE CASCADE
);
CREATE TABLE platform_crm_light_tasks (
  tenant_id text NOT NULL,
  id text NOT NULL,
  contact_id text NOT NULL,
  title_bn text NOT NULL, title_en text NOT NULL,
  assignee_id text NOT NULL,
  due_label text,
  status text NOT NULL DEFAULT 'open'
    CHECK (status IN ('open','done','cancelled')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, contact_id)
    REFERENCES platform_crm_light_contacts (tenant_id, id)
    ON DELETE CASCADE
);
CREATE INDEX platform_crm_light_tasks_assignee
  ON platform_crm_light_tasks (tenant_id, assignee_id, status);
CREATE TABLE platform_crm_light_messages (
  tenant_id text NOT NULL,
  id text NOT NULL,
  kind text NOT NULL
    CHECK (kind IN ('contact_message','task_reminder')),
  contact_id text,
  task_id text,
  actor_id text NOT NULL,
  channel text NOT NULL DEFAULT 'in_app'
    CHECK (channel IN ('in_app','email','sms')),
  template_ref text NOT NULL,
  status text NOT NULL
    CHECK (status IN ('sent','not_sent')),
  reason_code text,
  message_ref text,
  PRIMARY KEY (tenant_id, id),
  CHECK ((status = 'sent' AND message_ref IS NOT NULL
      AND reason_code IS NULL)
    OR (status = 'not_sent' AND message_ref IS NULL
      AND reason_code IS NOT NULL))
);
CREATE TABLE platform_crm_light_exports (
  tenant_id text NOT NULL,
  id text NOT NULL,
  actor_id text NOT NULL,
  role text NOT NULL,
  reason text NOT NULL,
  row_count integer NOT NULL CHECK (row_count >= 0),
  excluded_by_consent integer NOT NULL
    CHECK (excluded_by_consent >= 0),
  excluded_withdrawn integer NOT NULL
    CHECK (excluded_withdrawn >= 0),
  PRIMARY KEY (tenant_id, id)
);
CREATE TABLE platform_crm_light_audit (
  seq bigint PRIMARY KEY,
  tenant_id text NOT NULL, actor_id text NOT NULL, role text NOT NULL,
  action text NOT NULL, target_id text NOT NULL,
  outcome text NOT NULL DEFAULT 'ok'
);
-- Row-level security is the production boundary: rows are visible
-- only inside their own tenant; audit rows additionally require
-- the host to mark the session with a bound crm-light staff grant
-- (app.crm_light_staff). With no setting present, no row matches.
ALTER TABLE platform_crm_light_contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_crm_light_contacts FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_crm_light_deals ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_crm_light_deals FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_crm_light_stage_history
  ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_crm_light_stage_history
  FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_crm_light_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_crm_light_notes FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_crm_light_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_crm_light_tasks FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_crm_light_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_crm_light_messages FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_crm_light_exports ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_crm_light_exports FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_crm_light_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_crm_light_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY platform_crm_light_contacts_tenant
  ON platform_crm_light_contacts
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_crm_light_deals_tenant
  ON platform_crm_light_deals
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_crm_light_stage_history_tenant
  ON platform_crm_light_stage_history
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_crm_light_notes_tenant
  ON platform_crm_light_notes
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_crm_light_tasks_tenant
  ON platform_crm_light_tasks
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_crm_light_messages_tenant
  ON platform_crm_light_messages
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_crm_light_exports_tenant
  ON platform_crm_light_exports
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_crm_light_audit_staff
  ON platform_crm_light_audit
  USING (tenant_id = current_setting('app.tenant_id', true)
    AND current_setting('app.crm_light_staff', true) = 'true')
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)
    AND current_setting('app.crm_light_staff', true) = 'true');
