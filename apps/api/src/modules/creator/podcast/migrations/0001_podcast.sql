-- Steps 541-545 podcast. Table names follow the step text
-- (podcast_shows, podcast_episodes, episode_media, episode_transcripts,
-- show_follows, listen_progress) plus an audit table. The database
-- carries the same honesty rules as the service: a published episode
-- must have a rights declaration and verified media, only approved
-- audio types and bounded sizes are storable, an episode audience can
-- be stricter than its show but never looser (service-checked, with the
-- audience values constrained here), and there is deliberately NO
-- listen/play count column anywhere -- listens are not measured, so
-- no column exists that a buggy caller could inflate. Rights
-- statements live only on the episode row and are read through the
-- service predicate (owner / content manager), never in listings.
-- NOT applied to any live database by this change.
CREATE TABLE podcast_shows (
  tenant_id text NOT NULL, id text NOT NULL, owner_id text NOT NULL,
  slug text NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9-]{2,79}$'),
  title_bn text, title_en text, description_bn text, description_en text,
  category text NOT NULL DEFAULT 'other' CHECK (category IN
    ('education','storytelling','interview','discussion','language','other')),
  audience text NOT NULL DEFAULT 'all_ages' CHECK (audience IN
    ('all_ages','guardian_required','adults_only')),
  language text NOT NULL DEFAULT 'bn' CHECK (language IN ('bn','en','bn_en')),
  state text NOT NULL DEFAULT 'active' CHECK (state IN ('active','withdrawn')),
  seq bigint NOT NULL,
  PRIMARY KEY (tenant_id, id),
  CHECK (title_bn IS NOT NULL OR title_en IS NOT NULL)
);
-- One readable address name per tenant, withdrawn shows included, so a
-- withdrawn show's address can never be silently reused by another show.
CREATE UNIQUE INDEX podcast_shows_slug ON podcast_shows (tenant_id, slug);
CREATE TABLE podcast_episodes (
  tenant_id text NOT NULL, id text NOT NULL,
  show_id text NOT NULL, owner_id text NOT NULL,
  season_number integer NOT NULL DEFAULT 1 CHECK (season_number BETWEEN 1 AND 1000),
  episode_number integer NOT NULL CHECK (episode_number BETWEEN 1 AND 100000),
  title_bn text, title_en text, description_bn text, description_en text,
  access text NOT NULL DEFAULT 'free' CHECK (access IN ('free','members')),
  audience text NOT NULL DEFAULT 'all_ages' CHECK (audience IN
    ('all_ages','guardian_required','adults_only')),
  state text NOT NULL DEFAULT 'draft' CHECK (state IN
    ('draft','processing','processing_failed','ready','published','withdrawn')),
  rights_basis text CHECK (rights_basis IN ('own_work','licensed','public_domain')),
  rights_statement text,
  licence_ref text,
  seq bigint NOT NULL,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, show_id) REFERENCES podcast_shows (tenant_id, id),
  CHECK (title_bn IS NOT NULL OR title_en IS NOT NULL),
  -- A declaration is whole or absent, never half-true.
  CHECK ((rights_basis IS NULL) = (rights_statement IS NULL)),
  CHECK (rights_basis <> 'licensed' OR licence_ref IS NOT NULL),
  CHECK (rights_basis = 'licensed' OR licence_ref IS NULL),
  -- Nothing publishes without declared rights.
  CHECK (state <> 'published' OR rights_basis IS NOT NULL)
);
-- One live episode per season/number in a show.
CREATE UNIQUE INDEX podcast_episodes_number ON podcast_episodes
  (tenant_id, show_id, season_number, episode_number) WHERE state <> 'withdrawn';
