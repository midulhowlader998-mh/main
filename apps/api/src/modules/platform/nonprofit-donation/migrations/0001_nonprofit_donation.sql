-- Steps 956-960 nonprofit donation. Prefixed names avoid collisions
-- with other modules (chunk names nonprofit_orgs/
-- donation_campaigns/donations/nonprofit_reports map onto these).
-- No clock column anywhere: ordering is by seq only. A verified
-- organisation must carry a verification reference matching its
-- content digest, so an unconnected verification port can never
-- look verified at rest. A confirmed donation must carry a payment
-- reference and a unique receipt number, so an unconnected payment
-- port can never look paid or delivered. There is no total-raised,
-- donor-count, popularity or personal-account column: totals are
-- summed from confirmed ledger rows only. Anonymous donations
-- store no display name. Child-directed rows require safeguarding
-- notes. Settlement to the organisation is not represented as
-- delivered; there is no funds-delivered column.
-- NOT applied to any live database by this change.
CREATE TABLE platform_nonprofit_orgs (
  tenant_id text NOT NULL,
  slug text NOT NULL CHECK (slug ~ '^[a-z][a-z0-9-]{2,127}$'),
  seq bigint NOT NULL CHECK (seq >= 1),
  owner_id text NOT NULL,
  status text NOT NULL DEFAULT 'pending_verification'
    CHECK (status IN ('pending_verification','verified','rejected',
                      'suspended','withdrawn')),
  processing_status text NOT NULL DEFAULT 'pending_verification',
  name_bn text NOT NULL, name_en text NOT NULL,
  mission_bn text NOT NULL, mission_en text NOT NULL,
  registration_label text NOT NULL,
  cause_category text NOT NULL
    CHECK (cause_category IN ('education','health','food',
      'disaster_relief','environment','child_welfare',
      'elderly_care','disability_support','community',
      'animal_welfare')),
  audience_class text NOT NULL DEFAULT 'general'
    CHECK (audience_class IN ('general','child_directed')),
  safeguarding_note_bn text, safeguarding_note_en text,
  content_digest text NOT NULL
    CHECK (content_digest ~ '^[a-f0-9]{64}$'),
  verification_ref text,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, slug),
  CHECK (cause_category <> 'child_welfare'
         OR audience_class = 'child_directed'),
  CHECK (audience_class <> 'child_directed'
         OR (safeguarding_note_bn IS NOT NULL
             AND safeguarding_note_en IS NOT NULL)),
  -- Verified requires the verification port's reference.
  CHECK (status <> 'verified' OR verification_ref IS NOT NULL)
);
CREATE INDEX platform_nonprofit_orgs_list
  ON platform_nonprofit_orgs (tenant_id, status, cause_category, seq);
CREATE TABLE platform_nonprofit_campaigns (
  tenant_id text NOT NULL,
  slug text NOT NULL CHECK (slug ~ '^[a-z][a-z0-9-]{2,127}$'),
  seq bigint NOT NULL CHECK (seq >= 1),
  org_slug text NOT NULL,
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','published','goal_reached','closed',
                      'withdrawn','suspended')),
  title_bn text NOT NULL, title_en text NOT NULL,
  purpose_bn text NOT NULL, purpose_en text NOT NULL,
  goal_amount_minor bigint NOT NULL CHECK (goal_amount_minor >= 1),
  currency text NOT NULL
    CHECK (currency IN ('BDT','USD','EUR','GBP')),
  audience_class text NOT NULL DEFAULT 'general'
    CHECK (audience_class IN ('general','child_directed')),
  safeguarding_note_bn text, safeguarding_note_en text,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, slug),
  FOREIGN KEY (tenant_id, org_slug)
    REFERENCES platform_nonprofit_orgs (tenant_id, slug),
  CHECK (audience_class <> 'child_directed'
         OR (safeguarding_note_bn IS NOT NULL
             AND safeguarding_note_en IS NOT NULL))
);
CREATE INDEX platform_nonprofit_campaigns_list
  ON platform_nonprofit_campaigns (tenant_id, org_slug, status, seq);
