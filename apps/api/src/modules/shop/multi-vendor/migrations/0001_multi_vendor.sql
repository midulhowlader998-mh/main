-- Multi-vendor marketplace (steps 526-530): shop_vendor_applications,
-- shop_vendors, shop_vendor_listings, shop_vendor_sales,
-- shop_vendor_refunds, shop_vendor_payouts, shop_vendor_audit.
-- Prefixed: shop core beside this submodule owns its own tables.
-- Vendor isolation in SQL: every row carries tenant_id, sales/refunds/
-- payouts carry vendor_id, and composite foreign keys make a row that
-- points at another tenant's vendor impossible to insert. Commission
-- rows exist only for verified paid orders (service verifies via the
-- order port and matches totals); UNIQUE(tenant_id, order_id,
-- vendor_id) makes a second commission for the same vendor group
-- impossible, and the rate is snapshotted on the sale row. Balances
-- are recomputed from sale/refund/payout rows — there is no mutable
-- balance column to drift. Payout rows are created only when a payout
-- port is bound; the Coordinator's wiring must reserve with a
-- conditional check inside one transaction so concurrent payouts
-- cannot spend the same verified balance twice.
-- RLS forced, no permissive policy here.
-- NOT YET RUN against a live PostgreSQL in this workspace.
BEGIN;
CREATE TABLE shop_vendor_applications(
 id UUID PRIMARY KEY, tenant_id TEXT NOT NULL, account_id TEXT NOT NULL,
 store_name TEXT NOT NULL CHECK(char_length(store_name) BETWEEN 2 AND 80),
 slug TEXT NOT NULL CHECK(slug ~ '^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$'),
 description TEXT NOT NULL DEFAULT '' CHECK(char_length(description)<=1000),
 categories TEXT[] NOT NULL DEFAULT '{}',
 status TEXT NOT NULL DEFAULT 'pending'
   CHECK(status IN ('pending','approved','rejected')),
 decision_reason_code TEXT,
 vendor_id UUID,
 UNIQUE(tenant_id,id));
CREATE UNIQUE INDEX shop_vendor_applications_pending_slug_idx
 ON shop_vendor_applications(tenant_id,slug) WHERE status='pending';
CREATE UNIQUE INDEX shop_vendor_applications_pending_account_idx
 ON shop_vendor_applications(tenant_id,account_id) WHERE status='pending';
CREATE TABLE shop_vendors(
 id UUID PRIMARY KEY, tenant_id TEXT NOT NULL, account_id TEXT NOT NULL,
 application_id UUID NOT NULL,
 store_name TEXT NOT NULL, slug TEXT NOT NULL
   CHECK(slug ~ '^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$'),
 description TEXT NOT NULL DEFAULT '', categories TEXT[] NOT NULL DEFAULT '{}',
 status TEXT NOT NULL DEFAULT 'approved'
   CHECK(status IN ('approved','suspended')),
 commission_bps INT NOT NULL CHECK(commission_bps BETWEEN 0 AND 5000),
 UNIQUE(tenant_id,id), UNIQUE(tenant_id,slug), UNIQUE(tenant_id,account_id),
 FOREIGN KEY(tenant_id,application_id)
   REFERENCES shop_vendor_applications(tenant_id,id));
CREATE TABLE shop_vendor_listings(
 id UUID PRIMARY KEY, tenant_id TEXT NOT NULL, vendor_id UUID NOT NULL,
 title TEXT NOT NULL CHECK(char_length(title) BETWEEN 2 AND 160),
 kind TEXT NOT NULL
   CHECK(kind IN ('physical','digital','course','ebook','theme','service')),
 price_minor BIGINT NOT NULL CHECK(price_minor>=0),
 currency TEXT NOT NULL CHECK(currency ~ '^[A-Z]{3}$'),
 active BOOLEAN NOT NULL DEFAULT TRUE,
 UNIQUE(tenant_id,id),
 FOREIGN KEY(tenant_id,vendor_id) REFERENCES shop_vendors(tenant_id,id));
CREATE INDEX shop_vendor_listings_vendor_idx
 ON shop_vendor_listings(tenant_id,vendor_id,active);
