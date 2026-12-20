-- Domains (platform subdomains/slugs + tenant custom domains). PostgreSQL.
-- Mirrors service.js: same slug rule (3-40, lowercase/digits/single
-- hyphens), same statuses, tombstones retained for reuse bans, DNS TXT
-- token stored ONLY as a SHA-256 hash, and SSL 'active' impossible without
-- a recorded expiry + issuer (honest SSL state enforced by CHECK).
BEGIN;

CREATE TABLE domains_slugs (
  slug TEXT PRIMARY KEY
    CHECK (char_length(slug) BETWEEN 3 AND 40)
    CHECK (slug ~ '^[a-z0-9]([a-z0-9-]{1,38}[a-z0-9])?$')
    CHECK (slug NOT LIKE '%--%'),
  tenant_id TEXT,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active','released','banned')),
  claimed_at TIMESTAMPTZ,
  released_at TIMESTAMPTZ,
  -- NULL reuse_ban_until on a banned slug means permanent. A released slug
  -- always carries its ban end; a different tenant may not claim before it.
  reuse_ban_until TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (status <> 'active' OR (tenant_id IS NOT NULL AND claimed_at IS NOT NULL)),
  CHECK (status <> 'released' OR (released_at IS NOT NULL AND reuse_ban_until IS NOT NULL)),
  CHECK (status <> 'banned' OR reuse_ban_until IS NULL)
);
-- One active slug per tenant (rename releases the old tombstone first).
CREATE UNIQUE INDEX domains_slugs_one_active_per_tenant
  ON domains_slugs (tenant_id) WHERE status = 'active';
CREATE INDEX domains_slugs_reuse_ban_idx
  ON domains_slugs (reuse_ban_until) WHERE status = 'released';

