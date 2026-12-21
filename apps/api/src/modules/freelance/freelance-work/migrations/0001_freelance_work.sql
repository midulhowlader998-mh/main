-- Freelance work postings (steps 431-435). Prefixed mirror of the
-- spec jobs/job_skills/job_milestones tables; the freelance core
-- already owns its own tables. NOT yet run on live PostgreSQL.
-- Every row carries tenant_id with composite (tenant_id, id) FKs and
-- FORCE RLS; the publish gate's core fields are bound in CHECKs too.
-- Version and audit rows are append-only.

CREATE TABLE freelance_work_jobs (
  tenant_id          text NOT NULL,
  id                 text NOT NULL,
  client_id          text NOT NULL,
  status             text NOT NULL CHECK (status IN
    ('draft','published','proposals_closed','in_progress','completed',
     'cancelled','moderation_hold','expired')),
  version            integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  title_bn           text,
  title_en           text,
  description_bn     text,
  description_en     text,
  delivery_criteria_bn text,
  delivery_criteria_en text,
  category           text,
  skills             text[] NOT NULL DEFAULT '{}',
  languages          text[] NOT NULL DEFAULT '{}',
  budget_type        text NOT NULL DEFAULT 'fixed'
                     CHECK (budget_type IN ('fixed','hourly_cap')),
  budget_minor       bigint CHECK (budget_minor IS NULL OR budget_minor >= 1),
  hourly_rate_minor  bigint CHECK (hourly_rate_minor IS NULL OR hourly_rate_minor >= 1),
  max_hours          integer CHECK (max_hours IS NULL OR max_hours BETWEEN 1 AND 10000),
  currency           char(3) CHECK (currency IS NULL OR currency ~ '^[A-Z]{3}$'),
  proposal_deadline  timestamptz,
  delivery_deadline  timestamptz,
  payment_verified   boolean NOT NULL DEFAULT false,
  payment_ref        text,
  escrow_funding_status text NOT NULL DEFAULT 'pending_not_connected'
                     CHECK (escrow_funding_status IN
                       ('pending_not_connected','not_funded',
                        'funded_confirmed_by_host')),
  hold_reason_code   text,
  held_from_status   text,
  published_at       timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  -- A public/in-progress job must carry the whole publish gate.
  CHECK (status IN ('draft','cancelled') OR (
    title_bn IS NOT NULL AND title_en IS NOT NULL AND
    description_bn IS NOT NULL AND description_en IS NOT NULL AND
    delivery_criteria_bn IS NOT NULL AND delivery_criteria_en IS NOT NULL AND
    category IS NOT NULL AND currency IS NOT NULL AND
    cardinality(skills) >= 1 AND cardinality(languages) >= 1 AND
    proposal_deadline IS NOT NULL AND delivery_deadline IS NOT NULL AND
    delivery_deadline > proposal_deadline AND payment_verified AND
    ((budget_type = 'fixed' AND budget_minor IS NOT NULL) OR
     (budget_type = 'hourly_cap' AND hourly_rate_minor IS NOT NULL
      AND max_hours IS NOT NULL))
  )),
  -- Work in progress only behind host-confirmed funded escrow.
  CHECK (status NOT IN ('in_progress','completed') OR
         escrow_funding_status = 'funded_confirmed_by_host'),
  CHECK (status <> 'moderation_hold' OR hold_reason_code IS NOT NULL)
);

CREATE TABLE freelance_work_milestones (
  tenant_id     text NOT NULL,
  job_id        text NOT NULL,
  seq           integer NOT NULL CHECK (seq BETWEEN 1 AND 20),
  title_bn      text NOT NULL,
  title_en      text NOT NULL,
  criteria_bn   text NOT NULL,
  criteria_en   text NOT NULL,
  amount_minor  bigint NOT NULL CHECK (amount_minor >= 1),
  PRIMARY KEY (tenant_id, job_id, seq),
  FOREIGN KEY (tenant_id, job_id)
    REFERENCES freelance_work_jobs (tenant_id, id)
);

