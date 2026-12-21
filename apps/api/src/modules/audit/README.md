# Audit module (append-only hash-chain audit log)

Per-tenant append-only audit log: every entry is SHA-256 hash-chained to its
predecessor, PII/secrets are redacted **before** hashing and storage,
tampering is detectable by recomputation, retention purges only an anchored
oldest prefix, and the kill-switch stops writes while **reads stay**.
Plain JS ESM, no dependencies, in-memory reference store; PostgreSQL schema
in `migrations/` enforces the same rules.

Run: `node --test tests/*.test.js` (53 tests)

## Append

```js
svc.append({
  tenantId: "tenant-a",              // required on every call, every method
  actorId: "user-1",                 // pseudonymous; email/phone rejected
  actorType: "user",                 // user|admin|system|service|api_key
  action: "user.role_changed",       // dot-namespaced lowercase
  resourceType: "user", resourceId: "user-2",
  outcome: "success",                // success|failure|denied
  occurredAt: "2026-01-14T10:00:00.000Z", // default now; 5-min future skew,
                                     // 90-day backfill window (configurable)
  metadata: { from: "member", to: "admin" }, // nested JSON, bounded
  changes: { role: { before: "member", after: "admin" } },
  context: { requestId: "req-1", correlationId: "c-9", ip: "203.0.113.7" },
  idempotencyKey: "req-12345678",    // same key+payload = duplicate,
                                     // same key+different payload = conflict
})
// -> { status: "appended" | "duplicate", entry, redactions }
```

Unknown fields are rejected. Entries get `seq` (per tenant, from 1, never
reused), `id` (`<tenant>/<seq>`), `recordedAt` (monotonic per tenant even
if the clock moves backwards), `prevHash` (genesis hash for seq 1, bound to
the tenant) and `hash` over a canonical key-sorted JSON encoding of every
other field. The store has **no update/delete API**, returns deep-frozen
clones, and rejects forked appends (wrong `seq`/`prevHash`).

## PII redaction (before hashing, so raw values never persist)

- **Key-based, deep**: normalised key names (`email`, `phone_number`,
  `fullName`, `accessToken`, `bkash_number`, `password`, `nid`, …) have
  their whole value replaced with `[REDACTED]`, nested and in arrays.
- **Value-based**: email, JWT, bearer-token, Luhn-valid card and phone
  (BD + international) substrings under innocent keys are replaced in
  place (`[REDACTED:email]`), keeping the sentence's meaning.
- `redactedPaths` is stored on the entry (field names only) so redacted is
  distinguishable from never-present; `append` also returns the full
  `redactions` list to the caller.
- `actorId`/`resourceId` must be pseudonymous — email/phone-shaped ids are
  rejected. `context.ip` is stored only as `ipHash` (HMAC when `ipHashKey`
  is configured, else tenant-salted SHA-256; the latter is pseudonymous,
  not anonymous — configure a key in production). Context is an allowlist
  (`requestId|correlationId|ip`); no user-agent or device data.

## Query / export (tenant-scoped, honest counts)

- `query(tenantId, { actorId, actorType, action, actionPrefix,
  resourceType, resourceId, outcome, from, to, limit, cursor, order })` —
  `[from, to)` on `occurredAt`, cursor pagination by `seq` (asc/desc),
  `totalMatching` + `hasMore`/`nextCursor` always reported.
- `get(tenantId, seq)`, `head(tenantId)` (checkpoint: seq/hash/count/
  anchor/legalHold — anchor this externally), `count(tenantId)`.
- `export(tenantId, { format: "json"|"jsonl"|"csv", limit, ...filters })`
  — capped (default 10,000), reports `totalMatching` + `truncated`, and
  `chainVerifiable` (only an unfiltered, untruncated export is a verifiable
  chain). JSON embeds the anchor/head envelope; CSV escapes cells and
  neutralises spreadsheet formula injection.

## Tamper detection

`verify(tenantId, { expectedHeadHash, expectedCount })` and the pure
`verifyChain(entries, { tenantId, anchor, expectedHeadHash, expectedCount })`
(for exported/restored data) recompute every hash and link. Detected:
modified fields (`HASH_MISMATCH`), deleted middle entries (`SEQ_GAP` +
`PREV_HASH_MISMATCH`), insertion/fork, reordering, wrong tenant. Tail
truncation is only detectable against an externally anchored checkpoint —
without one the result honestly reports `truncationChecked: false`.
`store.load(tenantId, entries, anchor)` is the restore path (empty tenant
only); always `verify()` after loading — hashes are not trusted on load.

