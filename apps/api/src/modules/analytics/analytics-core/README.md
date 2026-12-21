# Analytics core (steps 521-525)

Honest reporting over **recorded events only**: versioned metric
definitions, tenant- and scope-isolated overview/metric/rollup reads,
small-group suppression, aggregate-only export, and a dead-letter
list for unknown events. The existing `../` analytics module is
untouched (read-only); this disjoint layer is not wired into shared
routing — the Coordinator wires it.

Run: `node --test tests/*.test.js` (22 tests, Bangla names)

## Honest numbers rule

- Every value is counted from the ledger, an honest zero, or
  suppressed. No sampling, estimates, invented baselines or profiles.
- A group with 1–4 distinct subjects is suppressed (`value: null`);
  zero is shown. Breakdowns add complementary suppression so a hidden
  group cannot be recovered by subtraction from visible groups.
- A rate needs a real, showable denominator; otherwise `null`, never
  an invented 0% or 100%. Numerator and denominator travel with it.
- Every result carries `source: "recorded_events"` and the
  `definitionVersion` it was counted under; old definition versions
  stay readable so old numbers keep their meaning.
- Exports carry aggregate rows only, the same suppression, and honest
  `totalMatching`/`exported`/`truncated`.

## Privacy and isolation

Events carry only an opaque subject reference (stored solely as a
tenant-salted SHA-256 hash), a scope id, a day, and allowlisted
code-valued dimensions (`category|channel|level|course_ref|store_ref`).
There is no field for a name, contact detail, free text or precise
location; anything outside the allowlist is rejected, not stripped.
Unknown event names are quarantined (name + reason, no payload) and
never counted. Duplicate event ids never double-count; the same id
with different data is a conflict.

Tenant and role come from the host actor only. Teachers and sellers
see only their own scope; institution admins and directors see their
tenant; super admins read in a tenant context and every read/export
is audited (bn+en messages, no subject references). Audit failure
fails the read closed. Another tenant's or scope's export returns the
same `NOT_FOUND` as a nonexistent one; export ids are UUIDs.

## API

`POST /analytics/events`, `GET /analytics/overview`,
`GET /analytics/metrics/:key` (optional `dimension`, `definitionVersion`,
`fromDay`, `toDay`), `POST /analytics/exports`, `GET /analytics/exports/:id`,
`GET|POST /analytics/metric-definitions`, `GET /analytics/dead-letters`,
`GET /analytics/daily-rollup`. Overview responses include a
mobile-first screen model with bn/en labels and honest empty and
suppressed states.

## Honest gaps

In-memory reference store; `migrations/0001_analytics_core.sql` is the
matching PostgreSQL schema (new tables, FORCE RLS) and has **not**
been applied to a live database. Host must wire routes, auth, the
audit sink and event producers; producer honesty (whether an event
really happened) cannot be verified here. Customers 0, revenue 0,
pilot 0.
