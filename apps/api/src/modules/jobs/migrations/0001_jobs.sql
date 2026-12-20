-- Jobs (remote job board): employers + verification, remote job postings,
-- applications with a hiring pipeline, saved jobs, scam/abuse reports.
-- PostgreSQL. Mirrors service.js: same statuses, remote-only category
-- allowlist, integer-minor salary (no float columns), one-live-application
-- and one-open-report partial unique indexes. Verification evidence and
-- resumes are opaque file references held by the parent app; document
-- numbers (NID, trade-licence number, ...) are never stored here.
-- This schema records hiring state only: no applicant fees, no salary payments.
BEGIN;

CREATE TABLE jobs_employers (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  name TEXT NOT NULL CHECK (char_length(name) BETWEEN 2 AND 120),
  slug TEXT NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,79}$'),
  website_url TEXT NOT NULL CHECK (website_url LIKE 'https://%'),
  description TEXT NOT NULL CHECK (char_length(description) BETWEEN 20 AND 2000),
  industry TEXT,
  country TEXT CHECK (country IS NULL OR country ~ '^[A-Z]{2}$'),
  contact_email TEXT NOT NULL,
  verification_status TEXT NOT NULL DEFAULT 'unverified' CHECK (verification_status IN (
    'unverified','pending','verified','rejected','suspended')),
  -- Opaque refs to evidence files in parent-app storage, never document numbers.
  verification_evidence_refs TEXT[] NOT NULL DEFAULT '{}'
    CHECK (cardinality(verification_evidence_refs) <= 5),
  verification_submitted_at TIMESTAMPTZ,
  verified_at TIMESTAMPTZ,
  verification_expires_at TIMESTAMPTZ,
  verification_decision_reason TEXT,
  suspended_at TIMESTAMPTZ,
  suspension_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (verification_status <> 'verified'
    OR (verified_at IS NOT NULL AND verification_expires_at IS NOT NULL
        AND verification_expires_at > verified_at)),
  CHECK (verification_status <> 'suspended' OR suspension_reason IS NOT NULL)
);
CREATE INDEX jobs_employers_owner_idx ON jobs_employers (owner_id);
CREATE INDEX jobs_employers_verification_idx
  ON jobs_employers (verification_status, verification_expires_at);

CREATE TABLE jobs_employer_members (
  employer_id TEXT NOT NULL REFERENCES jobs_employers(id) ON DELETE RESTRICT,
  user_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner','admin','recruiter','viewer')),
  added_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (employer_id, user_id)
);
-- Exactly one owner per employer.
CREATE UNIQUE INDEX jobs_employer_members_one_owner_idx
  ON jobs_employer_members (employer_id) WHERE role = 'owner';
CREATE INDEX jobs_employer_members_user_idx ON jobs_employer_members (user_id);

CREATE TABLE jobs_listings (
  id TEXT PRIMARY KEY,
  employer_id TEXT NOT NULL REFERENCES jobs_employers(id) ON DELETE RESTRICT,
  created_by TEXT NOT NULL,
  title TEXT NOT NULL CHECK (char_length(title) BETWEEN 5 AND 120),
  description TEXT NOT NULL CHECK (char_length(description) BETWEEN 50 AND 10000),
  -- Fixed remote-role allowlist; on-site/physical work has no category.
  category TEXT NOT NULL CHECK (category IN (
    'software-development','web-development','mobile-app-development',
    'devops-and-cloud','qa-and-testing','data-and-ai',
    'cybersecurity-remote','product-management','ui-ux-design',
    'graphic-design','video-and-animation','writing-and-translation',
    'copywriting','digital-marketing','seo-and-content-strategy',
    'social-media-management','customer-support-remote','sales-remote',
    'operations-remote','virtual-assistance','accounting-and-finance-remote',
    'human-resources-remote','online-tutoring','course-creation',
    'ecommerce-remote','legal-documents-remote')),
  employment_type TEXT NOT NULL CHECK (employment_type IN (
    'full-time','part-time','contract','internship','temporary')),
  experience_level TEXT NOT NULL DEFAULT 'mid' CHECK (experience_level IN (
    'entry','junior','mid','senior','lead','executive')),
  work_mode TEXT NOT NULL DEFAULT 'remote' CHECK (work_mode = 'remote'),
  skills TEXT[] NOT NULL DEFAULT '{}' CHECK (cardinality(skills) BETWEEN 1 AND 15),
  languages TEXT[] NOT NULL DEFAULT '{}' CHECK (cardinality(languages) <= 10),
  -- Empty = worldwide. ISO 3166-1 alpha-2 codes (work authorisation).
  eligible_countries TEXT[] NOT NULL DEFAULT '{}'
    CHECK (cardinality(eligible_countries) <= 50),
  timezone_overlap_hours INT CHECK (timezone_overlap_hours BETWEEN 0 AND 24),
  -- Salary range in integer minor units; both bounds + currency + period,
  -- or none of them. Never floats.
  salary_min_minor BIGINT CHECK (salary_min_minor >= 1),
  salary_max_minor BIGINT CHECK (salary_max_minor >= 1),
  salary_currency TEXT CHECK (salary_currency ~ '^[A-Z]{3}$'),
  salary_period TEXT CHECK (salary_period IN ('hourly','monthly','yearly')),
  openings INT NOT NULL DEFAULT 1 CHECK (openings BETWEEN 1 AND 1000),
  screening_questions JSONB NOT NULL DEFAULT '[]'
    CHECK (jsonb_typeof(screening_questions) = 'array'
      AND jsonb_array_length(screening_questions) <= 5),
  application_deadline TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN (
    'draft','published','paused','filled','closed','expired','archived')),
  published_at TIMESTAMPTZ,
  closed_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((salary_min_minor IS NULL) = (salary_max_minor IS NULL)
    AND (salary_min_minor IS NULL) = (salary_currency IS NULL)
    AND (salary_min_minor IS NULL) = (salary_period IS NULL)),
  CHECK (salary_max_minor IS NULL OR salary_max_minor >= salary_min_minor),
  CHECK (status <> 'published' OR published_at IS NOT NULL)
);
CREATE INDEX jobs_listings_employer_idx ON jobs_listings (employer_id, status);
CREATE INDEX jobs_listings_discovery_idx
  ON jobs_listings (status, category, published_at DESC) WHERE status = 'published';
