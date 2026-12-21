-- Steps 531-535: membership. Plans are platform-owned; memberships,
-- cycles, entitlements and seats are tenant-owned snapshots. A row can
-- only reach 'active' with a verified payment reference recorded by the
-- host port. NOT run against live PostgreSQL in this topic — static
-- review only; Coordinator sequences it and proves it live.
CREATE TABLE membership_plans (
  id              uuid PRIMARY KEY,
  name_bn         text NOT NULL CHECK (char_length(btrim(name_bn)) BETWEEN 1 AND 120),
  name_en         text NOT NULL CHECK (char_length(btrim(name_en)) BETWEEN 1 AND 120),
  description_bn  text, description_en text,
  status          text NOT NULL DEFAULT 'draft'
                  CHECK (status IN ('draft', 'published', 'inactive')),
  prices          jsonb NOT NULL CHECK (jsonb_typeof(prices) = 'array'
                    AND jsonb_array_length(prices) >= 1),
  entitlement_keys text[] NOT NULL CHECK (cardinality(entitlement_keys) >= 1),
  seat_limit      integer NOT NULL DEFAULT 1 CHECK (seat_limit BETWEEN 1 AND 100000),
  grace_days      integer NOT NULL DEFAULT 7 CHECK (grace_days BETWEEN 0 AND 30),
  revision        integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  version         integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX membership_plans_name_bn_uq
  ON membership_plans (lower(regexp_replace(btrim(name_bn), '\s+', ' ', 'g')));
CREATE UNIQUE INDEX membership_plans_name_en_uq
  ON membership_plans (lower(regexp_replace(btrim(name_en), '\s+', ' ', 'g')));

CREATE TABLE memberships (
  id               uuid NOT NULL,
  tenant_id        uuid NOT NULL,
  owner_account_id uuid NOT NULL,
  owner_kind       text NOT NULL CHECK (owner_kind IN ('individual', 'institution')),
  plan_id          uuid NOT NULL REFERENCES membership_plans(id),
  plan_revision    integer NOT NULL CHECK (plan_revision >= 1),
  snapshot         jsonb NOT NULL,  -- name/price/entitlements/seats/grace at join
  status           text NOT NULL DEFAULT 'pending_payment'
                   CHECK (status IN ('pending_payment', 'active', 'grace',
                     'cancelled_but_running', 'suspended', 'ended', 'refunded')),
  cycle_start_at   timestamptz, cycle_end_at timestamptz, grace_ends_at timestamptz,
  paid_minor       bigint NOT NULL DEFAULT 0 CHECK (paid_minor >= 0),
  pending_change   jsonb, refund_state jsonb,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (id, tenant_id),
  -- Entitled states are impossible without a paid cycle behind them.
  CHECK (status IN ('pending_payment', 'ended', 'refunded')
         OR (cycle_start_at IS NOT NULL AND cycle_end_at > cycle_start_at
             AND paid_minor > 0))
);
-- One live membership per owner per tenant.
CREATE UNIQUE INDEX memberships_live_owner_uq ON memberships (tenant_id, owner_account_id)
  WHERE status NOT IN ('ended', 'refunded');

CREATE TABLE membership_cycles (
  id            uuid PRIMARY KEY,
  membership_id uuid NOT NULL,
  tenant_id     uuid NOT NULL,
  purpose       text NOT NULL CHECK (purpose IN ('join', 'renewal')),
  amount_minor  bigint NOT NULL CHECK (amount_minor > 0),
  currency      char(3) NOT NULL,
  cycle_start_at timestamptz NOT NULL, cycle_end_at timestamptz NOT NULL,
  payment_provider  text NOT NULL, payment_reference text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (cycle_end_at > cycle_start_at),
  UNIQUE (payment_provider, payment_reference),  -- never double-charge/double-grant
  FOREIGN KEY (membership_id, tenant_id) REFERENCES memberships(id, tenant_id)
);

CREATE TABLE entitlements (
  membership_id   uuid NOT NULL,
  tenant_id       uuid NOT NULL,
  entitlement_key text NOT NULL,
  status          text NOT NULL CHECK (status IN ('active', 'revoked')),
  source_plan_id  uuid NOT NULL REFERENCES membership_plans(id),
  PRIMARY KEY (membership_id, entitlement_key),
  FOREIGN KEY (membership_id, tenant_id) REFERENCES memberships(id, tenant_id)
);

CREATE TABLE seat_assignments (
  membership_id uuid NOT NULL,
  tenant_id     uuid NOT NULL,
  account_id    uuid NOT NULL,
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  assigned_by   uuid NOT NULL,
  assigned_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (membership_id, account_id),
  FOREIGN KEY (membership_id, tenant_id) REFERENCES memberships(id, tenant_id)
);

CREATE TABLE membership_audit (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id      text NOT NULL, role text, tenant_id uuid,
  action        text NOT NULL,
  message_bn    text NOT NULL, message_en text NOT NULL,
  detail        jsonb NOT NULL DEFAULT '{}'::jsonb,  -- never payment references/secrets
  at            timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE membership_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE membership_plans FORCE ROW LEVEL SECURITY;
ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE memberships FORCE ROW LEVEL SECURITY;
ALTER TABLE membership_cycles ENABLE ROW LEVEL SECURITY;
ALTER TABLE membership_cycles FORCE ROW LEVEL SECURITY;
ALTER TABLE entitlements ENABLE ROW LEVEL SECURITY;
ALTER TABLE entitlements FORCE ROW LEVEL SECURITY;
ALTER TABLE seat_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE seat_assignments FORCE ROW LEVEL SECURITY;
ALTER TABLE membership_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE membership_audit FORCE ROW LEVEL SECURITY;

-- Catalog: published plans readable; writes platform-only (host sets
-- app.is_platform_admin from the verified session, never the body).
CREATE POLICY membership_plans_read ON membership_plans FOR SELECT
  USING (status = 'published'
         OR current_setting('app.is_platform_admin', true) = 'true');
CREATE POLICY membership_plans_write ON membership_plans FOR ALL
  USING (current_setting('app.is_platform_admin', true) = 'true')
  WITH CHECK (current_setting('app.is_platform_admin', true) = 'true');
-- Tenant rows: only the session tenant (host sets app.tenant_id).
CREATE POLICY memberships_tenant ON memberships FOR ALL
  USING (tenant_id = current_setting('app.tenant_id', true)::uuid
         OR current_setting('app.is_platform_admin', true) = 'true')
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::uuid
         OR current_setting('app.is_platform_admin', true) = 'true');
CREATE POLICY membership_cycles_tenant ON membership_cycles FOR ALL
  USING (tenant_id = current_setting('app.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::uuid);
CREATE POLICY entitlements_tenant ON entitlements FOR ALL
  USING (tenant_id = current_setting('app.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::uuid);
CREATE POLICY seat_assignments_tenant ON seat_assignments FOR ALL
  USING (tenant_id = current_setting('app.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::uuid);
-- Audit: insert-only for app role, no read/update/delete policy (deny).
CREATE POLICY membership_audit_insert ON membership_audit FOR INSERT
  WITH CHECK (true);
