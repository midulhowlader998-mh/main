-- Audit module: append-only, hash-chained audit log (one chain per tenant).
-- The application computes hashes over canonical JSON (hash.js); the
-- database enforces append-only, chain shape, tenant isolation and
-- redaction backstops. Run as the schema owner; the app connects as a
-- separate role with only INSERT/SELECT (see grants note at the bottom).
BEGIN;

CREATE TABLE audit_entries (
  tenant_id       TEXT NOT NULL CHECK (tenant_id ~ '^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$'),
  seq             BIGINT NOT NULL CHECK (seq >= 1),
  id              TEXT NOT NULL,
  version         INT NOT NULL DEFAULT 1 CHECK (version >= 1),
  prev_hash       TEXT NOT NULL CHECK (prev_hash ~ '^[0-9a-f]{64}$'),
  hash            TEXT NOT NULL CHECK (hash ~ '^[0-9a-f]{64}$'),
  actor_id        TEXT NOT NULL CHECK (char_length(actor_id) BETWEEN 1 AND 128 AND actor_id !~ '\s' AND actor_id !~ '@'),
  actor_type      TEXT NOT NULL CHECK (actor_type IN ('user','admin','system','service','api_key')),
  action          TEXT NOT NULL CHECK (action ~ '^[a-z][a-z0-9_]{0,31}(\.[a-z][a-z0-9_]{0,31}){1,4}$'),
  resource_type   TEXT NOT NULL CHECK (resource_type ~ '^[a-z][a-z0-9_-]{0,63}$'),
  resource_id     TEXT CHECK (resource_id IS NULL OR (char_length(resource_id) BETWEEN 1 AND 128 AND resource_id !~ '\s' AND resource_id !~ '@')),
  outcome         TEXT NOT NULL CHECK (outcome IN ('success','failure','denied')),
  occurred_at     TIMESTAMPTZ NOT NULL,
  recorded_at     TIMESTAMPTZ NOT NULL,
  metadata        JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata) = 'object'),
  changes         JSONB CHECK (changes IS NULL OR jsonb_typeof(changes) = 'object'),
  context         JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(context) = 'object'),
  redacted_paths  TEXT[] NOT NULL DEFAULT '{}',
  idempotency_key TEXT CHECK (idempotency_key IS NULL OR char_length(idempotency_key) BETWEEN 8 AND 128),
  PRIMARY KEY (tenant_id, seq),
  -- One successor per link: a forked append (same prev_hash twice) cannot commit.
  UNIQUE (tenant_id, prev_hash),
  UNIQUE (tenant_id, hash)
);
CREATE UNIQUE INDEX audit_entries_idempotency_idx
  ON audit_entries (tenant_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX audit_entries_actor_idx    ON audit_entries (tenant_id, actor_id, seq);
CREATE INDEX audit_entries_action_idx   ON audit_entries (tenant_id, action, seq);
CREATE INDEX audit_entries_resource_idx ON audit_entries (tenant_id, resource_type, resource_id, seq);
CREATE INDEX audit_entries_time_idx     ON audit_entries (tenant_id, occurred_at, seq);

-- Retention anchor: after a prefix purge, verification starts from here.
CREATE TABLE audit_anchors (
  tenant_id      TEXT PRIMARY KEY CHECK (tenant_id ~ '^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$'),
  through_seq    BIGINT NOT NULL CHECK (through_seq >= 1),
  through_hash   TEXT NOT NULL CHECK (through_hash ~ '^[0-9a-f]{64}$'),
  purged_count   BIGINT NOT NULL CHECK (purged_count >= 1),
  purged_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  purged_by      TEXT NOT NULL,
  reason         TEXT NOT NULL,
  retention_days INT NOT NULL CHECK (retention_days >= 30)
);

CREATE TABLE audit_legal_holds (
  tenant_id TEXT PRIMARY KEY CHECK (tenant_id ~ '^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$'),
  held_by   TEXT NOT NULL,
  reason    TEXT NOT NULL,
  held_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE audit_kill_switch_history (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  flag       TEXT NOT NULL CHECK (flag IN ('module','append','export')),
  value      BOOLEAN NOT NULL,
  actor      TEXT NOT NULL,
  reason     TEXT,
  CHECK (value OR reason IS NOT NULL), -- disabling requires a reason
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Append-only enforcement: UPDATE always fails; DELETE fails unless the
-- transaction explicitly opts into the retention path
-- (SET LOCAL app.audit_retention = 'on'), which only the retention job's
-- role should be able to do, and never while a legal hold exists.
CREATE FUNCTION audit_entries_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'audit_entries is append-only: UPDATE forbidden';
  END IF;
  IF current_setting('app.audit_retention', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'audit_entries is append-only: DELETE only via retention (app.audit_retention=on)';
  END IF;
  IF EXISTS (SELECT 1 FROM audit_legal_holds WHERE tenant_id = OLD.tenant_id) THEN
    RAISE EXCEPTION 'tenant % is under legal hold: purge blocked', OLD.tenant_id;
  END IF;
  RETURN OLD;
END $$;
CREATE TRIGGER audit_entries_append_only
  BEFORE UPDATE OR DELETE ON audit_entries
  FOR EACH ROW EXECUTE FUNCTION audit_entries_append_only();

-- Redaction backstop: metadata/changes must not contain obvious secret/PII
-- keys with unredacted values (app redacts first; this catches bypasses).
CREATE FUNCTION audit_has_unredacted_pii(doc JSONB) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM jsonb_each(CASE WHEN jsonb_typeof(doc) = 'object' THEN doc ELSE '{}'::jsonb END) AS kv
    WHERE regexp_replace(lower(kv.key), '[^a-z0-9]', '', 'g') IN
      ('password','secret','token','accesstoken','refreshtoken','apikey',
       'authorization','cookie','otp','pin','cvv','privatekey','email',
       'emailaddress','phone','phonenumber','mobile','fullname','nid',
       'passport','bkashnumber','cardnumber','bankaccount','ipaddress')
      AND kv.value <> '"[REDACTED]"'::jsonb
  );
$$;
ALTER TABLE audit_entries ADD CONSTRAINT audit_metadata_redacted
  CHECK (NOT audit_has_unredacted_pii(metadata));
ALTER TABLE audit_entries ADD CONSTRAINT audit_changes_redacted
  CHECK (changes IS NULL OR NOT audit_has_unredacted_pii(changes));
-- Raw IPs never stored: context may carry ipHash only.
ALTER TABLE audit_entries ADD CONSTRAINT audit_context_no_raw_ip
  CHECK (NOT (context ? 'ip'));

-- Tenant isolation at the database layer: the app sets app.tenant_id per
-- request/transaction; unset means no rows (fail closed), never all rows.
ALTER TABLE audit_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_entries FORCE ROW LEVEL SECURITY;
CREATE POLICY audit_entries_tenant_isolation ON audit_entries
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE audit_anchors ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_anchors FORCE ROW LEVEL SECURITY;
CREATE POLICY audit_anchors_tenant_isolation ON audit_anchors
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
ALTER TABLE audit_legal_holds ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_legal_holds FORCE ROW LEVEL SECURITY;
CREATE POLICY audit_legal_holds_tenant_isolation ON audit_legal_holds
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

-- Deployment grants (apply with real role names, not run here):
--   REVOKE UPDATE, DELETE ON audit_entries FROM app_role;
--   GRANT INSERT, SELECT ON audit_entries, audit_anchors, audit_legal_holds TO app_role;
--   -- retention_role additionally gets DELETE on audit_entries and is the
--   -- only role allowed to SET app.audit_retention.
-- Concurrent appends for one tenant must serialise (advisory lock on
-- tenant_id, or serializable transaction retrying on the unique indexes).

COMMIT;
