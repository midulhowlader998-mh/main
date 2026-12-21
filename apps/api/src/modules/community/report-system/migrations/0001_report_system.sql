-- Steps 501-505 report system. Prefixed names avoid collisions with other
-- modules. Priority, reporter counts and reliability are derived in
-- service queries: there is deliberately no client-writable status,
-- priority or count column. Reporter identity lives only on the report
-- row; owner-facing views must never select reporter_id, description or
-- evidence. NOT applied to any live database by this change.
CREATE TABLE report_system_clusters (
  tenant_id text NOT NULL, id text NOT NULL,
  target_type text NOT NULL CHECK (target_type IN ('course','book','comment','message','seller_product','theme','plugin')),
  target_id text NOT NULL,
  category text NOT NULL CHECK (category IN ('child_safety','personal_info','harassment','fraud','copyright','misinformation','spam','other')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','under_review','decided','appealed')),
  assignee_id text, version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  seq bigint NOT NULL,
  PRIMARY KEY (tenant_id, id),
  CHECK (status <> 'open' OR assignee_id IS NULL)
);
CREATE UNIQUE INDEX report_system_one_open_cluster
  ON report_system_clusters (tenant_id, target_type, target_id, category)
  WHERE status IN ('open','under_review');
CREATE TABLE report_system_reports (
  tenant_id text NOT NULL, id text NOT NULL, cluster_id text NOT NULL,
  reporter_id text NOT NULL,
  target_type text NOT NULL CHECK (target_type IN ('course','book','comment','message','seller_product','theme','plugin')),
  target_id text NOT NULL, target_owner_id text NOT NULL,
  snapshot_title_bn text, snapshot_title_en text,
  snapshot_state text NOT NULL DEFAULT 'active' CHECK (snapshot_state IN ('active','hidden')),
  category text NOT NULL CHECK (category IN ('child_safety','personal_info','harassment','fraud','copyright','misinformation','spam','other')),
  description text NOT NULL CHECK (char_length(description) BETWEEN 5 AND 2000),
  status text NOT NULL DEFAULT 'submitted'
    CHECK (status IN ('submitted','under_review','action_taken','dismissed','appealed')),
  bad_faith boolean NOT NULL DEFAULT false,
  notification_status text NOT NULL DEFAULT 'not_sent_yet'
    CHECK (notification_status IN ('not_sent_yet','sent','failed','not_connected')),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1), seq bigint NOT NULL,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, cluster_id) REFERENCES report_system_clusters (tenant_id, id),
  CHECK (reporter_id <> target_owner_id),
  CHECK (NOT bad_faith OR status IN ('dismissed','appealed'))
);
-- One open report per reporter per target per category: double filing
-- can never create a second row or inflate the cluster.
CREATE UNIQUE INDEX report_system_one_open_per_reporter
  ON report_system_reports (tenant_id, reporter_id, target_type, target_id, category)
  WHERE status IN ('submitted','under_review','appealed');
CREATE INDEX report_system_reports_mine ON report_system_reports (tenant_id, reporter_id, seq);
CREATE INDEX report_system_reports_owner ON report_system_reports (tenant_id, target_owner_id, seq);
CREATE TABLE report_system_evidence (
  tenant_id text NOT NULL, id text NOT NULL, report_id text NOT NULL,
  name text NOT NULL,
  mime text NOT NULL CHECK (mime IN ('image/png','image/jpeg','image/webp','application/pdf','text/plain')),
  size_bytes integer NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 10485760),
  sha256 text CHECK (sha256 IS NULL OR sha256 ~ '^[a-f0-9]{64}$'),
  storage_status text NOT NULL CHECK (storage_status IN ('connected','metadata_only_not_connected')),
  seq bigint NOT NULL,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, report_id) REFERENCES report_system_reports (tenant_id, id)
);
CREATE TABLE report_system_decisions (
  tenant_id text NOT NULL, report_id text NOT NULL,
  action text NOT NULL CHECK (action IN ('dismiss_no_violation','dismiss_insufficient_evidence',
    'hide_content','remove_content','warn_owner','restrict_owner','escalate_child_safety')),
  reason text NOT NULL, decided_by text NOT NULL,
  enforcement_status text NOT NULL
    CHECK (enforcement_status IN ('not_required','applied','enforcement_not_connected','reversed')),
  reporter_message_bn text, reporter_message_en text,
  owner_message_bn text, owner_message_en text, seq bigint NOT NULL,
  PRIMARY KEY (tenant_id, report_id),
  FOREIGN KEY (tenant_id, report_id) REFERENCES report_system_reports (tenant_id, id),
  CHECK ((action LIKE 'dismiss_%') = (enforcement_status = 'not_required'))
);
CREATE TABLE report_system_appeals (
  tenant_id text NOT NULL, id text NOT NULL, report_id text NOT NULL,
  appellant_id text NOT NULL,
  appellant_role text NOT NULL CHECK (appellant_role IN ('reporter','owner')),
  grounds text NOT NULL CHECK (char_length(grounds) BETWEEN 5 AND 2000),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','decided')),
  previous_status text NOT NULL CHECK (previous_status IN ('action_taken','dismissed')),
  original_decider_id text,
  outcome text CHECK (outcome IN ('uphold','overturn')), decided_by text,
  seq bigint NOT NULL,
  PRIMARY KEY (tenant_id, id), UNIQUE (tenant_id, report_id),
  FOREIGN KEY (tenant_id, report_id) REFERENCES report_system_reports (tenant_id, id),
  CHECK ((status = 'decided') = (outcome IS NOT NULL)),
  CHECK (decided_by IS NULL OR decided_by <> appellant_id),
  CHECK (decided_by IS NULL OR original_decider_id IS NULL OR decided_by <> original_decider_id)
);
CREATE TABLE report_system_audit (
  tenant_id text NOT NULL, seq bigint NOT NULL, action text NOT NULL,
  actor_id text, report_id text, cluster_id text,
  message_bn text NOT NULL, message_en text NOT NULL,
  PRIMARY KEY (tenant_id, seq)
);
