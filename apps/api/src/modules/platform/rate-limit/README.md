# Rate limit (steps 141–145)

Per-route-category request limits counted server-side, so login,
search, upload and payment abuse is braked with an honest answer —
never a silent drop, a fake success, or a permanent lockout.

- Categories `login|search|upload|payment` (sensitive, stricter,
  cannot be disabled) + `general`; health/OPTIONS exempt.
- Counted per subject/user, then tenant, then source address
  (most-specific first, so one abuser's denials do not burn the
  shared NAT/tenant bucket; identity rotation still hits tenant and
  address buckets). Address limits are generous: many members of one
  institution behind one NAT are not treated as one user.
- Identity comes from the host session actor + socket address only.
  Client user/tenant headers and body fields are ignored;
  `X-Forwarded-For` counts only with `trustProxy: true` (a proxy the
  operator controls that overwrites it). Host must supply the socket
  address; missing/invalid addresses share one `unknown` bucket.
- Over limit: `429 RATE_LIMITED` with `Retry-After` /
  `retryAfterSeconds` and a bn/en message + screen model. The answer
  never says which dimension/rule tripped and carries no bucket key,
  IP, query or other tenant's data. Denied hits do not extend the
  window.
- Counting-store failure fails **closed** (`503
  RATE_LIMIT_UNAVAILABLE`) for every category.
- Upload cost grows with size (capped at 10 units); one oversize
  request from an empty bucket is allowed once and counted in full,
  so a legitimate large upload is never blocked forever by its size.
- Repeated denials (3+) create one deduplicated abuse event + alert
  flag per window. Only SHA-256 hashes are kept — never raw IPs,
  emails, passwords, queries or payment data.
- Admin: `GET /api/admin/rate-limits`,
  `PATCH /api/admin/rate-limits/{id}` (platform_admin only, bounded,
  versioned with optional `expectedVersion`, audited before applying,
  effective on the next request; window changes apply to new
  windows). Admin screen model carries bn+en labels, touch ≥44px.
- Middleware: `createRateLimitMiddleware(service)` returns the
  allow/deny decision for the host to place in front of every API.

Honest limits: **not wired** into shared routing/OpenAPI/PROGRESS
(Coordinator). The existing server-layer limiter
(`apps/api/src/server/rate-limit.js`) still runs there; the
coordinator must reconcile the two so a request is not double-counted
under two rule sets. Default buckets/abuse/audit are per-process
reference state; multi-instance needs an injected shared store
`{ async hit(key,{max,windowMs,now,cost}) }` honouring cost and the
empty-bucket oversize rule (the current PostgreSQL store counts 1
per hit and would undercount upload cost if plugged in unchanged).
SQL shape is in `migrations/0001` (`rate_limit_rules`,
`abuse_events`; `rate_limit_buckets` pre-exists in packages/db and
the down migration never drops it) and has NOT been run against a
live PostgreSQL here. Customers 0, revenue 0, pilot 0.

Run: `node --test tests/*.test.js`
