-- Steps 621-625 developer webhooks. NOT applied to any live database.
-- Table names are developer_webhook_* because payments already owns
-- webhook_deliveries; no collision, no shared ownership.
-- The raw signing secret has no column anywhere: only its SHA-256 hash
-- and a sealer-produced sealed form (KMS port) are stored.
CREATE TABLE developer_webhook_endpoints (
  tenant_id text NOT NULL, id text NOT NULL, developer_id text NOT NULL,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  url text NOT NULL CHECK (url LIKE 'https://%' AND char_length(url) <= 2048),
  events text[] NOT NULL CHECK (cardinality(events) >= 1
    AND events <@ ARRAY['app.installed','app.uninstalled','order.created',
      'order.paid','order.refunded','subscription.created',
      'subscription.cancelled','content.published','site.updated',
      'payment.failed']::text[]),
  state text NOT NULL DEFAULT 'active' CHECK (state IN ('active','disabled')),
  consecutive_failures integer NOT NULL DEFAULT 0 CHECK (consecutive_failures >= 0),
  disabled_reason text CHECK (disabled_reason IS NULL OR disabled_reason IN
    ('manual','auto_failures','gone_410','ssrf_blocked')),
  idempotency_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_delivered_at timestamptz, last_failed_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  CHECK (state <> 'disabled' OR disabled_reason IS NOT NULL)
);
CREATE UNIQUE INDEX developer_webhook_endpoints_idempotency
  ON developer_webhook_endpoints (tenant_id, developer_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE TABLE developer_webhook_secrets (
  tenant_id text NOT NULL, endpoint_id text NOT NULL,
  secret_hash text NOT NULL CHECK (secret_hash ~ '^[0-9a-f]{64}$'),
  secret_prefix text NOT NULL,
  sealed_secret text,
  rotated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, endpoint_id),
  FOREIGN KEY (tenant_id, endpoint_id)
    REFERENCES developer_webhook_endpoints (tenant_id, id)
);
CREATE TABLE developer_webhook_deliveries (
  tenant_id text NOT NULL, id text NOT NULL,
  endpoint_id text NOT NULL, developer_id text NOT NULL,
  event_id text NOT NULL,
  event_type text NOT NULL CHECK (event_type IN
    ('app.installed','app.uninstalled','order.created','order.paid',
     'order.refunded','subscription.created','subscription.cancelled',
     'content.published','site.updated','payment.failed','webhook.test')),
  is_test boolean NOT NULL DEFAULT false,
  state text NOT NULL DEFAULT 'pending'
    CHECK (state IN ('pending','delivered','failed')),
  payload_hash text NOT NULL CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
  payload_json text NOT NULL CHECK (octet_length(payload_json) <= 17408),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count BETWEEN 0 AND 6),
  next_attempt_at timestamptz,
  last_status_code integer CHECK (last_status_code BETWEEN 100 AND 599),
  last_error_code text,
  delivered_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, endpoint_id, event_id),
  FOREIGN KEY (tenant_id, endpoint_id)
    REFERENCES developer_webhook_endpoints (tenant_id, id),
  CHECK (state <> 'delivered' OR delivered_at IS NOT NULL)
);
CREATE TABLE developer_webhook_attempts (
  tenant_id text NOT NULL, delivery_id text NOT NULL,
  seq bigint NOT NULL, attempt integer NOT NULL CHECK (attempt >= 0),
  outcome text NOT NULL CHECK (outcome IN ('delivered','failed','ssrf_blocked',
    'not_sent_transport_unbound','not_sent_secret_unavailable')),
  status_code integer CHECK (status_code BETWEEN 100 AND 599),
  error_code text, duration_ms integer CHECK (duration_ms >= 0),
  signature_timestamp bigint, next_retry_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, delivery_id, seq),
  FOREIGN KEY (tenant_id, delivery_id)
    REFERENCES developer_webhook_deliveries (tenant_id, id)
);
CREATE TABLE developer_webhook_audit (
  tenant_id text NOT NULL, seq bigint NOT NULL, actor_id text NOT NULL,
  action text NOT NULL, target_id text, outcome text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, seq)
);
-- Tenant isolation: unset tenant matches nothing.
ALTER TABLE developer_webhook_endpoints ENABLE ROW LEVEL SECURITY;
ALTER TABLE developer_webhook_endpoints FORCE ROW LEVEL SECURITY;
CREATE POLICY developer_webhook_endpoints_tenant ON developer_webhook_endpoints
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE developer_webhook_secrets ENABLE ROW LEVEL SECURITY;
ALTER TABLE developer_webhook_secrets FORCE ROW LEVEL SECURITY;
CREATE POLICY developer_webhook_secrets_tenant ON developer_webhook_secrets
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE developer_webhook_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE developer_webhook_deliveries FORCE ROW LEVEL SECURITY;
CREATE POLICY developer_webhook_deliveries_tenant ON developer_webhook_deliveries
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE developer_webhook_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE developer_webhook_attempts FORCE ROW LEVEL SECURITY;
CREATE POLICY developer_webhook_attempts_tenant ON developer_webhook_attempts
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE developer_webhook_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE developer_webhook_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY developer_webhook_audit_tenant ON developer_webhook_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
