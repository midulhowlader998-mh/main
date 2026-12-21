-- Refund flow (steps 401-405). PostgreSQL. Digital goods only; no
-- physical-return/courier/warehouse column exists. Amounts are integer
-- minor units; a refund can never exceed the paid amount (CHECK), and
-- refunded_minor can never exceed the approved amount. `completed`
-- requires a provider reference and full refunded amount — an unbound
-- provider can only leave rows `approved` with a blocked execution
-- state, never completed. Events/evidence/audit are append-only.
-- Every row carries tenant_id; RLS enabled+forced, tenant-scoped policy
-- on app.tenant_id (host sets it per request).
-- NOT YET RUN against a live PostgreSQL in this workspace.
BEGIN;

CREATE TABLE shop_refund_flow_refunds (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  buyer_id TEXT NOT NULL,
  seller_id TEXT NOT NULL,
  amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
  refunded_minor BIGINT NOT NULL DEFAULT 0 CHECK (refunded_minor >= 0),
  paid_minor BIGINT NOT NULL CHECK (paid_minor > 0),
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  payment_ref TEXT NOT NULL,
  policy_version TEXT NOT NULL,
  reason_code TEXT NOT NULL CHECK (reason_code IN
    ('not_as_described','access_not_delivered','duplicate_purchase',
     'technical_failure','policy_goodwill','other')),
  status TEXT NOT NULL DEFAULT 'submitted' CHECK (status IN
    ('submitted','under_review','info_requested','approved','rejected',
     'provider_pending','partially_completed','completed',
     'completed_revocation_blocked','failed')),
  execution_state TEXT NOT NULL DEFAULT 'not_started',
  revocation_state TEXT NOT NULL DEFAULT 'not_started',
  provider_ref TEXT,
  revoke_entitlement_ids TEXT[] NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CHECK (amount_minor <= paid_minor),
  CHECK (refunded_minor <= amount_minor),
  CHECK (buyer_id <> seller_id),
  CHECK (status <> 'completed' OR
    (provider_ref IS NOT NULL AND refunded_minor = amount_minor
     AND revocation_state IN ('revoked','none_required'))),
  CHECK (status <> 'partially_completed' OR refunded_minor < amount_minor)
);
-- One open refund per order per tenant.
CREATE UNIQUE INDEX shop_refund_flow_open_idx
  ON shop_refund_flow_refunds (tenant_id, order_id)
  WHERE status IN ('submitted','under_review','info_requested','approved',
    'provider_pending','partially_completed','completed_revocation_blocked');
CREATE INDEX shop_refund_flow_buyer_idx
  ON shop_refund_flow_refunds (tenant_id, buyer_id, status);
CREATE INDEX shop_refund_flow_seller_idx
  ON shop_refund_flow_refunds (tenant_id, seller_id, status);

CREATE TABLE shop_refund_flow_approvals (
  tenant_id TEXT NOT NULL,
  refund_id TEXT NOT NULL,
  approver_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('seller','ops')),
  reason_code TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, refund_id, approver_id), -- same person never twice
  FOREIGN KEY (tenant_id, refund_id)
    REFERENCES shop_refund_flow_refunds (tenant_id, id) ON DELETE RESTRICT
);

CREATE TABLE shop_refund_flow_events (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  refund_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  type TEXT NOT NULL,
  detail JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, refund_id)
    REFERENCES shop_refund_flow_refunds (tenant_id, id) ON DELETE RESTRICT
);

CREATE TABLE shop_refund_flow_evidence (
  id TEXT PRIMARY KEY, -- opaque, unguessable; never a public URL
  tenant_id TEXT NOT NULL,
  refund_id TEXT NOT NULL,
  ref TEXT NOT NULL,
  added_by TEXT NOT NULL,
  shared BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, refund_id)
    REFERENCES shop_refund_flow_refunds (tenant_id, id) ON DELETE RESTRICT
);

CREATE TABLE shop_refund_flow_audit (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  detail JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE shop_refund_flow_refunds ENABLE ROW LEVEL SECURITY;
ALTER TABLE shop_refund_flow_refunds FORCE ROW LEVEL SECURITY;
CREATE POLICY shop_refund_flow_refunds_tenant ON shop_refund_flow_refunds
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE shop_refund_flow_approvals ENABLE ROW LEVEL SECURITY;
ALTER TABLE shop_refund_flow_approvals FORCE ROW LEVEL SECURITY;
CREATE POLICY shop_refund_flow_approvals_tenant ON shop_refund_flow_approvals
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE shop_refund_flow_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE shop_refund_flow_events FORCE ROW LEVEL SECURITY;
CREATE POLICY shop_refund_flow_events_tenant ON shop_refund_flow_events
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE shop_refund_flow_evidence ENABLE ROW LEVEL SECURITY;
ALTER TABLE shop_refund_flow_evidence FORCE ROW LEVEL SECURITY;
CREATE POLICY shop_refund_flow_evidence_tenant ON shop_refund_flow_evidence
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE shop_refund_flow_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE shop_refund_flow_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY shop_refund_flow_audit_tenant ON shop_refund_flow_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
COMMIT;
