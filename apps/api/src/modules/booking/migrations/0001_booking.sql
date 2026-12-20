-- Booking: online-session offering + availability/blackouts -> slots ->
-- bookings -> cancel/refund states. PostgreSQL. Mirrors service.js:
-- integer-minor price (0 = free, currency only when paid), paid booking
-- confirms only with a payment_id (exact-amount verified by the app's
-- paymentVerifier), one payment confirms exactly one booking (UNIQUE),
-- refund_amount <= price snapshot, refunded requires a refund_id (UNIQUE),
-- one live slot per offering+start, host slots cannot overlap (exclusion
-- constraint), one live booking per client+slot (partial UNIQUE).
-- Capacity (group sessions) and client-overlap cannot be expressed as plain
-- constraints: the parent MUST enforce them inside a transaction holding a
-- row/advisory lock on the slot (SELECT ... FOR UPDATE) before inserting.
BEGIN;

CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TABLE booking_offerings (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  host_id TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT,
  duration_minutes INTEGER NOT NULL CHECK (duration_minutes BETWEEN 5 AND 1440),
  price_minor BIGINT NOT NULL DEFAULT 0 CHECK (price_minor >= 0),
  currency TEXT CHECK (currency ~ '^[A-Z]{3}$'),
  capacity INTEGER NOT NULL DEFAULT 1 CHECK (capacity BETWEEN 1 AND 10000),
  buffer_minutes INTEGER NOT NULL DEFAULT 0 CHECK (buffer_minutes BETWEEN 0 AND 1440),
  min_notice_minutes INTEGER NOT NULL DEFAULT 0 CHECK (min_notice_minutes >= 0),
  max_advance_days INTEGER CHECK (max_advance_days IS NULL OR max_advance_days >= 1),
  full_refund_before_hours INTEGER NOT NULL DEFAULT 24 CHECK (full_refund_before_hours >= 0),
  partial_refund_before_hours INTEGER CHECK (partial_refund_before_hours IS NULL OR partial_refund_before_hours >= 0),
  partial_refund_percent INTEGER CHECK (partial_refund_percent IS NULL OR partial_refund_percent BETWEEN 1 AND 99),
  meeting_ref TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','archived')),
  published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((price_minor > 0) = (currency IS NOT NULL)),
  CHECK ((partial_refund_before_hours IS NULL) = (partial_refund_percent IS NULL)),
  CHECK (partial_refund_before_hours IS NULL
         OR partial_refund_before_hours < full_refund_before_hours),
  CHECK (status <> 'published' OR published_at IS NOT NULL)
);
CREATE INDEX booking_offerings_host_idx ON booking_offerings (host_id, status);

