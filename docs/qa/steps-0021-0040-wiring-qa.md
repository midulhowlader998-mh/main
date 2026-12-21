# Steps 0021–0040 Shared Wiring — QA

Date: 2026-12-21. Scope: shared wiring only for the three finished
topics — password recovery (21–25), permission matrix (31–35),
tenant creation (36–40). No topic-owned module internals, passkey,
or roles files were edited. No push was made (repo still has no
commits; everything is working-tree only).

Customers / revenue / pilot: 0 / 0 / 0. Nothing here is a traction
claim.

## What was wired

New shared module `apps/api/src/server/steps-0021-0040-wiring.js`
(adapters + production construction), mounted from
`apps/api/src/server/wiring.js`. Supporting edits:
`mail-wiring.js` (password-changed notice sender),
`rate-limit.js` (slug-check strict bucket), `server.js`
(`PASSWORD_RECOVERY_AUDIT_SECRET` env → recovery audit HMAC key),
OpenAPI overrides (`identity.js`, `rbac.js`, `tenant.js`),
regenerated `docs/api/parts/*` (17 parts), server tests.

Services exposed on `app.services`: `passwordRecovery`,
`recoveryStore`, `recoveryAudit`, `permissionMatrix`,
`permissionCache`, `tenantCreation`, `tenantCreationStore`.
Caller injection points: `identityDeps.passwordRecovery`
(`{store, mailProvider, config, auditHashSecret, onAuditEvent,
onAuditEventError}`), `rbacDeps.permissionMatrix`
(`{onAudit, auditLogMaxEntries, cacheTtlMs, cacheMaxEntries}`),
`tenantDeps.creation` (`{store, config, accountEligible,
onCreationEvent}`).

### Password recovery 21–25

- `POST /api/v1/auth/recovery` and `POST /api/v1/auth/recovery/consume`
  keep their routes and declared rate limits (recovery IP 5/hr;
  consume IP 30/hr + token-hash 10/hr); handlers now run through
  `PasswordRecoveryService` with the server-resolved client IP.
  Consume answer adds `revokedSessionCount` and honest `notice`
  (`accepted` / `not_configured` / `failed`); session and
  trusted-device cookies clear as before.
- Mail provider: `configured` mirrors the real identity mailer;
  recovery mail delegates to `identity.requestRecovery` (intent
  only, token minted in the mail job, unknown/closed sends
  nothing); password-changed notice is a new bilingual mail kind
  sent through the same provider/proof ledger. No mailer →
  `not_configured`, never a fake "sent".
- Kill switch: recovery `isEnabled` reads
  `identity.killSwitch.isEnabled("recovery")`.
- Stores: PostgreSQL adapter (real transaction over identity
  tables + migration `identity/migrations/0008_password_recovery.sql`:
  conditional token spend, password-history push/trim, session +
  trusted-device revocation, MFA-challenge invalidation, audit
  outbox row in the same transaction) used only when the identity
  repository itself came from postgres wiring. Repository-mode
  adapter is mutex-serialised over the identity repo port with
  in-process history/audit window — **not** transactionally atomic
  and not durable (the repo port has no rollback/history storage);
  the file header and `recoveryAudit.mode` say so.
- `persistent: true` now also requires injected recovery and
  tenant-creation stores, so in-process adapters cannot be
  declared durable.

### Permission matrix 31–35

- Mounted: `GET /api/v1/rbac/permission-matrix`,
  `GET .../export`, `GET .../cell`, `POST .../cells`, registry
  permission `authenticated`; the service enforces
  `platform.rbac.read` vs `tenant.rbac.read` by scope and
  `tenant.rbac.custom.update` + delegation rules for cell edits.
  `tenantId` defaults from the bound tenant (tenant scope only).
- Old leak closed: `GET /api/v1/rbac/matrix` without `tenantId`
  now requires `platform.rbac.read` (was: any signed-in caller).
  With `tenantId` the module already required `tenant.rbac.read`.
- Declared rate limits (host-chosen numbers; the security doc
  assigns the duty but no figures): export 30/hr IP + account,
  cell edits 120/hr IP + account, on top of global/account buckets.
- Audit → cache invalidation bound both ways: matrix audit events
  and the existing `rbac.onAudit` chain invalidate
  `EffectivePermissionCache`; dotted permission gates now read
  through that cache (fingerprint + matrix version re-checked per
  serve), with `rbac.explain` fallback for exact denial reasons.
  The cache never grants on error.
- Custom-role superset gap from the 31–35 design was already
  closed stronger by the roles topic (`RoleLifecycle`
  equal-or-higher covering assignment, already live in
  `rbac/routes.js`); no duplicate wiring pre-check was added and
  no roles files were touched.

### Tenant creation 36–40

- `POST /api/v1/tenants` now runs through the creation layer,
  replacing `TenantService.createTenant` (not both mounted).
  Idempotency key required (header wins over body; 16–128 chars
  `[A-Za-z0-9_-]`; missing = 400, never a silent mint). Fresh =
  201, replay = 200. Answer keeps the tenant view shape
  (`id/slug/kind/status/settings/memberCount/maxMembers/createdAt`)
  and adds `tenantId, ownerRole, seed, replayed,
  auditHookDelivered`.
