-- Notifications module schema (PostgreSQL). Owner: notifications module only.
-- tenant_id + RLS on every tenant table (ADR-004), idempotency uniqueness
-- (ADR-009). Honesty is enforced in the schema, not just in code:
-- an external delivery can only be 'sent'/'delivered'/'bounced' with a
-- real provider_message_id, and 'delivered' requires delivered_at, which
-- the app sets only from a provider delivery receipt (in_app: inbox write).

BEGIN;

CREATE TABLE notification_preferences (
  tenant_id   text NOT NULL,
  user_id     text NOT NULL,
  locale      text NOT NULL DEFAULT 'bn' CHECK (locale IN ('bn','en')),
  channels    jsonb NOT NULL DEFAULT '{"in_app":true,"email":true,"sms":true,"push":true}',
  categories  jsonb NOT NULL DEFAULT '{"security":true,"transactional":true,"learning":true,"social":true,"marketing":true}',
  quiet_hours jsonb NOT NULL DEFAULT '{"enabled":false,"start":"22:00","end":"07:00","utcOffsetMinutes":360}',
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id)
);

CREATE TABLE notifications (
  id              text PRIMARY KEY,
  tenant_id       text NOT NULL,
  user_id         text NOT NULL,
  template_id     text NOT NULL,
  category        text NOT NULL CHECK (category IN
                    ('security','transactional','learning','social','marketing')),
  locale          text NOT NULL CHECK (locale IN ('bn','en')),
  vars            jsonb NOT NULL DEFAULT '{}',
  rendered        jsonb NOT NULL,  -- {subject, body, bodyHtml, sms, pushTitle, pushBody}
  priority        integer NOT NULL DEFAULT 0,
  idempotency_key text,
  payload_hash    text,            -- detects key reuse with a different payload
  dedupe_key      text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (idempotency_key IS NULL OR payload_hash IS NOT NULL)
);
CREATE UNIQUE INDEX notifications_idempotency_once
  ON notifications (tenant_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX notifications_dedupe_window
  ON notifications (tenant_id, dedupe_key, created_at) WHERE dedupe_key IS NOT NULL;
CREATE INDEX notifications_tenant_user
  ON notifications (tenant_id, user_id, created_at DESC);

CREATE TABLE notification_deliveries (
  id                  text PRIMARY KEY,
  notification_id     text NOT NULL REFERENCES notifications(id),
  tenant_id           text NOT NULL,
  user_id             text NOT NULL,
  channel             text NOT NULL CHECK (channel IN ('in_app','email','sms','push')),
  status              text NOT NULL DEFAULT 'queued' CHECK (status IN
                        ('queued','sending','sent','delivered','bounced',
                         'suppressed','no_provider','failed','cancelled')),
  reason              text,  -- channel_opt_out | category_opt_out | quiet_hours |
                             -- missing_destination | no_provider_configured |
                             -- retry_scheduled | attempts_exhausted |
                             -- permanent_failure | cancelled_by_caller
  destination         text,  -- email / E.164 phone / push token / user_id for in_app
  attempts            integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at     timestamptz NOT NULL DEFAULT now(),
  provider            text,
  provider_message_id text,
  sent_at             timestamptz,
  delivered_at        timestamptz,
  read_at             timestamptz,  -- in_app only
  last_error          text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (notification_id, channel),
  -- Never fake delivered/sent: external channels need the provider's id.
  CHECK (channel = 'in_app' OR status NOT IN ('sent','delivered','bounced')
         OR provider_message_id IS NOT NULL),
  CHECK (status <> 'delivered' OR delivered_at IS NOT NULL),
  CHECK (status <> 'sent' OR sent_at IS NOT NULL),
  CHECK (read_at IS NULL OR channel = 'in_app')
);
-- Queue claim scan: due work, highest priority first (join notifications).
CREATE INDEX notification_deliveries_due
  ON notification_deliveries (next_attempt_at, created_at) WHERE status = 'queued';
CREATE INDEX notification_deliveries_inbox
  ON notification_deliveries (tenant_id, user_id, created_at DESC)
  WHERE channel = 'in_app' AND status = 'delivered';
CREATE UNIQUE INDEX notification_deliveries_provider_msg
  ON notification_deliveries (provider, provider_message_id)
  WHERE provider_message_id IS NOT NULL;

CREATE TABLE notification_attempts (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  delivery_id text NOT NULL REFERENCES notification_deliveries(id),
  tenant_id   text NOT NULL,
  attempt     integer NOT NULL CHECK (attempt >= 1),
  outcome     text NOT NULL CHECK (outcome IN ('ok','error')),
  error_code  text,
  error       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (delivery_id, attempt)
);

-- Kill-switch: scope 'global' or a channel name. While enabled, dispatch
-- leaves deliveries queued; nothing is dropped or fake-sent.
CREATE TABLE notification_kill_switches (
  scope      text PRIMARY KEY CHECK (scope IN ('global','in_app','email','sms','push')),
  enabled    boolean NOT NULL DEFAULT false,
  updated_by text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO notification_kill_switches (scope) VALUES
  ('global'), ('in_app'), ('email'), ('sms'), ('push');

ALTER TABLE notification_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE notifications            ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_deliveries  ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_attempts    ENABLE ROW LEVEL SECURITY;
-- notification_kill_switches is platform ops state, not tenant data;
-- reachable only through the ops/admin path, never user APIs.

CREATE POLICY notification_tenant_isolation ON notification_preferences
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY notification_tenant_isolation ON notifications
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY notification_tenant_isolation ON notification_deliveries
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY notification_tenant_isolation ON notification_attempts
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

COMMIT;
