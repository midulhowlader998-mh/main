-- Steps 746-750 defect list. NOT applied to any live database.
-- Registry only: a defect closes only with a verifier different
-- from the fixer and an evidence hash from the verification
-- port. Attachment content has no column anywhere; only a
-- reference, type, size and hash are stored, never scanned here.
-- Severity floor/cap, waiver ban for critical/high and the
-- duplicate-target guard are enforced by check as in service.
CREATE TABLE developer_defects (
  tenant_id text NOT NULL, id text NOT NULL,
  title_bn text NOT NULL, title_en text NOT NULL,
  module_slug text NOT NULL, flow_slug text, release_slug text,
  category text NOT NULL
    CHECK (category IN ('data_loss','money','permission','security',
      'functional','performance','accessibility','visual','other')),
  severity text NOT NULL
    CHECK (severity IN ('critical','high','medium','low','info')),
  steps_to_reproduce text NOT NULL
    CHECK (char_length(steps_to_reproduce) BETWEEN 3 AND 2000),
  expected_result text NOT NULL, actual_result text NOT NULL,
  security_sensitive boolean NOT NULL DEFAULT false,
  state text NOT NULL DEFAULT 'new'
    CHECK (state IN ('new','triaged','fixing','retest','closed',
      'reopened','duplicate','waived')),
  reporter_id text NOT NULL, assignee_id text,
  fixed_by text, fix_note text, changed_ref text,
  verified_by text,
  evidence_hash text CHECK (evidence_hash ~ '^[0-9a-f]{64}$'),
  duplicate_of_id text, waived_by text,
  decision_note text CHECK (char_length(decision_note) <= 500),
  reopen_count integer NOT NULL DEFAULT 0 CHECK (reopen_count >= 0),
  dispute jsonb, history jsonb NOT NULL DEFAULT '[]'::jsonb,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  idempotency_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  -- Severity definition: data loss / money error is critical,
  -- permission / security at least high, visual at most low.
  CHECK (category NOT IN ('data_loss','money') OR severity = 'critical'),
  CHECK (category NOT IN ('permission','security')
    OR severity IN ('critical','high')),
  CHECK (category <> 'visual' OR severity IN ('low','info')),
  CHECK (category <> 'security' OR security_sensitive),
  -- Critical/high defects can never be waived.
  CHECK (state <> 'waived' OR severity NOT IN ('critical','high')),
  CHECK (state <> 'waived' OR (waived_by IS NOT NULL
    AND waived_by <> reporter_id)),
  -- Closed only by a separate verifier with evidence.
  CHECK (state <> 'closed' OR (verified_by IS NOT NULL
    AND fixed_by IS NOT NULL AND verified_by <> fixed_by
    AND evidence_hash IS NOT NULL)),
  CHECK (state <> 'duplicate' OR (duplicate_of_id IS NOT NULL
    AND duplicate_of_id <> id)),
  CHECK (state NOT IN ('triaged','fixing','retest')
    OR assignee_id IS NOT NULL)
);
CREATE UNIQUE INDEX developer_defects_idempotency
  ON developer_defects (tenant_id, reporter_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE INDEX developer_defects_scope
  ON developer_defects (tenant_id, module_slug, release_slug,
    severity, state);
CREATE TABLE developer_defect_comments (
  tenant_id text NOT NULL, id text NOT NULL, defect_id text NOT NULL,
  author_id text NOT NULL, role text NOT NULL,
  text_bn text CHECK (char_length(text_bn) <= 1000),
  text_en text CHECK (char_length(text_en) <= 1000),
  idempotency_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, defect_id)
    REFERENCES developer_defects (tenant_id, id),
  CHECK (text_bn IS NOT NULL OR text_en IS NOT NULL)
);
CREATE UNIQUE INDEX developer_defect_comments_idempotency
  ON developer_defect_comments (tenant_id, author_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE TABLE developer_defect_attachments (
  tenant_id text NOT NULL, id text NOT NULL, defect_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('image','log','text')),
  ref text NOT NULL CHECK (char_length(ref) <= 200),
  content_type text NOT NULL
    CHECK (content_type IN ('image/png','image/jpeg','image/webp',
      'text/plain','application/json','text/markdown')),
  size_bytes integer NOT NULL
    CHECK (size_bytes BETWEEN 1 AND 5242880),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  added_by text NOT NULL,
  scan_state text NOT NULL DEFAULT 'not_scanned'
    CHECK (scan_state = 'not_scanned'),
  idempotency_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, defect_id)
    REFERENCES developer_defects (tenant_id, id)
);
CREATE UNIQUE INDEX developer_defect_attachments_idempotency
  ON developer_defect_attachments (tenant_id, added_by, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE TABLE developer_defect_audit (
  tenant_id text NOT NULL, seq bigint NOT NULL, actor_id text NOT NULL,
  action text NOT NULL, target_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, seq)
);
-- Tenant isolation: unset tenant matches nothing.
ALTER TABLE developer_defects ENABLE ROW LEVEL SECURITY;
ALTER TABLE developer_defects FORCE ROW LEVEL SECURITY;
CREATE POLICY developer_defects_tenant ON developer_defects
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE developer_defect_comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE developer_defect_comments FORCE ROW LEVEL SECURITY;
CREATE POLICY developer_defect_comments_tenant
  ON developer_defect_comments
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE developer_defect_attachments ENABLE ROW LEVEL SECURITY;
ALTER TABLE developer_defect_attachments FORCE ROW LEVEL SECURITY;
CREATE POLICY developer_defect_attachments_tenant
  ON developer_defect_attachments
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE developer_defect_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE developer_defect_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY developer_defect_audit_tenant ON developer_defect_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
