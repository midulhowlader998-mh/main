-- Steps 496-500 unified moderation. There is deliberately no delete
-- outcome and no view/like/reputation/activity column a client or seed
-- could fill; priority and history are derived in service queries.
-- Evidence keeps only a snapshot hash, never a copy of the content.
-- NOT applied to any live database by this change.
CREATE TABLE moderation_cases (
  tenant_id text NOT NULL, id text NOT NULL,
  content_type text NOT NULL CHECK (content_type IN
    ('publication','review','group','forum','chat','profile')),
  content_id text NOT NULL, author_id text NOT NULL,
  content_state text NOT NULL DEFAULT 'visible'
    CHECK (content_state IN ('visible','already_hidden','gone')),
  snapshot_hash text, context_label text,
  status text NOT NULL DEFAULT 'open'
    CHECK (status IN ('open','decided','appeal_open','closed')),
  provisional_hidden boolean NOT NULL DEFAULT false,
  provisional_ours boolean NOT NULL DEFAULT false,
  emergency_hidden_by text, claimed_by text,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1), seq bigint NOT NULL,
  PRIMARY KEY (tenant_id, id),
  CHECK (NOT provisional_ours OR provisional_hidden)
);
-- One open case per content item: reports merge into it.
CREATE UNIQUE INDEX moderation_cases_one_open
  ON moderation_cases (tenant_id, content_type, content_id) WHERE status = 'open';
CREATE INDEX moderation_cases_queue ON moderation_cases (tenant_id, status, seq);
CREATE TABLE moderation_reports (
  tenant_id text NOT NULL, id text NOT NULL, case_id text NOT NULL,
  reporter_id text, source text NOT NULL CHECK (source IN ('report','automated')),
  reason text NOT NULL CHECK (reason IN
    ('spam','fraud','harassment','child_safety','personal_info','misinformation','other')),
  detail text, seq bigint NOT NULL,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, case_id) REFERENCES moderation_cases (tenant_id, id),
  CHECK ((source = 'report') = (reporter_id IS NOT NULL))
);
-- One open report per reporter per case is enforced in the service
-- against the case status and must be re-proven on real PostgreSQL.
CREATE INDEX moderation_reports_case ON moderation_reports (tenant_id, case_id, seq);
CREATE TABLE moderation_actions (
  tenant_id text NOT NULL, id text NOT NULL, case_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN
    ('dismiss','warn','hide','restrict','suspend','appeal_uphold','appeal_overturn')),
  clause text NOT NULL, policy_version text NOT NULL, reason text NOT NULL,
  sanction_scope text CHECK (sanction_scope IN
    ('content_creation','messaging','all_community')),
  actor_id text NOT NULL, effect_status text NOT NULL
    CHECK (effect_status IN ('applied','not_connected','not_needed','failed')),
  overturned boolean NOT NULL DEFAULT false, seq bigint NOT NULL,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, case_id) REFERENCES moderation_cases (tenant_id, id),
  CHECK ((kind = 'restrict') = (sanction_scope IS NOT NULL)),
  CHECK (length(trim(reason)) > 0)
);
CREATE TABLE moderation_appeals (
  tenant_id text NOT NULL, id text NOT NULL, case_id text NOT NULL,
  appellant_id text NOT NULL, grounds text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','decided')),
  outcome text CHECK (outcome IN ('uphold','overturn')),
  clause text, reason text, claimed_by text, decided_by text, seq bigint NOT NULL,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, case_id),
  FOREIGN KEY (tenant_id, case_id) REFERENCES moderation_cases (tenant_id, id),
  CHECK ((status = 'decided') = (outcome IS NOT NULL)),
  CHECK (decided_by IS NULL OR decided_by <> appellant_id)
);
CREATE TABLE moderation_events (
  tenant_id text NOT NULL, seq bigint NOT NULL, action text NOT NULL,
  actor_id text NOT NULL, case_id text, reason text,
  message_bn text NOT NULL, message_en text NOT NULL,
  PRIMARY KEY (tenant_id, seq)
);
CREATE TABLE moderation_idempotency (
  tenant_id text NOT NULL, actor_id text NOT NULL, idem_key text NOT NULL,
  case_id text NOT NULL, report_id text NOT NULL,
  PRIMARY KEY (tenant_id, actor_id, idem_key),
  FOREIGN KEY (tenant_id, case_id) REFERENCES moderation_cases (tenant_id, id),
  FOREIGN KEY (tenant_id, report_id) REFERENCES moderation_reports (tenant_id, id)
);
ALTER TABLE moderation_cases ENABLE ROW LEVEL SECURITY;
ALTER TABLE moderation_cases FORCE ROW LEVEL SECURITY;
ALTER TABLE moderation_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE moderation_reports FORCE ROW LEVEL SECURITY;
ALTER TABLE moderation_actions ENABLE ROW LEVEL SECURITY;
ALTER TABLE moderation_actions FORCE ROW LEVEL SECURITY;
ALTER TABLE moderation_appeals ENABLE ROW LEVEL SECURITY;
ALTER TABLE moderation_appeals FORCE ROW LEVEL SECURITY;
ALTER TABLE moderation_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE moderation_events FORCE ROW LEVEL SECURITY;
ALTER TABLE moderation_idempotency ENABLE ROW LEVEL SECURITY;
ALTER TABLE moderation_idempotency FORCE ROW LEVEL SECURITY;
-- Host sets app.tenant_id per request; neutrality, reporter-identity
-- hiding, proportionality and age checks stay in the service (and must
-- be re-proven against real PostgreSQL before any live claim).
CREATE POLICY tenant_isolation ON moderation_cases USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON moderation_reports USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON moderation_actions USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON moderation_appeals USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON moderation_events USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON moderation_idempotency USING (tenant_id = current_setting('app.tenant_id', true));
