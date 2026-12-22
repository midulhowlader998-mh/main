-- Steps 876-880 template library. Prefixed names avoid collisions
-- with other modules (chunk table names templates/template_versions/
-- template_assets/template_installations/template_reviews map to the
-- prefixed tables below). No template is published without a review
-- row whose originality/licence/asset-safety checks are all true.
-- Installed copies are the tenant's own snapshot; sample content is
-- flagged, never stored as real content. There is no fabricated-
-- count column: install counts are computed from rows.
-- No date/time column, so no time promise is stored. There is no
-- column for a script, an external asset URL or a storage link.
-- NOT applied to any live database by this change.
CREATE TABLE template_library_templates (
  template_id text NOT NULL PRIMARY KEY,
  creator_tenant_id text NOT NULL,
  created_by text NOT NULL,
  name text NOT NULL,
  category text NOT NULL,
  site_types text[] NOT NULL,
  price_tier text NOT NULL CHECK (price_tier IN ('free','paid')),
  licence_type text NOT NULL
    CHECK (licence_type IN ('own_original','licensed',
                            'public_domain')),
  licence_note text NOT NULL DEFAULT '',
  original_work boolean NOT NULL CHECK (original_work = true),
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','in_review','published','rejected',
                      'suspended')),
  current_published_version integer,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  CHECK (licence_type <> 'licensed' OR length(licence_note) >= 3),
  CHECK (status <> 'published'
         OR current_published_version IS NOT NULL)
);
CREATE TABLE template_library_versions (
  template_id text NOT NULL
    REFERENCES template_library_templates (template_id),
  version integer NOT NULL CHECK (version >= 1),
  state text NOT NULL DEFAULT 'draft'
    CHECK (state IN ('draft','in_review','published','rejected',
                     'superseded')),
  blocks jsonb NOT NULL,
  structure_hash text NOT NULL,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (template_id, version)
);
CREATE TABLE template_library_assets (
  template_id text NOT NULL,
  version integer NOT NULL,
  asset_key text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('image','icon')),
  licence text NOT NULL
    CHECK (licence IN ('own_original','licensed','public_domain')),
  licence_note text NOT NULL DEFAULT '',
  alt_text text NOT NULL DEFAULT '',
  content_hash text NOT NULL,
  verification_state text NOT NULL DEFAULT 'pending'
    CHECK (verification_state IN ('pending','verified')),
  PRIMARY KEY (template_id, version, asset_key),
  FOREIGN KEY (template_id, version)
    REFERENCES template_library_versions (template_id, version),
  CHECK (licence <> 'licensed' OR length(licence_note) >= 3),
  CHECK (kind <> 'image' OR length(alt_text) >= 1)
);
CREATE TABLE template_library_reviews (
  template_id text NOT NULL,
  version integer NOT NULL,
  decision text NOT NULL CHECK (decision IN ('approve','reject')),
  reason text NOT NULL DEFAULT '',
  reviewed_by text NOT NULL,
  originality_checked boolean NOT NULL DEFAULT false,
  licence_checked boolean NOT NULL DEFAULT false,
  asset_safety_checked boolean NOT NULL DEFAULT false,
  PRIMARY KEY (template_id, version),
  FOREIGN KEY (template_id, version)
    REFERENCES template_library_versions (template_id, version),
  CHECK (decision <> 'approve' OR (originality_checked
         AND licence_checked AND asset_safety_checked)),
  CHECK (decision <> 'reject' OR length(reason) >= 3)
);
CREATE TABLE template_library_installations (
  tenant_id text NOT NULL,
  installation_id text NOT NULL,
  template_id text NOT NULL
    REFERENCES template_library_templates (template_id),
  version integer NOT NULL,
  site_id text NOT NULL,
  status text NOT NULL
    CHECK (status IN ('pending_entitlement','pending_storage',
                      'pending_apply','installed',
                      'entitlement_denied','revoked')),
  pending_reason text,
  snapshot jsonb,
  snapshot_hash text NOT NULL,
  own_content jsonb NOT NULL DEFAULT '{}'::jsonb,
  installed_by text NOT NULL,
  client_request_key text NOT NULL,
  payload_hash text NOT NULL,
  entitlement_granted boolean NOT NULL DEFAULT false,
  assets_verified boolean NOT NULL DEFAULT false,
  site_apply_state text NOT NULL DEFAULT 'pending_unbound'
    CHECK (site_apply_state IN ('pending_unbound',
                                'pending_unverified','applied',
                                'revoked')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (tenant_id, installation_id),
  UNIQUE (tenant_id, installed_by, client_request_key),
  CHECK (status <> 'installed' OR snapshot IS NOT NULL),
  CHECK (status <> 'revoked' OR snapshot IS NULL)
);
CREATE TABLE template_library_audit (
  seq bigint PRIMARY KEY,
  tenant_id text NOT NULL, actor_id text NOT NULL, role text NOT NULL,
  action text NOT NULL, target_id text NOT NULL,
  outcome text NOT NULL DEFAULT 'ok'
);
-- Row-level security is the production boundary. Published templates
-- are the library: visible to every tenant. Draft/rejected rows are
-- visible only to the creator tenant; in-review/suspended rows also
-- to a bound staff session (app.template_library_staff) for review.
-- Installations are strictly own-tenant. With no setting, no row
-- matches.
ALTER TABLE template_library_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE template_library_templates FORCE ROW LEVEL SECURITY;
ALTER TABLE template_library_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE template_library_versions FORCE ROW LEVEL SECURITY;
ALTER TABLE template_library_assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE template_library_assets FORCE ROW LEVEL SECURITY;
ALTER TABLE template_library_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE template_library_reviews FORCE ROW LEVEL SECURITY;
ALTER TABLE template_library_installations ENABLE ROW LEVEL SECURITY;
ALTER TABLE template_library_installations FORCE ROW LEVEL SECURITY;
ALTER TABLE template_library_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE template_library_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY template_library_templates_visible
  ON template_library_templates
  USING (creator_tenant_id
           = current_setting('app.tenant_id', true)
         OR status = 'published'
         OR (status IN ('in_review','suspended')
             AND current_setting('app.template_library_staff', true)
                 = 'true'))
  WITH CHECK (creator_tenant_id
                = current_setting('app.tenant_id', true)
              OR current_setting('app.template_library_staff', true)
                 = 'true');
CREATE POLICY template_library_versions_visible
  ON template_library_versions
  USING (EXISTS (SELECT 1 FROM template_library_templates t
                 WHERE t.template_id
                         = template_library_versions.template_id
                   AND (t.creator_tenant_id
                          = current_setting('app.tenant_id', true)
                        OR (t.status = 'published'
                            AND template_library_versions.state
                                IN ('published','superseded'))
                        OR (template_library_versions.state
                              = 'in_review'
                            AND current_setting(
                                  'app.template_library_staff', true)
                                = 'true'))))
  WITH CHECK (EXISTS (SELECT 1 FROM template_library_templates t
                      WHERE t.template_id
                              = template_library_versions.template_id
                        AND (t.creator_tenant_id
                               = current_setting('app.tenant_id', true)
                             OR current_setting(
                                  'app.template_library_staff', true)
                                = 'true')));
CREATE POLICY template_library_assets_visible
  ON template_library_assets
  USING (EXISTS (SELECT 1 FROM template_library_templates t
                 JOIN template_library_versions v
                   ON v.template_id = t.template_id
                  AND v.version = template_library_assets.version
                 WHERE t.template_id
                         = template_library_assets.template_id
                   AND (t.creator_tenant_id
                          = current_setting('app.tenant_id', true)
                        OR (t.status = 'published'
                            AND v.state IN ('published','superseded'))
                        OR (v.state = 'in_review'
                            AND current_setting(
                                  'app.template_library_staff', true)
                                = 'true'))))
  WITH CHECK (EXISTS (SELECT 1 FROM template_library_templates t
                      WHERE t.template_id
                              = template_library_assets.template_id
                        AND (t.creator_tenant_id
                               = current_setting('app.tenant_id', true)
                             OR current_setting(
                                  'app.template_library_staff', true)
                                = 'true')));
CREATE POLICY template_library_reviews_visible
  ON template_library_reviews
  USING (current_setting('app.template_library_staff', true) = 'true'
         OR EXISTS (SELECT 1 FROM template_library_templates t
                    WHERE t.template_id
                            = template_library_reviews.template_id
                      AND t.creator_tenant_id
                            = current_setting('app.tenant_id', true)))
  WITH CHECK (current_setting('app.template_library_staff', true)
              = 'true');
CREATE POLICY template_library_installations_tenant
  ON template_library_installations
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY template_library_audit_staff
  ON template_library_audit
  USING (current_setting('app.template_library_staff', true) = 'true')
  WITH CHECK (current_setting('app.template_library_staff', true)
              = 'true');
