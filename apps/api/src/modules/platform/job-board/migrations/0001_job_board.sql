-- Steps 916-920 job board. Chunk table names kept (no collision
-- found): job_postings, job_applications, employer_verifications,
-- job_reports, plus job_audit for the audit trail in the same scope.
-- A published posting must carry a publish-port reference and its
-- public snapshot, so an unconnected publish port can never look
-- published at rest; a notified application must carry the
-- notification-port reference, otherwise it stays not_sent/pending;
-- a verified employer must carry the document-verification
-- reference and the reviewing moderator. Minimum age is 18+ by
-- check (child labour cannot be stored). No applicant phone, email,
-- identity number, birth record or financial column exists. No
-- calendar/clock column anywhere (closes_label is a plain label;
-- closing is an explicit employer/moderator action).
-- NOT applied to any live database by this change.
CREATE TABLE employer_verifications (
  tenant_id text PRIMARY KEY,
  employer_name_bn text NOT NULL,
  employer_name_en text NOT NULL,
  document_file_id text NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','verified','rejected',
                      'under_review')),
  previous_status text
    CHECK (previous_status IN ('pending','verified','rejected')),
  flag_reason text,
  verification_status text NOT NULL DEFAULT 'pending_review',
  verification_ref text,
  reviewed_by text,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  -- Verified requires both the verification-port reference and the
  -- reviewing moderator; moderator approval alone is not verified.
  CHECK (status <> 'verified'
         OR (verification_ref IS NOT NULL
             AND reviewed_by IS NOT NULL)),
  CHECK (status = 'verified' OR verification_ref IS NULL)
);
CREATE TABLE job_postings (
  posting_id text PRIMARY KEY,
  tenant_id text NOT NULL
    REFERENCES employer_verifications (tenant_id),
  title_bn text NOT NULL, title_en text NOT NULL,
  description_bn text NOT NULL, description_en text NOT NULL,
  skill_tags jsonb NOT NULL
    CHECK (jsonb_typeof(skill_tags) = 'array'),
  location_label_bn text NOT NULL,
  location_label_en text NOT NULL,
  closes_label_bn text NOT NULL,
  closes_label_en text NOT NULL,
  employment_type text NOT NULL
    CHECK (employment_type IN ('full_time','part_time','contract',
                               'freelance')),
  work_mode text NOT NULL
    CHECK (work_mode IN ('remote','hybrid','onsite')),
  minimum_age_years integer NOT NULL
    CHECK (minimum_age_years BETWEEN 18 AND 60),
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','in_review','publish_pending',
                      'published','closed','withdrawn')),
  review_status text NOT NULL DEFAULT 'none'
    CHECK (review_status IN ('none','in_review','approved',
                             'changes_requested')),
  close_reason text
    CHECK (close_reason IN ('filled','expired','other')),
  created_by text NOT NULL,
  last_edited_by text NOT NULL,
  reviewed_by text,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  content_revision integer NOT NULL DEFAULT 1
    CHECK (content_revision >= 1),
  published_revision integer CHECK (published_revision >= 1),
  pending_revision integer CHECK (pending_revision >= 1),
  publication_status text NOT NULL DEFAULT 'not_published',
  publication_ref text,
  published_snapshot jsonb
    CHECK (published_snapshot IS NULL
           OR jsonb_typeof(published_snapshot) = 'object'),
  -- Published requires the publish-port reference and snapshot;
  -- publish_pending (never published) carries neither.
  CHECK (published_revision IS NULL
         OR (publication_ref IS NOT NULL
             AND published_snapshot IS NOT NULL)),
  CHECK (status <> 'publish_pending'
         OR (published_revision IS NULL
             AND publication_ref IS NULL)),
  CHECK (status <> 'published' OR published_revision IS NOT NULL),
  CHECK (status <> 'closed' OR close_reason IS NOT NULL)
);
CREATE TABLE job_applications (
  application_id text PRIMARY KEY,
  posting_id text NOT NULL REFERENCES job_postings (posting_id),
  employer_tenant_id text NOT NULL,
  applicant_tenant_id text NOT NULL,
  applicant_id text NOT NULL,
  cover_note text NOT NULL,
  cv_profile_id text NOT NULL,
  adult_declaration boolean NOT NULL DEFAULT false
    CHECK (adult_declaration = true),
  status text NOT NULL DEFAULT 'submitted'
    CHECK (status IN ('submitted','in_review','shortlisted',
                      'rejected','withdrawn')),
  cv_check_status text NOT NULL DEFAULT 'pending_port_unbound',
  notification_status text NOT NULL DEFAULT 'not_sent',
  notification_ref text,
  status_notification_status text NOT NULL DEFAULT 'not_sent',
  source_ref text,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  UNIQUE (posting_id, applicant_tenant_id, applicant_id),
  -- Notified requires the notification-port reference; without it
  -- the honest state is not_sent/pending.
  CHECK (notification_status <> 'notified'
         OR notification_ref IS NOT NULL),
  CHECK (status_notification_status <> 'notified'
         OR notification_ref IS NOT NULL)
);
CREATE TABLE job_reports (
  report_id text PRIMARY KEY,
  posting_id text NOT NULL REFERENCES job_postings (posting_id),
  employer_tenant_id text NOT NULL,
  reporter_tenant_id text NOT NULL,
  reporter_id text NOT NULL,
  reason_category text NOT NULL
    CHECK (reason_category IN ('fee_demand','fake_employer',
      'personal_data_demand','child_labour','misleading','spam',
      'other')),
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','dismissed','actioned')),
  reviewed_by text,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  UNIQUE (posting_id, reporter_tenant_id, reporter_id)
);
CREATE INDEX job_postings_status
  ON job_postings (tenant_id, status);