CREATE INDEX jobs_listings_deadline_idx
  ON jobs_listings (application_deadline) WHERE status IN ('published','paused');

CREATE TABLE jobs_applications (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs_listings(id) ON DELETE RESTRICT,
  employer_id TEXT NOT NULL REFERENCES jobs_employers(id) ON DELETE RESTRICT,
  applicant_id TEXT NOT NULL,
  cover_letter TEXT NOT NULL CHECK (char_length(cover_letter) BETWEEN 20 AND 5000),
  -- Exactly one resume form: uploaded-file ref or https link.
  resume_ref TEXT,
  resume_url TEXT CHECK (resume_url IS NULL OR resume_url LIKE 'https://%'),
  portfolio_url TEXT CHECK (portfolio_url IS NULL OR portfolio_url LIKE 'https://%'),
  answers JSONB NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(answers) = 'array'),
  expected_salary_minor BIGINT CHECK (expected_salary_minor >= 1),
  expected_salary_currency TEXT CHECK (expected_salary_currency ~ '^[A-Z]{3}$'),
  status TEXT NOT NULL DEFAULT 'submitted' CHECK (status IN (
    'submitted','screening','shortlisted','interview','offer',
    'hired','rejected','withdrawn')),
  rejection_reason TEXT CHECK (rejection_reason IS NULL OR rejection_reason IN (
    'not_qualified','experience_mismatch','skills_mismatch',
    'salary_expectation','position_filled','no_response','other')),
  rejection_note TEXT,
  -- [{status, at, by}]; applicants are shown status/at only (service.js).
  history JSONB NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(history) = 'array'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((resume_ref IS NULL) <> (resume_url IS NULL)),
  CHECK ((expected_salary_minor IS NULL) = (expected_salary_currency IS NULL)),
  CHECK (status <> 'rejected' OR rejection_reason IS NOT NULL)
);
-- One live application per applicant per job (re-apply after withdrawal is a
-- new row; service.js additionally blocks re-apply after rejection/hiring).
CREATE UNIQUE INDEX jobs_applications_one_live_idx
  ON jobs_applications (job_id, applicant_id)
  WHERE status IN ('submitted','screening','shortlisted','interview','offer');
CREATE INDEX jobs_applications_job_idx ON jobs_applications (job_id, status, created_at);
CREATE INDEX jobs_applications_applicant_idx ON jobs_applications (applicant_id, status);
CREATE INDEX jobs_applications_employer_idx ON jobs_applications (employer_id, status);

-- Employer-internal notes: never exposed to the applicant (service.js).
CREATE TABLE jobs_application_notes (
  id TEXT PRIMARY KEY,
  application_id TEXT NOT NULL REFERENCES jobs_applications(id) ON DELETE RESTRICT,
  author_id TEXT NOT NULL,
  note TEXT NOT NULL CHECK (char_length(note) BETWEEN 1 AND 2000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX jobs_application_notes_app_idx
  ON jobs_application_notes (application_id, created_at);

CREATE TABLE jobs_saved (
  user_id TEXT NOT NULL,
  job_id TEXT NOT NULL REFERENCES jobs_listings(id) ON DELETE RESTRICT,
  saved_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, job_id)
);

CREATE TABLE jobs_reports (
  id TEXT PRIMARY KEY,
  reporter_id TEXT NOT NULL,
  target_type TEXT NOT NULL CHECK (target_type IN ('job','employer')),
  target_id TEXT NOT NULL,
  employer_id TEXT NOT NULL REFERENCES jobs_employers(id) ON DELETE RESTRICT,
  reason TEXT NOT NULL CHECK (reason IN (
    'scam_or_fraud','asks_for_money','fake_employer','misleading_posting',
    'discriminatory','spam','other')),
  detail TEXT NOT NULL CHECK (char_length(detail) BETWEEN 10 AND 2000),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN (
    'open','under_review','resolved','dismissed')),
  action TEXT CHECK (action IS NULL OR action IN ('none','close_job','suspend_employer')),
  resolution TEXT,
  reviewed_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- One open report per reporter per target.
CREATE UNIQUE INDEX jobs_reports_one_open_idx
  ON jobs_reports (reporter_id, target_type, target_id)
  WHERE status IN ('open','under_review');
CREATE INDEX jobs_reports_status_idx ON jobs_reports (status, created_at);
CREATE INDEX jobs_reports_employer_idx ON jobs_reports (employer_id, status);

CREATE TABLE jobs_audit_log (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  entity_kind TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  detail JSONB NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(detail) = 'object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX jobs_audit_log_entity_idx ON jobs_audit_log (entity_id, created_at);

COMMIT;
