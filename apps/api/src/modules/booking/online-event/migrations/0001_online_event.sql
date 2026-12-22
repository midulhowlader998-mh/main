-- Steps 546-550 online event. Prefixed names avoid collisions with the
-- existing booking tables. Digital kinds only, enforced by CHECK; there
-- is no venue/address/contact column anywhere. Seat integrity in the
-- database: a partial unique index on (tenant_id, event_id, seat_no)
-- for live registrations plus one live registration per person/event
-- means no double-booked seat can be written even by a buggy caller;
-- capacity changes below the live count are rejected by the service and
-- must run in a serializable transaction with the count. Payment columns
-- record only a verified payment id; no client-settable paid flag
-- exists. Join tokens are stored per registration and read only through
-- the service predicate (confirmed owner). NOT applied to any live
-- database by this change.
CREATE TABLE online_event_events (
  tenant_id text NOT NULL, id text NOT NULL, organizer_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('webinar','online_workshop','live_class','online_conference')),
  slug text NOT NULL CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  title_bn text, title_en text, description_bn text, description_en text,
  capacity integer NOT NULL CHECK (capacity BETWEEN 1 AND 10000),
  price_minor bigint NOT NULL DEFAULT 0 CHECK (price_minor >= 0),
  currency text NOT NULL DEFAULT 'BDT' CHECK (currency ~ '^[A-Z]{3}$'),
  state text NOT NULL DEFAULT 'draft' CHECK (state IN ('draft','open','closed','cancelled')),
  allows_minor boolean NOT NULL DEFAULT false,
  guardian_welcome boolean NOT NULL DEFAULT false,
  safeguarding_policy text CHECK (safeguarding_policy IN
    ('recorded','guardian_present','recorded_and_guardian_present')),
  chat_policy text CHECK (chat_policy IN ('moderated_public','disabled')),
  organizer_suspended boolean NOT NULL DEFAULT false,
  details_version integer NOT NULL DEFAULT 1,
  seq bigint NOT NULL,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, slug),
  CHECK (title_bn IS NOT NULL OR title_en IS NOT NULL),
  CHECK (NOT allows_minor OR (guardian_welcome AND safeguarding_policy IS NOT NULL AND chat_policy IS NOT NULL))
);
CREATE TABLE online_event_sessions (
  tenant_id text NOT NULL, event_id text NOT NULL, id text NOT NULL,
  title_bn text, title_en text,
  starts_at timestamptz NOT NULL, ends_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, event_id, id),
  FOREIGN KEY (tenant_id, event_id) REFERENCES online_event_events (tenant_id, id),
  CHECK (ends_at > starts_at)
);
CREATE TABLE online_event_registrations (
  tenant_id text NOT NULL, id text NOT NULL,
  event_id text NOT NULL, registrant_id text NOT NULL,
  seat_no integer CHECK (seat_no >= 1),
  state text NOT NULL CHECK (state IN
    ('held','pending_payment','confirmed','cancelled','expired')),
  price_minor bigint NOT NULL CHECK (price_minor >= 0),
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  hold_expires_at timestamptz,
  payment_id text,
  refund_owed_minor bigint NOT NULL DEFAULT 0 CHECK (refund_owed_minor >= 0),
  refund_status text NOT NULL DEFAULT 'none' CHECK (refund_status IN
    ('none','not_eligible','pending','refunded')),
  age_band text NOT NULL CHECK (age_band IN ('adult','minor')),
  join_token text,
  join_revoked boolean NOT NULL DEFAULT false,
  acknowledgement_required boolean NOT NULL DEFAULT false,
  seq bigint NOT NULL,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, event_id) REFERENCES online_event_events (tenant_id, id),
  CHECK (state NOT IN ('held','pending_payment','confirmed') OR seat_no IS NOT NULL),
  CHECK (state <> 'confirmed' OR price_minor = 0 OR payment_id IS NOT NULL),
  CHECK (state = 'confirmed' OR join_token IS NULL),
  CHECK (refund_status <> 'pending' OR refund_owed_minor > 0)
);
-- The no-double-book rules: one live registration per seat and per person.
CREATE UNIQUE INDEX online_event_live_seat ON online_event_registrations (tenant_id, event_id, seat_no)
  WHERE state IN ('held','pending_payment','confirmed');
CREATE UNIQUE INDEX online_event_live_registrant ON online_event_registrations (tenant_id, event_id, registrant_id)
  WHERE state IN ('held','pending_payment','confirmed');
-- One payment confirms exactly one registration, ever.
CREATE UNIQUE INDEX online_event_payment_once ON online_event_registrations (payment_id)
  WHERE payment_id IS NOT NULL;
CREATE UNIQUE INDEX online_event_join_token_once ON online_event_registrations (join_token)
  WHERE join_token IS NOT NULL;
CREATE TABLE online_event_waitlist (
  tenant_id text NOT NULL, id text NOT NULL, event_id text NOT NULL,
  registrant_id text NOT NULL,
  state text NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting','promoted','dropped')),
  registration_id text, seq bigint NOT NULL,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, event_id) REFERENCES online_event_events (tenant_id, id)
);
CREATE UNIQUE INDEX online_event_waitlist_once ON online_event_waitlist (tenant_id, event_id, registrant_id)
  WHERE state = 'waiting';
CREATE TABLE online_event_attendance (
  tenant_id text NOT NULL, id text NOT NULL, event_id text NOT NULL,
  session_id text NOT NULL, registration_id text NOT NULL, registrant_id text NOT NULL,
  seq bigint NOT NULL,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, event_id) REFERENCES online_event_events (tenant_id, id),
  UNIQUE (tenant_id, registration_id, session_id)
);
CREATE TABLE online_event_audit (
  tenant_id text NOT NULL, seq bigint NOT NULL, event_type text NOT NULL,
  actor_id text NOT NULL, event_id text, registration_id text,
  PRIMARY KEY (tenant_id, seq)
);
-- Tenant isolation: unset tenant matches nothing.
ALTER TABLE online_event_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE online_event_events FORCE ROW LEVEL SECURITY;
CREATE POLICY online_event_events_tenant ON online_event_events FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER TABLE online_event_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE online_event_sessions FORCE ROW LEVEL SECURITY;
CREATE POLICY online_event_sessions_tenant ON online_event_sessions FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER TABLE online_event_registrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE online_event_registrations FORCE ROW LEVEL SECURITY;
CREATE POLICY online_event_registrations_tenant ON online_event_registrations FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER TABLE online_event_waitlist ENABLE ROW LEVEL SECURITY;
ALTER TABLE online_event_waitlist FORCE ROW LEVEL SECURITY;
CREATE POLICY online_event_waitlist_tenant ON online_event_waitlist FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER TABLE online_event_attendance ENABLE ROW LEVEL SECURITY;
ALTER TABLE online_event_attendance FORCE ROW LEVEL SECURITY;
CREATE POLICY online_event_attendance_tenant ON online_event_attendance FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER TABLE online_event_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE online_event_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY online_event_audit_tenant ON online_event_audit FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
