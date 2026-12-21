-- Coupon (steps 471-475): shop_coupons, shop_coupon_redemptions,
-- shop_coupon_audit, shop_coupon_attempts. Prefixed: shop core and
-- checkout beside this submodule own their own coupon tables.
-- Redemption rows exist only for paid orders (service verifies via
-- the order port and matches totals); unique (tenant, order) makes a
-- second redemption impossible, and the Coordinator's wiring must
-- increment redeemed_count with a conditional UPDATE
-- (... WHERE redeemed_count < max_redemptions) in the same
-- transaction as the redemption insert, so the last use cannot be
-- taken twice. RLS forced, no permissive policy here.
-- NOT YET RUN against a live PostgreSQL in this workspace.
BEGIN;
CREATE TABLE shop_coupons(
 id UUID PRIMARY KEY, tenant_id TEXT NOT NULL,
 owner_type TEXT NOT NULL CHECK(owner_type IN ('seller','platform')),
 owner_id TEXT NOT NULL,
 code TEXT NOT NULL CHECK(code ~ '^[A-Z0-9][A-Z0-9_-]{2,39}$'),
 kind TEXT NOT NULL CHECK(kind IN ('percent','fixed')),
 percent INT CHECK(percent BETWEEN 1 AND 100),
 amount_minor BIGINT CHECK(amount_minor>0),
 currency TEXT NOT NULL CHECK(currency ~ '^[A-Z]{3}$'),
 max_discount_minor BIGINT CHECK(max_discount_minor>0),
 min_subtotal_minor BIGINT NOT NULL DEFAULT 0 CHECK(min_subtotal_minor>=0),
 product_ids TEXT[] NOT NULL DEFAULT '{}',
 category_ids TEXT[] NOT NULL DEFAULT '{}',
 max_redemptions INT NOT NULL CHECK(max_redemptions>=1),
 per_buyer_limit INT NOT NULL DEFAULT 1 CHECK(per_buyer_limit>=1),
 redeemed_count INT NOT NULL DEFAULT 0
   CHECK(redeemed_count>=0 AND redeemed_count<=max_redemptions),
 bearer TEXT NOT NULL CHECK(bearer IN ('seller','platform','shared')),
 platform_share_percent INT NOT NULL CHECK(platform_share_percent BETWEEN 0 AND 100),
 starts_at TIMESTAMPTZ NOT NULL, expires_at TIMESTAMPTZ NOT NULL,
 active BOOLEAN NOT NULL DEFAULT TRUE,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 CHECK((kind='percent')=(percent IS NOT NULL)),
 CHECK((kind='fixed')=(amount_minor IS NOT NULL)),
 CHECK(expires_at>starts_at),
 CHECK(owner_type<>'seller' OR bearer='seller'),
 CHECK(bearer<>'shared' OR platform_share_percent BETWEEN 1 AND 99),
 UNIQUE(tenant_id,id), UNIQUE(tenant_id,code));
CREATE TABLE shop_coupon_redemptions(
 id UUID PRIMARY KEY, tenant_id TEXT NOT NULL, coupon_id UUID NOT NULL,
 order_id TEXT NOT NULL, buyer_id TEXT NOT NULL,
 currency TEXT NOT NULL CHECK(currency ~ '^[A-Z]{3}$'),
 subtotal_minor BIGINT NOT NULL CHECK(subtotal_minor>=0),
 eligible_minor BIGINT NOT NULL CHECK(eligible_minor>=0),
 discount_minor BIGINT NOT NULL CHECK(discount_minor>0),
 total_minor BIGINT NOT NULL CHECK(total_minor>=0),
 paid_minor BIGINT NOT NULL CHECK(paid_minor>=0),
 bearer TEXT NOT NULL CHECK(bearer IN ('seller','platform','shared')),
 snapshot JSONB NOT NULL,
 status TEXT NOT NULL DEFAULT 'redeemed' CHECK(status IN ('redeemed','restored')),
 refunded_minor BIGINT NOT NULL DEFAULT 0 CHECK(refunded_minor>=0),
 discount_reversed_minor BIGINT NOT NULL DEFAULT 0
   CHECK(discount_reversed_minor>=0 AND discount_reversed_minor<=discount_minor),
 ledger_state TEXT NOT NULL DEFAULT 'not_posted'
   CHECK(ledger_state IN ('not_posted','posted','post_failed')),
 at TIMESTAMPTZ NOT NULL DEFAULT now(),
 CHECK(subtotal_minor-discount_minor=total_minor),
 CHECK(paid_minor=total_minor),
 UNIQUE(tenant_id,id), UNIQUE(tenant_id,order_id),
 FOREIGN KEY(tenant_id,coupon_id) REFERENCES shop_coupons(tenant_id,id));
CREATE INDEX shop_coupon_redemptions_buyer_idx
 ON shop_coupon_redemptions(tenant_id,coupon_id,buyer_id,status);
CREATE TABLE shop_coupon_audit(
 id UUID PRIMARY KEY, tenant_id TEXT NOT NULL, coupon_id UUID,
 actor_id TEXT NOT NULL, role TEXT NOT NULL, action TEXT NOT NULL,
 detail JSONB NOT NULL DEFAULT '{}'::jsonb,
 message_bn TEXT NOT NULL, message_en TEXT NOT NULL,
 at TIMESTAMPTZ NOT NULL DEFAULT now(),
 UNIQUE(tenant_id,id),
 FOREIGN KEY(tenant_id,coupon_id) REFERENCES shop_coupons(tenant_id,id));
CREATE TABLE shop_coupon_attempts(
 tenant_id TEXT NOT NULL, account_id TEXT NOT NULL,
 at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE INDEX shop_coupon_attempts_idx
 ON shop_coupon_attempts(tenant_id,account_id,at);
ALTER TABLE shop_coupons ENABLE ROW LEVEL SECURITY;
ALTER TABLE shop_coupons FORCE ROW LEVEL SECURITY;
ALTER TABLE shop_coupon_redemptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE shop_coupon_redemptions FORCE ROW LEVEL SECURITY;
ALTER TABLE shop_coupon_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE shop_coupon_audit FORCE ROW LEVEL SECURITY;
ALTER TABLE shop_coupon_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE shop_coupon_attempts FORCE ROW LEVEL SECURITY;
COMMIT;