CREATE TABLE shop_vendor_sales(
 id UUID PRIMARY KEY, tenant_id TEXT NOT NULL, order_id TEXT NOT NULL,
 vendor_id UUID NOT NULL, buyer_id TEXT NOT NULL,
 currency TEXT NOT NULL CHECK(currency ~ '^[A-Z]{3}$'),
 gross_minor BIGINT NOT NULL CHECK(gross_minor>=0),
 commission_bps INT NOT NULL CHECK(commission_bps BETWEEN 0 AND 5000),
 commission_minor BIGINT NOT NULL CHECK(commission_minor>=0),
 net_minor BIGINT NOT NULL CHECK(net_minor>=0),
 refunded_minor BIGINT NOT NULL DEFAULT 0
   CHECK(refunded_minor>=0 AND refunded_minor<=gross_minor),
 commission_reversed_minor BIGINT NOT NULL DEFAULT 0
   CHECK(commission_reversed_minor>=0
     AND commission_reversed_minor<=commission_minor),
 items JSONB NOT NULL, fingerprint TEXT NOT NULL,
 CHECK(gross_minor-commission_minor=net_minor),
 CHECK(buyer_id<>''),
 UNIQUE(tenant_id,id), UNIQUE(tenant_id,order_id,vendor_id),
 FOREIGN KEY(tenant_id,vendor_id) REFERENCES shop_vendors(tenant_id,id));
CREATE INDEX shop_vendor_sales_vendor_idx
 ON shop_vendor_sales(tenant_id,vendor_id,currency);
CREATE TABLE shop_vendor_refunds(
 id UUID PRIMARY KEY, tenant_id TEXT NOT NULL, refund_id TEXT NOT NULL,
 order_id TEXT NOT NULL, vendor_id UUID NOT NULL,
 currency TEXT NOT NULL CHECK(currency ~ '^[A-Z]{3}$'),
 refunded_minor BIGINT NOT NULL CHECK(refunded_minor>0),
 commission_reversed_minor BIGINT NOT NULL CHECK(commission_reversed_minor>=0),
 net_reversed_minor BIGINT NOT NULL CHECK(net_reversed_minor>=0),
 fingerprint TEXT NOT NULL,
 CHECK(refunded_minor-commission_reversed_minor=net_reversed_minor),
 UNIQUE(tenant_id,id), UNIQUE(tenant_id,refund_id),
 FOREIGN KEY(tenant_id,vendor_id) REFERENCES shop_vendors(tenant_id,id),
 FOREIGN KEY(tenant_id,order_id,vendor_id)
   REFERENCES shop_vendor_sales(tenant_id,order_id,vendor_id));
CREATE TABLE shop_vendor_payouts(
 id UUID PRIMARY KEY, tenant_id TEXT NOT NULL, vendor_id UUID NOT NULL,
 amount_minor BIGINT NOT NULL CHECK(amount_minor>0),
 currency TEXT NOT NULL CHECK(currency ~ '^[A-Z]{3}$'),
 status TEXT NOT NULL CHECK(status IN ('processing','paid','failed')),
 provider_ref TEXT, idempotency_key TEXT NOT NULL, fingerprint TEXT NOT NULL,
 UNIQUE(tenant_id,id), UNIQUE(tenant_id,vendor_id,idempotency_key),
 FOREIGN KEY(tenant_id,vendor_id) REFERENCES shop_vendors(tenant_id,id));
CREATE INDEX shop_vendor_payouts_vendor_idx
 ON shop_vendor_payouts(tenant_id,vendor_id,currency,status);
CREATE TABLE shop_vendor_audit(
 id UUID PRIMARY KEY, seq BIGINT NOT NULL, tenant_id TEXT NOT NULL,
 actor_id TEXT NOT NULL, role TEXT NOT NULL, action TEXT NOT NULL,
 subject_id TEXT, detail JSONB NOT NULL DEFAULT '{}'::jsonb,
 message_bn TEXT NOT NULL, message_en TEXT NOT NULL,
 UNIQUE(tenant_id,id), UNIQUE(tenant_id,seq));
CREATE INDEX shop_vendor_audit_tenant_idx
 ON shop_vendor_audit(tenant_id,seq);
ALTER TABLE shop_vendor_applications ENABLE ROW LEVEL SECURITY;
ALTER TABLE shop_vendor_applications FORCE ROW LEVEL SECURITY;
ALTER TABLE shop_vendors ENABLE ROW LEVEL SECURITY;
ALTER TABLE shop_vendors FORCE ROW LEVEL SECURITY;
ALTER TABLE shop_vendor_listings ENABLE ROW LEVEL SECURITY;
ALTER TABLE shop_vendor_listings FORCE ROW LEVEL SECURITY;
ALTER TABLE shop_vendor_sales ENABLE ROW LEVEL SECURITY;
ALTER TABLE shop_vendor_sales FORCE ROW LEVEL SECURITY;
ALTER TABLE shop_vendor_refunds ENABLE ROW LEVEL SECURITY;
ALTER TABLE shop_vendor_refunds FORCE ROW LEVEL SECURITY;
ALTER TABLE shop_vendor_payouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE shop_vendor_payouts FORCE ROW LEVEL SECURITY;
ALTER TABLE shop_vendor_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE shop_vendor_audit FORCE ROW LEVEL SECURITY;
COMMIT;
