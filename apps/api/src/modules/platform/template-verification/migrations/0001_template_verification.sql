-- Steps 971-975 template verification. Chunk table names are used
-- as-is (collision-checked: no such tables existed). No template
-- becomes marketplace-eligible without a passed validation run and
-- an approve decision whose originality/licence/security/mobile
-- checks are all true; copied designs fail verification. An
-- unbound scan port records result 'unverified', never 'passed'.
-- No date/time column, so no time promise is stored. There is no
-- column for package code, an external asset URL or a storage
-- link; only the package file id and hashes are kept.
-- NOT applied to any live database by this change.
CREATE TABLE template_submissions (
  submission_id text NOT NULL PRIMARY KEY,
  tenant_id text NOT NULL,
  developer_id text NOT NULL,
  name text NOT NULL,
  name_key text NOT NULL,
  version_label text NOT NULL,
  package_file_id text NOT NULL,
  package_hash text NOT NULL,
  manifest_hash text NOT NULL,
  manifest_json jsonb NOT NULL,
  design_origin text NOT NULL
    CHECK (design_origin IN ('own_original','copied_exact',
                             'clone_of_other')),
  original_design boolean NOT NULL,
  assets_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  supersedes_submission_id text
    REFERENCES template_submissions (submission_id),
  superseded_by_submission_id text
    REFERENCES template_submissions (submission_id),
  status text NOT NULL DEFAULT 'submitted'
    CHECK (status IN ('submitted','unverified','validation_failed',
                      'awaiting_review','approved','rejected',
                      'withdrawn','revoked')),
  client_request_key text NOT NULL,
  payload_hash text NOT NULL,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  UNIQUE (tenant_id, name_key, version_label),
  UNIQUE (tenant_id, developer_id, client_request_key),
  CHECK (supersedes_submission_id IS NULL
         OR supersedes_submission_id <> submission_id)
);
CREATE TABLE template_validation_runs (
  submission_id text NOT NULL
    REFERENCES template_submissions (submission_id),
  run_no integer NOT NULL CHECK (run_no >= 1),
  result text NOT NULL
    CHECK (result IN ('passed','failed','unverified')),
  findings_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  package_hash text NOT NULL,
  manifest_hash text NOT NULL,
  scanner_id text,
  scanner_version text,
  checks_json jsonb,
  detected_permissions jsonb,
  detected_external_hosts jsonb,
  pending_reason text
    CHECK (pending_reason IS NULL OR pending_reason IN
      ('scan_unbound','scan_contract_invalid','package_changed')),
  PRIMARY KEY (submission_id, run_no),
  CHECK (result <> 'passed' OR (scanner_id IS NOT NULL
         AND checks_json IS NOT NULL AND pending_reason IS NULL)),
  CHECK (result <> 'unverified' OR pending_reason IS NOT NULL)
);
CREATE TABLE template_permissions_declared (
  submission_id text NOT NULL
    REFERENCES template_submissions (submission_id),
  permission_key text NOT NULL,
  justification text NOT NULL CHECK (length(justification) >= 3),
  PRIMARY KEY (submission_id, permission_key)
);
CREATE TABLE template_review_decisions (
  submission_id text NOT NULL
    REFERENCES template_submissions (submission_id),
  decision_no integer NOT NULL CHECK (decision_no >= 1),
  reviewer_id text NOT NULL,
  decision text NOT NULL
    CHECK (decision IN ('approve','reject','revoke')),
  note text NOT NULL DEFAULT '',
  originality_checked boolean NOT NULL DEFAULT false,
  licence_checked boolean NOT NULL DEFAULT false,
  security_checked boolean NOT NULL DEFAULT false,
  mobile_checked boolean NOT NULL DEFAULT false,
  PRIMARY KEY (submission_id, decision_no),
  CHECK (decision <> 'approve' OR (originality_checked
         AND licence_checked AND security_checked
         AND mobile_checked)),
  CHECK (decision = 'approve' OR length(note) >= 3)
);
CREATE TABLE template_verification_audit (
  seq bigint PRIMARY KEY,
  tenant_id text NOT NULL, actor_id text NOT NULL, role text NOT NULL,
  action text NOT NULL, target_id text NOT NULL,
  outcome text NOT NULL DEFAULT 'ok'
);
-- Row-level security is the production boundary. A submission is
-- visible to its own tenant or to a bound staff session
-- (app.template_verification_staff) for review; runs, declared
-- permissions and decisions follow the submission. The audit log
-- is staff-only. With no setting, no row matches.
ALTER TABLE template_submissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE template_submissions FORCE ROW LEVEL SECURITY;
ALTER TABLE template_validation_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE template_validation_runs FORCE ROW LEVEL SECURITY;
ALTER TABLE template_permissions_declared ENABLE ROW LEVEL SECURITY;
ALTER TABLE template_permissions_declared FORCE ROW LEVEL SECURITY;
ALTER TABLE template_review_decisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE template_review_decisions FORCE ROW LEVEL SECURITY;
ALTER TABLE template_verification_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE template_verification_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY template_submissions_visible
  ON template_submissions
  USING (tenant_id = current_setting('app.tenant_id', true)
         OR current_setting('app.template_verification_staff', true)
            = 'true')
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)
              OR current_setting('app.template_verification_staff',
                                 true) = 'true');
CREATE POLICY template_validation_runs_visible
  ON template_validation_runs
  USING (EXISTS (SELECT 1 FROM template_submissions s
                 WHERE s.submission_id
                         = template_validation_runs.submission_id
                   AND (s.tenant_id
                          = current_setting('app.tenant_id', true)
                        OR current_setting(
                             'app.template_verification_staff', true)
                           = 'true')))
  WITH CHECK (EXISTS (SELECT 1 FROM template_submissions s
                      WHERE s.submission_id
                              = template_validation_runs.submission_id
                        AND (s.tenant_id
                               = current_setting('app.tenant_id', true)
                             OR current_setting(
                                  'app.template_verification_staff',
                                  true) = 'true')));
CREATE POLICY template_permissions_declared_visible
  ON template_permissions_declared
  USING (EXISTS (SELECT 1 FROM template_submissions s
                 WHERE s.submission_id
                         = template_permissions_declared.submission_id
                   AND (s.tenant_id
                          = current_setting('app.tenant_id', true)
                        OR current_setting(
                             'app.template_verification_staff', true)
                           = 'true')))
  WITH CHECK (EXISTS (SELECT 1 FROM template_submissions s
                      WHERE s.submission_id
                              = template_permissions_declared
                                  .submission_id
                        AND (s.tenant_id
                               = current_setting('app.tenant_id', true)
                             OR current_setting(
                                  'app.template_verification_staff',
                                  true) = 'true')));
CREATE POLICY template_review_decisions_visible
  ON template_review_decisions
  USING (current_setting('app.template_verification_staff', true)
           = 'true'
         OR EXISTS (SELECT 1 FROM template_submissions s
                    WHERE s.submission_id
                            = template_review_decisions.submission_id
                      AND s.tenant_id
                            = current_setting('app.tenant_id', true)))
  WITH CHECK (current_setting('app.template_verification_staff', true)
              = 'true');
CREATE POLICY template_verification_audit_staff
  ON template_verification_audit
  USING (current_setting('app.template_verification_staff', true)
         = 'true')
  WITH CHECK (current_setting('app.template_verification_staff', true)
              = 'true');
