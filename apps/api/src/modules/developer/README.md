# Developer module (marketplace core)

Real, dependency-free logic: manifest validation (slug/permissions/network
allowlist/price), semver ranges, listing review state machine
(submitted -> approved/rejected -> published -> yanked, rollback, immutable
versions, no self-review), exact integer revenue split, hashed API keys,
HMAC webhooks with replay window, plugin capability gate + timeout + quota.

Schema: `migrations/0001_developer.sql` (immutable versions, state-machine
+ no-self-review triggers, hashed API keys). Honest limits: storage is still the in-memory reference implementation until the host
wires the PostgreSQL adapter below, keeping the same transitions; sandbox here is
permission gating,
not process isolation. Parent app wires HTTP routes/auth; nothing here
claims a live marketplace.

Run: `node --test tests/*.test.js`

## PostgreSQL adapter (Wave 16)

`postgres-store.js` exports `PostgresDeveloperStore` over the `packages/db` adapter port,
persisting developers, listings, immutable versions, review/publish/yank transitions, publication history and hash-only API keys. `hydrate()` loads a snapshot at boot into the existing
synchronous service; the write methods persist each record in the exact
shapes the service produces. Honest scope: this is the durable layer
beside the in-memory service, not yet a drop-in database-backed service —
wiring every mutation through to these writes (and the service/BYPASSRLS
connection for hydrate) is host/coordinator work. Tests
(`tests/postgres-store.test.js`) run the real `packages/db` adapter over a
recording fake pool; no live PostgreSQL has been exercised.
