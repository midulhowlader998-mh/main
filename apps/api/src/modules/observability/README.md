# Observability (steps 146–150)

Spec module `platform/observability`, implemented disjoint at
`apps/api/src/modules/observability/`. Health checks, error
collection, metric snapshots and alert rules — from real measurements
only, never fabricated green status or customer/revenue numbers.

## Surface
- Host/server only (never routed): `registerProbe(module, fn)`,
  `runHealthChecks()`, `recordError(...)`, `recordMetric(...)`.
  A client cannot post a fake health answer; there is no write route
  for health/errors/metrics.
- Actor routes (pure handler, actor from host session):
  `GET /api/admin/observability/health`,
  `GET /api/admin/observability/errors`,
  `POST /api/admin/observability/alerts` (create alert rule).
- Roles: `platform_admin` + `operations` view; only `platform_admin`
  creates rules; members/unknown roles get 403. A tenant-bound actor
  sees only that tenant's errors/metrics/rules; query/body tenantId is
  ignored. Module health itself is platform status (names/status only).
- Screen models: health dashboard, error list, alert rules — bn+en
  labels, text status (not colour-only), touch target ≥44px,
  honest empty/stale/unknown states.

## Rules
- No measurement, unchecked module, probe timeout/failure/invalid
  answer, or stale measurement ⇒ `unknown` (stale keeps
  `lastKnownStatus`), never healthy. Overall is healthy only when
  every module is freshly healthy.
- Errors are stored redacted: bearer/JWT/`key=value` secrets, emails,
  phone-like numbers and long tokens are scrubbed at write time;
  context is allowlisted (`statusCode`, `attempt`, `route`, `method`)
  so stack traces and secret fields cannot be stored. Repeats
  aggregate by fingerprint; distinct fingerprints are capped and
  overflow is counted as `droppedErrors`, not silently lost.
- Metrics are an operational allowlist (`request_count`,
  `error_count`, `queue_length`, `latency_ms`, `active_sessions`,
  `job_failures`); `revenue`/`customers` etc. are refused.
- Alerts fire only when a recorded metric crosses the rule, once per
  incident: while firing, repeats are suppressed; after resolution a
  cooldown still applies. Rule scope (tenant/module) must match the
  metric exactly — a platform rule does not fire on tenant metrics.
  Delivery is honest: `sent` only if the host `notifyPort` succeeds,
  `failed` if it throws, `not_configured` if none is wired. Rule
  creation likewise reports `auditStatus` honestly.
- Per-actor rate limits on reads and rule creation (429 +
  retryAfterSeconds).

## Honest limits / Coordinator follow-up
State is per-process reference state; `migrations/0001` gives the SQL
shape (`service_health`, `error_events`, `metric_snapshots`,
`alert_rules`, RLS FORCE) but has **not** been run against a live
PostgreSQL. Shared wiring (routes, probe registration per module,
error/metric call sites, notify/audit ports, shared rate limiter),
OpenAPI and PROGRESS are the Coordinator's — not claimed live.
Customers 0, revenue 0, pilot 0.
