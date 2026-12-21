-- Certificate (steps 276-280): certificate_completions (the recorded
-- evidence), certificate_templates, certificates,
-- certificate_verifications (attempt log by hash), certificate_audit.
-- NO FAKE CERTIFICATE: every printed field on certificates is a
-- snapshot copied from its completion row at issue; the issue request
-- carries only references. The verification code is stored only as a
-- SHA-256 hash. A partial unique index allows at most one issued
-- certificate per completion. Every row carries tenant_id; composite
-- (tenant_id, id) foreign keys make cross-tenant references
-- impossible, RLS is forced with a tenant policy per table (service
-- sets app.tenant_id). Verifications and audit are append-only:
-- no UPDATE/DELETE grants are issued to the app role here. NOT YET RUN
-- against a live PostgreSQL in this workspace.
BEGIN;

CREATE TABLE certificate_completions (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  institution_id TEXT NOT NULL,
  institution_type TEXT NOT NULL
    CHECK (institution_type IN ('school','college','madrasa','university','polytechnic','coaching','custom')),
  institution_name_bn TEXT NOT NULL CHECK (char_length(institution_name_bn) BETWEEN 1 AND 160),
  institution_name_en TEXT NOT NULL CHECK (char_length(institution_name_en) BETWEEN 1 AND 160),
  student_id TEXT NOT NULL,
  student_name_bn TEXT NOT NULL CHECK (char_length(student_name_bn) BETWEEN 1 AND 160),
  student_name_en TEXT NOT NULL CHECK (char_length(student_name_en) BETWEEN 1 AND 160),
  is_minor BOOLEAN NOT NULL DEFAULT FALSE,
  source_type TEXT NOT NULL CHECK (source_type IN ('course','exam')),
  source_id TEXT NOT NULL,
  title_bn TEXT NOT NULL CHECK (char_length(title_bn) BETWEEN 1 AND 200),
  title_en TEXT NOT NULL CHECK (char_length(title_en) BETWEEN 1 AND 200),
  result_label TEXT CHECK (char_length(result_label) <= 80),
  completed_on DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked')),
  recorded_by TEXT NOT NULL,
  revoked_on DATE,
  revoke_reason TEXT CHECK (char_length(revoke_reason) <= 500),
  version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((status = 'revoked') = (revoked_on IS NOT NULL)),
  UNIQUE (tenant_id, id)
);
-- One active completion per student per source; a revoked one may be
-- re-recorded as a correction.
CREATE UNIQUE INDEX certificate_completions_active_uq
  ON certificate_completions (tenant_id, source_type, source_id, student_id)
  WHERE status = 'active';
CREATE INDEX certificate_completions_scope_idx
  ON certificate_completions (tenant_id, institution_id, student_id, status);

CREATE TABLE certificate_templates (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  institution_id TEXT NOT NULL,
  name_bn TEXT NOT NULL CHECK (char_length(name_bn) BETWEEN 1 AND 120),
  name_en TEXT NOT NULL CHECK (char_length(name_en) BETWEEN 1 AND 120),
  body_bn TEXT NOT NULL CHECK (char_length(body_bn) BETWEEN 1 AND 2000),
  body_en TEXT NOT NULL CHECK (char_length(body_en) BETWEEN 1 AND 2000),
  validity_days INT CHECK (validity_days BETWEEN 1 AND 36500),
  active BOOLEAN NOT NULL DEFAULT TRUE,
  version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);
CREATE INDEX certificate_templates_scope_idx
  ON certificate_templates (tenant_id, institution_id, active);

