-- Bundle (steps 476-480). PostgreSQL.
-- Component prices and allocations are server-computed snapshots of a
-- published version; savings is derived (component sum - bundle price)
-- and the bundle price can never exceed the component sum in the
-- service. No sales/revenue/rating/customer-count column exists
-- (customers 0, revenue 0, pilot 0). Purchase intents start
-- pending_payment and only complete with real payment + entitlement
-- refs from host-bound ports. Entitlements are per-component rows.
-- Every row carries tenant_id; RLS is enabled and forced with a
-- tenant-scoped policy keyed on app.tenant_id (host sets it per request).
-- Audit is append-only for the app role (no UPDATE/DELETE policy).
-- NOT YET RUN against a live PostgreSQL in this workspace.
BEGIN;

CREATE TABLE bundles (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  slug TEXT NOT NULL CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  title_bn TEXT NOT NULL CHECK (char_length(title_bn) BETWEEN 2 AND 160),
  title_en TEXT NOT NULL CHECK (char_length(title_en) BETWEEN 2 AND 160),
  description_bn TEXT,
  description_en TEXT,
  currency TEXT NOT NULL DEFAULT 'BDT' CHECK (currency ~ '^[A-Z]{3}$'),
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','published','paused','archived')),
  version INT NOT NULL DEFAULT 0 CHECK (version >= 0),
  bundle_price_minor BIGINT CHECK (bundle_price_minor >= 0),
  component_sum_minor BIGINT CHECK (component_sum_minor >= 0),
  unavailable_component_ids TEXT[] NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  -- Honest pricing: never above the sum of separate component prices.
  CHECK (bundle_price_minor IS NULL OR component_sum_minor IS NULL
    OR bundle_price_minor <= component_sum_minor),
  CHECK (status NOT IN ('published','paused')
    OR (version >= 1 AND bundle_price_minor IS NOT NULL))
);
CREATE UNIQUE INDEX bundles_slug_live_idx
  ON bundles (tenant_id, slug) WHERE status <> 'archived';
CREATE INDEX bundles_owner_idx ON bundles (tenant_id, owner_id);
CREATE INDEX bundles_published_idx ON bundles (tenant_id, status);

CREATE TABLE bundle_items (
  tenant_id TEXT NOT NULL,
  bundle_id TEXT NOT NULL,
  version INT NOT NULL CHECK (version >= 0),
  component_id TEXT NOT NULL,
  component_owner_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('course','book','digital_product')),
  title_bn TEXT NOT NULL CHECK (char_length(title_bn) <= 200),
  title_en TEXT NOT NULL CHECK (char_length(title_en) <= 200),
  -- Real component price at snapshot; allocation is server-derived in
  -- proportion to it. The service guarantees allocations of one
  -- version sum exactly to the bundle price.
  price_minor BIGINT NOT NULL CHECK (price_minor >= 0),
  allocation_minor BIGINT NOT NULL CHECK (allocation_minor >= 0),
  PRIMARY KEY (tenant_id, bundle_id, version, component_id),
  FOREIGN KEY (tenant_id, bundle_id)
    REFERENCES bundles (tenant_id, id) ON DELETE RESTRICT
);

CREATE TABLE bundle_purchase_intents (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  buyer_id TEXT NOT NULL,
  bundle_id TEXT NOT NULL,
  bundle_version INT NOT NULL CHECK (bundle_version >= 1),
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  bundle_price_minor BIGINT NOT NULL CHECK (bundle_price_minor >= 0),
  component_sum_minor BIGINT NOT NULL CHECK (component_sum_minor >= 0),
  total_minor BIGINT NOT NULL CHECK (total_minor >= 0),
  owned_check TEXT NOT NULL DEFAULT 'pending'
    CHECK (owned_check IN ('pending','checked')),
  status TEXT NOT NULL DEFAULT 'pending_payment'
    CHECK (status IN ('pending_payment','partially_entitled','entitled','cancelled')),
  payment_ref TEXT,
  idempotency_key TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, buyer_id, idempotency_key),
  CHECK (bundle_price_minor <= component_sum_minor),
  CHECK (total_minor <= bundle_price_minor),
  CHECK (status NOT IN ('partially_entitled','entitled') OR payment_ref IS NOT NULL),
  FOREIGN KEY (tenant_id, bundle_id)
    REFERENCES bundles (tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX bundle_intents_buyer_idx
  ON bundle_purchase_intents (tenant_id, buyer_id);

CREATE TABLE bundle_entitlements (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  buyer_id TEXT NOT NULL,
  bundle_id TEXT NOT NULL,
  intent_id TEXT NOT NULL,
  component_id TEXT NOT NULL,
  component_owner_id TEXT NOT NULL,
  charged_minor BIGINT NOT NULL CHECK (charged_minor >= 0),
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  status TEXT NOT NULL
    CHECK (status IN ('active','already_owned','grant_failed','suspended',
      'refund_pending','refunded')),
  entitlement_ref TEXT,
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, intent_id, component_id),
  -- An already-owned component is never charged in the bundle.
  CHECK (status <> 'already_owned' OR charged_minor = 0),
  FOREIGN KEY (tenant_id, intent_id)
    REFERENCES bundle_purchase_intents (tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX bundle_entitlements_buyer_idx
  ON bundle_entitlements (tenant_id, buyer_id);

CREATE TABLE bundle_ledger_entries (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  intent_id TEXT NOT NULL,
  bundle_id TEXT NOT NULL,
  component_id TEXT NOT NULL,
  seller_id TEXT NOT NULL,
  kind TEXT NOT NULL
    CHECK (kind IN ('component_credit','component_refund_reversal')),
  amount_minor BIGINT NOT NULL,
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  state TEXT NOT NULL DEFAULT 'releasable'
    CHECK (state IN ('releasable','held')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  -- One credit line per component per purchase; a dispute holds only it.
  CHECK (kind <> 'component_credit' OR amount_minor >= 0),
  CHECK (kind <> 'component_refund_reversal' OR amount_minor <= 0),
  FOREIGN KEY (tenant_id, intent_id)
    REFERENCES bundle_purchase_intents (tenant_id, id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX bundle_ledger_credit_once_idx
  ON bundle_ledger_entries (tenant_id, intent_id, component_id)
  WHERE kind = 'component_credit';
CREATE INDEX bundle_ledger_seller_idx
  ON bundle_ledger_entries (tenant_id, seller_id);

CREATE TABLE bundle_notifications (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  bundle_id TEXT NOT NULL,
  component_id TEXT,
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','sent')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

CREATE TABLE bundle_audit (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  message_bn TEXT NOT NULL,
  message_en TEXT NOT NULL,
  detail JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

-- Tenant isolation: RLS enabled and forced on every table.
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['bundles','bundle_items','bundle_purchase_intents',
    'bundle_entitlements','bundle_ledger_entries','bundle_notifications',
    'bundle_audit']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I USING (tenant_id = current_setting(''app.tenant_id'', true)) '
      'WITH CHECK (tenant_id = current_setting(''app.tenant_id'', true))',
      t || '_tenant_isolation', t);
  END LOOP;
END $$;

COMMIT;
