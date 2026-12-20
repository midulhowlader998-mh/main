-- Developer module schema (PostgreSQL). Owner: developer module only.
-- Mirrors manifest.js/registry.js/api-keys.js: theme/plugin listings with
-- immutable versions and the submitted -> approved|rejected -> published
-- -> yanked state machine, plus hashed API keys.
--
-- Enforced here, not only in the service:
--   * slug uniqueness and the exact reserved-slug list; one row per
--     (listing, version) forever -- versions are immutable, so a trigger
--     refuses edits to the manifest fields and refuses DELETE outright.
--   * status transitions only along the registry state machine, review
--     by someone other than the owner (no self-review), rejection and
--     yank always carry a reason.
--   * current_version, when set, points at a real version of the same
--     listing (composite FK); that it is a *published* version is
--     maintained by publish/yank/rollback in registry.js and recorded
--     append-only in developer_listing_publications (the publishedHistory
--     yank fallback reads).
--   * API keys: only the SHA-256 hash is stored (lowercase hex, unique);
--     there is deliberately no raw-key column. The record in api-keys.js
--     has no owner field, so developer_id is the one column the adapter
--     must supply that the in-memory record did not carry.
-- What stays in the service: full manifest validation detail (host
-- syntax, entry-path rules beyond the checks below), semver ordering
-- (a new version must exceed every existing one), revenue splits
-- (stateless integer math; money itself lives in earning/billing),
-- webhook signing secrets (never stored here) and the sandbox
-- permission/quota gate (in-memory window, not durable state).
--
-- Platform-level marketplace: listings are public once published and
-- there is no tenant_id in the domain, so tenant RLS does not apply.
-- Writes are reachable only through the developer service path, never
-- directly from user APIs; that role separation is server/coordinator
-- work and is not claimed by this migration.

BEGIN;

