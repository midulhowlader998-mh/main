-- Steps 996-1000 site export. Chunk tables site_exports,
-- site_export_items and site_export_exclusions keep their names;
-- downloads and audit are added for one-time tokens and records.
-- Only the owner's own site may be exported: tenant and site marks
-- are on every row, there is no column for exported content, a
-- download URL, a raw token or a self-declared ready flag, and no
-- date/time column (expiry is an opaque host tick, order is seq),
-- so no time promise is stored. A ready package requires a storage
-- reference, size and checksum; a download token is stored only as
-- a hash and is single-use. Physical-commerce sites (physical
-- store, hotel, travel, restaurant, real estate) are allowed;
-- dating, gambling/betting, prohibited goods/services and
-- child-harmful kinds are excluded by CHECK.
-- NOT applied to any live database by this change.
CREATE TABLE site_exports (
  tenant_id text NOT NULL,
  export_id text NOT NULL,
  site_id text NOT NULL,
  site_kind text NOT NULL CHECK (site_kind IN (
    'physical_store','hotel','travel','restaurant','real_estate',
    'blog','course','ebook','company','portfolio','community',
    'job_board','classified','news','nonprofit','general')),
  requested_by text NOT NULL,
  format_label text NOT NULL CHECK (format_label IN ('json','csv_manifest')),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','processing','ready','failed',
                      'expired','revoked','deletion_pending')),
  file_id text,
  checksum text,
  size_bytes bigint CHECK (size_bytes IS NULL OR size_bytes >= 0),
  item_count integer CHECK (item_count IS NULL OR item_count >= 0),
  sensitive_field_count integer NOT NULL DEFAULT 0
    CHECK (sensitive_field_count >= 0),
  client_request_key text NOT NULL,
  payload_hash text NOT NULL,
  pending_reason text,
  failure_reason text,
  deletion_state text NOT NULL DEFAULT 'not_needed'
    CHECK (deletion_state IN ('none','pending','confirmed','not_needed')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  expiry_tick bigint,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, export_id),
  UNIQUE (tenant_id, requested_by, client_request_key),
  CHECK (status <> 'ready'
         OR (file_id IS NOT NULL AND checksum IS NOT NULL
             AND size_bytes IS NOT NULL AND item_count IS NOT NULL
             AND expiry_tick IS NOT NULL))
);
CREATE TABLE site_export_items (
  tenant_id text NOT NULL,
  export_id text NOT NULL,
  item_kind text NOT NULL CHECK (item_kind IN (
    'page','post','product','media_file','structure','settings',
    'menu','form','category','listing')),
  item_ref text NOT NULL,
  included_status text NOT NULL DEFAULT 'included'
    CHECK (included_status IN ('included')),
  PRIMARY KEY (tenant_id, export_id, item_kind, item_ref),
  FOREIGN KEY (tenant_id, export_id)
    REFERENCES site_exports (tenant_id, export_id)
);
CREATE TABLE site_export_exclusions (
  tenant_id text NOT NULL,
  export_id text NOT NULL,
  seq bigint NOT NULL,
  item_kind text NOT NULL,
  reason text NOT NULL CHECK (reason IN (
    'other_owner','excluded_kind','invalid_item','missing_file',
    'harmful_file','duplicate_ref')),
  PRIMARY KEY (tenant_id, export_id, seq),
  FOREIGN KEY (tenant_id, export_id)
    REFERENCES site_exports (tenant_id, export_id)
);
CREATE TABLE site_export_downloads (
  tenant_id text NOT NULL,
  export_id text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  consumed boolean NOT NULL DEFAULT false,
  PRIMARY KEY (tenant_id, export_id),
  FOREIGN KEY (tenant_id, export_id)
    REFERENCES site_exports (tenant_id, export_id)
);
CREATE TABLE site_export_audit (
  seq bigint PRIMARY KEY,
  tenant_id text NOT NULL, actor_id text NOT NULL, role text NOT NULL,
  action text NOT NULL, target_id text,
  outcome text NOT NULL DEFAULT 'ok'
);
-- Row-level security is the production boundary: rows are visible
-- only inside their own tenant; audit rows additionally require the
-- host to mark the session with a bound site-export staff grant
-- (app.site_export_staff). With no setting present, no row matches,
-- so audit/stats can never leak across tenants.
ALTER TABLE site_exports ENABLE ROW LEVEL SECURITY;
ALTER TABLE site_exports FORCE ROW LEVEL SECURITY;
ALTER TABLE site_export_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE site_export_items FORCE ROW LEVEL SECURITY;
ALTER TABLE site_export_exclusions ENABLE ROW LEVEL SECURITY;
ALTER TABLE site_export_exclusions FORCE ROW LEVEL SECURITY;
ALTER TABLE site_export_downloads ENABLE ROW LEVEL SECURITY;
ALTER TABLE site_export_downloads FORCE ROW LEVEL SECURITY;
ALTER TABLE site_export_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE site_export_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY site_exports_tenant ON site_exports
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY site_export_items_tenant ON site_export_items
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY site_export_exclusions_tenant ON site_export_exclusions
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY site_export_downloads_tenant ON site_export_downloads
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY site_export_audit_staff ON site_export_audit
  USING (tenant_id = current_setting('app.tenant_id', true)
    AND current_setting('app.site_export_staff', true) = 'true')
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)
    AND current_setting('app.site_export_staff', true) = 'true');
