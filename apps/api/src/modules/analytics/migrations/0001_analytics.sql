-- Product analytics: pseudonymous events, tenant-isolated, no PII.
-- PostgreSQL. Mirrors validation.js / privacy.js / store.js as the contract;
-- app validation is primary, these CHECKs + RLS are the backstop.
BEGIN;

-- True if any top-level key, normalized the same way privacy.js does
-- (lowercase, separators stripped), is a known PII key.
CREATE FUNCTION analytics_has_pii_key(obj JSONB) RETURNS BOOLEAN
LANGUAGE sql IMMUTABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM jsonb_object_keys(obj) AS k
    WHERE regexp_replace(lower(k), '[^a-z0-9]', '', 'g') IN (
      'email','emailaddress','mail','phone','phonenumber','mobile','msisdn',
      'name','firstname','lastname','fullname','username','displayname',
      'address','street','streetaddress','postalcode','zipcode',
      'password','passwd','secret','token','accesstoken','refreshtoken',
      'apikey','authorization','cookie','sessiontoken',
      'ip','ipaddress','ipv4','ipv6','useragent','deviceid','deviceidentifier',
      'fingerprint','advertisingid','idfa','gaid','imei','macaddress',
      'ssn','socialsecuritynumber','nid','nationalid','passport','passportnumber',
      'dob','dateofbirth','birthdate','ageyears',
      'creditcard','cardnumber','cardno','cvv','cvc','iban','bankaccount',
      'accountnumber','routingnumber','bkashnumber','nagadnumber',
      'latitude','longitude','lat','lng','lon','gps','preciselocation',
      'photo','avatarurl','profilepicture')
  );
$$;

CREATE TABLE analytics_events (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL CHECK (tenant_id ~ '^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$'),
  name TEXT NOT NULL CHECK (name ~ '^[a-z][a-z0-9_.-]{1,63}$'),
  -- Pseudonymous ids only: opaque, never an email or phone number.
  subject_id TEXT CHECK (subject_id IS NULL OR (
    char_length(subject_id) BETWEEN 1 AND 128
    AND subject_id !~ '\s' AND subject_id !~ '@'
    AND subject_id !~ '^\+?[0-9][0-9-]{6,}$')),
  anonymous_id TEXT CHECK (anonymous_id IS NULL OR (
    char_length(anonymous_id) BETWEEN 1 AND 128
    AND anonymous_id !~ '\s' AND anonymous_id !~ '@'
    AND anonymous_id !~ '^\+?[0-9][0-9-]{6,}$')),
  session_id TEXT CHECK (session_id IS NULL OR (
    char_length(session_id) BETWEEN 1 AND 128 AND session_id !~ '\s')),
  CHECK (subject_id IS NOT NULL OR anonymous_id IS NOT NULL),
  occurred_at TIMESTAMPTZ NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  properties JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (
    jsonb_typeof(properties) = 'object' AND NOT analytics_has_pii_key(properties)),
  -- Context is an allowlist of coarse dimensions only.
  context JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (
    jsonb_typeof(context) = 'object'
    AND context - ARRAY['platform','appVersion','locale','country','channel','surface'] = '{}'::jsonb
    AND (context->>'platform' IS NULL
         OR context->>'platform' IN ('web','ios','android','api','desktop'))
    AND (context->>'country' IS NULL OR context->>'country' ~ '^[A-Z]{2}$')),
  idempotency_key TEXT CHECK (idempotency_key IS NULL OR (
    char_length(idempotency_key) BETWEEN 8 AND 128 AND idempotency_key !~ '\s')),
  seq BIGINT NOT NULL,
  UNIQUE (tenant_id, idempotency_key)
);
CREATE INDEX analytics_events_tenant_time_idx
  ON analytics_events (tenant_id, occurred_at, seq);
CREATE INDEX analytics_events_tenant_name_time_idx
  ON analytics_events (tenant_id, name, occurred_at);
CREATE INDEX analytics_events_tenant_subject_idx
  ON analytics_events (tenant_id, COALESCE(subject_id, anonymous_id), occurred_at);

CREATE TABLE analytics_opt_outs (
  tenant_id TEXT NOT NULL CHECK (tenant_id ~ '^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$'),
  identity TEXT NOT NULL CHECK (char_length(identity) BETWEEN 1 AND 128 AND identity !~ '\s'),
  opted_out_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, identity)
);

CREATE TABLE analytics_kill_switch_history (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  flag TEXT NOT NULL CHECK (flag IN ('module','ingestion','aggregation','export')),
  value BOOLEAN NOT NULL,
  actor TEXT NOT NULL,
  reason TEXT,
  CHECK (value OR reason IS NOT NULL), -- disabling requires a reason
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Tenant isolation at the database layer: the app sets app.tenant_id per
-- request/transaction; unset means no rows (fail closed), never all rows.
ALTER TABLE analytics_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE analytics_events FORCE ROW LEVEL SECURITY;
CREATE POLICY analytics_events_tenant_isolation ON analytics_events
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

ALTER TABLE analytics_opt_outs ENABLE ROW LEVEL SECURITY;
ALTER TABLE analytics_opt_outs FORCE ROW LEVEL SECURITY;
CREATE POLICY analytics_opt_outs_tenant_isolation ON analytics_opt_outs
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

COMMIT;