CREATE TABLE freelance_work_versions (
  tenant_id   text NOT NULL,
  job_id      text NOT NULL,
  version_no  integer NOT NULL CHECK (version_no >= 1),
  kind        text NOT NULL,
  snapshot    jsonb NOT NULL,
  hash        text NOT NULL,
  actor_id    text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, job_id, version_no, kind),
  FOREIGN KEY (tenant_id, job_id)
    REFERENCES freelance_work_jobs (tenant_id, id)
);

CREATE TABLE freelance_work_audit (
  tenant_id   text NOT NULL,
  id          text NOT NULL,
  job_id      text NOT NULL,
  actor_id    text,
  action      text NOT NULL,
  label_bn    text NOT NULL,
  label_en    text NOT NULL,
  detail      jsonb NOT NULL DEFAULT '{}',
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, job_id)
    REFERENCES freelance_work_jobs (tenant_id, id)
);

CREATE TABLE freelance_work_outbox (
  tenant_id     text NOT NULL,
  id            text NOT NULL,
  job_id        text NOT NULL,
  recipient_id  text NOT NULL,
  kind          text NOT NULL,
  detail        jsonb NOT NULL DEFAULT '{}',
  status        text NOT NULL DEFAULT 'pending_delivery'
                CHECK (status IN ('pending_delivery','delivered','failed')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, job_id)
    REFERENCES freelance_work_jobs (tenant_id, id)
);

CREATE TABLE freelance_work_idempotency (
  tenant_id   text NOT NULL,
  actor_id    text NOT NULL,
  operation   text NOT NULL,
  key         text NOT NULL,
  hash        text NOT NULL,
  result      jsonb NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, actor_id, operation, key)
);

CREATE INDEX freelance_work_jobs_public_idx
  ON freelance_work_jobs (tenant_id, status, proposal_deadline);
CREATE INDEX freelance_work_jobs_client_idx
  ON freelance_work_jobs (tenant_id, client_id, status);

-- Append-only history: no updates or deletes on versions/audit.
CREATE OR REPLACE FUNCTION freelance_work_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'append-only table';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER freelance_work_versions_append_only
  BEFORE UPDATE OR DELETE ON freelance_work_versions
  FOR EACH ROW EXECUTE FUNCTION freelance_work_append_only();
CREATE TRIGGER freelance_work_audit_append_only
  BEFORE UPDATE OR DELETE ON freelance_work_audit
  FOR EACH ROW EXECUTE FUNCTION freelance_work_append_only();

ALTER TABLE freelance_work_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE freelance_work_jobs FORCE ROW LEVEL SECURITY;
ALTER TABLE freelance_work_milestones ENABLE ROW LEVEL SECURITY;
ALTER TABLE freelance_work_milestones FORCE ROW LEVEL SECURITY;
ALTER TABLE freelance_work_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE freelance_work_versions FORCE ROW LEVEL SECURITY;
ALTER TABLE freelance_work_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE freelance_work_audit FORCE ROW LEVEL SECURITY;
ALTER TABLE freelance_work_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE freelance_work_outbox FORCE ROW LEVEL SECURITY;
ALTER TABLE freelance_work_idempotency ENABLE ROW LEVEL SECURITY;
ALTER TABLE freelance_work_idempotency FORCE ROW LEVEL SECURITY;

-- Tenant isolation: the host sets app.tenant_id per request.
CREATE POLICY freelance_work_jobs_tenant ON freelance_work_jobs
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY freelance_work_milestones_tenant ON freelance_work_milestones
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY freelance_work_versions_tenant ON freelance_work_versions
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY freelance_work_audit_tenant ON freelance_work_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY freelance_work_outbox_tenant ON freelance_work_outbox
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY freelance_work_idempotency_tenant ON freelance_work_idempotency
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
