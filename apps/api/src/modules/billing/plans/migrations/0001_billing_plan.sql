-- Steps 101-105: billing plans. Catalog is platform-owned; subscriptions
-- are tenant-owned snapshots (later plan edits never rewrite a tenant's
-- terms). NOT run against live PostgreSQL in this topic — static review
-- only; Coordinator sequences it and proves it live.
CREATE TABLE billing_plans (
  id            uuid PRIMARY KEY,
  name_bn       text NOT NULL CHECK (char_length(btrim(name_bn)) BETWEEN 1 AND 120),
  name_en       text NOT NULL CHECK (char_length(btrim(name_en)) BETWEEN 1 AND 120),
  status        text NOT NULL DEFAULT 'draft'
                CHECK (status IN ('draft', 'published', 'inactive')),
  tenant_types  text[] NOT NULL CHECK (cardinality(tenant_types) >= 1),
  revision      integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  version       integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
-- Same name twice is refused in both languages (case/space folded).
CREATE UNIQUE INDEX billing_plans_name_bn_uq
  ON billing_plans (lower(regexp_replace(btrim(name_bn), '\s+', ' ', 'g')));
CREATE UNIQUE INDEX billing_plans_name_en_uq
  ON billing_plans (lower(regexp_replace(btrim(name_en), '\s+', ' ', 'g')));

CREATE TABLE plan_prices (
  plan_id       uuid NOT NULL REFERENCES billing_plans(id),
  currency      char(3) NOT NULL,
  interval      text NOT NULL CHECK (interval IN ('month', 'year')),
  amount_minor  bigint NOT NULL CHECK (amount_minor > 0),
  PRIMARY KEY (plan_id, currency, interval)
);

CREATE TABLE plan_features (
  plan_id       uuid NOT NULL REFERENCES billing_plans(id),
  feature_key   text NOT NULL,
  roles         text[] NOT NULL CHECK (cardinality(roles) >= 1),
  seats         bigint CHECK (seats IS NULL OR seats >= 0),
  storage_bytes bigint CHECK (storage_bytes IS NULL OR storage_bytes >= 0),
  api_calls_per_month bigint
                CHECK (api_calls_per_month IS NULL OR api_calls_per_month >= 0),
  PRIMARY KEY (plan_id, feature_key)
);

CREATE TABLE tenant_subscriptions (
  tenant_id     uuid PRIMARY KEY,
  plan_id       uuid NOT NULL REFERENCES billing_plans(id),
  plan_revision integer NOT NULL CHECK (plan_revision >= 1),
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active')),
  -- Snapshot of name/price/limits/entitlements at confirmation time.
  snapshot      jsonb NOT NULL,
  since         timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE plan_change_requests (
  id              uuid PRIMARY KEY,
  tenant_id       uuid NOT NULL,
  requested_by    uuid NOT NULL,
  plan_id         uuid NOT NULL REFERENCES billing_plans(id),
  status          text NOT NULL DEFAULT 'pending_payment'
                  CHECK (status IN ('pending_payment', 'completed', 'superseded')),
  snapshot        jsonb NOT NULL,
  idempotency_key text NOT NULL,
  payment_provider text,
  payment_reference text,
  requested_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, requested_by, idempotency_key),
  UNIQUE (payment_provider, payment_reference)
);
CREATE INDEX plan_change_requests_tenant_pending
  ON plan_change_requests (tenant_id) WHERE status = 'pending_payment';

CREATE TABLE billing_plan_audit (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id    text NOT NULL,
  role        text,
  tenant_id   uuid,
  action      text NOT NULL,
  detail      jsonb NOT NULL DEFAULT '{}'::jsonb,
  at          timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE billing_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_plans FORCE ROW LEVEL SECURITY;
ALTER TABLE plan_prices ENABLE ROW LEVEL SECURITY;
ALTER TABLE plan_prices FORCE ROW LEVEL SECURITY;
ALTER TABLE plan_features ENABLE ROW LEVEL SECURITY;
ALTER TABLE plan_features FORCE ROW LEVEL SECURITY;
ALTER TABLE tenant_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_subscriptions FORCE ROW LEVEL SECURITY;
ALTER TABLE plan_change_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE plan_change_requests FORCE ROW LEVEL SECURITY;
ALTER TABLE billing_plan_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_plan_audit FORCE ROW LEVEL SECURITY;

-- Catalog: published plans readable by app role; writes platform-only
-- (host sets app.is_platform_admin from the verified session, never body).
CREATE POLICY billing_plans_read ON billing_plans FOR SELECT
  USING (status = 'published'
         OR current_setting('app.is_platform_admin', true) = 'true');
CREATE POLICY billing_plans_write ON billing_plans FOR ALL
  USING (current_setting('app.is_platform_admin', true) = 'true')
  WITH CHECK (current_setting('app.is_platform_admin', true) = 'true');
CREATE POLICY plan_prices_read ON plan_prices FOR SELECT
  USING (EXISTS (SELECT 1 FROM billing_plans p
                 WHERE p.id = plan_id AND (p.status = 'published'
                   OR current_setting('app.is_platform_admin', true) = 'true')));
CREATE POLICY plan_prices_write ON plan_prices FOR ALL
  USING (current_setting('app.is_platform_admin', true) = 'true')
  WITH CHECK (current_setting('app.is_platform_admin', true) = 'true');
CREATE POLICY plan_features_read ON plan_features FOR SELECT
  USING (EXISTS (SELECT 1 FROM billing_plans p
                 WHERE p.id = plan_id AND (p.status = 'published'
                   OR current_setting('app.is_platform_admin', true) = 'true')));
CREATE POLICY plan_features_write ON plan_features FOR ALL
  USING (current_setting('app.is_platform_admin', true) = 'true')
  WITH CHECK (current_setting('app.is_platform_admin', true) = 'true');

-- Tenant rows: only the session tenant (host sets app.tenant_id).
CREATE POLICY tenant_subscriptions_tenant ON tenant_subscriptions FOR ALL
  USING (tenant_id = current_setting('app.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::uuid);
CREATE POLICY plan_change_requests_tenant ON plan_change_requests FOR ALL
  USING (tenant_id = current_setting('app.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::uuid);
-- Audit: insert-only for app role, no read/update/delete policy (deny).
CREATE POLICY billing_plan_audit_insert ON billing_plan_audit FOR INSERT
  WITH CHECK (true);
