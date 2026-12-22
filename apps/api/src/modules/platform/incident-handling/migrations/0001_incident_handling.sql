-- Steps 756-760 incident handling. NOT applied to any live database.
-- No child identity column exists anywhere: child-safety incidents
-- store only the flag, severity floor and escalation state.
-- Timeline and audit are append-only, enforced by trigger as well
-- as by the service having no update/delete path. A notification
-- can be 'sent' only when a port was bound; unbound means not_sent.
-- Closing requires an approved postmortem and, for child-safety
-- incidents, a cleared escalation; mirrored as checks below.
CREATE TABLE platform_incidents (
  tenant_id text NOT NULL, id text NOT NULL,
  reporter_id text NOT NULL,
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 160),
  summary text NOT NULL CHECK (char_length(summary) BETWEEN 1 AND 2000),
  category text NOT NULL CHECK (category IN
    ('outage','data_risk','payment_error','security',
     'child_safety','other')),
  severity text NOT NULL
    CHECK (severity IN ('critical','high','medium','low')),
  declared_severity text NOT NULL
    CHECK (declared_severity IN ('critical','high','medium','low')),
  -- Peak severity never drops: lowering severity cannot evade the
  -- public-update / postmortem-action gates for serious incidents.
  peak_severity text NOT NULL
    CHECK (peak_severity IN ('critical','high','medium','low')),
  status text NOT NULL DEFAULT 'reported' CHECK (status IN
    ('reported','triaged','contained','monitoring',
     'resolved','closed')),
  commander_id text,
  child_safety boolean NOT NULL DEFAULT false,
  escalation_status text CHECK (escalation_status IN
    ('pending','cleared')),
  related_incident_id text,
  postmortem_status text CHECK (postmortem_status IN
    ('draft','approved')),
  idempotency_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, related_incident_id)
    REFERENCES platform_incidents (tenant_id, id),
  -- Child safety: severity floor high, escalation always recorded.
  CHECK (NOT child_safety OR severity IN ('critical','high')),
  CHECK (category <> 'child_safety' OR child_safety),
  CHECK (NOT child_safety OR escalation_status IS NOT NULL),
  -- Triaged and beyond always have a commander.
  CHECK (status = 'reported' OR commander_id IS NOT NULL),
  -- No resolution or closure while child-safety escalation pends.
  CHECK (status NOT IN ('resolved','closed')
    OR escalation_status IS DISTINCT FROM 'pending'),
  -- Closure only with an approved postmortem.
  CHECK (status <> 'closed' OR postmortem_status = 'approved')
);
CREATE UNIQUE INDEX platform_incidents_idempotency
  ON platform_incidents (tenant_id, reporter_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE INDEX platform_incidents_status
  ON platform_incidents (tenant_id, status, severity, created_at);
CREATE TABLE platform_incident_timeline (
  tenant_id text NOT NULL, incident_id text NOT NULL,
  seq bigint NOT NULL CHECK (seq >= 1),
  kind text NOT NULL CHECK (kind IN
    ('created','note','containment','communication','correction',
     'status_change','severity_change','commander_change',
     'child_safety_escalation','child_safety_clearance',
     'status_update','postmortem','action')),
  actor_id text NOT NULL, role text NOT NULL,
  note text NOT NULL CHECK (char_length(note) BETWEEN 1 AND 2000),
  from_value text, to_value text,
  prev_hash text,
  entry_hash text NOT NULL CHECK (entry_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, incident_id, seq),
  FOREIGN KEY (tenant_id, incident_id)
    REFERENCES platform_incidents (tenant_id, id)
);
CREATE TABLE platform_incident_status_updates (
  tenant_id text NOT NULL, id text NOT NULL, incident_id text NOT NULL,
  visibility text NOT NULL CHECK (visibility IN ('public','internal')),
  title_bn text NOT NULL, title_en text NOT NULL,
  impact_bn text NOT NULL, impact_en text NOT NULL,
  next_step_bn text NOT NULL, next_step_en text NOT NULL,
  actor_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, incident_id)
    REFERENCES platform_incidents (tenant_id, id)
);
CREATE TABLE platform_incident_actions (
  tenant_id text NOT NULL, id text NOT NULL, incident_id text NOT NULL,
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 300),
  owner_id text NOT NULL,
  status text NOT NULL DEFAULT 'open'
    CHECK (status IN ('open','done','waived')),
  evidence_note text, decided_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, incident_id)
    REFERENCES platform_incidents (tenant_id, id),
  CHECK ((status = 'open') = (decided_by IS NULL)),
  CHECK (status = 'open' OR evidence_note IS NOT NULL)
);
CREATE TABLE platform_incident_postmortems (
  tenant_id text NOT NULL, incident_id text NOT NULL,
  root_cause text NOT NULL, impact text NOT NULL,
  detection text NOT NULL, prevention_summary text NOT NULL,
  cause_confidence text NOT NULL CHECK (cause_confidence IN
    ('confirmed','suspected','unknown')),
  author_id text NOT NULL,
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','approved')),
  approved_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, incident_id),
  FOREIGN KEY (tenant_id, incident_id)
    REFERENCES platform_incidents (tenant_id, id),
  -- A guess is never approved as fact; author never self-approves.
  CHECK (status <> 'approved' OR cause_confidence = 'confirmed'),
  CHECK (status <> 'approved'
    OR (approved_by IS NOT NULL AND approved_by <> author_id))
);
CREATE TABLE platform_incident_escalations (
  tenant_id text NOT NULL, incident_id text NOT NULL,
  status text NOT NULL CHECK (status IN ('pending','cleared')),
  raised_by text NOT NULL, reason text NOT NULL,
  cleared_by text, clear_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, incident_id),
  FOREIGN KEY (tenant_id, incident_id)
    REFERENCES platform_incidents (tenant_id, id),
  CHECK ((status = 'pending') = (cleared_by IS NULL)),
  CHECK (status <> 'cleared' OR cleared_by <> raised_by)
);
CREATE TABLE platform_incident_notifications (
  tenant_id text NOT NULL, incident_id text NOT NULL,
  seq bigint NOT NULL CHECK (seq >= 1),
  event text NOT NULL, recipient_type text NOT NULL,
  status text NOT NULL CHECK (status IN ('sent','not_sent')),
  reason text CHECK (reason IN
    ('port_unbound','port_declined','port_failed')),
  port_bound boolean NOT NULL DEFAULT false,
  delivery_ref text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, incident_id, seq),
  FOREIGN KEY (tenant_id, incident_id)
    REFERENCES platform_incidents (tenant_id, id),
  -- Sent is claimable only with a bound port; not_sent has a reason.
  CHECK (status <> 'sent' OR (port_bound AND reason IS NULL)),
  CHECK (status <> 'not_sent' OR reason IS NOT NULL)
);
CREATE TABLE platform_incident_audit (
  tenant_id text NOT NULL, seq bigint NOT NULL, actor_id text NOT NULL,
  action text NOT NULL, target_id text, outcome text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, seq)
);
-- Append-only enforcement for timeline and audit.
CREATE FUNCTION platform_incident_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'append-only table';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER platform_incident_timeline_append_only
  BEFORE UPDATE OR DELETE ON platform_incident_timeline
  FOR EACH ROW EXECUTE FUNCTION platform_incident_append_only();