CREATE TABLE domains_custom_domains (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  domain TEXT NOT NULL
    CHECK (char_length(domain) BETWEEN 4 AND 253)
    CHECK (domain ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$'),
  status TEXT NOT NULL DEFAULT 'pending_dns' CHECK (status IN (
    'pending_dns','verified','verification_expired','verification_lost','removed')),
  -- SHA-256 hex of the TXT token; the token itself is never stored.
  token_hash TEXT CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  token_expires_at TIMESTAMPTZ,
  verified_at TIMESTAMPTZ,
  verified_ever BOOLEAN NOT NULL DEFAULT FALSE,
  last_checked_at TIMESTAMPTZ,
  last_check_outcome TEXT CHECK (last_check_outcome IN (
    'txt_matched','txt_not_found','txt_mismatch','dns_lookup_failed',
    'dns_resolver_not_configured','token_expired')),
  attempts INT NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  ssl_status TEXT NOT NULL DEFAULT 'not_started' CHECK (ssl_status IN (
    'not_started','pending','active','failed','expired')),
  ssl_reason TEXT,
  ssl_expires_at TIMESTAMPTZ,
  ssl_issuer TEXT,
  ssl_checked_at TIMESTAMPTZ,
  routing_status TEXT NOT NULL DEFAULT 'not_checked'
    CHECK (routing_status IN ('not_checked','confirmed')),
  routing_evidence TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  removed_at TIMESTAMPTZ,
  reuse_ban_until TIMESTAMPTZ,
  -- Honest states: verified needs a verification time; active SSL needs a
  -- real certificate expiry + issuer; confirmed routing needs evidence.
  CHECK (status <> 'verified' OR verified_at IS NOT NULL),
  CHECK (ssl_status <> 'active' OR (ssl_expires_at IS NOT NULL AND ssl_issuer IS NOT NULL)),
  CHECK (routing_status <> 'confirmed' OR routing_evidence IS NOT NULL),
  CHECK (status <> 'removed' OR removed_at IS NOT NULL),
  CHECK (status <> 'pending_dns' OR token_hash IS NOT NULL)
);
-- A domain can be live for at most one tenant at a time (no takeover);
-- removed tombstones are retained for the reuse ban.
CREATE UNIQUE INDEX domains_custom_domains_one_live
  ON domains_custom_domains (domain) WHERE status <> 'removed';
CREATE INDEX domains_custom_domains_tenant_idx
  ON domains_custom_domains (tenant_id, status);
CREATE INDEX domains_custom_domains_pending_expiry_idx
  ON domains_custom_domains (token_expires_at) WHERE status = 'pending_dns';
CREATE INDEX domains_custom_domains_reuse_ban_idx
  ON domains_custom_domains (domain, reuse_ban_until) WHERE status = 'removed';

CREATE TABLE domains_reserved_names (
  name TEXT PRIMARY KEY
    CHECK (char_length(name) BETWEEN 2 AND 40)
    CHECK (name ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?$'),
  category TEXT NOT NULL DEFAULT 'ops',
  added_by TEXT,
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Built-in reserved list, generated from reserved.js (RESERVED_SLUGS).
INSERT INTO domains_reserved_names (name, category) VALUES
  ('abuse', 'authSecurity'),
  ('account', 'authSecurity'),
  ('accounts', 'authSecurity'),
  ('admin', 'authSecurity'),
  ('administrator', 'authSecurity'),
  ('ai', 'systemPanels'),
  ('all', 'authority'),
  ('alpha', 'authority'),
  ('amazon', 'authority'),
  ('analytics', 'systemPanels'),
  ('anonymous', 'authority'),
  ('api', 'systemPanels'),
  ('apple', 'authority'),
  ('assets', 'infrastructure'),
  ('auth', 'systemPanels'),
  ('autoconfig', 'infrastructure'),
  ('autodiscover', 'infrastructure'),
  ('automation', 'systemPanels'),
  ('backup', 'infrastructure'),
  ('bank', 'money'),
  ('banking', 'money'),
  ('beta', 'authority'),
  ('billing', 'systemPanels'),
  ('blog', 'authority'),
  ('books', 'systemPanels'),
  ('builder', 'systemPanels'),
  ('business', 'authority'),
  ('cache', 'infrastructure'),
  ('cash', 'money'),
  ('cdn', 'infrastructure'),
  ('chat', 'systemPanels'),
  ('checkout', 'money'),
  ('community', 'systemPanels'),
  ('compliance', 'authSecurity'),
  ('console', 'systemPanels'),
  ('course', 'systemPanels'),
  ('courses', 'systemPanels'),
  ('court', 'authority'),
  ('creator', 'systemPanels'),
  ('dashboard', 'systemPanels'),
  ('database', 'infrastructure'),
  ('db', 'infrastructure'),
  ('default', 'authority'),
  ('demo', 'authority'),
  ('dev', 'authority'),
  ('developer', 'systemPanels'),
  ('dkim', 'infrastructure'),
  ('dmarc', 'infrastructure'),
  ('dns', 'infrastructure'),
  ('domain', 'systemPanels'),
  ('domains', 'systemPanels'),
  ('download', 'infrastructure'),
  ('downloads', 'infrastructure'),
  ('ebook', 'systemPanels'),
  ('edge', 'infrastructure'),
  ('enterprise', 'authority'),
  ('everyone', 'authority'),
  ('example', 'authority'),
  ('facebook', 'authority'),
  ('file', 'infrastructure'),
  ('files', 'infrastructure'),
  ('finance', 'money'),
  ('free', 'authority'),
  ('ftp', 'infrastructure'),
  ('gateway', 'infrastructure'),
  ('google', 'authority'),
  ('gov', 'authority'),
  ('government', 'authority'),
  ('guest', 'authority'),
  ('headquarters', 'authority'),
  ('health', 'authority'),
  ('help', 'authSecurity'),
  ('helpdesk', 'authSecurity'),
  ('host', 'infrastructure'),
  ('hq', 'authority'),
  ('identity', 'authSecurity'),
  ('images', 'infrastructure'),
  ('imap', 'infrastructure'),
  ('img', 'infrastructure'),
  ('institute', 'systemPanels'),
  ('institution', 'systemPanels'),
  ('internal', 'infrastructure'),
  ('invoice', 'money'),
  ('invoices', 'money'),
  ('learn', 'systemPanels'),
  ('learning', 'systemPanels'),
  ('learnova', 'authority'),
  ('legal', 'authSecurity'),
  ('localhost', 'infrastructure'),
  ('login', 'authSecurity'),
  ('logout', 'authSecurity'),
  ('mail', 'systemPanels'),
  ('main', 'authority'),
  ('market', 'systemPanels'),
  ('media', 'infrastructure'),
  ('meta', 'authority'),
  ('mfa', 'authSecurity'),
  ('microsoft', 'authority'),
  ('miniapps', 'systemPanels'),
  ('ministry', 'authority'),
  ('mod', 'authSecurity'),
  ('moderator', 'authSecurity'),
  ('money', 'money'),
  ('mx', 'infrastructure'),
  ('news', 'authority'),
  ('node', 'infrastructure'),
  ('none', 'authority'),
  ('notifications', 'systemPanels'),
  ('ns', 'infrastructure'),
  ('null', 'authority'),
  ('oauth', 'authSecurity'),
  ('official', 'authority'),
  ('official-site', 'authority'),
  ('ops', 'systemPanels'),
  ('origin', 'infrastructure'),
  ('otp', 'authSecurity'),
  ('panel', 'systemPanels'),
  ('parent', 'systemPanels'),
  ('passkey', 'authSecurity'),
  ('password', 'authSecurity'),
  ('pay', 'money'),
  ('payment', 'money'),
  ('payments', 'money'),
  ('payout', 'money'),
  ('payouts', 'money'),
  ('ping', 'authority'),
  ('plans', 'money'),
  ('platform', 'authority'),
  ('plugin', 'systemPanels'),
  ('police', 'authority'),
  ('policy', 'authSecurity'),
  ('polyglotos', 'authority'),
  ('pop', 'infrastructure'),
  ('pop3', 'infrastructure'),
  ('portal', 'systemPanels'),
  ('premium', 'authority'),
  ('press', 'authority'),
  ('preview', 'authority'),
  ('pricing', 'money'),
  ('privacy', 'authSecurity'),
  ('private', 'infrastructure'),
  ('pro', 'authority'),
  ('prod', 'authority'),
  ('production', 'authority'),
  ('profile', 'authSecurity'),
  ('proxy', 'infrastructure'),
  ('public', 'authority'),
  ('recover', 'authSecurity'),
  ('recovery', 'authSecurity'),
  ('redis', 'infrastructure'),
  ('refund', 'money'),
  ('refunds', 'money'),
  ('register', 'authSecurity'),
  ('report', 'authSecurity'),
  ('reputation', 'systemPanels'),
  ('reset', 'authSecurity'),
  ('root', 'authSecurity'),
  ('safety', 'authSecurity'),
  ('sample', 'authority'),
  ('sandbox', 'authority'),
  ('search', 'systemPanels'),
  ('secure', 'authSecurity'),
  ('security', 'authSecurity'),
  ('server', 'infrastructure'),
  ('session', 'authSecurity'),
  ('settings', 'authSecurity'),
  ('sftp', 'infrastructure'),
  ('shop', 'systemPanels'),
  ('signin', 'authSecurity'),
  ('signout', 'authSecurity'),
  ('signup', 'authSecurity'),
  ('site', 'systemPanels'),
  ('sites', 'systemPanels'),
  ('smtp', 'infrastructure'),
  ('socket', 'infrastructure'),
  ('spf', 'infrastructure'),
  ('sso', 'systemPanels'),
  ('staff', 'authSecurity'),
  ('staging', 'authority'),
  ('static', 'infrastructure'),
  ('status', 'authority'),
  ('store', 'systemPanels'),
  ('stream', 'infrastructure'),
  ('student', 'systemPanels'),
  ('subscription', 'money'),
  ('subscriptions', 'money'),
  ('superadmin', 'authSecurity'),
  ('support', 'authSecurity'),
  ('system', 'authSecurity'),
  ('teacher', 'systemPanels'),
  ('tenant', 'systemPanels'),
  ('tenants', 'systemPanels'),
  ('terms', 'authSecurity'),
  ('test', 'authority'),
  ('testing', 'authority'),
  ('theme', 'systemPanels'),
  ('token', 'authSecurity'),
  ('trust', 'authSecurity'),
  ('ukeea', 'authority'),
  ('undefined', 'authority'),
  ('upload', 'infrastructure'),
  ('uploads', 'infrastructure'),
  ('verification', 'infrastructure'),
  ('verification-badge', 'authority'),
  ('verified', 'authority'),
  ('verify', 'infrastructure'),
  ('video', 'infrastructure'),
  ('vpn', 'infrastructure'),
  ('wallet', 'systemPanels'),
  ('webmail', 'infrastructure'),
  ('ws', 'infrastructure'),
  ('www', 'infrastructure')
ON CONFLICT (name) DO NOTHING;

CREATE TABLE domains_audit_log (
  id TEXT PRIMARY KEY,
  actor_id TEXT,
  tenant_id TEXT,
  action TEXT NOT NULL,
  entity TEXT NOT NULL CHECK (entity IN ('slug','custom_domain','reserved_name')),
  entity_id TEXT NOT NULL,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX domains_audit_entity_idx ON domains_audit_log (entity, entity_id, created_at);

CREATE TABLE domains_kill_switch (
  flag TEXT PRIMARY KEY CHECK (flag IN
    ('module','slugClaim','customDomain','dnsVerification','sslProvisioning','resolution')),
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  changed_by TEXT,
  reason TEXT,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMIT;