CREATE TABLE booking_availability (
  id TEXT PRIMARY KEY,
  offering_id TEXT NOT NULL REFERENCES booking_offerings(id) ON DELETE RESTRICT,
  weekday INTEGER NOT NULL CHECK (weekday BETWEEN 0 AND 6), -- 0=Sunday, local
  start_time TEXT NOT NULL CHECK (start_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  end_time TEXT NOT NULL CHECK (end_time ~ '^(([01][0-9]|2[0-3]):[0-5][0-9]|24:00)$'),
  timezone TEXT NOT NULL, -- IANA name, validated by the app
  effective_from DATE,
  effective_to DATE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (end_time > start_time),
  CHECK (effective_from IS NULL OR effective_to IS NULL OR effective_to >= effective_from)
);
CREATE INDEX booking_availability_offering_idx ON booking_availability (offering_id, weekday);

CREATE TABLE booking_blackouts (
  id TEXT PRIMARY KEY,
  offering_id TEXT NOT NULL REFERENCES booking_offerings(id) ON DELETE RESTRICT,
  date DATE NOT NULL, -- local date in the availability timezone
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (offering_id, date)
);

CREATE TABLE booking_slots (
  id TEXT PRIMARY KEY,
  offering_id TEXT NOT NULL REFERENCES booking_offerings(id) ON DELETE RESTRICT,
  host_id TEXT NOT NULL, -- denormalised from the offering for the exclusion constraint
  start_at TIMESTAMPTZ NOT NULL,
  end_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed','cancelled')),
  meeting_ref TEXT,
  cancel_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (end_at > start_at),
  -- A host cannot have two overlapping live slots (any offering).
  EXCLUDE USING gist (
    host_id WITH =,
    tstzrange(start_at, end_at) WITH &&
  ) WHERE (status <> 'cancelled')
);
CREATE UNIQUE INDEX booking_slots_offering_start_live
  ON booking_slots (offering_id, start_at) WHERE status <> 'cancelled';
CREATE INDEX booking_slots_calendar_idx ON booking_slots (offering_id, start_at) WHERE status <> 'cancelled';

CREATE TABLE booking_bookings (
  id TEXT PRIMARY KEY,
  slot_id TEXT NOT NULL REFERENCES booking_slots(id) ON DELETE RESTRICT,
  offering_id TEXT NOT NULL REFERENCES booking_offerings(id) ON DELETE RESTRICT,
  client_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN (
    'pending_payment','confirmed','cancelled_by_client','cancelled_by_host',
    'completed','no_show_client','no_show_host','expired')),
  price_minor BIGINT NOT NULL CHECK (price_minor >= 0), -- snapshot at booking
  currency TEXT CHECK (currency ~ '^[A-Z]{3}$'),
  full_refund_before_hours INTEGER NOT NULL CHECK (full_refund_before_hours >= 0), -- policy snapshot
  partial_refund_before_hours INTEGER,
  partial_refund_percent INTEGER CHECK (partial_refund_percent IS NULL OR partial_refund_percent BETWEEN 1 AND 99),
  payment_id TEXT UNIQUE, -- one payment confirms exactly one booking, ever
  paid_at TIMESTAMPTZ,
  hold_expires_at TIMESTAMPTZ,
  refund_status TEXT NOT NULL DEFAULT 'none'
    CHECK (refund_status IN ('none','not_eligible','pending','failed','refunded')),
  refund_amount_minor BIGINT NOT NULL DEFAULT 0 CHECK (refund_amount_minor >= 0),
  refund_id TEXT UNIQUE, -- one refund settles exactly one booking, ever
  refunded_at TIMESTAMPTZ,
  refund_reason TEXT,
  cancelled_at TIMESTAMPTZ,
  cancel_reason TEXT,
  idempotency_key TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((price_minor > 0) = (currency IS NOT NULL)),
  CHECK ((partial_refund_before_hours IS NULL) = (partial_refund_percent IS NULL)),
  -- Paid + confirmed/completed/no-show means a verified payment exists.
  CHECK (price_minor = 0 OR status NOT IN ('confirmed','completed','no_show_client','no_show_host')
         OR payment_id IS NOT NULL),
  CHECK (status <> 'pending_payment' OR hold_expires_at IS NOT NULL),
  CHECK (refund_amount_minor <= price_minor),
  CHECK (refund_status NOT IN ('pending','failed','refunded') OR refund_amount_minor > 0),
  CHECK (refund_status <> 'refunded' OR (refund_id IS NOT NULL AND refunded_at IS NOT NULL)),
  CHECK (status NOT IN ('cancelled_by_client','cancelled_by_host') OR cancelled_at IS NOT NULL)
);
CREATE UNIQUE INDEX booking_bookings_client_slot_live
  ON booking_bookings (client_id, slot_id) WHERE status IN ('pending_payment','confirmed');
CREATE UNIQUE INDEX booking_bookings_idempotency
  ON booking_bookings (client_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX booking_bookings_slot_idx ON booking_bookings (slot_id, status);
CREATE INDEX booking_bookings_client_idx ON booking_bookings (client_id, created_at);
CREATE INDEX booking_bookings_refund_pending_idx
  ON booking_bookings (refund_status) WHERE refund_status IN ('pending','failed');

CREATE TABLE booking_audit_log (
  id TEXT PRIMARY KEY,
  action TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX booking_audit_entity_idx ON booking_audit_log (entity_id, created_at);

COMMIT;