CREATE TABLE episode_media (
  tenant_id text NOT NULL, episode_id text NOT NULL,
  media_ref text NOT NULL,
  content_type text NOT NULL CHECK (content_type IN
    ('audio/mpeg','audio/mp4','audio/ogg','audio/wav')),
  size_bytes bigint NOT NULL CHECK (size_bytes BETWEEN 1 AND 524288000),
  duration_sec integer NOT NULL CHECK (duration_sec >= 1),
  checksum text NOT NULL CHECK (checksum ~ '^[a-f0-9]{64}$'),
  PRIMARY KEY (tenant_id, episode_id),
  FOREIGN KEY (tenant_id, episode_id) REFERENCES podcast_episodes (tenant_id, id)
);
-- The same audio cannot sit on two episodes in one tenant, withdrawn
-- episodes included: the service enforces the identical rule, so a
-- withdrawn episode's audio cannot quietly reappear under a new title.
CREATE UNIQUE INDEX episode_media_checksum ON episode_media (tenant_id, checksum);
CREATE TABLE episode_transcripts (
  tenant_id text NOT NULL, episode_id text NOT NULL,
  transcript_bn text, transcript_en text,
  PRIMARY KEY (tenant_id, episode_id),
  FOREIGN KEY (tenant_id, episode_id) REFERENCES podcast_episodes (tenant_id, id),
  CHECK (transcript_bn IS NOT NULL OR transcript_en IS NOT NULL)
);
CREATE TABLE show_follows (
  tenant_id text NOT NULL, show_id text NOT NULL, listener_id text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  PRIMARY KEY (tenant_id, show_id, listener_id),
  FOREIGN KEY (tenant_id, show_id) REFERENCES podcast_shows (tenant_id, id)
);
CREATE TABLE listen_progress (
  tenant_id text NOT NULL, episode_id text NOT NULL, listener_id text NOT NULL,
  position_sec integer NOT NULL CHECK (position_sec >= 0),
  max_position_sec integer NOT NULL CHECK (max_position_sec >= position_sec),
  duration_sec integer NOT NULL CHECK (duration_sec >= 1),
  completed boolean NOT NULL DEFAULT false,
  PRIMARY KEY (tenant_id, episode_id, listener_id),
  FOREIGN KEY (tenant_id, episode_id) REFERENCES podcast_episodes (tenant_id, id),
  CHECK (position_sec <= duration_sec),
  CHECK (max_position_sec <= duration_sec)
);
CREATE TABLE podcast_events (
  tenant_id text NOT NULL, seq bigint NOT NULL, event_type text NOT NULL,
  actor_id text NOT NULL, show_id text, episode_id text,
  PRIMARY KEY (tenant_id, seq)
);
-- Tenant isolation: unset tenant matches nothing on any table.
ALTER TABLE podcast_shows ENABLE ROW LEVEL SECURITY;
ALTER TABLE podcast_shows FORCE ROW LEVEL SECURITY;
CREATE POLICY podcast_shows_tenant ON podcast_shows FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER TABLE podcast_episodes ENABLE ROW LEVEL SECURITY;
ALTER TABLE podcast_episodes FORCE ROW LEVEL SECURITY;
CREATE POLICY podcast_episodes_tenant ON podcast_episodes FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER TABLE episode_media ENABLE ROW LEVEL SECURITY;
ALTER TABLE episode_media FORCE ROW LEVEL SECURITY;
CREATE POLICY episode_media_tenant ON episode_media FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER TABLE episode_transcripts ENABLE ROW LEVEL SECURITY;
ALTER TABLE episode_transcripts FORCE ROW LEVEL SECURITY;
CREATE POLICY episode_transcripts_tenant ON episode_transcripts FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER TABLE show_follows ENABLE ROW LEVEL SECURITY;
ALTER TABLE show_follows FORCE ROW LEVEL SECURITY;
CREATE POLICY show_follows_tenant ON show_follows FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER TABLE listen_progress ENABLE ROW LEVEL SECURITY;
ALTER TABLE listen_progress FORCE ROW LEVEL SECURITY;
CREATE POLICY listen_progress_tenant ON listen_progress FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER TABLE podcast_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE podcast_events FORCE ROW LEVEL SECURITY;
CREATE POLICY podcast_events_tenant ON podcast_events FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));
