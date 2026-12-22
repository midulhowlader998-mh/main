-- Steps 826-830 privacy. Prefixed names avoid collisions.
-- Child safety first: a child account can never hold a granted
-- optional consent row, and child-allowed purposes can never carry
-- location/biometric/health/behavioural/advertising/contacts/
-- identity/payment categories. There is no column for data sale,
-- guardian consent proof, legal advice, a fulfilment deadline or
-- contact details, so none can exist at rest. Declared bases stay
-- declared; nothing here proves a legal basis. No date/time
-- columns by design; ordering is by seq/revision only.
-- NOT applied to any live database by this change.
CREATE TABLE privacy_inventory (
  tenant_id text NOT NULL,
  purpose_key text NOT NULL
    CHECK (purpose_key ~ '^[a-z][a-z0-9_-]{0,79}$'),
  owner_module text NOT NULL
    CHECK (owner_module ~ '^[a-z][a-z0-9_-]{0,79}$'),
  data_categories jsonb NOT NULL
    CHECK (jsonb_typeof(data_categories) = 'array'
           AND jsonb_array_length(data_categories) >= 1),
  purpose_bn text NOT NULL
    CHECK (char_length(purpose_bn) BETWEEN 10 AND 500
           AND purpose_bn !~ '[<>]'),
  purpose_en text NOT NULL
    CHECK (char_length(purpose_en) BETWEEN 10 AND 500
           AND purpose_en !~ '[<>]'),
  basis_declared text NOT NULL
    CHECK (basis_declared IN ('consent','contract_declared',
      'legal_obligation_declared','legitimate_interest_declared')),
  is_optional boolean NOT NULL,
  child_allowed boolean NOT NULL DEFAULT false,
  retention_class text NOT NULL
    CHECK (retention_class IN ('until_withdrawal','account_life',
      'legal_hold_declared','review_required')),
  recipient_keys jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(recipient_keys) = 'array'),
  data_sale boolean NOT NULL DEFAULT false CHECK (NOT data_sale),
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','active','retired')),
  created_by text NOT NULL,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, purpose_key),
  CHECK (is_optional = (basis_declared = 'consent')),
  CHECK (basis_declared <> 'consent'
         OR retention_class IN ('until_withdrawal','review_required')),
  CHECK (retention_class <> 'legal_hold_declared'
         OR basis_declared = 'legal_obligation_declared'),
  CHECK (NOT child_allowed OR basis_declared <> 'consent'),
  CHECK (NOT child_allowed OR NOT (data_categories ?|
    ARRAY['location','biometric','health','behavioural',
          'advertising_profile','contacts_list','identity_document',
          'payment_record']))
);
CREATE TABLE privacy_notices (
  tenant_id text NOT NULL,
  version text NOT NULL
    CHECK (version ~ '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'),
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','published','superseded','withdrawn')),
  content jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(content) = 'object'),
  is_current boolean NOT NULL DEFAULT false,
  created_by text NOT NULL,
  withdraw_reason text
    CHECK (withdraw_reason IS NULL
           OR (char_length(withdraw_reason) <= 500
               AND withdraw_reason !~ '[<>]')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, version),
  CHECK (NOT is_current OR status = 'published'),
  CHECK (status <> 'withdrawn' OR withdraw_reason IS NOT NULL)
);
CREATE UNIQUE INDEX privacy_notices_one_current
  ON privacy_notices (tenant_id) WHERE is_current;
CREATE TABLE privacy_consents (
  seq bigint PRIMARY KEY,
  tenant_id text NOT NULL,
  actor_id text NOT NULL,
  purpose_key text NOT NULL,
  decision text NOT NULL CHECK (decision IN ('granted','withdrawn')),
  notice_version text,
  material_epoch integer NOT NULL DEFAULT 0
    CHECK (material_epoch >= 0),
  locale text NOT NULL DEFAULT 'bn' CHECK (locale IN ('bn','en')),
  child_account boolean NOT NULL DEFAULT false,
  CHECK (NOT child_account OR decision = 'withdrawn'),
  CHECK (decision <> 'granted' OR notice_version IS NOT NULL),
  FOREIGN KEY (tenant_id, purpose_key)
    REFERENCES privacy_inventory (tenant_id, purpose_key)
);
CREATE INDEX privacy_consents_subject
  ON privacy_consents (tenant_id, actor_id, purpose_key, seq);
