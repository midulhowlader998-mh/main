-- Steps 681-685 security scan. NOT applied to any live database.
-- Raw file content has no column anywhere: only hashes, sizes and
-- finding class/severity/count are stored. Secret values are never
-- stored. Appeal notes hold only redacted text. Critical secret and
-- never-permission findings cannot be overturned; that rule is
-- enforced in the service and mirrored here for appeal outcomes.
-- scanner_mode defaults to rules_only: no antivirus/ML claim, and
-- dependency vulnerability (CVE) checking is not performed.
CREATE TABLE developer_security_scans (
  tenant_id text NOT NULL, id text NOT NULL, actor_id text NOT NULL,
  submission_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('mini_app','theme','plugin','package')),
  version text NOT NULL,
  attempt integer NOT NULL DEFAULT 1 CHECK (attempt >= 1),
  previous_scan_id text,
  verdict text NOT NULL
    CHECK (verdict IN ('passed','blocked','review_required')),
  finding_counts jsonb NOT NULL DEFAULT '{}'::jsonb,
  file_count integer NOT NULL DEFAULT 0 CHECK (file_count >= 0),
  total_size_bytes bigint NOT NULL DEFAULT 0 CHECK (total_size_bytes >= 0),
  file_hashes jsonb NOT NULL DEFAULT '[]'::jsonb,
  manifest_hash text NOT NULL CHECK (manifest_hash ~ '^[0-9a-f]{64}$'),
  scanner_bound boolean NOT NULL DEFAULT false,
  scanner_mode text NOT NULL DEFAULT 'rules_only'
    CHECK (scanner_mode IN ('rules_only','rules_plus_scanner')),
  -- Rules-only is the honest default; a bound scanner is declared.
  CHECK (scanner_bound = (scanner_mode = 'rules_plus_scanner')),
  -- A blocked verdict must carry at least one critical finding.
  CHECK (verdict <> 'blocked'
    OR COALESCE((finding_counts->>'critical')::integer, 0) >= 1),
  CHECK (verdict <> 'passed'
    OR (COALESCE((finding_counts->>'critical')::integer, 0) = 0
      AND COALESCE((finding_counts->>'high')::integer, 0) = 0)),
  idempotency_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, previous_scan_id)
    REFERENCES developer_security_scans (tenant_id, id)
);
CREATE UNIQUE INDEX developer_security_scans_idempotency
  ON developer_security_scans (tenant_id, actor_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE INDEX developer_security_scans_submission
  ON developer_security_scans (tenant_id, submission_id, created_at);
CREATE TABLE developer_security_scan_findings (
  tenant_id text NOT NULL, scan_id text NOT NULL,
  rule_id text NOT NULL,
  severity text NOT NULL
    CHECK (severity IN ('critical','high','medium','low','info')),
  path text,
  finding_count integer NOT NULL DEFAULT 1 CHECK (finding_count >= 1),
  source text NOT NULL DEFAULT 'rules'
    CHECK (source IN ('rules','scanner')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, scan_id, rule_id, COALESCE(path, '')),
  FOREIGN KEY (tenant_id, scan_id)
    REFERENCES developer_security_scans (tenant_id, id)
);
CREATE TABLE developer_security_scan_appeals (
  tenant_id text NOT NULL, id text NOT NULL, scan_id text NOT NULL,
  actor_id text NOT NULL,
  scan_verdict text NOT NULL
    CHECK (scan_verdict IN ('blocked','review_required')),
  rule_ids text[] NOT NULL DEFAULT '{}',
  note text NOT NULL CHECK (char_length(note) BETWEEN 1 AND 500),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','upheld','overturned')),
  reviewer_id text,
  decision_note text CHECK (char_length(decision_note) <= 500),
  idempotency_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, scan_id)
    REFERENCES developer_security_scans (tenant_id, id),
  -- Secret / never-permission critical findings can never be
  -- overturned on appeal; fix and rescan is the only path.
  CHECK (status <> 'overturned' OR NOT (rule_ids && ARRAY[
    'secret_in_file','secret_in_manifest','secret_file',
    'never_permission','dangerous_path','empty_package'])),
  CHECK ((status = 'pending') = (reviewer_id IS NULL))
);
CREATE UNIQUE INDEX developer_security_scan_appeals_one_pending
  ON developer_security_scan_appeals (tenant_id, scan_id)
  WHERE status = 'pending';
CREATE UNIQUE INDEX developer_security_scan_appeals_idempotency
  ON developer_security_scan_appeals (tenant_id, actor_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE TABLE developer_security_scan_audit (
  tenant_id text NOT NULL, seq bigint NOT NULL, actor_id text NOT NULL,
  action text NOT NULL, target_id text, outcome text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, seq)
);
-- Tenant isolation: unset tenant matches nothing.
ALTER TABLE developer_security_scans ENABLE ROW LEVEL SECURITY;
ALTER TABLE developer_security_scans FORCE ROW LEVEL SECURITY;
CREATE POLICY developer_security_scans_tenant
  ON developer_security_scans
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE developer_security_scan_findings ENABLE ROW LEVEL SECURITY;
ALTER TABLE developer_security_scan_findings FORCE ROW LEVEL SECURITY;
CREATE POLICY developer_security_scan_findings_tenant
  ON developer_security_scan_findings
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE developer_security_scan_appeals ENABLE ROW LEVEL SECURITY;
ALTER TABLE developer_security_scan_appeals FORCE ROW LEVEL SECURITY;
CREATE POLICY developer_security_scan_appeals_tenant
  ON developer_security_scan_appeals
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE developer_security_scan_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE developer_security_scan_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY developer_security_scan_audit_tenant
  ON developer_security_scan_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
