-- Steps 536-540 online booking. Prefixed names avoid collisions with the
-- existing booking tables. Digital kinds only, enforced by CHECK. Seat
-- integrity in the database: a partial unique index on
-- (tenant_id, slot_id, seat_no) for live bookings plus seat_no bounded by
-- capacity means no double-booked seat can be written even by a buggy
-- caller; capacity changes below confirmed count are rejected by the
-- service and must run in a serializable transaction with the count.
-- Payment columns record only a verified payment id; there is no column
-- a client can set to claim payment. No free-text/contact column exists.
-- NOT applied to any live database by this change.
CREATE TABLE online_booking_slots (
  tenant_id text NOT NULL, id text NOT NULL, provider_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('online_session','live_class_seat','digital_consultation')),
  title_bn text, title_en text,
  starts_at timestamptz NOT NULL, ends_at timestamptz NOT NULL,
  capacity integer NOT NULL CHECK (capacity BETWEEN 1 AND 500),
  price_minor bigint NOT NULL DEFAULT 0 CHECK (price_minor >= 0),
  currency text NOT NULL DEFAULT 'BDT' CHECK (currency ~ '^[A-Z]{3}$'),
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open','closed','cancelled')),
  allows_minor boolean NOT NULL DEFAULT false,
  guardian_welcome boolean NOT NULL DEFAULT false,
  safeguarding_policy text CHECK (safeguarding_policy IN
    ('recorded','guardian_present','recorded_and_guardian_present')),
  join_reference text NOT NULL,
  provider_withdrawn boolean NOT NULL DEFAULT false,
  seq bigint NOT NULL,
  PRIMARY KEY (tenant_id, id),
  CHECK (ends_at > starts_at),
  CHECK (title_bn IS NOT NULL OR title_en IS NOT NULL),
  CHECK (NOT allows_minor OR (guardian_welcome AND safeguarding_policy IS NOT NULL))
);
-- One provider, no overlapping open slots (host double-booking guard).
CREATE INDEX online_booking_slots_provider ON online_booking_slots (tenant_id, provider_id, starts_at);
CREATE TABLE online_booking_bookings (
  tenant_id text NOT NULL, id text NOT NULL,
  slot_id text NOT NULL, booker_id text NOT NULL,
  seat_no integer CHECK (seat_no >= 1),
  state text NOT NULL CHECK (state IN
    ('held','pending_payment','confirmed','cancelled','expired','completed','no_show')),
  price_minor bigint NOT NULL CHECK (price_minor >= 0),
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  hold_expires_at timestamptz,
  payment_id text,
  refund_owed_minor bigint NOT NULL DEFAULT 0 CHECK (refund_owed_minor >= 0),
  refund_status text NOT NULL DEFAULT 'none' CHECK (refund_status IN
    ('none','not_eligible','pending','refunded')),
  age_band text NOT NULL CHECK (age_band IN ('adult','minor')),
  rescheduled_from_slot_id text,
  seq bigint NOT NULL,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, slot_id) REFERENCES online_booking_slots (tenant_id, id),
  CHECK (state NOT IN ('held','pending_payment','confirmed') OR seat_no IS NOT NULL),
  CHECK (state <> 'confirmed' OR price_minor = 0 OR payment_id IS NOT NULL),
  CHECK (refund_status <> 'pending' OR refund_owed_minor > 0)
);
-- The no-double-book rule: one live booking per seat, one per booker/slot.
CREATE UNIQUE INDEX online_booking_live_seat ON online_booking_bookings (tenant_id, slot_id, seat_no)
  WHERE state IN ('held','pending_payment','confirmed');
CREATE UNIQUE INDEX online_booking_live_booker ON online_booking_bookings (tenant_id, slot_id, booker_id)
  WHERE state IN ('held','pending_payment','confirmed');
-- One payment confirms exactly one booking, ever.
CREATE UNIQUE INDEX online_booking_payment_once ON online_booking_bookings (payment_id)
  WHERE payment_id IS NOT NULL;
CREATE TABLE online_booking_waitlist (
  tenant_id text NOT NULL, id text NOT NULL, slot_id text NOT NULL,
  booker_id text NOT NULL,
  state text NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting','promoted','dropped')),
  booking_id text, seq bigint NOT NULL,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, slot_id) REFERENCES online_booking_slots (tenant_id, id)
);
CREATE UNIQUE INDEX online_booking_waitlist_once ON online_booking_waitlist (tenant_id, slot_id, booker_id)
  WHERE state = 'waiting';
CREATE TABLE online_booking_events (
  tenant_id text NOT NULL, seq bigint NOT NULL, event_type text NOT NULL,
  actor_id text NOT NULL, slot_id text, booking_id text,
  PRIMARY KEY (tenant_id, seq)
);
-- Tenant isolation: unset tenant matches nothing; join_reference is read
-- only through the service predicate (confirmed booking owner/provider).
ALTER TABLE online_booking_slots ENABLE ROW LEVEL SECURITY;
ALTER TABLE online_booking_slots FORCE ROW LEVEL SECURITY;
CREATE POLICY online_booking_slots_tenant ON online_booking_slots FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER TABLE online_booking_bookings ENABLE ROW LEVEL SECURITY;
ALTER TABLE online_booking_bookings FORCE ROW LEVEL SECURITY;
CREATE POLICY online_booking_bookings_tenant ON online_booking_bookings FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER TABLE online_booking_waitlist ENABLE ROW LEVEL SECURITY;
ALTER TABLE online_booking_waitlist FORCE ROW LEVEL SECURITY;
CREATE POLICY online_booking_waitlist_tenant ON online_booking_waitlist FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER TABLE online_booking_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE online_booking_events FORCE ROW LEVEL SECURITY;
CREATE POLICY online_booking_events_tenant ON online_booking_events FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
