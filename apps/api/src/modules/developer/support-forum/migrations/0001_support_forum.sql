-- Steps 696-700 developer support forum. Prefixed names avoid collisions
-- with community/forum. Categories are a fixed taxonomy enforced by CHECK,
-- counts/solved are derived in service queries: there is deliberately no
-- view/like/vote/score/reputation column a client or seed could fill.
-- No date columns; ordering is by seq. NOT applied to any live database.
CREATE TABLE dev_support_questions (
  tenant_id text NOT NULL, id text NOT NULL, slug text NOT NULL,
  author_id text NOT NULL,
  category text NOT NULL CHECK (category IN ('api','sdk_cli','themes','plugins',
    'mini_apps','publishing_review','payments_payouts','account_access','other')),
  visibility text NOT NULL DEFAULT 'tenant' CHECK (visibility IN ('tenant','private')),
  title_bn text, title_en text, body_bn text, body_en text,
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open','closed')),
  pinned boolean NOT NULL DEFAULT false, accepted_answer_id text,
  hidden boolean NOT NULL DEFAULT false, hidden_reason text,
  deleted boolean NOT NULL DEFAULT false,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1), seq bigint NOT NULL,
  PRIMARY KEY (tenant_id, id), UNIQUE (tenant_id, slug),
  CHECK (title_bn IS NOT NULL OR title_en IS NOT NULL),
  CHECK (body_bn IS NOT NULL OR body_en IS NOT NULL),
  CHECK (NOT hidden OR hidden_reason IS NOT NULL),
  CHECK (NOT deleted OR NOT pinned)
);
CREATE INDEX dev_support_questions_list ON dev_support_questions
  (tenant_id, category, pinned, seq) WHERE NOT deleted AND NOT hidden;
CREATE TABLE dev_support_answers (
  tenant_id text NOT NULL, id text NOT NULL, question_id text NOT NULL,
  author_id text NOT NULL, body_bn text, body_en text,
  hidden boolean NOT NULL DEFAULT false, hidden_reason text,
  deleted boolean NOT NULL DEFAULT false,
  edited_after_accept boolean NOT NULL DEFAULT false,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1), seq bigint NOT NULL,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, question_id)
    REFERENCES dev_support_questions (tenant_id, id),
  CHECK (body_bn IS NOT NULL OR body_en IS NOT NULL),
  CHECK (NOT hidden OR hidden_reason IS NOT NULL)
);
CREATE INDEX dev_support_answers_question ON dev_support_answers
  (tenant_id, question_id, seq) WHERE NOT deleted AND NOT hidden;
-- Accepted answer must belong to the same tenant; that it belongs to this
-- question and is not the asker's own answer is enforced in the service
-- and must be re-proven against real PostgreSQL before any live claim.
ALTER TABLE dev_support_questions ADD CONSTRAINT dev_support_accepted_fk
  FOREIGN KEY (tenant_id, accepted_answer_id)
  REFERENCES dev_support_answers (tenant_id, id);
CREATE TABLE dev_support_reports (
  tenant_id text NOT NULL, id text NOT NULL, reporter_id text NOT NULL,
  question_id text NOT NULL, answer_id text, category text NOT NULL,
  reason text NOT NULL CHECK (reason IN ('spam','harassment','personal_info',
    'child_safety','misinformation','secret_exposed','other')),
  detail text, status text NOT NULL DEFAULT 'open'
    CHECK (status IN ('open','decided')),
  decision text CHECK (decision IN ('dismiss','hide','close_question')),
  decided_by text, decision_reason text, seq bigint NOT NULL,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, question_id)
    REFERENCES dev_support_questions (tenant_id, id),
  FOREIGN KEY (tenant_id, answer_id)
    REFERENCES dev_support_answers (tenant_id, id),
  CHECK ((status = 'decided') = (decision IS NOT NULL)),
  CHECK (decision IS NULL OR decision_reason IS NOT NULL)
);
CREATE TABLE dev_support_appeals (
  tenant_id text NOT NULL, id text NOT NULL, report_id text NOT NULL,
  appellant_id text NOT NULL, grounds text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','decided')),
  outcome text CHECK (outcome IN ('uphold','overturn')),
  decided_by text, seq bigint NOT NULL,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, report_id)
    REFERENCES dev_support_reports (tenant_id, id),
  CHECK ((status = 'decided') = (outcome IS NOT NULL))
);
-- Child-safety flags keep no copy of the blocked content.
CREATE TABLE dev_support_safety_flags (
  tenant_id text NOT NULL, id text NOT NULL, actor_id text NOT NULL,
  category text, kind text NOT NULL CHECK (kind = 'child_safety_blocked'),
  seq bigint NOT NULL, PRIMARY KEY (tenant_id, id)
);
CREATE TABLE dev_support_edit_history (
  tenant_id text NOT NULL, seq bigint NOT NULL,
  question_id text, answer_id text, editor_id text NOT NULL,
  title_bn text, title_en text, body_bn text, body_en text,
  PRIMARY KEY (tenant_id, seq),
  CHECK ((question_id IS NULL) <> (answer_id IS NULL))
);
CREATE TABLE dev_support_audit (
  tenant_id text NOT NULL, seq bigint NOT NULL, action text NOT NULL,
  actor_id text NOT NULL, question_id text, answer_id text,
  category text, reason text,
  message_bn text NOT NULL, message_en text NOT NULL,
  PRIMARY KEY (tenant_id, seq)
);
CREATE TABLE dev_support_idempotency (
  tenant_id text NOT NULL, actor_id text NOT NULL, idem_key text NOT NULL,
  digest text NOT NULL, question_id text, answer_id text,
  PRIMARY KEY (tenant_id, actor_id, idem_key),
  CHECK ((question_id IS NULL) <> (answer_id IS NULL))
);
ALTER TABLE dev_support_questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE dev_support_questions FORCE ROW LEVEL SECURITY;
ALTER TABLE dev_support_answers ENABLE ROW LEVEL SECURITY;
ALTER TABLE dev_support_answers FORCE ROW LEVEL SECURITY;
ALTER TABLE dev_support_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE dev_support_reports FORCE ROW LEVEL SECURITY;
ALTER TABLE dev_support_appeals ENABLE ROW LEVEL SECURITY;
ALTER TABLE dev_support_appeals FORCE ROW LEVEL SECURITY;
ALTER TABLE dev_support_safety_flags ENABLE ROW LEVEL SECURITY;
ALTER TABLE dev_support_safety_flags FORCE ROW LEVEL SECURITY;
ALTER TABLE dev_support_edit_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE dev_support_edit_history FORCE ROW LEVEL SECURITY;
ALTER TABLE dev_support_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE dev_support_audit FORCE ROW LEVEL SECURITY;
ALTER TABLE dev_support_idempotency ENABLE ROW LEVEL SECURITY;
ALTER TABLE dev_support_idempotency FORCE ROW LEVEL SECURITY;
-- Host sets app.tenant_id per request; private visibility, age band and
-- moderator grant checks stay in the service (and must be re-proven
-- against real PostgreSQL before any live claim). No tenant set = no rows.
CREATE POLICY tenant_isolation ON dev_support_questions
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON dev_support_answers
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON dev_support_reports
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON dev_support_appeals
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON dev_support_safety_flags
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON dev_support_edit_history
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON dev_support_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON dev_support_idempotency
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
