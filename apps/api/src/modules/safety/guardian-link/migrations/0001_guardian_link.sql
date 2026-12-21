-- Guardian link (steps 336-340): guardian_link_invites,
-- guardian_link_links, guardian_link_consents,
-- guardian_link_access_logs (schedule concepts guardian_links /
-- link_invites / link_consents / guardian_access_logs, prefixed so
-- they cannot collide with child-safety's guardian_links table),
-- plus append-only guardian_link_audit. Minimisation by schema:
-- there is no column for birthdate, contact, address, photo or
-- location, so they cannot be stored; invite codes exist only as
-- a salted hash. Every row carries tenant_id; composite
-- (tenant_id, id) foreign keys make cross-tenant references
-- impossible, RLS is enabled and forced with no permissive policy
-- for the app role (service sets app.tenant_id and the Coordinator
-- adds the scoped policy when wiring, as in child-safety).
-- Consent, access-log and audit rows are append-only in effect:
-- no DELETE path exists in the service (DELETE unlinks by status)
-- and no UPDATE/DELETE grants are issued here. NOT YET RUN against
-- a live PostgreSQL in this workspace.
BEGIN;

CREATE TABLE guardian_link_invites (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('student_code','guardian_request')),
  student_user_id TEXT NOT NULL,
  guardian_user_id TEXT,
  relation TEXT NOT NULL CHECK (char_length(relation) BETWEEN 1 AND 60),
  -- Salted hash only; the plaintext code is shown once at creation
  -- and never stored. NULL for guardian_request invites.
  code_hash TEXT CHECK (code_hash IS NULL OR char_length(code_hash) = 64),
  attempts INT NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','accepted','declined','cancelled','expired','locked')),
  expires_at TIMESTAMPTZ NOT NULL,
  version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (guardian_user_id IS NULL OR guardian_user_id <> student_user_id),
  CHECK ((mode = 'student_code' AND code_hash IS NOT NULL)
      OR (mode = 'guardian_request' AND code_hash IS NULL
          AND guardian_user_id IS NOT NULL)),
  UNIQUE (tenant_id, id)
);
-- One pending guardian request per guardian per student.
CREATE UNIQUE INDEX guardian_link_invites_pending_uq
  ON guardian_link_invites (tenant_id, student_user_id, guardian_user_id)
  WHERE mode = 'guardian_request' AND status = 'pending';
CREATE INDEX guardian_link_invites_student_idx
  ON guardian_link_invites (tenant_id, student_user_id, status);

CREATE TABLE guardian_link_links (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  student_user_id TEXT NOT NULL,
  guardian_user_id TEXT NOT NULL,
  relation TEXT NOT NULL CHECK (char_length(relation) BETWEEN 1 AND 60),
  basis TEXT NOT NULL
    CHECK (basis IN ('student_code','student_consent','verified_evidence')),
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active','revoked','pending_verification','rejected')),
  -- Opaque evidence link; safety_officer only in the service,
  -- never serialised to guardian/student/admin views.
  evidence_ref TEXT CHECK (evidence_ref IS NULL OR char_length(evidence_ref) <= 200),
  version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
  revoked_by TEXT,
  revoke_reason_code TEXT CHECK (char_length(revoke_reason_code) <= 60),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (guardian_user_id <> student_user_id),
  CHECK (basis <> 'verified_evidence' OR evidence_ref IS NOT NULL
         OR status = 'revoked'),
  UNIQUE (tenant_id, id)
);
-- One live link per guardian per student; a revoked/rejected link
-- may be created again as a new row (history is kept).
CREATE UNIQUE INDEX guardian_link_links_live_uq
  ON guardian_link_links (tenant_id, student_user_id, guardian_user_id)
  WHERE status IN ('active','pending_verification');
CREATE INDEX guardian_link_links_guardian_idx
  ON guardian_link_links (tenant_id, guardian_user_id, status);
CREATE INDEX guardian_link_links_student_idx
  ON guardian_link_links (tenant_id, student_user_id, status);

CREATE TABLE guardian_link_consents (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  link_id UUID,
  invite_id UUID,
  student_user_id TEXT NOT NULL,
  guardian_user_id TEXT,
  decision TEXT NOT NULL
    CHECK (decision IN ('code_issued','accepted','declined','cancelled',
                        'verified_evidence','revoked')),
  actor_id TEXT NOT NULL,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, link_id)
    REFERENCES guardian_link_links (tenant_id, id),
  FOREIGN KEY (tenant_id, invite_id)
    REFERENCES guardian_link_invites (tenant_id, id)
);
CREATE INDEX guardian_link_consents_student_idx
  ON guardian_link_consents (tenant_id, student_user_id, at);

CREATE TABLE guardian_link_access_logs (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  link_id UUID,
  guardian_user_id TEXT NOT NULL,
  student_user_id TEXT,
  action TEXT NOT NULL CHECK (char_length(action) BETWEEN 1 AND 60),
  result TEXT NOT NULL CHECK (result IN ('allowed','denied')),
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, link_id)
    REFERENCES guardian_link_links (tenant_id, id)
);
CREATE INDEX guardian_link_access_logs_link_idx
  ON guardian_link_access_logs (tenant_id, link_id, at);

CREATE TABLE guardian_link_audit (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  role TEXT NOT NULL,
  action TEXT NOT NULL,
  -- Codes and counts only: never an invite code, evidence ref or
  -- child data.
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);
CREATE INDEX guardian_link_audit_subject_idx
  ON guardian_link_audit (tenant_id, subject_id, at);

ALTER TABLE guardian_link_invites ENABLE ROW LEVEL SECURITY;
ALTER TABLE guardian_link_invites FORCE ROW LEVEL SECURITY;
ALTER TABLE guardian_link_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE guardian_link_links FORCE ROW LEVEL SECURITY;
ALTER TABLE guardian_link_consents ENABLE ROW LEVEL SECURITY;
ALTER TABLE guardian_link_consents FORCE ROW LEVEL SECURITY;
ALTER TABLE guardian_link_access_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE guardian_link_access_logs FORCE ROW LEVEL SECURITY;
ALTER TABLE guardian_link_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE guardian_link_audit FORCE ROW LEVEL SECURITY;

COMMIT;
