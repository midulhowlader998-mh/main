-- Notice (steps 256-260): notices, notice_audiences, notice_reads,
-- notice_attachments, notice_notifications, notice_audit. Mirrors
-- service.js. Every row carries tenant_id; composite (tenant_id, id)
-- foreign keys make cross-tenant references impossible, RLS is forced
-- with no permissive policy for the app role (service sets
-- app.tenant_id and the coordinator adds the scoped policy when
-- wiring). Audience rows are descriptors (all/role/class/section)
-- resolved server-side at read time; the client never expands them.
-- Published text is immutable in the service (withdraw + new notice);
-- withdrawn rows and read receipts are kept for audit.
-- NOT YET RUN against a live PostgreSQL in this workspace.
BEGIN;

CREATE TABLE notices (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  institution_id TEXT NOT NULL,
  title_bn TEXT CHECK (char_length(title_bn) BETWEEN 1 AND 200),
  title_en TEXT CHECK (char_length(title_en) BETWEEN 1 AND 200),
  body_bn TEXT CHECK (char_length(body_bn) BETWEEN 1 AND 10000),
  body_en TEXT CHECK (char_length(body_en) BETWEEN 1 AND 10000),
  priority TEXT NOT NULL DEFAULT 'normal'
    CHECK (priority IN ('normal','urgent')),
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','published','withdrawn','discarded')),
  version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by TEXT NOT NULL,
  author_role TEXT NOT NULL
    CHECK (author_role IN ('owner','admin','staff','teacher')),
  published_by TEXT,
  published_at TIMESTAMPTZ,
  withdrawn_by TEXT,
  withdrawn_at TIMESTAMPTZ,
  withdraw_reason TEXT CHECK (char_length(withdraw_reason) <= 300),
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- At least one complete language, as in the service.
  CHECK ((title_bn IS NOT NULL AND body_bn IS NOT NULL)
      OR (title_en IS NOT NULL AND body_en IS NOT NULL)),
  CHECK (status NOT IN ('published','withdrawn')
      OR (published_by IS NOT NULL AND published_at IS NOT NULL)),
  CHECK (status <> 'withdrawn'
      OR (withdrawn_by IS NOT NULL AND withdrawn_at IS NOT NULL)),
  CHECK (expires_at IS NULL OR published_at IS NULL
      OR expires_at > published_at),
  UNIQUE (tenant_id, id)
);
CREATE INDEX notices_scope_idx ON notices
  (tenant_id, institution_id, status, priority, published_at DESC);
CREATE INDEX notices_author_idx ON notices (tenant_id, created_by, status);

CREATE TABLE notice_audiences (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  notice_id UUID NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('all','role','class','section')),
  role TEXT CHECK (role IN
    ('owner','admin','staff','teacher','student','guardian')),
  class_id TEXT,
  section_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Descriptor shape, strict like the service.
  CHECK (kind <> 'all'
      OR (role IS NULL AND class_id IS NULL AND section_id IS NULL)),
  CHECK (kind <> 'role'
      OR (role IS NOT NULL AND class_id IS NULL AND section_id IS NULL)),
  CHECK (kind <> 'class'
      OR (class_id IS NOT NULL AND section_id IS NULL
          AND (role IS NULL
               OR role IN ('teacher','student','guardian')))),
  CHECK (kind <> 'section'
      OR (class_id IS NOT NULL AND section_id IS NOT NULL
          AND (role IS NULL
               OR role IN ('teacher','student','guardian')))),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, notice_id)
    REFERENCES notices (tenant_id, id) ON DELETE RESTRICT
);
-- One row per distinct descriptor per notice (NULLs folded).
CREATE UNIQUE INDEX notice_audiences_descriptor_uq ON notice_audiences
  (tenant_id, notice_id, kind, coalesce(role, ''),
   coalesce(class_id, ''), coalesce(section_id, ''));
CREATE INDEX notice_audiences_class_idx ON notice_audiences
  (tenant_id, class_id, section_id) WHERE class_id IS NOT NULL;

CREATE TABLE notice_attachments (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  notice_id UUID NOT NULL,
  file_id TEXT NOT NULL,
  name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 160
    AND name NOT LIKE '%/%' AND name NOT LIKE '%\%'),
  mime TEXT NOT NULL CHECK (mime IN ('application/pdf','image/png',
    'image/jpeg','image/webp','text/plain')),
  size_bytes BIGINT NOT NULL CHECK (size_bytes BETWEEN 1 AND 5242880),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, notice_id, file_id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, notice_id)
    REFERENCES notices (tenant_id, id) ON DELETE RESTRICT
);

CREATE TABLE notice_reads (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  notice_id UUID NOT NULL,
  account_id TEXT NOT NULL,
  role TEXT,
  read_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Marking read twice is one row.
  UNIQUE (tenant_id, notice_id, account_id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, notice_id)
    REFERENCES notices (tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX notice_reads_notice_idx ON notice_reads
  (tenant_id, notice_id, read_at);

CREATE TABLE notice_notifications (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  notice_id UUID NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('notice.published')),
  priority TEXT NOT NULL DEFAULT 'normal'
    CHECK (priority IN ('normal','urgent')),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','sent','failed')),
  audiences JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, notice_id)
    REFERENCES notices (tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX notice_notifications_pending_idx
  ON notice_notifications (tenant_id, status, created_at);

CREATE TABLE notice_audit (
  id UUID PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  notice_id UUID,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, notice_id)
    REFERENCES notices (tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX notice_audit_notice_idx ON notice_audit
  (tenant_id, notice_id, created_at);

ALTER TABLE notices ENABLE ROW LEVEL SECURITY;
ALTER TABLE notices FORCE ROW LEVEL SECURITY;
ALTER TABLE notice_audiences ENABLE ROW LEVEL SECURITY;
ALTER TABLE notice_audiences FORCE ROW LEVEL SECURITY;
ALTER TABLE notice_attachments ENABLE ROW LEVEL SECURITY;
ALTER TABLE notice_attachments FORCE ROW LEVEL SECURITY;
ALTER TABLE notice_reads ENABLE ROW LEVEL SECURITY;
ALTER TABLE notice_reads FORCE ROW LEVEL SECURITY;
ALTER TABLE notice_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE notice_notifications FORCE ROW LEVEL SECURITY;
ALTER TABLE notice_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE notice_audit FORCE ROW LEVEL SECURITY;

COMMIT;
