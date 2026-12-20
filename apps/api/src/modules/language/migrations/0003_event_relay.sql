-- language: event relay marker (Wave 19 tenant-scoped persistence).
-- language_events is an outbox: drainEvents() relays queued events
-- into the audit chain. Without a relayed marker, hydrate() would
-- reload already-relayed events after a restart and relay them a
-- second time. relayed_at records the drain; hydrate loads only
-- unrelayed events. Existing rows stay NULL (unrelayed) — they were
-- never proven relayed, so replaying them once is the honest side.
BEGIN;

ALTER TABLE language_events ADD COLUMN relayed_at timestamptz;

CREATE INDEX language_events_unrelayed
  ON language_events (tenant_id, created_at) WHERE relayed_at IS NULL;

COMMIT;
