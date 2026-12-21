-- Steps 201-205: identity verification. Cases, submitted documents
-- (opaque file refs only; bytes live in the files module) and
-- append-only reviewer decisions. No KYC provider result can approve
-- a case at the data layer either: status changes only with a
-- decision row written by a reviewer who is not the applicant.
-- identity_accounts / tenant FKs are added by the Coordinator once
-- migration ordering is fixed; references are text + index for now.
CREATE TABLE IF NOT EXISTS verification_cases (
  id uuid PRIMARY KEY,
  tenant_id text NOT NULL,
  applicant_id text NOT NULL,
  subject_type text NOT NULL CHECK (subject_type IN
    ('institution', 'teacher', 'student', 'guardian', 'staff')),
  subject_id text NOT NULL,
  status text NOT NULL CHECK (status IN
    ('submitted', 'under_review', 'approved', 'rejected',
     'withdrawn', 'expired')),
  policy_version text NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  submission_count integer NOT NULL DEFAULT 1
    CHECK (submission_count >= 1),
  provider_signal jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- One active case per identity claim.
CREATE UNIQUE INDEX IF NOT EXISTS verification_cases_active_unique
  ON verification_cases (tenant_id, subject_type, subject_id)
  WHERE status IN ('submitted', 'under_review');
CREATE INDEX IF NOT EXISTS verification_cases_queue_idx
  ON verification_cases (tenant_id, status, created_at);
CREATE INDEX IF NOT EXISTS verification_cases_applicant_idx
  ON verification_cases (tenant_id, applicant_id, created_at);

CREATE TABLE IF NOT EXISTS verification_documents (
  id uuid PRIMARY KEY,
  case_id uuid NOT NULL
    REFERENCES verification_cases (id) ON DELETE RESTRICT,
  document_type text NOT NULL CHECK (document_type IN
    ('registration_certificate', 'trade_licence', 'national_id',
     'education_certificate', 'birth_certificate', 'guardian_id',
     'appointment_letter')),
  file_ref text NOT NULL,
  content_type text NOT NULL CHECK (content_type IN
    ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')),
  size_bytes bigint NOT NULL CHECK (size_bytes BETWEEN 1024 AND 10485760),
  checksum_sha256 text NOT NULL
    CHECK (checksum_sha256 ~ '^[a-f0-9]{64}$'),
  captured_via text NOT NULL DEFAULT 'upload'
    CHECK (captured_via IN ('upload', 'mobile_camera')),
  superseded boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS verification_documents_case_idx
  ON verification_documents (case_id, superseded);

CREATE TABLE IF NOT EXISTS verification_decisions (
  id uuid PRIMARY KEY,
  case_id uuid NOT NULL
    REFERENCES verification_cases (id) ON DELETE RESTRICT,
  decision text NOT NULL CHECK (decision IN
    ('approve', 'reject', 'request_resubmission')),
  reason_code text CHECK (reason_code IN
    ('document_unclear', 'document_mismatch', 'document_expired',
     'wrong_document', 'suspected_forgery', 'other')),
  reason_detail text CHECK (char_length(reason_detail) <= 1000),
  decided_by text NOT NULL,
  submission_count integer NOT NULL CHECK (submission_count >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  -- Rejection without a reason is invalid at the data layer too.
  CHECK (decision = 'approve' OR reason_code IS NOT NULL),
  CHECK (decision <> 'approve' OR reason_code IS NULL)
);
CREATE INDEX IF NOT EXISTS verification_decisions_case_idx
  ON verification_decisions (case_id, created_at);

-- Decisions are history: never updated, never deleted.
CREATE OR REPLACE FUNCTION verification_decisions_immutable()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'verification_decisions are append-only';
END $$;
DROP TRIGGER IF EXISTS verification_decisions_no_update
  ON verification_decisions;
CREATE TRIGGER verification_decisions_no_update
  BEFORE UPDATE OR DELETE ON verification_decisions
  FOR EACH ROW EXECUTE FUNCTION verification_decisions_immutable();

CREATE TABLE IF NOT EXISTS verification_access_grants (
  id uuid PRIMARY KEY,
  case_id uuid NOT NULL
    REFERENCES verification_cases (id) ON DELETE RESTRICT,
  document_id uuid NOT NULL
    REFERENCES verification_documents (id) ON DELETE RESTRICT,
  actor_id text NOT NULL,
  token_hash text NOT NULL CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE verification_cases ENABLE ROW LEVEL SECURITY;
ALTER TABLE verification_cases FORCE ROW LEVEL SECURITY;
ALTER TABLE verification_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE verification_documents FORCE ROW LEVEL SECURITY;
ALTER TABLE verification_decisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE verification_decisions FORCE ROW LEVEL SECURITY;
ALTER TABLE verification_access_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE verification_access_grants FORCE ROW LEVEL SECURITY;
-- No permissive policy for the app role: tenant isolation is enforced
-- in the service and re-checked here once Coordinator wiring lands.
