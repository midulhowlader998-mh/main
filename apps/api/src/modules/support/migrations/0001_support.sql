-- Support module: helpdesk tickets, SLA clock, macros, CSAT.
-- One tenant's data never mixes with another's: every table carries
-- tenant_id, composite foreign keys keep child rows in the same tenant as
-- their ticket, and row-level security scopes every query to the
-- app.tenant_id setting the host MUST set per transaction
-- (SET LOCAL app.tenant_id = '...'). Without it, RLS returns no rows.
-- The application enforces the state machine / SLA pause accounting
-- (states.js, sla.js); the database enforces vocabularies, tenant
-- isolation, CSAT uniqueness per resolution cycle and append-only events.
BEGIN;

CREATE TABLE support_sla_policies (
  tenant_id TEXT NOT NULL CHECK (tenant_id ~ '^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$'),
  priority  TEXT NOT NULL CHECK (priority IN ('low','normal','high','urgent')),
  first_response_minutes INT NOT NULL CHECK (first_response_minutes BETWEEN 1 AND 129600),
  resolution_minutes     INT NOT NULL CHECK (resolution_minutes BETWEEN 1 AND 129600),
  CHECK (resolution_minutes > first_response_minutes),
  updated_by TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, priority)
);
-- No rows for a tenant = application defaults (DEFAULT_SLA_POLICIES,
-- wall-clock minutes: urgent 15/240, high 60/480, normal 240/1440,
-- low 1440/4320). Tickets snapshot their policy at creation (below), so
-- editing this table never rewrites in-flight SLAs.

CREATE TABLE support_tickets (
  tenant_id    TEXT NOT NULL CHECK (tenant_id ~ '^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$'),
  id           TEXT NOT NULL,
  requester_id TEXT NOT NULL CHECK (char_length(requester_id) BETWEEN 1 AND 128 AND requester_id !~ '\s'),
  subject      TEXT NOT NULL CHECK (char_length(subject) BETWEEN 3 AND 200),
  category     TEXT NOT NULL DEFAULT 'general'
               CHECK (category IN ('general','technical','billing','account','abuse_report','other')),
  channel      TEXT NOT NULL DEFAULT 'web'
               CHECK (channel IN ('web','email','chat','api','phone')),
  priority     TEXT NOT NULL DEFAULT 'normal'
               CHECK (priority IN ('low','normal','high','urgent')),
  status       TEXT NOT NULL DEFAULT 'new'
               CHECK (status IN ('new','open','pending_customer','on_hold','resolved','closed')),
  assignee_id  TEXT CHECK (assignee_id IS NULL OR char_length(assignee_id) BETWEEN 1 AND 128),
  team         TEXT CHECK (team IS NULL OR char_length(team) BETWEEN 1 AND 128),
  tags         TEXT[] NOT NULL DEFAULT '{}',
  created_at   TIMESTAMPTZ NOT NULL,
  updated_at   TIMESTAMPTZ NOT NULL,
  first_response_at TIMESTAMPTZ,
  resolved_at  TIMESTAMPTZ,
  closed_at    TIMESTAMPTZ,
  reopen_count INT NOT NULL DEFAULT 0 CHECK (reopen_count >= 0),
  resolution_cycle INT NOT NULL DEFAULT 1 CHECK (resolution_cycle >= 1),
  -- SLA pause accounting: accumulated paused time + start of current pause.
  paused_ms    BIGINT NOT NULL DEFAULT 0 CHECK (paused_ms >= 0),
  pause_started_at TIMESTAMPTZ,
  CHECK ((status IN ('pending_customer','on_hold')) = (pause_started_at IS NOT NULL)),
  escalation_level INT NOT NULL DEFAULT 0 CHECK (escalation_level >= 0),
  escalated_at TIMESTAMPTZ,
  sla_breach_notified JSONB NOT NULL DEFAULT '{"firstResponse":false,"resolution":false}'::jsonb
               CHECK (jsonb_typeof(sla_breach_notified) = 'object'),
  -- Full policy table snapshot at creation (see sla.js).
  sla_policy_snapshot JSONB NOT NULL CHECK (jsonb_typeof(sla_policy_snapshot) = 'object'),
  idempotency_key TEXT CHECK (idempotency_key IS NULL OR char_length(idempotency_key) BETWEEN 8 AND 128),
  version      INT NOT NULL DEFAULT 1 CHECK (version >= 1),
  CHECK (resolved_at IS NULL OR resolved_at >= created_at),
  CHECK (closed_at IS NULL OR status = 'closed'),
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX support_tickets_idempotency_idx
  ON support_tickets (tenant_id, requester_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE INDEX support_tickets_queue_idx
  ON support_tickets (tenant_id, status, priority, created_at);
CREATE INDEX support_tickets_assignee_idx
  ON support_tickets (tenant_id, assignee_id, status) WHERE assignee_id IS NOT NULL;
CREATE INDEX support_tickets_requester_idx
  ON support_tickets (tenant_id, requester_id, created_at DESC);
CREATE INDEX support_tickets_tags_idx
  ON support_tickets USING GIN (tags);

CREATE TABLE support_macros (
  tenant_id  TEXT NOT NULL CHECK (tenant_id ~ '^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$'),
  id         TEXT NOT NULL,
  name       TEXT NOT NULL CHECK (char_length(name) BETWEEN 2 AND 80),
  body       TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 10000),
  visibility TEXT NOT NULL DEFAULT 'public' CHECK (visibility IN ('public','internal')),
  actions    JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(actions) = 'object'),
  enabled    BOOLEAN NOT NULL DEFAULT true,
  version    INT NOT NULL DEFAULT 1 CHECK (version >= 1),
  use_count  INT NOT NULL DEFAULT 0 CHECK (use_count >= 0),
  last_used_at TIMESTAMPTZ,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  deleted_at TIMESTAMPTZ, -- soft delete: via_macro_id references stay honest
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX support_macros_name_idx
  ON support_macros (tenant_id, lower(name)) WHERE deleted_at IS NULL;

CREATE TABLE support_messages (
  tenant_id  TEXT NOT NULL,
  id         TEXT NOT NULL,
  ticket_id  TEXT NOT NULL,
  author_id  TEXT NOT NULL CHECK (char_length(author_id) BETWEEN 1 AND 128),
  author_role TEXT NOT NULL CHECK (author_role IN ('requester','agent','admin')),
  visibility TEXT NOT NULL CHECK (visibility IN ('public','internal')),
  -- Internal notes are staff-only; a requester can never author one.
  CHECK (visibility = 'public' OR author_role IN ('agent','admin')),
  body       TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 10000),
  -- Attachment REFERENCES only ({name,sizeBytes,contentType,storageKey?}).
  -- File storage/scanning is the host's layer; this table records refs.
  attachments JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(attachments) = 'array'),
  via_macro_id TEXT,
  created_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, ticket_id) REFERENCES support_tickets (tenant_id, id),
  FOREIGN KEY (tenant_id, via_macro_id) REFERENCES support_macros (tenant_id, id)
);
CREATE INDEX support_messages_ticket_idx
  ON support_messages (tenant_id, ticket_id, created_at);

