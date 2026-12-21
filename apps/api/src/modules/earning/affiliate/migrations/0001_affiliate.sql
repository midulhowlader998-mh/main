-- Steps 466-470 affiliate. Commission only from a verified sale event;
-- clicks store no personal data. NOT applied to any live database.
CREATE TABLE affiliate_links (
  tenant_id text NOT NULL, id text NOT NULL, code text NOT NULL,
  promoter_id text NOT NULL, product_id text NOT NULL, seller_id text NOT NULL,
  disclosure_bn text NOT NULL, disclosure_en text NOT NULL,
  active boolean NOT NULL DEFAULT true, flagged boolean NOT NULL DEFAULT false,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code),
  CHECK (promoter_id <> seller_id),
  CHECK (length(disclosure_bn) > 0 AND length(disclosure_en) > 0)
);
CREATE INDEX affiliate_links_promoter ON affiliate_links (tenant_id, promoter_id, active);

-- No name, email, address or raw device identity columns by design;
-- only an opaque visitor key hash for attribution and de-duplication.
CREATE TABLE affiliate_clicks (
  tenant_id text NOT NULL, id text NOT NULL, link_id text NOT NULL,
  visitor_hash text, token_hash text NOT NULL, counted boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, link_id) REFERENCES affiliate_links (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX affiliate_clicks_link ON affiliate_clicks (tenant_id, link_id, counted);
CREATE INDEX affiliate_clicks_visitor ON affiliate_clicks (tenant_id, visitor_hash, created_at);

CREATE TABLE affiliate_conversions (
  tenant_id text NOT NULL, id text NOT NULL, link_id text NOT NULL,
  promoter_id text NOT NULL, buyer_id text NOT NULL, seller_id text NOT NULL,
  product_id text NOT NULL, order_id text NOT NULL, sale_event_id text NOT NULL,
  paid_minor bigint NOT NULL CHECK (paid_minor > 0),
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  coupon_applied boolean NOT NULL DEFAULT false,
  commission_bps integer NOT NULL CHECK (commission_bps BETWEEN 1 AND 10000),
  policy_version text NOT NULL,
  commission_minor bigint NOT NULL CHECK (commission_minor > 0 AND commission_minor <= paid_minor),
  seller_share_minor bigint NOT NULL CHECK (seller_share_minor >= 0),
  platform_share_minor bigint NOT NULL CHECK (platform_share_minor >= 0),
  refunded_minor bigint NOT NULL DEFAULT 0 CHECK (refunded_minor >= 0 AND refunded_minor <= paid_minor),
  reversed_minor bigint NOT NULL DEFAULT 0 CHECK (reversed_minor >= 0 AND reversed_minor <= commission_minor),
  finalized boolean NOT NULL DEFAULT false, held boolean NOT NULL DEFAULT false,
  rejected boolean NOT NULL DEFAULT false,
  hold_until timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, sale_event_id),
  FOREIGN KEY (tenant_id, link_id) REFERENCES affiliate_links (tenant_id, id),
  CHECK (buyer_id <> promoter_id AND buyer_id <> seller_id),
  CHECK (seller_share_minor + platform_share_minor = commission_minor),
  CHECK (NOT (finalized AND held)),
  CHECK (NOT (rejected AND finalized))
);
CREATE INDEX affiliate_conversions_promoter ON affiliate_conversions (tenant_id, promoter_id, finalized);
CREATE INDEX affiliate_conversions_seller ON affiliate_conversions (tenant_id, seller_id);

CREATE TABLE affiliate_ledger_lines (
  tenant_id text NOT NULL, seq bigint NOT NULL, conversion_id text NOT NULL,
  promoter_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('pending','finalized','reversed')),
  amount_minor bigint NOT NULL, currency text NOT NULL,
  seller_share_minor bigint NOT NULL, platform_share_minor bigint NOT NULL,
  PRIMARY KEY (tenant_id, seq),
  FOREIGN KEY (tenant_id, conversion_id) REFERENCES affiliate_conversions (tenant_id, id),
  CHECK (seller_share_minor + platform_share_minor = amount_minor),
  CHECK ((kind = 'reversed') = (amount_minor < 0))
);
CREATE TABLE affiliate_refund_events (
  tenant_id text NOT NULL, refund_event_id text NOT NULL, conversion_id text NOT NULL,
  refunded_minor bigint NOT NULL CHECK (refunded_minor > 0),
  PRIMARY KEY (tenant_id, refund_event_id),
  FOREIGN KEY (tenant_id, conversion_id) REFERENCES affiliate_conversions (tenant_id, id)
);
CREATE TABLE affiliate_events (
  tenant_id text NOT NULL, seq bigint NOT NULL, ref_id text NOT NULL,
  action text NOT NULL, actor_id text NOT NULL,
  message_bn text NOT NULL, message_en text NOT NULL,
  PRIMARY KEY (tenant_id, seq)
);
CREATE TABLE affiliate_idempotency (
  tenant_id text NOT NULL, actor_id text NOT NULL, idem_key text NOT NULL, link_id text NOT NULL,
  PRIMARY KEY (tenant_id, actor_id, idem_key)
);
ALTER TABLE affiliate_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE affiliate_links FORCE ROW LEVEL SECURITY;
ALTER TABLE affiliate_clicks ENABLE ROW LEVEL SECURITY;
ALTER TABLE affiliate_clicks FORCE ROW LEVEL SECURITY;
ALTER TABLE affiliate_conversions ENABLE ROW LEVEL SECURITY;
ALTER TABLE affiliate_conversions FORCE ROW LEVEL SECURITY;
ALTER TABLE affiliate_ledger_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE affiliate_ledger_lines FORCE ROW LEVEL SECURITY;
ALTER TABLE affiliate_refund_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE affiliate_refund_events FORCE ROW LEVEL SECURITY;
ALTER TABLE affiliate_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE affiliate_events FORCE ROW LEVEL SECURITY;
ALTER TABLE affiliate_idempotency ENABLE ROW LEVEL SECURITY;
ALTER TABLE affiliate_idempotency FORCE ROW LEVEL SECURITY;
-- Host sets app.tenant_id per request; owner/role checks stay in service
-- (and must be re-proven against real PostgreSQL before any live claim).
CREATE POLICY tenant_isolation ON affiliate_links USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON affiliate_clicks USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON affiliate_conversions USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON affiliate_ledger_lines USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON affiliate_refund_events USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON affiliate_events USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON affiliate_idempotency USING (tenant_id = current_setting('app.tenant_id', true));
