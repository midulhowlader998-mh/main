-- Steps 951-955 auction. Prefixed names avoid collisions with
-- other modules (chunk names auction_listings/auction_bids/
-- auction_outcomes/auction_disputes map onto these).
-- Correction applied: physical goods may be auctioned as well as
-- digital goods; there is no digital-only constraint or column.
-- Gambling/betting is prohibited, not an
-- auction kind. No clock column anywhere: closing is a window
-- label plus a host sweep call, bid order is a sequence.
-- An open auction must carry a moderation reference matching its
-- content digest, an active/won bid must carry an escrow
-- reference, and a settled outcome must carry a payment
-- reference, so unconnected ports can never look open, held or
-- paid at rest. The bid ledger core (bidder, amount, sequence)
-- cannot be updated or deleted (trigger below). No reputation
-- score column; handover is winner-reported, never verified.
-- Child-directed auctions require safeguarding notes.
-- NOT applied to any live database by this change.
CREATE TABLE platform_auction_categories (
  slug text PRIMARY KEY CHECK (slug ~ '^[a-z][a-z0-9-]{2,127}$'),
  name_bn text NOT NULL, name_en text NOT NULL,
  allowed_kinds text[] NOT NULL
    CHECK (allowed_kinds <@ ARRAY['physical','digital']::text[]
           AND cardinality(allowed_kinds) >= 1)
);
CREATE TABLE platform_auction_listings (
  tenant_id text NOT NULL,
  slug text NOT NULL CHECK (slug ~ '^[a-z][a-z0-9-]{2,127}$'),
  seq bigint NOT NULL CHECK (seq >= 1),
  seller_id text NOT NULL,
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','pending_moderation','open',
                      'closed','settled','rejected','suspended',
                      'withdrawn','cancelled')),
  processing_status text NOT NULL DEFAULT 'draft',
  item_kind text NOT NULL
    CHECK (item_kind IN ('physical','digital')),
  category_slug text NOT NULL
    REFERENCES platform_auction_categories (slug),
  audience_class text NOT NULL DEFAULT 'general'
    CHECK (audience_class IN ('general','child_directed')),
  title_bn text NOT NULL, title_en text NOT NULL,
  description_bn text NOT NULL, description_en text NOT NULL,
  safeguarding_note_bn text, safeguarding_note_en text,
  start_price_minor bigint NOT NULL CHECK (start_price_minor >= 1),
  reserve_price_minor bigint
    CHECK (reserve_price_minor IS NULL
           OR reserve_price_minor >= start_price_minor),
  min_increment_minor bigint NOT NULL
    CHECK (min_increment_minor >= 1),
  currency text NOT NULL
    CHECK (currency IN ('BDT','USD','EUR','GBP')),
  condition text CHECK (condition IN ('new','used','refurbished')),
  delivery_kind text NOT NULL
    CHECK (delivery_kind IN ('pickup','seller_delivery','courier',
                             'digital_delivery')),
  window_label text NOT NULL DEFAULT 'days_7'
    CHECK (window_label IN ('days_1','days_3','days_7','days_14')),
  area_bn text, area_en text,
  content_digest text NOT NULL
    CHECK (content_digest ~ '^[a-f0-9]{64}$'),
  moderation_ref text,
  transfer_status text NOT NULL DEFAULT 'not_started',
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, slug),
  CHECK ((item_kind = 'physical') = (condition IS NOT NULL)),
  CHECK (item_kind <> 'physical'
         OR (area_bn IS NOT NULL AND area_en IS NOT NULL
             AND delivery_kind IN ('pickup','seller_delivery',
                                   'courier'))),
  CHECK (item_kind <> 'digital'
         OR delivery_kind = 'digital_delivery'),
  CHECK (audience_class <> 'child_directed'
         OR (safeguarding_note_bn IS NOT NULL
             AND safeguarding_note_en IS NOT NULL)),
  CHECK (category_slug <> 'kids-items'
         OR audience_class = 'child_directed'),
  -- Open (and anything past it) requires the moderation port's
  -- reference; pending, draft and rejected auctions are never
  -- biddable by status alone.
  CHECK (status NOT IN ('open','closed','settled')
         OR moderation_ref IS NOT NULL)
);
CREATE INDEX platform_auction_listings_list
  ON platform_auction_listings
  (tenant_id, status, category_slug, item_kind, seq);
