# Analytics module (product analytics)

Pseudonymous product analytics: validated event ingestion, privacy rejection
(no PII keys or PII-shaped values), aggregation over **real stored events
only**, strict tenant isolation, tenant-scoped export, and a kill-switch.
Plain JS ESM, no dependencies, in-memory reference store.

Run: `node --test tests/*.test.js` (25 tests)

## Honest numbers rule

No sampling, no estimates, no invented baselines. An empty tenant returns
zeros; any rate with a zero denominator is `null` (never 0% or 100%);
retention cells for periods that have not started are `null`, and the
current partial period is flagged `complete: false`; exports report
`totalMatching` + `truncated` so a partial export cannot pose as a full one;
batch ingestion reports per-item outcomes whose counts sum to the batch size.

## Events

```js
svc.ingest({
  tenantId: "tenant-a",            // required on every call, every method
  name: "course_completed",        // ^[a-z][a-z0-9_.-]{1,63}$
  subjectId: "user-1",             // pseudonymous; and/or anonymousId
  sessionId: "sess-9",             // optional, pseudonymous
  occurredAt: "2026-01-14T10:00:00.000Z", // default: now; 5-min future skew,
                                   // 90-day backfill window (configurable)
  properties: { course_id: "c1", score: 92 }, // flat scalars only, ≤32 keys,
                                   // strings ≤256 chars
  context: { platform: "web", locale: "bn-BD", country: "BD" }, // allowlist:
                                   // platform|appVersion|locale|country|channel|surface
  idempotencyKey: "evt-…",         // optional; scoped tenant+identity+ingest
                                   // (SEC-17): same scope+key+payload =
                                   // duplicate, different payload = conflict,
                                   // another identity's key never collides
})
// -> { status: "stored" | "duplicate" | "dropped_opt_out", event }
```

Unknown top-level fields are rejected. `ingestBatch` (≤500) returns
`{ accepted, duplicates, droppedOptOut, rejected, results[] }`.

## Privacy (the hard rule)

- **No PII keys**: ~70 normalized key names (`email`, `phone_number`,
  `fullName`, `ip_address`, `password`, `lat`, `nid`, `bkash_number`, …) are
  rejected in any spelling/casing, nested included (`privacy.js` `PII_KEYS`).
- **No PII-shaped values** under innocent keys: email-shaped strings,
  Luhn-valid card numbers, JWTs and bearer tokens are rejected.
- **Pseudonymous ids only**: `subjectId`/`anonymousId` must not be an email
  or phone number. The parent app owns the user→id mapping; analytics never
  learns who anyone is. Context is coarse only (country code, never precise
  location; no user-agent, IP, or device id).
- Rejection, never silent stripping — a stripped event would hide the
  caller's instrumentation bug. Rejected events are not stored.
- **Opt-out**: `optOut(tenantId, identity)` — later events for that identity
  are dropped and reported `dropped_opt_out`, never stored or faked.
- **Erasure**: `eraseSubject(tenantId, identity, { alsoOptOut })` deletes
  that identity's events in that tenant and returns the real deleted count.
- **Retention purge**: `purgeExpired(tenantId)` drops events older than the
  horizon (default 395 days).

## Tenant isolation

Every method requires `tenantId`; the store keeps per-tenant buckets and has
**no cross-tenant read path at all** — aggregation and export only ever see
one tenant's events and opt-outs are per-tenant, idempotency keys are
scoped per tenant+identity (SEC-17, Wave 15), and the same subject id
in two tenants is two unrelated identities. The migration
mirrors this with PostgreSQL row-level security (`app.tenant_id` setting;
unset = no rows, fail closed).

## Aggregation (all tenant-scoped, `[from, to)` ranges, ≤366 days)

- `summary(tenantId, { from, to, name })` — totals, distinct subjects/
  sessions, first/last event, per-name counts.
- `timeseries(tenantId, { bucket: "hour"|"day"|"week", name, from, to })` —
  zero-filled UTC buckets (ISO weeks); empty tenant with no range = `rows: []`.
- `funnel(tenantId, { steps, windowMs, from, to })` — ordered 2–10 step
  funnel per subject; out-of-order/skipped steps don't convert; optional
  completion window (later restarts can still convert); conversion from
  first/previous step and median completion time (`null` if none completed).
- `retention(tenantId, { period: "day"|"week", periods, cohortEvent,
  returnEvent, from, to })` — cohort = period of first-ever event (full
  history is consulted, so old subjects never reappear as new cohorts);
  cells carry `retained`, `rate`, `complete`.
- `breakdown(tenantId, { property, name, limit, from, to })` — by property
  or `context.<key>`; missing values form a `null` group; truncation flagged.

## Export

`exportEvents(tenantId, { format: "json"|"csv", limit ≤10000, name, from, to })`
— that tenant's events only, CSV-escaped with spreadsheet formula-injection
guard, honest `totalMatching`/`exported`/`truncated`.

## Kill-switch

Flags `module`, `ingestion`, `aggregation`, `export` (disabling requires
actor + reason, audit history kept). Gated calls throw `MODULE_DISABLED` —
nothing silently succeeds. Privacy operations (opt-out, erasure, purge) are
**never** gated: deletion/opt-out must not wait for a flag.

## Limits & honest gaps

- Storage is an in-memory reference implementation (per-tenant event cap,
  default 1,000,000, refuses loudly instead of dropping history).
  `migrations/0001_analytics.sql` (+ `.down.sql`) is the matching PostgreSQL
  schema with PII-key CHECKs, context allowlist and RLS — it has **not** been
  applied to a live database here.
- The parent app must wire HTTP routes and authentication/authorization
  (who may ingest or read for a tenant), schedule `purgeExpired`, persist
  kill-switch state/history, and set `app.tenant_id` per transaction.
- No real-time streaming, no identity stitching (anonymous→subject merging),
  no sampling/approximation — counts are exact over stored events, so very
  large tenants will want the SQL store (and possibly rollups) in production.

## PostgreSQL adapter (Wave 16)

`postgres-store.js` exports `PostgresAnalyticsStore` over the `packages/db` adapter port,
persisting tenant-scoped events with SEC-17 idempotency scope, opt-outs, identity erasure, retention purge and kill-switch history. No cross-tenant read exists. `hydrate()` loads a snapshot at boot into the existing
synchronous service; the write methods persist each record in the exact
shapes the service produces. Honest scope: this is the durable layer
beside the in-memory service, not yet a drop-in database-backed service —
wiring every mutation through to these writes (and the service/BYPASSRLS
connection for hydrate) is host/coordinator work. Tests
(`tests/postgres-store.test.js`) run the real `packages/db` adapter over a
recording fake pool; no live PostgreSQL has been exercised.
