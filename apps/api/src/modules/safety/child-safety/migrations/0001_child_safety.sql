-- Child safety (steps 281-285): child_profiles, guardian_links,
-- safety_reports, safety_actions (spec names), plus append-only
-- safety_audit and safety_notifications (guardian-notification
-- intents, pending_provider until a real provider is wired — never
-- recorded as delivered here). Minimisation by schema: birth YEAR
-- only; there is no column for exact date of birth, location,
-- photo, address or contact details, so they cannot be stored.
-- Every row carries tenant_id; composite (tenant_id, id) foreign
-- keys make cross-tenant references impossible, RLS is forced with
-- no permissive policy for the app role (service sets app.tenant_id
-- and the Coordinator adds the scoped policy when wiring). Reports
-- and audit are append-only in effect: no DELETE path exists in the
-- service and no UPDATE/DELETE grants are issued here. NOT YET RUN
-- against a live PostgreSQL in this workspace.
BEGIN;

CREATE TABLE child_profiles (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  child_user_id TEXT NOT NULL,
  institution_id TEXT NOT NULL,
  institution_type TEXT NOT NULL
    CHECK (institution_type IN ('school','college','madrasa','university','polytechnic','coaching','custom')),
  class_id TEXT,
  display_name_bn TEXT NOT NULL CHECK (char_length(display_name_bn) BETWEEN 1 AND 120),
  display_name_en TEXT NOT NULL CHECK (char_length(display_name_en) BETWEEN 1 AND 120),
  birth_year INT NOT NULL CHECK (birth_year BETWEEN 2000 AND 2100),
  status TEXT NOT NULL DEFAULT 'child' CHECK (status IN ('child','adult')),
  version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, child_user_id)
);
CREATE INDEX child_profiles_scope_idx ON child_profiles
  (tenant_id, institution_id, status);

CREATE TABLE guardian_links (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  child_profile_id UUID NOT NULL,
  child_user_id TEXT NOT NULL,
  guardian_user_id TEXT NOT NULL,
  relation TEXT NOT NULL CHECK (char_length(relation) BETWEEN 1 AND 60),
  -- Opaque evidence link; owner/admin/safety_officer only in the
  -- service, never serialised to guardian/child/teacher views.
  evidence_ref TEXT NOT NULL CHECK (char_length(evidence_ref) <= 200),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','verified','rejected','revoked','expired_adult')),
  version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
  decided_by TEXT,
  decided_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, child_profile_id)
    REFERENCES child_profiles (tenant_id, id)
);
-- One live (pending/verified) link per guardian per child; a
-- rejected/revoked link may be requested again as a new row.
CREATE UNIQUE INDEX guardian_links_live_uq ON guardian_links
  (tenant_id, child_user_id, guardian_user_id)
  WHERE status IN ('pending','verified');
CREATE INDEX guardian_links_child_idx ON guardian_links
  (tenant_id, child_user_id, status);

CREATE TABLE safety_reports (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  institution_id TEXT NOT NULL,
  category TEXT NOT NULL
    CHECK (category IN ('inappropriate_content','inappropriate_behaviour','bullying',
      'grooming_concern','self_harm_concern','privacy_violation','other')),
  severity TEXT NOT NULL CHECK (severity IN ('low','medium','high','critical')),
  description TEXT NOT NULL CHECK (char_length(description) BETWEEN 10 AND 2000),
  child_user_id TEXT,
  subject_user_id TEXT,
  -- Opaque evidence links; safety_officer only in the service.
  evidence_refs TEXT[] NOT NULL DEFAULT '{}'
    CHECK (array_length(evidence_refs, 1) IS NULL OR array_length(evidence_refs, 1) <= 5),
  anonymous BOOLEAN NOT NULL DEFAULT FALSE,
  -- NULL when anonymous: no reporter identity is stored at all.
  reporter_id TEXT,
  reporter_role TEXT NOT NULL,
  incident_key TEXT CHECK (char_length(incident_key) <= 128),
  status TEXT NOT NULL DEFAULT 'submitted'
    CHECK (status IN ('submitted','triaged','investigating','action_taken',
      'appealed','closed','dismissed')),
  outcome TEXT CHECK (outcome IN ('resolved','unfounded')),
  version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((anonymous AND reporter_id IS NULL) OR (NOT anonymous AND reporter_id IS NOT NULL)),
  UNIQUE (tenant_id, id)
);
CREATE INDEX safety_reports_queue_idx ON safety_reports
  (tenant_id, institution_id, status, severity, created_at);
CREATE INDEX safety_reports_incident_idx ON safety_reports
  (tenant_id, incident_key) WHERE incident_key IS NOT NULL;

CREATE TABLE safety_actions (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  report_id UUID NOT NULL,
  type TEXT NOT NULL
    CHECK (type IN ('warning','contact_restriction','account_suspension_recommendation',
      'content_removal_recommendation','guardian_notification',
      'referral_external_authority','training','no_action')),
  note TEXT NOT NULL CHECK (char_length(note) BETWEEN 3 AND 1000),
  subject_user_id TEXT,
  recorded_by TEXT NOT NULL,
  -- Recommendations/referrals are recorded as such; this schema
  -- never claims an external body was actually contacted.
  effect TEXT NOT NULL CHECK (effect IN ('recorded','recorded_recommendation')),
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, report_id)
    REFERENCES safety_reports (tenant_id, id)
);

CREATE TABLE safety_notifications (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  report_id UUID NOT NULL,
  guardian_user_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (char_length(kind) <= 60),
  status TEXT NOT NULL DEFAULT 'pending_provider'
    CHECK (status IN ('pending_provider','sent','failed')),
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, report_id)
    REFERENCES safety_reports (tenant_id, id)
);

CREATE TABLE safety_audit (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  role TEXT NOT NULL,
  action TEXT NOT NULL,
  -- Codes and counts only: never description, evidence refs,
  -- birth year or an anonymous reporter's identity.
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);
CREATE INDEX safety_audit_subject_idx ON safety_audit (tenant_id, subject_id, at);

ALTER TABLE child_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE child_profiles FORCE ROW LEVEL SECURITY;
ALTER TABLE guardian_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE guardian_links FORCE ROW LEVEL SECURITY;
ALTER TABLE safety_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE safety_reports FORCE ROW LEVEL SECURITY;
ALTER TABLE safety_actions ENABLE ROW LEVEL SECURITY;
ALTER TABLE safety_actions FORCE ROW LEVEL SECURITY;
ALTER TABLE safety_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE safety_notifications FORCE ROW LEVEL SECURITY;
ALTER TABLE safety_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE safety_audit FORCE ROW LEVEL SECURITY;

COMMIT;