CREATE INDEX job_applications_posting
  ON job_applications (posting_id, status);
CREATE TABLE job_audit (
  seq bigint PRIMARY KEY,
  tenant_id text NOT NULL, actor_id text NOT NULL, role text NOT NULL,
  action text NOT NULL, target_id text NOT NULL,
  outcome text NOT NULL DEFAULT 'ok'
);
-- Row-level security is the production boundary. Postings are
-- visible to their own tenant, publicly only when published, and to
-- the moderator role for the review queue. Applications are visible
-- only to the posting's employer tenant and to the applicant's own
-- tenant -- deliberately no moderator policy path, so applicant
-- personal data never reaches moderation. Verifications and reports
-- are visible to their own tenant and the moderator role. Staff
-- roles have no policy path; membership role checks stay in the
-- service. With no tenant setting present, no private row matches.
ALTER TABLE employer_verifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE employer_verifications FORCE ROW LEVEL SECURITY;
ALTER TABLE job_postings ENABLE ROW LEVEL SECURITY;
ALTER TABLE job_postings FORCE ROW LEVEL SECURITY;
ALTER TABLE job_applications ENABLE ROW LEVEL SECURITY;
ALTER TABLE job_applications FORCE ROW LEVEL SECURITY;
ALTER TABLE job_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE job_reports FORCE ROW LEVEL SECURITY;
ALTER TABLE job_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE job_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY employer_verifications_tenant
  ON employer_verifications
  USING (tenant_id = current_setting('app.tenant_id', true)
         OR current_setting('app.role', true) = 'moderator')
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)
         OR current_setting('app.role', true) = 'moderator');
CREATE POLICY job_postings_tenant ON job_postings
  USING (tenant_id = current_setting('app.tenant_id', true)
         OR status = 'published'
         OR current_setting('app.role', true) = 'moderator')
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)
         OR current_setting('app.role', true) = 'moderator');
CREATE POLICY job_applications_parties ON job_applications
  USING (employer_tenant_id
           = current_setting('app.tenant_id', true)
         OR applicant_tenant_id
           = current_setting('app.tenant_id', true))
  WITH CHECK (employer_tenant_id
           = current_setting('app.tenant_id', true)
         OR applicant_tenant_id
           = current_setting('app.tenant_id', true));
CREATE POLICY job_reports_parties ON job_reports
  USING (reporter_tenant_id
           = current_setting('app.tenant_id', true)
         OR current_setting('app.role', true) = 'moderator')
  WITH CHECK (reporter_tenant_id
           = current_setting('app.tenant_id', true)
         OR current_setting('app.role', true) = 'moderator');
CREATE POLICY job_audit_tenant ON job_audit
  USING (tenant_id = current_setting('app.tenant_id', true)
         OR current_setting('app.role', true) = 'moderator')
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)
         OR current_setting('app.role', true) = 'moderator');