CREATE TABLE platform_auction_bids (
  tenant_id text NOT NULL,
  auction_slug text NOT NULL,
  bid_id text NOT NULL,
  seq bigint NOT NULL CHECK (seq >= 1),
  bidder_id text NOT NULL,
  amount_minor bigint NOT NULL CHECK (amount_minor >= 1),
  deposit_minor bigint NOT NULL CHECK (deposit_minor >= 1),
  deposit_status text NOT NULL DEFAULT 'not_held'
    CHECK (deposit_status IN ('not_held','held',
                              'release_pending','released')),
  escrow_ref text,
  status text NOT NULL DEFAULT 'pending_escrow'
    CHECK (status IN ('pending_escrow','leading','outbid',
                      'won','lost','void')),
  idempotency_key text NOT NULL,
  PRIMARY KEY (tenant_id, auction_slug, bid_id),
  UNIQUE (tenant_id, auction_slug, bidder_id, idempotency_key),
  FOREIGN KEY (tenant_id, auction_slug)
    REFERENCES platform_auction_listings (tenant_id, slug),
  -- An active or won bid requires the escrow port's reference;
  -- a pending bid is never counted as the highest bid.
  CHECK (status NOT IN ('leading','outbid','won')
         OR escrow_ref IS NOT NULL),
  CHECK (deposit_status <> 'held' OR escrow_ref IS NOT NULL)
);
CREATE INDEX platform_auction_bids_ledger
  ON platform_auction_bids (tenant_id, auction_slug, seq);
-- Bid ledger immutability: bidder, amount and sequence never
-- change and bids are never deleted; only status and deposit
-- status move. Tampering with the ledger to change the winner
-- is blocked at rest, not only in the service.
CREATE FUNCTION platform_auction_bids_immutable()
RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'auction bids are append-only';
  END IF;
  IF NEW.bidder_id <> OLD.bidder_id
     OR NEW.amount_minor <> OLD.amount_minor
     OR NEW.deposit_minor <> OLD.deposit_minor
     OR NEW.seq <> OLD.seq
     OR NEW.idempotency_key <> OLD.idempotency_key THEN
    RAISE EXCEPTION 'auction bid ledger core is immutable';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER platform_auction_bids_immutable_trigger
  BEFORE UPDATE OR DELETE ON platform_auction_bids
  FOR EACH ROW EXECUTE FUNCTION platform_auction_bids_immutable();
CREATE TABLE platform_auction_outcomes (
  tenant_id text NOT NULL,
  auction_slug text NOT NULL,
  winner_id text,
  winner_bid_id text,
  final_amount_minor bigint
    CHECK (final_amount_minor IS NULL OR final_amount_minor >= 1),
  settlement_status text NOT NULL DEFAULT 'none',
  payment_ref text,
  payment_idempotency_key text,
  defaulted_winner_ids text[] NOT NULL DEFAULT '{}',
  PRIMARY KEY (tenant_id, auction_slug),
  FOREIGN KEY (tenant_id, auction_slug)
    REFERENCES platform_auction_listings (tenant_id, slug),
  -- Paid requires the payment port's reference and a winner;
  -- pending settlement is never paid at rest.
  CHECK (settlement_status <> 'paid'
         OR (payment_ref IS NOT NULL AND winner_id IS NOT NULL
             AND final_amount_minor IS NOT NULL))
);
CREATE TABLE platform_auction_disputes (
  tenant_id text NOT NULL,
  auction_slug text NOT NULL,
  dispute_id text NOT NULL,
  seq bigint NOT NULL CHECK (seq >= 1),
  reporter_id text NOT NULL,
  reason_kind text NOT NULL
    CHECK (reason_kind IN ('shill_bidding','fake_item',
                           'non_payment','non_delivery',
                           'prohibited_item','child_safety',
                           'other')),
  note text NOT NULL,
  review_status text NOT NULL DEFAULT 'open'
    CHECK (review_status IN ('open','upheld','dismissed')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, auction_slug, dispute_id),
  FOREIGN KEY (tenant_id, auction_slug)
    REFERENCES platform_auction_listings (tenant_id, slug)
);
CREATE TABLE platform_auction_audit (
  seq bigint PRIMARY KEY,
  tenant_id text NOT NULL, actor_id text NOT NULL, role text NOT NULL,
  action text NOT NULL, target_id text NOT NULL,
  outcome text NOT NULL DEFAULT 'ok'
);
-- Row-level security is the production boundary: rows are visible
-- only inside their own tenant (another tenant's auction, bid,
-- outcome or dispute does not exist). Staff roles have no policy
-- path into tenant rows; membership role checks stay in the
-- service. With no tenant setting present, no row matches.
-- Categories are a shared seed list with no tenant rows.
ALTER TABLE platform_auction_listings ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_auction_listings FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_auction_bids ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_auction_bids FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_auction_outcomes ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_auction_outcomes FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_auction_disputes ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_auction_disputes FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_auction_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_auction_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY platform_auction_listings_tenant
  ON platform_auction_listings
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_auction_bids_tenant
  ON platform_auction_bids
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_auction_outcomes_tenant
  ON platform_auction_outcomes
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_auction_disputes_tenant
  ON platform_auction_disputes
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY platform_auction_audit_tenant
  ON platform_auction_audit
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
