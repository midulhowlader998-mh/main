-- Observability (steps 146-150): service health, error events, metric
-- snapshots and alert rules. Error rows carry redacted code/module/
-- location only -- no stack traces, secrets or personal content.
-- NOT YET RUN against a live PostgreSQL in this workspace -- static
-- reading only, see README.
BEGIN;

CREATE TABLE service_health (
  module TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('healthy', 'degraded', 'down', 'unknown')),
  reason TEXT,
  latency_ms INT CHECK (latency_ms IS NULL OR latency_ms >= 0),
  checked_at TIMESTAMPTZ
);

CREATE TABLE error_events (
  fingerprint TEXT PRIMARY KEY,
  module TEXT NOT NULL,
  code TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('info', 'warning', 'error', 'critical')),
  location TEXT,
  tenant_id UUID,
  message_redacted TEXT,
  occurrence_count INT NOT NULL DEFAULT 1 CHECK (occurrence_count >= 1),
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX error_events_last_seen_idx ON error_events (last_seen_at DESC);
CREATE INDEX error_events_tenant_idx ON error_events (tenant_id, last_seen_at DESC);

CREATE TABLE metric_snapshots (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name TEXT NOT NULL CHECK (name IN ('request_count', 'error_count',
    'queue_length', 'latency_ms', 'active_sessions', 'job_failures')),
  value DOUBLE PRECISION NOT NULL CHECK (value >= 0),
  module TEXT,
  tenant_id UUID,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX metric_snapshots_name_idx
  ON metric_snapshots (name, module, tenant_id, recorded_at DESC);

CREATE TABLE alert_rules (
  id TEXT PRIMARY KEY,
  metric TEXT NOT NULL CHECK (metric IN ('request_count', 'error_count',
    'queue_length', 'latency_ms', 'active_sessions', 'job_failures')),
  comparator TEXT NOT NULL CHECK (comparator IN ('gt', 'gte', 'lt', 'lte')),
  threshold DOUBLE PRECISION NOT NULL CHECK (threshold >= 0),
  module TEXT,
  severity TEXT NOT NULL CHECK (severity IN ('info', 'warning', 'error', 'critical')),
  cooldown_ms INT NOT NULL DEFAULT 300000 CHECK (cooldown_ms BETWEEN 0 AND 86400000),
  tenant_id UUID,
  enabled BOOLEAN NOT NULL DEFAULT true,
  state TEXT NOT NULL DEFAULT 'ok' CHECK (state IN ('ok', 'firing', 'resolved')),
  fire_count INT NOT NULL DEFAULT 0 CHECK (fire_count >= 0),
  suppressed_count INT NOT NULL DEFAULT 0 CHECK (suppressed_count >= 0),
  last_fired_at TIMESTAMPTZ,
  delivery_status TEXT CHECK (delivery_status IS NULL OR
    delivery_status IN ('sent', 'failed', 'not_configured')),
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- RLS: service_health is platform/service-role only (no permissive
-- policy for the app role under FORCE). Tenant-scoped rows are
-- readable only for the caller's own tenant; writes are service-role
-- only, mirroring the runtime rule that the server writes measurements.
ALTER TABLE service_health ENABLE ROW LEVEL SECURITY;
ALTER TABLE service_health FORCE ROW LEVEL SECURITY;
ALTER TABLE error_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE error_events FORCE ROW LEVEL SECURITY;
ALTER TABLE metric_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE metric_snapshots FORCE ROW LEVEL SECURITY;
ALTER TABLE alert_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE alert_rules FORCE ROW LEVEL SECURITY;
CREATE POLICY error_events_own_select ON error_events FOR SELECT
  USING (tenant_id = (CASE WHEN NULLIF(current_setting('app.tenant_id', true), '') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN NULLIF(current_setting('app.tenant_id', true), '')::uuid END));
CREATE POLICY metric_snapshots_own_select ON metric_snapshots FOR SELECT
  USING (tenant_id = (CASE WHEN NULLIF(current_setting('app.tenant_id', true), '') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN NULLIF(current_setting('app.tenant_id', true), '')::uuid END));
CREATE POLICY alert_rules_own_select ON alert_rules FOR SELECT
  USING (tenant_id = (CASE WHEN NULLIF(current_setting('app.tenant_id', true), '') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN NULLIF(current_setting('app.tenant_id', true), '')::uuid END));

COMMIT;