CREATE TABLE privacy_requests (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  subject_id text NOT NULL,
  child_account boolean NOT NULL DEFAULT false,
  request_type text NOT NULL
    CHECK (request_type IN ('access','correction','export',
      'restriction','objection','erasure')),
  status text NOT NULL DEFAULT 'identity_unverified'
    CHECK (status IN ('identity_unverified','identity_verified',
      'partially_fulfilled','fulfilled','rejected','withdrawn')),
  purpose_keys jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(purpose_keys) = 'array'),
  detail text NOT NULL DEFAULT ''
    CHECK (char_length(detail) <= 2000 AND detail !~ '[<>]'),
  locale text NOT NULL DEFAULT 'bn' CHECK (locale IN ('bn','en')),
  fingerprint text NOT NULL,
  identity_verification text NOT NULL DEFAULT 'unknown'
    CHECK (identity_verification IN
      ('unknown','failed','verified_by_port')),
  fulfilment jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(fulfilment) = 'object'),
  reject_reason text
    CHECK (reject_reason IN ('identity_failed','duplicate',
      'not_applicable_declared','legal_hold_declared')),
  assignee_id text,
  notification_status text
    CHECK (notification_status IN ('sent','not_sent')),
  notification_reason text,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  CHECK (status NOT IN ('identity_verified','partially_fulfilled',
                         'fulfilled')
         OR identity_verification = 'verified_by_port'),
  CHECK (status <> 'rejected' OR reject_reason IS NOT NULL),
  CHECK (status NOT IN ('fulfilled','rejected','withdrawn')
         OR detail = ''),
  CHECK (notification_status <> 'sent'
         OR notification_reason = 'delivered')
);
CREATE INDEX privacy_requests_tenant_status
  ON privacy_requests (tenant_id, status);
CREATE INDEX privacy_requests_subject
  ON privacy_requests (tenant_id, subject_id);
CREATE TABLE privacy_audit (
  seq bigint PRIMARY KEY,
  tenant_id text NOT NULL, actor_id text NOT NULL, role text NOT NULL,
  action text NOT NULL, target_id text,
  outcome text NOT NULL DEFAULT 'ok'
);
-- Row-level security is the production boundary: a session sees only
-- its own tenant; within it, subjects see only their own consents
-- and requests, staff (host-set grant flag) see the tenant queue.
-- Notices: published history is readable, drafts are staff-only.
-- With no setting present, no personal row matches.
ALTER TABLE privacy_inventory ENABLE ROW LEVEL SECURITY;
ALTER TABLE privacy_inventory FORCE ROW LEVEL SECURITY;
ALTER TABLE privacy_notices ENABLE ROW LEVEL SECURITY;
ALTER TABLE privacy_notices FORCE ROW LEVEL SECURITY;
ALTER TABLE privacy_consents ENABLE ROW LEVEL SECURITY;
ALTER TABLE privacy_consents FORCE ROW LEVEL SECURITY;
ALTER TABLE privacy_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE privacy_requests FORCE ROW LEVEL SECURITY;
ALTER TABLE privacy_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE privacy_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY privacy_inventory_access ON privacy_inventory
  USING (tenant_id = current_setting('app.tenant_id', true)
    AND (status <> 'draft'
         OR current_setting('app.privacy_staff', true) = 'true'))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)
    AND current_setting('app.privacy_staff', true) = 'true');
CREATE POLICY privacy_notices_access ON privacy_notices
  USING (tenant_id = current_setting('app.tenant_id', true)
    AND (status <> 'draft'
         OR current_setting('app.privacy_staff', true) = 'true'))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)
    AND current_setting('app.privacy_staff', true) = 'true');
CREATE POLICY privacy_consents_own ON privacy_consents
  FOR SELECT USING (
    tenant_id = current_setting('app.tenant_id', true)
    AND (actor_id = current_setting('app.actor_id', true)
         OR current_setting('app.privacy_staff', true) = 'true'));
CREATE POLICY privacy_consents_insert ON privacy_consents
  FOR INSERT WITH CHECK (
    tenant_id = current_setting('app.tenant_id', true)
    AND actor_id = current_setting('app.actor_id', true));
CREATE POLICY privacy_requests_access ON privacy_requests
  USING (tenant_id = current_setting('app.tenant_id', true)
    AND (subject_id = current_setting('app.actor_id', true)
         OR current_setting('app.privacy_staff', true) = 'true'))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)
    AND (subject_id = current_setting('app.actor_id', true)
         OR current_setting('app.privacy_staff', true) = 'true'));
CREATE POLICY privacy_audit_staff ON privacy_audit
  USING (tenant_id = current_setting('app.tenant_id', true)
    AND current_setting('app.privacy_staff', true) = 'true')
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)
    AND current_setting('app.privacy_staff', true) = 'true');