CREATE TABLE developer_developers (
  id         text PRIMARY KEY CHECK (char_length(btrim(id)) > 0),
  name       text NOT NULL CHECK (char_length(btrim(name)) > 0),
  -- registry.js validates shape only; it does not normalise case and
  -- does not require emails to be unique across developers, so neither
  -- does this schema. Duplicate developer *ids* are refused by the PK.
  email      text NOT NULL CHECK (email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX developer_developers_email ON developer_developers (email);

CREATE TABLE developer_listings (
  slug            text PRIMARY KEY
                    CHECK (slug ~ '^[a-z][a-z0-9-]{2,39}$')
                    CHECK (slug NOT LIKE '%--%')
                    CHECK (slug NOT LIKE '%-')
                    CHECK (slug NOT IN (
                      'admin','api','app','developer','login','ops','plugin',
                      'plugins','student','support','theme','themes','www',
                      'main','official')),
  kind            text NOT NULL CHECK (kind IN ('theme','plugin')),
  owner_id        text NOT NULL
                    REFERENCES developer_developers(id) ON DELETE RESTRICT,
  current_version text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (slug, kind),
  CHECK (updated_at >= created_at)
);
CREATE INDEX developer_listings_owner ON developer_listings (owner_id, kind);

CREATE TABLE developer_listing_versions (
  slug                 text NOT NULL,
  kind                 text NOT NULL,
  version              text NOT NULL CHECK (version ~
                         '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z.-]+)?$'),
  status               text NOT NULL DEFAULT 'submitted' CHECK (status IN
                         ('submitted','approved','rejected','published','yanked')),
  -- The submitted manifest, verbatim, plus its validated fields lifted
  -- into columns so the rules below are CHECKs instead of JSON digging.
  -- The two must agree (checked against slug/version/kind/name/entry).
  manifest             jsonb NOT NULL CHECK (jsonb_typeof(manifest) = 'object'),
  name                 text NOT NULL
                         CHECK (char_length(btrim(name)) BETWEEN 3 AND 80),
  entry                text NOT NULL
                         CHECK (entry ~ '\.(js|css|json)$')
                         CHECK (entry NOT LIKE '/%')
                         CHECK (entry NOT LIKE '%..%')
                         CHECK (position('\' in entry) = 0),
  permissions          text[] NOT NULL DEFAULT '{}'
                         CHECK (permissions <@ ARRAY[
                           'content.read','content.write','users.read.basic',
                           'payments.charge','mail.send','storage.read',
                           'storage.write','network.fetch','analytics.read']),
  network_hosts        text[] NOT NULL DEFAULT '{}',
  price_amount_minor   bigint CHECK (price_amount_minor >= 0),
  price_currency       text CHECK (price_currency ~ '^[A-Z]{3}$'),
  min_platform_version text CHECK (min_platform_version ~
                         '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z.-]+)?$'),
  submitted_at         timestamptz NOT NULL DEFAULT now(),
  review_reviewer_id   text,
  review_decision      text CHECK (review_decision IN ('approved','rejected')),
  review_reason        text,
  reviewed_at          timestamptz,
  yanked_by            text,
  yank_reason          text,
  yanked_at            timestamptz,
  PRIMARY KEY (slug, version),
  FOREIGN KEY (slug, kind) REFERENCES developer_listings (slug, kind)
    ON DELETE RESTRICT,
  CHECK (manifest ->> 'slug' = slug),
  CHECK (manifest ->> 'version' = version),
  CHECK (manifest ->> 'kind' = kind),
  CHECK (manifest ->> 'name' = name),
  CHECK (manifest ->> 'entry' = entry),
  -- network.fetch is meaningless without its allowlist (manifest.js);
  -- host syntax itself stays a service validation.
  CHECK (NOT ('network.fetch' = ANY (permissions))
         OR cardinality(network_hosts) >= 1),
  CHECK ((price_amount_minor IS NULL) = (price_currency IS NULL)),
  -- Review coherence per status. Published/yanked versions were approved
  -- first, so their review record says so permanently.
  CHECK (status <> 'submitted'
         OR (review_decision IS NULL AND review_reviewer_id IS NULL
             AND reviewed_at IS NULL)),
  CHECK (status NOT IN ('approved','published','yanked')
         OR (review_decision = 'approved' AND review_reviewer_id IS NOT NULL
             AND reviewed_at IS NOT NULL)),
  CHECK (status <> 'rejected'
         OR (review_decision = 'rejected' AND review_reviewer_id IS NOT NULL
             AND reviewed_at IS NOT NULL
             AND char_length(btrim(review_reason)) > 0)),
  CHECK (status <> 'yanked'
         OR (yanked_by IS NOT NULL AND yanked_at IS NOT NULL
             AND char_length(btrim(yank_reason)) > 0)),
  CHECK (status = 'yanked'
         OR (yanked_by IS NULL AND yanked_at IS NULL AND yank_reason IS NULL))
);
CREATE INDEX developer_versions_status
  ON developer_listing_versions (status, submitted_at);
CREATE INDEX developer_versions_review_queue
  ON developer_listing_versions (submitted_at) WHERE status = 'submitted';

-- current_version must be a version of this same listing. Deferred so a
-- publish transaction may insert/update in either order; it still cannot
-- commit pointing at another listing's version or a version that does
-- not exist.
ALTER TABLE developer_listings
  ADD CONSTRAINT developer_listings_current_version_fk
  FOREIGN KEY (slug, current_version)
  REFERENCES developer_listing_versions (slug, version)
  ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;

-- publishedHistory: every publish/rollback appends one row, in order.
-- Yank fallback = the newest row here whose version is still published.
CREATE TABLE developer_listing_publications (
  seq        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  slug       text NOT NULL,
  version    text NOT NULL,
  action     text NOT NULL CHECK (action IN ('publish','rollback')),
  actor_id   text NOT NULL CHECK (char_length(btrim(actor_id)) > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (slug, version)
    REFERENCES developer_listing_versions (slug, version) ON DELETE RESTRICT
);
CREATE INDEX developer_publications_listing
  ON developer_listing_publications (slug, seq DESC);

-- Version immutability + state machine + no self-review. The manifest
-- fields never change after submission; status moves only
-- submitted -> approved|rejected, approved -> published,
-- published -> yanked. Anything else (including resurrecting a yanked
-- or rejected version) is refused even for a writer bypassing the
-- service.
CREATE OR REPLACE FUNCTION developer_guard_version_update() RETURNS trigger AS $$
DECLARE
  owner text;
BEGIN
  IF NEW.slug IS DISTINCT FROM OLD.slug
     OR NEW.kind IS DISTINCT FROM OLD.kind
     OR NEW.version IS DISTINCT FROM OLD.version
     OR NEW.manifest IS DISTINCT FROM OLD.manifest
     OR NEW.name IS DISTINCT FROM OLD.name
     OR NEW.entry IS DISTINCT FROM OLD.entry
     OR NEW.permissions IS DISTINCT FROM OLD.permissions
     OR NEW.network_hosts IS DISTINCT FROM OLD.network_hosts
     OR NEW.price_amount_minor IS DISTINCT FROM OLD.price_amount_minor
     OR NEW.price_currency IS DISTINCT FROM OLD.price_currency
     OR NEW.min_platform_version IS DISTINCT FROM OLD.min_platform_version
     OR NEW.submitted_at IS DISTINCT FROM OLD.submitted_at THEN
    RAISE EXCEPTION 'developer version % % is immutable', OLD.slug, OLD.version
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'submitted' AND NEW.status IN ('approved','rejected'))
       OR (OLD.status = 'approved' AND NEW.status = 'published')
       OR (OLD.status = 'published' AND NEW.status = 'yanked')) THEN
    RAISE EXCEPTION 'invalid developer version transition % -> %',
      OLD.status, NEW.status USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.review_reviewer_id IS NOT NULL
     AND NEW.review_reviewer_id IS DISTINCT FROM OLD.review_reviewer_id THEN
    SELECT owner_id INTO owner FROM developer_listings WHERE slug = NEW.slug;
    IF NEW.review_reviewer_id = owner THEN
      RAISE EXCEPTION 'listing owner cannot review their own submission'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER developer_versions_guard
  BEFORE UPDATE ON developer_listing_versions
  FOR EACH ROW EXECUTE FUNCTION developer_guard_version_update();

CREATE OR REPLACE FUNCTION developer_guard_version_delete() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'developer versions are immutable and cannot be deleted'
    USING ERRCODE = 'check_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER developer_versions_no_delete
  BEFORE DELETE ON developer_listing_versions
  FOR EACH ROW EXECUTE FUNCTION developer_guard_version_delete();

-- Hashed API keys (api-keys.js). The raw key is returned once at
-- creation and never reaches this schema; lookup is by hash, prefix is
-- only a display/identification fragment.
CREATE TABLE developer_api_keys (
  id           text PRIMARY KEY,
  developer_id text NOT NULL
                 REFERENCES developer_developers(id) ON DELETE RESTRICT,
  prefix       text NOT NULL CHECK (prefix LIKE 'main\_dev\_%')
                 CHECK (char_length(prefix) = 17),
  key_hash     text NOT NULL UNIQUE CHECK (key_hash ~ '^[0-9a-f]{64}$'),
  scopes       text[] NOT NULL DEFAULT '{}',
  created_at   timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz,
  revoked_at   timestamptz,
  CHECK (revoked_at IS NULL OR revoked_at >= created_at)
);
CREATE INDEX developer_api_keys_developer
  ON developer_api_keys (developer_id, created_at DESC);
CREATE INDEX developer_api_keys_live
  ON developer_api_keys (developer_id) WHERE revoked_at IS NULL;

COMMIT;