- `GET /api/v1/tenants/creation/:key` (own record only; foreign
  and unknown keys identical 404) and
  `GET /api/v1/tenants/slug-check/:slug` mounted before
  `GET /api/v1/tenants/:id`. Slug-check joins the strict `slug`
  IP bucket on top of the service's per-account budget.
- Fresh creation mirrors RBAC `tenant_owner` and binds the
  session as before. **Replay never re-mirrors** (a former owner
  cannot regain the grant) and binds only if still a member.
- `accountEligible` = `identity.hasAccount` (exists, not closed;
  reason never disclosed). Note: pending-verification accounts
  are not closed, so they can create — kept to avoid breaking
  existing flows; design said exists+active.
- Same `tenant.killSwitch` instance governs creation; config
  quotas merge from `tenantDeps.config`/`planLimits` so the two
  services cannot disagree. PostgreSQL creation store uses the
  service adapter only when the tenant repository came from
  postgres wiring.

### Options-endpoint rate limiting

No OPTIONS/options endpoint is documented for topics 21–25,
31–35, or 36–40. The passkey options endpoints belong to topic
16–20, explicitly out of scope and not mounted. The existing
strict bucket already covers every `POST /api/v1/auth/*`, so a
future passkey options route inherits it. HTTP `OPTIONS`
preflight handling was left unchanged.

### OpenAPI

Documented flow followed: `npm run openapi:generate` then
`npm run openapi:check` — **1012 operations (536 documented,
476 envelope-only), 870 paths, 40 modules, 6,088,855 bytes,
17 parts, no drift**. Documented operations rose 528 → 536
(+4 matrix, +2 tenant creation, +2 recovery). Tenant-create and
old-matrix descriptions corrected to the new contracts.

## Verification (counted)

Baseline before edits: topic tests 107/107; affected server
subset 44/44.

After wiring:

| Suite | Result |
| --- | --- |
| Topic tests (31 + 35 + 41) | 107/107 pass |
| New `steps-0021-0040-wiring.test.js` (real HTTP) | 4/4 pass |
| Whole `apps/api/src/server/tests/` (38 files) | 297/297 pass |
| `npm run typecheck` | exit 0 |
| `npm run check:syntax` | 728/728 files parse |
| `npm run openapi:check` | no drift |

Real-HTTP smoke in the new test proves, in in-memory mode:
uniform recovery 202 for real/unknown/malformed, guard
suppression without invalidating the first link, reused-password
refusal with token unspent, consume revoking the live session
(401 after), single-use token, old password dead / new password
works, `not_configured` honesty without a mailer; matrix 401
anonymous, platform grid 403 without `platform.rbac.read` (old
and new routes), tenant grid/export/cell shapes with etag and no
creator fields, cross-tenant 403, system-role cell edit 403
`SYSTEM_ROLE_IMMUTABLE`, grant opening and revoke immediately
closing a dotted gate through the cache, platform grid opening
for a bootstrapped super admin; tenant creation missing-key 400,
mass-assignment 400, header-key 201 with seed + session bind +
RBAC owner mirror, replay 200 same tenant, key-reuse conflict
409, creation-status own 200 / foreign 404, slug-check
taken/free, strict-bucket membership.

Existing server tests were updated only where they encoded the
old contract: idempotency keys at 16 tenant-create call sites
(12 files) and recovery/creation stores in the persistent-mode
test.

## Blocked / not proven (honest list)

- **Live PostgreSQL not proven** — no database in this
  environment. The PG recovery transaction, PG tenant-creation
  store, and migrations identity 0008 / tenant 0006 / rbac 0006
  are code + unit-tested SQL only. RLS/GRANTs, audit-outbox
  `delivered_at` delivery, and retention cleanup jobs are
  host/ops work not built here.
- **Matrix cross-instance version sharing blocked** —
  `PermissionMatrixService` has no store port, so
  `PostgresPermissionMatrixStore` (rbac migration 0006) is not
  integrated; versions are per-process. It was deliberately not
  side-wired (counters would diverge; a failure after an applied
  edit would be dishonest).
- **Repository-mode recovery** history/audit are in-process
  only and completion is not transactionally atomic; durable
  behaviour needs postgres mode or injected stores.
- **Real mail delivery not proven** — tests use a capturing fake
  mailer; provider acceptance in production is unproven here.
- **Multi-instance recovery guard** remains per-process
  (documented design limit).
- **Web/mobile clients break**: `apps/web/src/api.js`
  `tenantCreate` and `apps/mobile/src/api-client.js`
  `createTenant` send no idempotency key, so tenant creation
  from those clients now returns 400 until they send one.
  Those files are outside wiring scope and were not edited.
- **Passkey options endpoints not mounted** (excluded topic);
  strict auth bucket already covers `POST /api/v1/auth/*`.
- Full-repo test suite was not run; coverage above is topic
  tests + the entire server test directory + typecheck/syntax.