## Retention & legal hold

`applyRetention(tenantId, { by, reason, retentionDays, dryRun })` purges
only the contiguous oldest prefix recorded before the horizon (default
730 days, floor 30 — below-floor is rejected), stopping at the first
in-horizon entry so no hole is punched in the chain. The last purged
seq/hash becomes the **anchor**; remaining entries still verify, and `seq`
continues without reuse even after a full purge. `setLegalHold` /
`releaseLegalHold` (actor + reason required): a hold blocks purge
absolutely.

## Kill-switch — reads stay

Flags: `module`, `append`, `export` (disabling requires actor + reason,
history kept). Off stops appends, exports, retention purge and hold
release, throwing `MODULE_DISABLED` — nothing silently succeeds. **Reads
stay**: `query`, `get`, `head`, `verify` (and setting a legal hold) are
never gated, so evidence remains inspectable during the incident that
caused the switch to be pulled.

## Tenant isolation & migration

Every method requires `tenantId`; chains, idempotency keys, anchors and
holds are per-tenant and there is no cross-tenant read path.
`migrations/0001_audit.sql` mirrors this in PostgreSQL: PK `(tenant_id,
seq)`, `UNIQUE (tenant_id, prev_hash)` (a fork cannot commit), RLS
(fail-closed when `app.tenant_id` is unset), an append-only trigger
(UPDATE always forbidden; DELETE only under `app.audit_retention=on` and
never under legal hold), and redaction backstop constraints. Concurrent
appends for one tenant must serialise (advisory lock or serializable retry
on the unique indexes); grant the app role INSERT/SELECT only.

## PostgreSQL adapter (Wave 16)

`postgres-store.js` (`PostgresAuditStore`) persists entries, anchors,
legal holds and kill-switch history over the packages/db port
(migrations 0001+0002, FORCE RLS via `withTenant`): appends serialise
per tenant on an advisory lock and re-check head seq/prevHash in the
transaction (fork = `CHAIN_FORK`), idempotent replay returns the
stored entry, `purgePrefix` anchors in the same transaction under
`app.audit_retention` (retention role), and `hydrate(tenantId)` loads
an `AuditStore` — run `verify()` after, hashes are not trusted on
load. It is the durable layer beside the synchronous service, not yet
wired into the live path (host/coordinator work), and is tested
against a recording fake pool (`tests/postgres-store.test.js`,
8 tests), NOT a live PostgreSQL.

## Steps 66-70 additions

- **Mandatory catalog** (`catalog.js`): 26 actions that must be
  recorded, with bn/en labels. `svc.mandatoryCoverage(tenantId,
  {viewer})` counts which are present in the retained chain and lists
  the missing — presence only, not proof every module emits (wiring
  work). `append` returns `mandatory: boolean` beside the entry.
- **Viewer / actor roles**: reads/export accept
  `viewer: {accountId, role, tenantId}` (tenant roles own-tenant only,
  platform roles cross-tenant; export narrower than read);
  hold/retention/kill-switch accept `actorRole`. Absent viewer/role
  keeps legacy behaviour (the HTTP permission gate is then the
  boundary); `routes.js` (audit-owned, not yet mounted) always sends
  them, takes tenant/actor only from the session, and has **no append
  route** — evidence cannot be forged over HTTP.
- **Flood guard**: sliding-window append limits per (tenant, actor)
  (default 1200/min) and per tenant (10000/min), configurable or
  `null` to disable. First breach per window is recorded once as a
  system `audit.rate_limited` denied entry; later breaches throw
  `RATE_LIMITED` with `retryAfterMs` and no entry. In-memory only.
- **Integrity**: idempotent retry without `occurredAt` duplicates
  (context still compares); legal hold cannot be overwritten and
  releasing a non-existent hold fails; reasons are 4-1000 chars;
  `changes` is field -> {before?, after?} only; secret-shaped
  actor/resource/context ids and PII in metadata key names never
  persist; store `load` refuses foreign-tenant/duplicate-seq entries.
- **Presentation** (`presentation.js`): bn/en mobile rows, detail and
  coverage view models over the API result verbatim; empty is honest.
- **Migration 0003**: deep (recursive, compound-key) redaction
  backstop, context key allowlist, size/reason/secret-id checks,
  outcome index. Not yet run on a live PostgreSQL.
