# Developer module (marketplace core)

Real, dependency-free logic: manifest validation (slug/permissions/network
allowlist/price), semver ranges, listing review state machine
(submitted -> approved/rejected -> published -> yanked, rollback, immutable
versions, no self-review), exact integer revenue split, hashed API keys,
HMAC webhooks with replay window, plugin capability gate + timeout + quota.

Honest limits: storage is in-memory reference implementation (swap Maps for
DB tables keeping the same transitions); sandbox here is permission gating,
not process isolation. Parent app wires HTTP routes/auth; nothing here
claims a live marketplace.

Run: `node --test tests/*.test.js`
