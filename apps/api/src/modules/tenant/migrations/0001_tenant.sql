-- Tenant module schema (PostgreSQL). Owner: tenant module only.
-- Mirrors types.ts/service.ts/slug.ts: one tenant per subdomain slug, the
-- draft -> pending_review -> active status machine with suspension that
-- preserves data, and one role per account per tenant.
--
-- What the database enforces that the in-memory repository could not:
--   * slug uniqueness is a UNIQUE constraint, so two concurrent creates
--     with the same slug cannot both pass a check-then-insert race; the
--     loser gets a unique violation the adapter maps to SUBDOMAIN_TAKEN.
--     Slugs are never recycled, not even after close (findTenantBySlug in
--     service.ts still finds closed tenants), so the constraint is
--     unconditional rather than partial on status.
--   * one membership per (tenant, account) is a UNIQUE constraint.
--   * the last owner cannot be demoted or removed, and max_members cannot
--     be exceeded, enforced by triggers that lock the tenant row first so
--     concurrent member writes serialise instead of racing the count.
-- What stays in the service (not expressible as a CHECK): confusable /
-- one-edit / hyphen-token reserved-slug rejection (slug.ts), IANA timezone
-- validity, role-rank escalation rules, and status-transition legality.
-- Exact reserved slugs ARE checked below as defence in depth.
--
-- RLS: enabled with a tenant-isolation policy keyed on app.tenant_id
-- (packages/db withTenant), like the other tenant-scoped modules. The
-- pre-context flows -- create, slug availability, host resolution,
-- list-my-tenants -- run on the service/owner connection before any
-- tenant context exists; these tables are never exposed to user APIs
-- directly. Suspension preserves every row; nothing here deletes data.

BEGIN;

CREATE TABLE tenant_tenants (
  id                    text PRIMARY KEY,
  -- One slug rule everywhere (slug.ts): 3-40 chars, lowercase
  -- letters/digits/hyphens, never starting/ending with a hyphen, no "--".
  slug                  text NOT NULL UNIQUE
                          CHECK (char_length(slug) BETWEEN 3 AND 40)
                          CHECK (slug ~ '^[a-z0-9]([a-z0-9-]{1,38}[a-z0-9])?$')
                          CHECK (slug NOT LIKE '%--%')
                          CHECK (slug NOT IN (
                            'student','teacher','parent','developer','creator',
                            'books','ops','theme','plugin','mail','auth','api',
                            'ebook','institute','institution','admin',
                            'administrator','app','billing','dashboard','gov',
                            'government','help','login','main','moderator',
                            'official','register','root','security','staff',
                            'superadmin','support','system','ukeea','www')),
  kind                  text NOT NULL CHECK (kind IN (
                          'kindergarten','primary_school','school','college',
                          'school_and_college','madrasa','university',
                          'polytechnic','coaching','shop','creator_space',
                          'custom')),
  status                text NOT NULL DEFAULT 'draft' CHECK (status IN
                          ('draft','pending_review','active','suspended','closed')),
  -- Status to restore when a suspension is lifted. Set exactly while
  -- suspended; service.ts also retains it when a suspended tenant is
  -- closed, so 'closed' may carry either value, the live states may not.
  suspended_from        text CHECK (suspended_from IN
                          ('draft','pending_review','active')),
  -- TenantSettings, flattened (types.ts). display_name is stored trimmed.
  display_name          text NOT NULL
                          CHECK (char_length(btrim(display_name)) BETWEEN 1 AND 120),
  brand_color           text NOT NULL DEFAULT '#14532d'
                          CHECK (brand_color ~ '^#[0-9a-f]{6}$'),
  locale                text NOT NULL DEFAULT 'bn' CHECK (locale IN ('bn','en')),
  timezone              text NOT NULL DEFAULT 'Asia/Dhaka'
                          CHECK (char_length(timezone) BETWEEN 1 AND 64),
  max_members           integer NOT NULL DEFAULT 100 CHECK (max_members >= 1),
  created_by_account_id text NOT NULL
                          CHECK (char_length(btrim(created_by_account_id)) > 0),
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CHECK (updated_at >= created_at),
  CHECK (status <> 'suspended' OR suspended_from IS NOT NULL),
  CHECK (status NOT IN ('draft','pending_review','active')
         OR suspended_from IS NULL)
);
CREATE INDEX tenant_tenants_status ON tenant_tenants (status, created_at);
CREATE INDEX tenant_tenants_creator ON tenant_tenants (created_by_account_id);

CREATE TABLE tenant_memberships (
  id         text PRIMARY KEY,
  tenant_id  text NOT NULL REFERENCES tenant_tenants(id) ON DELETE RESTRICT,
  account_id text NOT NULL CHECK (char_length(btrim(account_id)) > 0),
  role       text NOT NULL CHECK (role IN
               ('owner','admin','manager','member','viewer')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- One role per account per tenant (types.ts).
  UNIQUE (tenant_id, account_id),
  CHECK (updated_at >= created_at)
);
CREATE INDEX tenant_memberships_account
  ON tenant_memberships (account_id, tenant_id);
CREATE INDEX tenant_memberships_tenant_role
  ON tenant_memberships (tenant_id, role);

-- Quota + last-owner guards. Both lock the tenant row FOR UPDATE first:
-- without that, two concurrent inserts could each count below the quota
-- (or two owners could each demote the other) and both commit.
CREATE OR REPLACE FUNCTION tenant_guard_membership_insert() RETURNS trigger AS $$
DECLARE
  quota integer;
  current_count integer;
BEGIN
  SELECT max_members INTO quota FROM tenant_tenants
    WHERE id = NEW.tenant_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tenant % does not exist', NEW.tenant_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;
  SELECT count(*) INTO current_count FROM tenant_memberships
    WHERE tenant_id = NEW.tenant_id;
  IF current_count >= quota THEN
    RAISE EXCEPTION 'tenant % member quota % exceeded', NEW.tenant_id, quota
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER tenant_memberships_quota
  BEFORE INSERT ON tenant_memberships
  FOR EACH ROW EXECUTE FUNCTION tenant_guard_membership_insert();

CREATE OR REPLACE FUNCTION tenant_guard_last_owner() RETURNS trigger AS $$
DECLARE
  owners integer;
BEGIN
  IF OLD.role <> 'owner' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.role = 'owner' THEN
    RETURN NEW;
  END IF;
  -- Serialise against concurrent owner changes in the same tenant.
  PERFORM 1 FROM tenant_tenants WHERE id = OLD.tenant_id FOR UPDATE;
  SELECT count(*) INTO owners FROM tenant_memberships
    WHERE tenant_id = OLD.tenant_id AND role = 'owner';
  IF owners <= 1 THEN
    RAISE EXCEPTION 'tenant % must keep at least one owner', OLD.tenant_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER tenant_memberships_last_owner
  BEFORE UPDATE OF role OR DELETE ON tenant_memberships
  FOR EACH ROW EXECUTE FUNCTION tenant_guard_last_owner();

ALTER TABLE tenant_tenants     ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_memberships ENABLE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON tenant_tenants
  USING (id = current_setting('app.tenant_id', true))
  WITH CHECK (id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON tenant_memberships
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

COMMIT;
