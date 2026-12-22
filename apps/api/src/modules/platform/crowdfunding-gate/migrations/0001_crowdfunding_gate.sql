-- Steps 981-985 crowdfunding legal gate. Prefixed names avoid
-- collisions with other modules (chunk names
-- crowdfunding_legal_reviews/crowdfunding_gate_conditions/
-- crowdfunding_gate_decisions/crowdfunding_interest_list map onto
-- these). No clock column anywhere: ordering is by seq only, and
-- evidence expiry is a reviewer-marked status only. A
-- verified review must carry the legal port's reference and a
-- conclusion, so an unconnected port can never look verified at
-- rest. Payment readiness 'ready' must carry the payment port's
-- reference. There is no money, collection or legal-claim
-- column, and no marketing consent: this module takes no money, gives
-- no legal advice and never markets to the interest list.
-- NOT applied to any live database by this change.
CREATE TABLE platform_crowdfunding_reviews (
  tenant_id text NOT NULL,
  review_id text NOT NULL CHECK (review_id ~ '^[a-z][a-z0-9-]{2,127}$'),
  seq bigint NOT NULL CHECK (seq >= 1),
  created_by text NOT NULL,
  status text NOT NULL DEFAULT 'pending_legal_verification'
    CHECK (status IN ('pending_legal_verification','verified',
                      'rejected','suspended','withdrawn')),
  title_bn text NOT NULL, title_en text NOT NULL,
  jurisdiction_label text NOT NULL,
  reviewer_label text NOT NULL,
  scope_bn text NOT NULL, scope_en text NOT NULL,
  escrow_rules_bn text NOT NULL, escrow_rules_en text NOT NULL,
  refund_rules_bn text NOT NULL, refund_rules_en text NOT NULL,
  fee_disclosure_bn text NOT NULL, fee_disclosure_en text NOT NULL,
  content_digest text NOT NULL
    CHECK (content_digest ~ '^[a-f0-9]{64}$'),
  conclusion_code text
    CHECK (conclusion_code IN ('permitted',
      'permitted_with_conditions','not_permitted')),
  verification_ref text,
  payment_status text NOT NULL DEFAULT 'pending_payment_readiness'
    CHECK (payment_status IN ('pending_payment_readiness','ready',
                              'not_ready')),
  payment_ref text,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, review_id),
  -- Verified requires the legal verification port's reference.
  CHECK (status <> 'verified'
         OR (verification_ref IS NOT NULL
             AND conclusion_code IS NOT NULL)),
  CHECK (status = 'verified' OR conclusion_code IS NULL
         OR status = 'rejected'),
  -- Ready requires the payment port's reference.
  CHECK (payment_status <> 'ready' OR payment_ref IS NOT NULL)
);
CREATE INDEX platform_crowdfunding_reviews_list
  ON platform_crowdfunding_reviews (tenant_id, status, seq);
CREATE TABLE platform_crowdfunding_conditions (
  tenant_id text NOT NULL,
  review_id text NOT NULL,
  condition_key text NOT NULL
    CHECK (condition_key IN ('legal_review_completed',
      'licence_permission_confirmed','escrow_holding_ready',
      'refund_rules_published','identity_kyc_aml_ready',
      'fee_tax_disclosure_ready','complaint_dispute_ready',
      'privacy_consent_ready')),
  seq bigint NOT NULL CHECK (seq >= 1),
  met_status text NOT NULL DEFAULT 'unmet'
    CHECK (met_status IN ('pending','unmet','met','expired')),
  evidence_ref text,
  checked_by text,
  note_bn text, note_en text,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, review_id, condition_key),
  FOREIGN KEY (tenant_id, review_id)
    REFERENCES platform_crowdfunding_reviews (tenant_id, review_id),
  -- Hand-marked 'met' requires evidence; derived conditions are
  -- computed from port results and carry no hand evidence.
  CHECK (met_status <> 'met' OR evidence_ref IS NOT NULL
         OR condition_key IN ('legal_review_completed',
           'licence_permission_confirmed','escrow_holding_ready'))
);
CREATE TABLE platform_crowdfunding_decisions (
  tenant_id text NOT NULL,
  review_id text NOT NULL,
  seq bigint NOT NULL CHECK (seq >= 1),
  decision text NOT NULL CHECK (decision IN ('open','closed')),
  rationale_bn text NOT NULL, rationale_en text NOT NULL,
  decided_by text NOT NULL,
  basis_digest text NOT NULL
    CHECK (basis_digest ~ '^[a-f0-9]{64}$'),
  idempotency_key text NOT NULL,
  PRIMARY KEY (tenant_id, review_id, seq),
  UNIQUE (tenant_id, review_id, idempotency_key),
  FOREIGN KEY (tenant_id, review_id)
    REFERENCES platform_crowdfunding_reviews (tenant_id, review_id)
);
CREATE INDEX platform_crowdfunding_decisions_list
  ON platform_crowdfunding_decisions (tenant_id, review_id, seq);
CREATE TABLE platform_crowdfunding_interest (
  tenant_id text NOT NULL,
  interest_id text NOT NULL,
  seq bigint NOT NULL CHECK (seq >= 1),
  user_id text NOT NULL,
  jurisdiction_label text NOT NULL,
  note text,
  consent_flag boolean NOT NULL DEFAULT true
    CHECK (consent_flag = true),
  consent_purpose text NOT NULL DEFAULT 'gate_status_only'
    CHECK (consent_purpose = 'gate_status_only'),
  marketing_consent boolean NOT NULL DEFAULT false
    CHECK (marketing_consent = false),
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active','withdrawn')),
  PRIMARY KEY (tenant_id, interest_id)
);
CREATE INDEX platform_crowdfunding_interest_user
  ON platform_crowdfunding_interest
  (tenant_id, user_id, jurisdiction_label, status);
CREATE TABLE platform_crowdfunding_audit (
  tenant_id text NOT NULL,
  seq bigint NOT NULL CHECK (seq >= 1),
  actor_id text NOT NULL,
  role text NOT NULL
    CHECK (role IN ('tenant_admin','editor','member')),
  action text NOT NULL,
  target_id text NOT NULL,
  outcome text NOT NULL DEFAULT 'ok',
  PRIMARY KEY (tenant_id, seq)
);
ALTER TABLE platform_crowdfunding_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_crowdfunding_reviews FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_crowdfunding_conditions ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_crowdfunding_conditions FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_crowdfunding_decisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_crowdfunding_decisions FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_crowdfunding_interest ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_crowdfunding_interest FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_crowdfunding_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_crowdfunding_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY platform_crowdfunding_reviews_tenant
  ON platform_crowdfunding_reviews
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_crowdfunding_conditions_tenant
  ON platform_crowdfunding_conditions
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_crowdfunding_decisions_tenant
  ON platform_crowdfunding_decisions
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_crowdfunding_interest_tenant
  ON platform_crowdfunding_interest
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_crowdfunding_audit_tenant
  ON platform_crowdfunding_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