CREATE TABLE certificates (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  serial TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'issued' CHECK (status IN ('issued','revoked')),
  completion_id UUID NOT NULL,
  template_id UUID NOT NULL,
  template_version INT NOT NULL CHECK (template_version >= 1),
  supersedes_id UUID,
  -- Snapshot of the completion at issue time. Later template or
  -- completion edits never rewrite an issued certificate; a name
  -- correction revokes it and reissue creates a new row.
  institution_id TEXT NOT NULL,
  institution_type TEXT NOT NULL
    CHECK (institution_type IN ('school','college','madrasa','university','polytechnic','coaching','custom')),
  institution_name_bn TEXT NOT NULL,
  institution_name_en TEXT NOT NULL,
  student_id TEXT NOT NULL,
  student_name_bn TEXT NOT NULL,
  student_name_en TEXT NOT NULL,
  is_minor BOOLEAN NOT NULL DEFAULT FALSE,
  source_type TEXT NOT NULL CHECK (source_type IN ('course','exam')),
  source_id TEXT NOT NULL,
  title_bn TEXT NOT NULL,
  title_en TEXT NOT NULL,
  result_label TEXT,
  completed_on DATE NOT NULL,
  issued_on DATE NOT NULL,
  expires_on DATE,
  issued_by TEXT NOT NULL,
  revoked_on DATE,
  revoke_reason TEXT CHECK (char_length(revoke_reason) <= 500),
  rendered_bn TEXT NOT NULL,
  rendered_en TEXT NOT NULL,
  -- SHA-256 of the verification code; the plain code is shown once at
  -- issue/rotate and never stored.
  code_hash TEXT NOT NULL CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((status = 'revoked') = (revoked_on IS NOT NULL)),
  CHECK (expires_on IS NULL OR expires_on >= issued_on),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, serial),
  UNIQUE (code_hash),
  FOREIGN KEY (tenant_id, completion_id)
    REFERENCES certificate_completions (tenant_id, id),
  FOREIGN KEY (tenant_id, template_id)
    REFERENCES certificate_templates (tenant_id, id),
  FOREIGN KEY (tenant_id, supersedes_id)
    REFERENCES certificates (tenant_id, id)
);
-- At most one live certificate per completion, enforced in the DB too.
CREATE UNIQUE INDEX certificates_one_issued_uq
  ON certificates (tenant_id, completion_id) WHERE status = 'issued';
CREATE INDEX certificates_scope_idx
  ON certificates (tenant_id, institution_id, student_id, status);

CREATE TABLE certificate_verifications (
  id UUID PRIMARY KEY,
  tenant_id TEXT,
  certificate_id UUID,
  code_hash TEXT NOT NULL CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  result TEXT NOT NULL CHECK (result IN ('valid','revoked','expired','invalid')),
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, certificate_id)
    REFERENCES certificates (tenant_id, id)
);
CREATE INDEX certificate_verifications_at_idx
  ON certificate_verifications (at, result);

CREATE TABLE certificate_audit (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  certificate_id UUID,
  actor_id TEXT NOT NULL,
  role TEXT NOT NULL,
  action TEXT NOT NULL,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, certificate_id)
    REFERENCES certificates (tenant_id, id)
);

ALTER TABLE certificate_completions ENABLE ROW LEVEL SECURITY;
ALTER TABLE certificate_completions FORCE ROW LEVEL SECURITY;
ALTER TABLE certificate_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE certificate_templates FORCE ROW LEVEL SECURITY;
ALTER TABLE certificates ENABLE ROW LEVEL SECURITY;
ALTER TABLE certificates FORCE ROW LEVEL SECURITY;
ALTER TABLE certificate_verifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE certificate_verifications FORCE ROW LEVEL SECURITY;
ALTER TABLE certificate_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE certificate_audit FORCE ROW LEVEL SECURITY;

CREATE POLICY certificate_completions_tenant ON certificate_completions
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
CREATE POLICY certificate_templates_tenant ON certificate_templates
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
CREATE POLICY certificates_tenant ON certificates
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
-- Public verification attempts with no matching certificate carry a
-- NULL tenant: insertable (append-only log), readable only inside the
-- owning tenant's context.
CREATE POLICY certificate_verifications_tenant ON certificate_verifications
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id IS NULL
    OR tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
CREATE POLICY certificate_audit_tenant ON certificate_audit
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));

COMMIT;
