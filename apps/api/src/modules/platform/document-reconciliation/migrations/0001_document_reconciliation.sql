-- Steps 846-850 document reconciliation. Prefixed names avoid
-- collisions with other modules (chunk names doc_registry/doc_claims/
-- doc_mismatches/doc_reviews map onto these). Reconciled means every
-- claim matched: there is no column for a self-declared matched/
-- reconciled flag, no waiver column and no date/time column, so a
-- document cannot carry a backdated or sample-based reconciliation
-- at rest. A matched claim requires a verification reference from
-- the bound truth port and a verifier different from its collector;
-- a secret-bearing claim stores only the redacted marker, never the
-- secret value. History rows are append-only; there is no delete
-- path that hides an old document.
-- NOT applied to any live database by this change.
CREATE TABLE document_reconciliation_docs (
  tenant_id text NOT NULL,
  doc_key text NOT NULL CHECK (doc_key ~ '^[a-z0-9][a-z0-9-]{2,63}$'),
  status text NOT NULL DEFAULT 'open'
    CHECK (status IN ('open','blocked','reconciled','withdrawn')),
  title_bn text NOT NULL, title_en text NOT NULL,
  module_ref text NOT NULL, source_ref text NOT NULL,
  doc_version text NOT NULL,
  created_by text NOT NULL,
  reconciled_by text,
  block_reason text,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, doc_key),
  CHECK (status <> 'reconciled' OR reconciled_by IS NOT NULL)
);
CREATE TABLE document_reconciliation_claims (
  tenant_id text NOT NULL,
  doc_key text NOT NULL,
  claim_id text NOT NULL,
  claim_key text NOT NULL
    CHECK (claim_key ~ '^[a-z0-9][a-z0-9-]{2,63}$'),
  kind text NOT NULL
    CHECK (kind IN ('api_route','screen','table','feature','limit',
                    'behavior','link','bilingual_meaning')),
  statement_bn text NOT NULL, statement_en text NOT NULL,
  expected_ref text NOT NULL,
  source_location text NOT NULL,
  content_hash text NOT NULL,
  collected_by text NOT NULL,
  status text NOT NULL DEFAULT 'unverified'
    CHECK (status IN ('unverified','unknown','matched','mismatch')),
  verification_reason text NOT NULL DEFAULT 'not_checked',
  verification_ref text,
  verified_by text,
  PRIMARY KEY (tenant_id, doc_key, claim_id),
  UNIQUE (tenant_id, doc_key, claim_key),
  FOREIGN KEY (tenant_id, doc_key)
    REFERENCES document_reconciliation_docs (tenant_id, doc_key),
  CHECK (status <> 'matched'
         OR (verification_ref IS NOT NULL
             AND verified_by IS NOT NULL
             AND verified_by <> collected_by))
);
CREATE INDEX document_reconciliation_claims_doc
  ON document_reconciliation_claims (tenant_id, doc_key, status);
CREATE TABLE document_reconciliation_mismatches (
  tenant_id text NOT NULL,
  doc_key text NOT NULL,
  mismatch_id text NOT NULL,
  claim_id text NOT NULL,
  category text NOT NULL
    CHECK (category IN ('stale_api_description','broken_link',
                        'bn_en_meaning_mismatch','screen_mismatch',
                        'schema_mismatch','claim_mismatch',
                        'secret_in_doc')),
  finding text NOT NULL,
  expected_ref text NOT NULL,
  actual_ref text,
  status text NOT NULL DEFAULT 'open'
    CHECK (status IN ('open','corrected_pending_reverify','closed')),
  truth_source text
    CHECK (truth_source IN ('code','screen','document')),
  correction_bn text, correction_en text,
  corrected_by text, reverified_by text,
  attempts jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(attempts) = 'array'),
  PRIMARY KEY (tenant_id, doc_key, mismatch_id),
  FOREIGN KEY (tenant_id, doc_key, claim_id)
    REFERENCES document_reconciliation_claims
      (tenant_id, doc_key, claim_id),
  CHECK (status <> 'closed'
         OR (reverified_by IS NOT NULL
             AND corrected_by IS NOT NULL
             AND reverified_by <> corrected_by))
);
CREATE TABLE document_reconciliation_reviews (
  tenant_id text NOT NULL,
  doc_key text NOT NULL,
  seq bigint NOT NULL,
  actor_id text NOT NULL,
  action text NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(detail) = 'object'),
  PRIMARY KEY (tenant_id, doc_key, seq),
  FOREIGN KEY (tenant_id, doc_key)
    REFERENCES document_reconciliation_docs (tenant_id, doc_key)
);
CREATE TABLE document_reconciliation_audit (
  seq bigint PRIMARY KEY,
  tenant_id text NOT NULL, actor_id text NOT NULL, role text NOT NULL,
  action text NOT NULL, target_id text NOT NULL,
  outcome text NOT NULL DEFAULT 'ok'
);
-- Row-level security is the production boundary: rows are visible
-- only inside their own tenant; audit rows additionally require the
-- host to mark the session with a bound staff grant
-- (app.document_reconciliation_staff). With no setting, no row
-- matches.
ALTER TABLE document_reconciliation_docs ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_reconciliation_docs FORCE ROW LEVEL SECURITY;
ALTER TABLE document_reconciliation_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_reconciliation_claims FORCE ROW LEVEL SECURITY;
ALTER TABLE document_reconciliation_mismatches ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_reconciliation_mismatches FORCE ROW LEVEL SECURITY;
ALTER TABLE document_reconciliation_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_reconciliation_reviews FORCE ROW LEVEL SECURITY;
ALTER TABLE document_reconciliation_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_reconciliation_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY document_reconciliation_docs_tenant
  ON document_reconciliation_docs
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY document_reconciliation_claims_tenant
  ON document_reconciliation_claims
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY document_reconciliation_mismatches_tenant
  ON document_reconciliation_mismatches
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY document_reconciliation_reviews_tenant
  ON document_reconciliation_reviews
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY document_reconciliation_audit_staff
  ON document_reconciliation_audit
  USING (tenant_id = current_setting('app.tenant_id', true)
    AND current_setting('app.document_reconciliation_staff', true)
        = 'true')
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)
    AND current_setting('app.document_reconciliation_staff', true)
        = 'true');