CREATE TRIGGER platform_incident_audit_append_only
  BEFORE UPDATE OR DELETE ON platform_incident_audit
  FOR EACH ROW EXECUTE FUNCTION platform_incident_append_only();
-- Tenant isolation: unset tenant matches nothing.
ALTER TABLE platform_incidents ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_incidents FORCE ROW LEVEL SECURITY;
CREATE POLICY platform_incidents_tenant ON platform_incidents
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE platform_incident_timeline ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_incident_timeline FORCE ROW LEVEL SECURITY;
CREATE POLICY platform_incident_timeline_tenant
  ON platform_incident_timeline
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE platform_incident_status_updates ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_incident_status_updates FORCE ROW LEVEL SECURITY;
CREATE POLICY platform_incident_status_updates_tenant
  ON platform_incident_status_updates
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE platform_incident_actions ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_incident_actions FORCE ROW LEVEL SECURITY;
CREATE POLICY platform_incident_actions_tenant
  ON platform_incident_actions
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE platform_incident_postmortems ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_incident_postmortems FORCE ROW LEVEL SECURITY;
CREATE POLICY platform_incident_postmortems_tenant
  ON platform_incident_postmortems
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE platform_incident_escalations ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_incident_escalations FORCE ROW LEVEL SECURITY;
CREATE POLICY platform_incident_escalations_tenant
  ON platform_incident_escalations
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE platform_incident_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_incident_notifications FORCE ROW LEVEL SECURITY;
CREATE POLICY platform_incident_notifications_tenant
  ON platform_incident_notifications
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE platform_incident_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_incident_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY platform_incident_audit_tenant ON platform_incident_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
