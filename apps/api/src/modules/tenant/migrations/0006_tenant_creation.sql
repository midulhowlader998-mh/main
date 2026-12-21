-- Tenant 0006: atomic tenant creation (steps 36-40).
-- createTenant used to write tenant and owner membership as two calls:
-- a failure between them left an ownerless tenant squatting its slug,
-- double submits created duplicates or confusing SUBDOMAIN_TAKEN, and
-- there was no creation audit record or settings/role seed record.
-- creation/postgres-store.ts now commits tenant + owner membership +
-- tenant_settings seed + tenant_creation_requests idempotency record +
-- tenant_creation_audit_outbox row in ONE transaction; these tables are
-- that commit unit's missing pieces. Earlier migrations are NOT edited
-- (checksum drift would block applied databases).
--
-- RLS: tenant-scoped tables (tenant_settings, audit outbox) get the
-- tenant_isolation policy + FORCE like 0003. Account-scoped tables
-- (creation requests, attempts) are pre-context by nature -- no tenant
-- exists yet -- so they get RLS ENABLE+FORCE with NO app-role policy:
-- the app role fails closed on them and only the BYPASSRLS service
-- role (0003 contract) can read/write creation records. These tables
-- are never exposed to user APIs directly.
BEGIN;

-- Initial settings + role seed, one row per tenant, written in the
-- creation transaction. settings mirrors TenantSettings; role_seed is
-- the ROLE_PERMISSIONS snapshot the host mirrors into RBAC.
CREATE TABLE tenant_settings (
  tenant_id    text PRIMARY KEY
                 REFERENCES tenant_tenants(id) ON DELETE RESTRICT,
  seed_version integer NOT NULL CHECK (seed_version >= 1),
  settings     jsonb NOT NULL CHECK (jsonb_typeof(settings) = 'object'),
  role_seed    jsonb NOT NULL CHECK (jsonb_typeof(role_seed) = 'array'),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (updated_at >= created_at)
);

-- Idempotency record: one creation per (account, key), ever. The
-- fingerprint separates a true retry (replay the original result)
-- from key reuse with different data (conflict). status 'failed' /
-- 'orphaned' rows are honest failure records, never success claims;
-- completed rows must name their tenant.
CREATE TABLE tenant_creation_requests (
  account_id      text NOT NULL
                    CHECK (char_length(btrim(account_id)) > 0),
  idempotency_key text NOT NULL
                    CHECK (idempotency_key ~ '^[A-Za-z0-9_-]{16,128}$'),
  fingerprint     text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
  status          text NOT NULL
                    CHECK (status IN ('completed','failed','orphaned')),
  tenant_id       text REFERENCES tenant_tenants(id) ON DELETE RESTRICT,
  slug            text NOT NULL
                    CHECK (char_length(slug) BETWEEN 3 AND 40)
                    CHECK (slug ~ '^[a-z0-9]([a-z0-9-]{1,38}[a-z0-9])?$')
                    CHECK (slug NOT LIKE '%--%'),
  failure         text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, idempotency_key),
  CHECK (status <> 'completed' OR tenant_id IS NOT NULL),
  CHECK (status = 'completed' OR failure IS NOT NULL)
);
CREATE INDEX tenant_creation_requests_tenant_idx
  ON tenant_creation_requests (tenant_id);

-- Creation attempt log for the per-account rate limit (failures count,
-- idempotent replays do not get a row). Slug checks have their own
-- budget so availability enumeration is braked separately.
CREATE TABLE tenant_creation_attempts (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id text NOT NULL CHECK (char_length(btrim(account_id)) > 0),
  kind       text NOT NULL CHECK (kind IN ('create','slug_check')),
  outcome    text NOT NULL
               CHECK (outcome IN
                 ('attempted','completed','rejected','failed')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX tenant_creation_attempts_account_idx
  ON tenant_creation_attempts (account_id, kind, created_at);

-- Audit outbox: written in the creation transaction, so a committed
-- tenant always has its creation audit record even if the live audit
-- hook is down. Delivery to the audit module is the host's job.
CREATE TABLE tenant_creation_audit_outbox (
  id         text PRIMARY KEY,
  tenant_id  text NOT NULL
               REFERENCES tenant_tenants(id) ON DELETE RESTRICT,
  account_id text NOT NULL CHECK (char_length(btrim(account_id)) > 0),
  slug       text NOT NULL,
  kind       text NOT NULL,
  event      text NOT NULL CHECK (event = 'tenant.created'),
  created_at timestamptz NOT NULL DEFAULT now(),
  -- Host delivery marker: set when the audit module has the record.
  -- Undelivered rows are the host's retry queue, never deleted here.
  delivered_at timestamptz,
  CHECK (delivered_at IS NULL OR delivered_at >= created_at)
);
CREATE INDEX tenant_creation_audit_outbox_tenant_idx
  ON tenant_creation_audit_outbox (tenant_id, created_at);
CREATE INDEX tenant_creation_audit_outbox_undelivered_idx
  ON tenant_creation_audit_outbox (created_at)
  WHERE delivered_at IS NULL;

-- Creator history is the lifetime-cap evidence: it must never be
-- rewritten to reset the cap or reattribute a tenant.
CREATE OR REPLACE FUNCTION tenant_guard_creator_immutable()
RETURNS trigger AS $$
BEGIN
  IF NEW.created_by_account_id <> OLD.created_by_account_id THEN
    RAISE EXCEPTION 'tenant creator is immutable'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER tenant_tenants_creator_immutable
  BEFORE UPDATE OF created_by_account_id ON tenant_tenants
  FOR EACH ROW EXECUTE FUNCTION tenant_guard_creator_immutable();

ALTER TABLE tenant_settings               ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_settings               FORCE ROW LEVEL SECURITY;
ALTER TABLE tenant_creation_audit_outbox  ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_creation_audit_outbox  FORCE ROW LEVEL SECURITY;
ALTER TABLE tenant_creation_requests      ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_creation_requests      FORCE ROW LEVEL SECURITY;
ALTER TABLE tenant_creation_attempts      ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_creation_attempts      FORCE ROW LEVEL SECURITY;

-- Settings: tenant context may read and update its own seed row,
-- never insert/delete (creation writes it on the service role).
CREATE POLICY tenant_isolation_select ON tenant_settings
  FOR SELECT
  USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation_update ON tenant_settings
  FOR UPDATE
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
-- Audit outbox is append-only for the app role: read own rows, never
-- insert/update/delete (delivery marking is the service role's job).
CREATE POLICY tenant_isolation_select ON tenant_creation_audit_outbox
  FOR SELECT
  USING (tenant_id = current_setting('app.tenant_id', true));
-- tenant_creation_requests / tenant_creation_attempts: deliberately no
-- policy. Pre-context service role only; app role fails closed.
-- No GRANT/REVOKE here: role names are host wiring's contract (0003);
-- RLS above is the module-level boundary and fails closed without it.
-- Retention: attempts older than the rate window and delivered outbox
-- rows are host cleanup jobs; nothing auto-deletes creation evidence.

COMMIT;
