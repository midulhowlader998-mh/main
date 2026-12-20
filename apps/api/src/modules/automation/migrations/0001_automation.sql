-- Automation module schema (PostgreSQL). Owner: automation module only.
-- tenant_id + RLS on every tenant table. Definitions are declarative JSON
-- data only: there is deliberately no code/script column anywhere, and
-- secrets are stored as secret_ref ids resolved by the host secret store,
-- never as secret values. Run/step status checks mirror engine.js exactly;
-- a step can only be 'succeeded' with finished_at, and quota_exceeded /
-- no_handler are first-class honest outcomes, not disguised successes.

BEGIN;

CREATE TABLE automation_workflows (
  id              text PRIMARY KEY,
  tenant_id       text NOT NULL,
  owner_id        text NOT NULL,
  name            text NOT NULL CHECK (char_length(name) BETWEEN 3 AND 120),
  status          text NOT NULL DEFAULT 'draft'
                    CHECK (status IN ('draft','enabled','disabled')),
  version         integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  definition      jsonb NOT NULL,  -- {trigger, steps[], limits, entryStepId} data only
  estimated_max_cost_units integer NOT NULL DEFAULT 0 CHECK (estimated_max_cost_units >= 0),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX automation_workflows_tenant ON automation_workflows (tenant_id, status);

CREATE TABLE automation_templates (
  id              text PRIMARY KEY,
  author_tenant_id text NOT NULL,
  author_id       text NOT NULL,
  slug            text NOT NULL CHECK (slug ~ '^[a-z][a-z0-9-]{2,63}$'),
  name            jsonb NOT NULL,        -- {bn, en} both mandatory (app-enforced)
  description     jsonb NOT NULL,        -- {bn, en}
  category        text NOT NULL CHECK (category IN
                    ('education','productivity','finance','commerce',
                     'communication','utility','other')),
  price_minor     integer NOT NULL DEFAULT 0 CHECK (price_minor >= 0),
  currency        text NOT NULL DEFAULT 'BDT' CHECK (currency ~ '^[A-Z]{3}$'),
  version         text NOT NULL CHECK (version ~ '^\d+\.\d+\.\d+$'),
  definition      jsonb NOT NULL,  -- secretRefs replaced by $secret:<name>
  required_secrets jsonb NOT NULL DEFAULT '[]',
  status          text NOT NULL DEFAULT 'pending_review'
                    CHECK (status IN ('pending_review','approved','rejected')),
  review          jsonb,           -- {reviewerId, decision, reason, at}
  installs        integer NOT NULL DEFAULT 0 CHECK (installs >= 0),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (author_tenant_id, slug),
  CHECK (status = 'pending_review' OR review IS NOT NULL)
);
CREATE INDEX automation_templates_market ON automation_templates (status, category);

CREATE TABLE automation_installs (
  id              text PRIMARY KEY,
  tenant_id       text NOT NULL,
  template_id     text NOT NULL REFERENCES automation_templates(id),
  template_version text NOT NULL,
  workflow_id     text NOT NULL REFERENCES automation_workflows(id),
  price_minor     integer NOT NULL CHECK (price_minor >= 0),
  currency        text NOT NULL,
  payment_reference text,  -- host-verified provider reference; required if paid
  installed_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (price_minor = 0 OR payment_reference IS NOT NULL)
);
CREATE INDEX automation_installs_tenant ON automation_installs (tenant_id, installed_at DESC);

CREATE TABLE automation_runs (
  id              text PRIMARY KEY,
  tenant_id       text NOT NULL,
  workflow_id     text NOT NULL REFERENCES automation_workflows(id),
  workflow_version integer NOT NULL,
  status          text NOT NULL DEFAULT 'queued' CHECK (status IN
                    ('queued','running','waiting','held_disabled','succeeded',
                     'failed','quota_exceeded','cancelled')),
  reason          text,
  source          text NOT NULL CHECK (source IN ('manual','schedule','webhook','event')),
  idempotency_key text,
  payload_hash    text,  -- detects key reuse with a different payload
  context         jsonb NOT NULL DEFAULT '{}',  -- {trigger, vars, steps}
  logs            jsonb NOT NULL DEFAULT '[]',
  executed_steps  integer NOT NULL DEFAULT 0 CHECK (executed_steps >= 0),
  cost_units      integer NOT NULL DEFAULT 0 CHECK (cost_units >= 0),
  run_quota_charged boolean NOT NULL DEFAULT false,
  cancel_requested  boolean NOT NULL DEFAULT false,
  next_step_id    text,
  resume_at       timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  started_at      timestamptz,
  finished_at     timestamptz,
  CHECK (idempotency_key IS NULL OR payload_hash IS NOT NULL),
  CHECK (status NOT IN ('succeeded','failed','quota_exceeded','cancelled')
         OR finished_at IS NOT NULL),
  CHECK (status <> 'waiting' OR resume_at IS NOT NULL)
);
CREATE UNIQUE INDEX automation_runs_idempotency_once
  ON automation_runs (tenant_id, workflow_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
-- Worker claim scan: due queued/waiting work.
CREATE INDEX automation_runs_due ON automation_runs (status, resume_at, created_at)
  WHERE status IN ('queued','waiting','held_disabled');
CREATE INDEX automation_runs_tenant ON automation_runs (tenant_id, created_at DESC);

CREATE TABLE automation_run_steps (
  run_id          text NOT NULL REFERENCES automation_runs(id),
  tenant_id       text NOT NULL,
  step_id         text NOT NULL,
  action          text NOT NULL,
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN
                    ('pending','running','waiting','succeeded','failed',
                     'skipped','no_handler','quota_exceeded','cancelled')),
  attempts        jsonb NOT NULL DEFAULT '[]',  -- [{attempt, at, outcome, errorCode}]
  output          jsonb,
  error           text,
  error_code      text,
  reason          text,
  started_at      timestamptz,
  finished_at     timestamptz,
  PRIMARY KEY (run_id, step_id),
  CHECK (status <> 'succeeded' OR finished_at IS NOT NULL),
  CHECK (status NOT IN ('failed','no_handler') OR error IS NOT NULL)
);
CREATE INDEX automation_run_steps_tenant ON automation_run_steps (tenant_id, status);

CREATE TABLE automation_quota_usage (
  tenant_id       text NOT NULL,
  period          text NOT NULL CHECK (period ~ '^\d{4}-\d{2}$'),  -- UTC month
  runs            integer NOT NULL DEFAULT 0 CHECK (runs >= 0),
  steps           integer NOT NULL DEFAULT 0 CHECK (steps >= 0),
  cost_units      integer NOT NULL DEFAULT 0 CHECK (cost_units >= 0),
  limits          jsonb NOT NULL DEFAULT '{}',
  PRIMARY KEY (tenant_id, period)
);

CREATE TABLE automation_kill_switches (
  scope           text PRIMARY KEY CHECK (scope IN
                    ('module','executions','webhookInbound','marketplacePublishing')),
  enabled         boolean NOT NULL DEFAULT true,
  updated_by      text,
  reason          text,
  updated_at      timestamptz NOT NULL DEFAULT now()
);
INSERT INTO automation_kill_switches (scope) VALUES
  ('module'), ('executions'), ('webhookInbound'), ('marketplacePublishing');

CREATE TABLE automation_audit_log (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor           text NOT NULL,
  action          text NOT NULL,
  entity_id       text NOT NULL,
  detail          jsonb NOT NULL DEFAULT '{}',
  created_at      timestamptz NOT NULL DEFAULT now()
);
-- automation_kill_switches / automation_audit_log are platform ops state,
-- reachable only through the ops/admin path, never user APIs.

ALTER TABLE automation_workflows   ENABLE ROW LEVEL SECURITY;
ALTER TABLE automation_templates   ENABLE ROW LEVEL SECURITY;
ALTER TABLE automation_installs    ENABLE ROW LEVEL SECURITY;
ALTER TABLE automation_runs        ENABLE ROW LEVEL SECURITY;
ALTER TABLE automation_run_steps   ENABLE ROW LEVEL SECURITY;
ALTER TABLE automation_quota_usage ENABLE ROW LEVEL SECURITY;

CREATE POLICY automation_tenant_isolation ON automation_workflows
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
-- Templates: approved ones are marketplace-public; authors see their own.
CREATE POLICY automation_template_visibility ON automation_templates
  USING (status = 'approved' OR author_tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (author_tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY automation_tenant_isolation ON automation_installs
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY automation_tenant_isolation ON automation_runs
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY automation_tenant_isolation ON automation_run_steps
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY automation_tenant_isolation ON automation_quota_usage
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

COMMIT;