CREATE TABLE support_csat (
  tenant_id  TEXT NOT NULL,
  ticket_id  TEXT NOT NULL,
  resolution_cycle INT NOT NULL CHECK (resolution_cycle >= 1),
  rating     INT NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment    TEXT CHECK (comment IS NULL OR char_length(comment) <= 1000),
  submitted_by TEXT NOT NULL,
  submitted_at TIMESTAMPTZ NOT NULL,
  archived   BOOLEAN NOT NULL DEFAULT false, -- true after a reopen supersedes it
  -- One immutable rating per resolution cycle.
  PRIMARY KEY (tenant_id, ticket_id, resolution_cycle),
  FOREIGN KEY (tenant_id, ticket_id) REFERENCES support_tickets (tenant_id, id)
);

-- Append-only per-ticket event log (status changes, escalation, macros...).
CREATE TABLE support_events (
  tenant_id TEXT NOT NULL,
  id        BIGINT GENERATED ALWAYS AS IDENTITY,
  ticket_id TEXT NOT NULL,
  type      TEXT NOT NULL CHECK (type IN (
    'created','status_changed','reopened','priority_changed','escalated',
    'macro_applied','csat_submitted')),
  actor_id  TEXT NOT NULL,
  details   JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(details) = 'object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, ticket_id) REFERENCES support_tickets (tenant_id, id)
);
CREATE INDEX support_events_ticket_idx ON support_events (tenant_id, ticket_id, id);

CREATE FUNCTION support_events_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'support_events is append-only: % forbidden', TG_OP;
END $$;
CREATE TRIGGER support_events_append_only
  BEFORE UPDATE OR DELETE ON support_events
  FOR EACH ROW EXECUTE FUNCTION support_events_append_only();

CREATE TABLE support_kill_switch_history (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  flag       TEXT NOT NULL CHECK (flag IN ('module','ticketCreate','macros','csat')),
  value      BOOLEAN NOT NULL,
  actor      TEXT NOT NULL,
  reason     TEXT,
  CHECK (value OR reason IS NOT NULL), -- disabling requires a reason
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE support_audit_log (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id  TEXT, -- NULL for platform-level events (kill-switch)
  type       TEXT NOT NULL,
  actor_id   TEXT,
  ticket_id  TEXT,
  details    JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(details) = 'object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX support_audit_tenant_idx ON support_audit_log (tenant_id, id);

-- Tenant isolation: row-level security on every tenant table. The host
-- sets app.tenant_id per transaction from its session; the app role must
-- NOT have BYPASSRLS. Kill-switch/audit platform rows are host-managed.
ALTER TABLE support_sla_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_tickets      ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_macros       ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_messages     ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_csat         ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_events       ENABLE ROW LEVEL SECURITY;
CREATE POLICY support_tenant_isolation ON support_sla_policies
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY support_tenant_isolation ON support_tickets
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY support_tenant_isolation ON support_macros
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY support_tenant_isolation ON support_messages
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY support_tenant_isolation ON support_csat
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY support_tenant_isolation ON support_events
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

COMMIT;
