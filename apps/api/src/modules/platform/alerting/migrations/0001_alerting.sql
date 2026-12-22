-- Steps 761-765 alerting. NOT applied to any live database.
-- Declarative rules with integer warning < critical thresholds; every
-- signal is higher-is-worse. Signal values come only from the signal
-- port: an unknown/disabled health check carries no value (never a
-- fabricated zero/healthy). One open alert per rule (dedup index).
-- A notification is 'sent' only with a provider reference; unbound
-- delivery is recorded honestly as 'not_sent'. No time columns:
-- seq is the order.
CREATE TABLE alert_rules (
  tenant_id text NOT NULL,
  rule_key text NOT NULL CHECK (rule_key ~ '^[a-z][a-z0-9-]{1,63}$'),
  name text NOT NULL,
  signal_type text NOT NULL CHECK (signal_type IN
    ('health_failure','error_rate_bps','latency_ms','queue_backlog',
     'storage_used_bps','payment_failure_count')),
  source_ref text NOT NULL,
  warning_threshold bigint NOT NULL CHECK (warning_threshold >= 1),
  critical_threshold bigint NOT NULL CHECK (critical_threshold >= 1),
  required_samples integer NOT NULL
    CHECK (required_samples BETWEEN 1 AND 10),
  channels jsonb NOT NULL,
  enabled boolean NOT NULL,
  version integer NOT NULL CHECK (version >= 1),
  PRIMARY KEY (tenant_id, rule_key),
  CHECK (warning_threshold < critical_threshold)
);
CREATE TABLE alert_events (
  tenant_id text NOT NULL,
  alert_ref text NOT NULL,
  rule_key text NOT NULL,
  signal_type text NOT NULL CHECK (signal_type IN
    ('health_failure','error_rate_bps','latency_ms','queue_backlog',
     'storage_used_bps','payment_failure_count')),
  source_ref text NOT NULL,
  severity text NOT NULL CHECK (severity IN ('warning','critical')),
  current_severity text CHECK (current_severity IN ('warning','critical')),
  state text NOT NULL
    CHECK (state IN ('firing','acknowledged','escalated','resolved')),
  occurrence_count bigint NOT NULL CHECK (occurrence_count >= 1),
  first_value bigint NOT NULL CHECK (first_value >= 0),
  last_value bigint NOT NULL CHECK (last_value >= 0),
  peak_value bigint NOT NULL CHECK (peak_value >= last_value),
  threshold_value bigint NOT NULL CHECK (threshold_value >= 1),
  escalation_level integer NOT NULL
    CHECK (escalation_level BETWEEN 0 AND 3),
  acked_by text,
  resolution text CHECK (resolution IN ('signal_recovered','manual')),
  seq bigint NOT NULL,
  PRIMARY KEY (alert_ref),
  CHECK ((state = 'resolved') = (resolution IS NOT NULL)),
  CHECK (state <> 'resolved' OR current_severity IS NULL)
);
-- dedup in the database too: at most one open alert per tenant rule;
-- repeat breaches increment occurrence_count on that row instead.
CREATE UNIQUE INDEX alert_events_one_open
  ON alert_events (tenant_id, rule_key)
  WHERE state IN ('firing','acknowledged','escalated');
CREATE TABLE alert_acknowledgements (
  tenant_id text NOT NULL,
  seq bigint NOT NULL,
  alert_ref text NOT NULL,
  actor_id text NOT NULL,
  note text,
  PRIMARY KEY (tenant_id, seq)
);
CREATE TABLE health_checks (
  tenant_id text NOT NULL,
  seq bigint NOT NULL,
  rule_key text NOT NULL,
  outcome text NOT NULL
    CHECK (outcome IN ('ok','warning','critical','unknown','disabled')),
  value bigint CHECK (value >= 0),
  PRIMARY KEY (tenant_id, seq),
  -- unknown/disabled never carry a value: no fabricated zero/healthy
  CHECK ((outcome IN ('unknown','disabled') AND value IS NULL)
    OR (outcome IN ('ok','warning','critical') AND value IS NOT NULL))
);
CREATE TABLE alert_notifications (
  tenant_id text NOT NULL,
  seq bigint NOT NULL,
  alert_ref text NOT NULL,
  channel text NOT NULL
    CHECK (channel IN ('email','sms','push','webhook')),
  event_type text NOT NULL
    CHECK (event_type IN ('fired','severity_up','escalated')),
  severity text NOT NULL CHECK (severity IN ('warning','critical')),
  state text NOT NULL CHECK (state IN ('sent','not_sent','failed')),
  reason text,
  provider_ref text,
  PRIMARY KEY (tenant_id, seq),
  -- sent only with provider evidence; not_sent/failed never carry one
  CHECK ((state = 'sent' AND provider_ref IS NOT NULL AND reason IS NULL)
    OR (state IN ('not_sent','failed') AND provider_ref IS NULL
      AND reason IS NOT NULL))
);
CREATE TABLE alert_audit (
  tenant_id text NOT NULL, seq bigint NOT NULL, actor_id text NOT NULL,
  action text NOT NULL, target_ref text, outcome text NOT NULL,
  PRIMARY KEY (tenant_id, seq)
);
-- Tenant isolation: unset tenant matches nothing; no public rows here.
-- Live evaluation must lock the alert_rules row (or run serializable)
-- so concurrent evaluations cannot both open an alert for one rule.
ALTER TABLE alert_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE alert_rules FORCE ROW LEVEL SECURITY;
CREATE POLICY alert_rules_tenant ON alert_rules
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE alert_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE alert_events FORCE ROW LEVEL SECURITY;
CREATE POLICY alert_events_tenant ON alert_events
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE alert_acknowledgements ENABLE ROW LEVEL SECURITY;
ALTER TABLE alert_acknowledgements FORCE ROW LEVEL SECURITY;
CREATE POLICY alert_acknowledgements_tenant ON alert_acknowledgements
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE health_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE health_checks FORCE ROW LEVEL SECURITY;
CREATE POLICY health_checks_tenant ON health_checks
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE alert_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE alert_notifications FORCE ROW LEVEL SECURITY;
CREATE POLICY alert_notifications_tenant ON alert_notifications
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE alert_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE alert_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY alert_audit_tenant ON alert_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