CREATE TABLE platform_nonprofit_donations (
  tenant_id text NOT NULL,
  donation_id text NOT NULL,
  seq bigint NOT NULL CHECK (seq >= 1),
  campaign_slug text NOT NULL,
  org_slug text NOT NULL,
  donor_id text NOT NULL,
  amount_minor bigint NOT NULL CHECK (amount_minor >= 100),
  currency text NOT NULL
    CHECK (currency IN ('BDT','USD','EUR','GBP')),
  status text NOT NULL DEFAULT 'pending_payment'
    CHECK (status IN ('pending_payment','confirmed','withdrawn')),
  processing_status text NOT NULL DEFAULT 'pending_payment',
  visibility_pref text NOT NULL
    CHECK (visibility_pref IN ('public_name','anonymous')),
  display_name text,
  idempotency_key text NOT NULL,
  payment_ref text,
  receipt_no text,
  PRIMARY KEY (tenant_id, donation_id),
  FOREIGN KEY (tenant_id, campaign_slug)
    REFERENCES platform_nonprofit_campaigns (tenant_id, slug),
  -- Anonymous donors store no name at all.
  CHECK (visibility_pref <> 'anonymous' OR display_name IS NULL),
  CHECK (visibility_pref <> 'public_name'
         OR display_name IS NOT NULL),
  -- Confirmed requires the payment port's reference and a receipt;
  -- pending donations have neither and are never counted.
  CHECK (status <> 'confirmed'
         OR (payment_ref IS NOT NULL AND receipt_no IS NOT NULL)),
  CHECK (status = 'confirmed' OR receipt_no IS NULL)
);
CREATE UNIQUE INDEX platform_nonprofit_donations_receipt
  ON platform_nonprofit_donations (receipt_no)
  WHERE receipt_no IS NOT NULL;
CREATE UNIQUE INDEX platform_nonprofit_donations_idempotency
  ON platform_nonprofit_donations
  (tenant_id, campaign_slug, donor_id, idempotency_key)
  WHERE status <> 'withdrawn';
CREATE INDEX platform_nonprofit_donations_ledger
  ON platform_nonprofit_donations
  (tenant_id, campaign_slug, status, seq);
CREATE TABLE platform_nonprofit_reports (
  tenant_id text NOT NULL,
  org_slug text NOT NULL,
  slug text NOT NULL CHECK (slug ~ '^[a-z][a-z0-9-]{2,127}$'),
  seq bigint NOT NULL CHECK (seq >= 1),
  campaign_slug text,
  title_bn text NOT NULL, title_en text NOT NULL,
  body_bn text NOT NULL, body_en text NOT NULL,
  amount_used_minor bigint
    CHECK (amount_used_minor IS NULL OR amount_used_minor >= 0),
  currency text CHECK (currency IN ('BDT','USD','EUR','GBP')),
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','published','withdrawn')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, org_slug, slug),
  FOREIGN KEY (tenant_id, org_slug)
    REFERENCES platform_nonprofit_orgs (tenant_id, slug),
  CHECK ((amount_used_minor IS NULL) = (currency IS NULL)),
  CHECK (amount_used_minor IS NULL OR campaign_slug IS NOT NULL)
);
CREATE TABLE platform_nonprofit_audit (
  seq bigint PRIMARY KEY,
  tenant_id text NOT NULL, actor_id text NOT NULL, role text NOT NULL,
  action text NOT NULL, target_id text NOT NULL,
  outcome text NOT NULL DEFAULT 'ok'
);
-- Row-level security is the production boundary: rows are visible
-- only inside their own tenant (another tenant's organisation,
-- campaign, donation or report does not exist). Staff roles have
-- no policy path into tenant rows; membership role checks stay in
-- the service. With no tenant setting present, no row matches.
ALTER TABLE platform_nonprofit_orgs ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_nonprofit_orgs FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_nonprofit_campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_nonprofit_campaigns FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_nonprofit_donations ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_nonprofit_donations FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_nonprofit_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_nonprofit_reports FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_nonprofit_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_nonprofit_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY platform_nonprofit_orgs_tenant
  ON platform_nonprofit_orgs
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_nonprofit_campaigns_tenant
  ON platform_nonprofit_campaigns
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_nonprofit_donations_tenant
  ON platform_nonprofit_donations
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_nonprofit_reports_tenant
  ON platform_nonprofit_reports
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_nonprofit_audit_tenant
  ON platform_nonprofit_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
