# API server (Wave 8 Dev1 + Wave 9 security + Wave 10/11/12/13 module wiring)

Zero-dependency `node:http` wiring layer for `apps/api/src/modules/*`.
Run: `node server.js` — the real wired app (below). Test: `npm test`
(50 tests, real HTTP, incl. `tests/wiring.test.js` end to end).

Env: `DATABASE_URL` (unset = in-memory; set = PostgreSQL partial
wiring, see Honest state), `DATABASE_SSL_MODE`, `PORT` (4000),
`HOST` (127.0.0.1), `CORS_ORIGINS` (comma
allowlist), `SESSION_COOKIE_SECURE` (default `true`; `false` is a
dev-only plain-http opt-out), `SESSION_COOKIE_SAMESITE` (`Lax`),
`RATE_LIMIT_ENABLED` (`true`), `RATE_LIMIT_MAX`/`_WINDOW_MS`
(300/60s), `RATE_LIMIT_AUTH_MAX`/`_AUTH_WINDOW_MS` (30/15min),
`RATE_LIMIT_ACCOUNT_MAX`/`_ACCOUNT_WINDOW_MS` (600/60s per
authenticated account, Wave 14),
`RATE_LIMIT_SSO_MAX`/`_SSO_WINDOW_MS` (60/15min),
`RATE_LIMIT_WEBHOOK_MAX`/`_WEBHOOK_WINDOW_MS` (300/60s per
provider), `RATE_LIMIT_SLUG_MAX`/`_SLUG_WINDOW_MS` (30/15min,
Wave 21),
`TRUST_PROXY` (`false`; only behind a proxy you control that
overwrites `X-Forwarded-For`), `TENANT_ROOT_DOMAIN` (`localhost`),
mail: `MAIL_PROVIDER` (`none` default | `smtp` | `resend`),
`MAIL_FROM`, `RESEND_API_KEY` or `SMTP_HOST/PORT/SECURE/USER/PASS`
(+ `SMTP_ALLOW_INSECURE`, dev/loopback only), `APP_BASE_URL`
(optional public web origin for `#/verify` / `#/reset` mail links;
see `.env.example`).

## Wired end to end (Wave 10, `wiring.js`)

`createWiredApp()` constructs **identity + tenant + rbac**, injects
identity session verification as the `authVerifier` and
`rbacPermissionChecker(rbac)` as the `permissionChecker`, and mounts
their routes. `node server.js` runs it. Proven over real HTTP in
`tests/wiring.test.js`: register (202 acceptance, terms required) → login (session + CSRF cookies,
token never in body) → `/auth/me` → create tenant → dotted-permission
gates pass/deny by role → member add/role-change/remove syncing RBAC
→ custom roles → logout revoking the session server-side.

- **Session → tenant context** (session design 2.7). A login has no
  tenant context. Creating a tenant or `POST /api/v1/tenants/context`
  binds the tenant onto the session record itself
  (`setSessionTenant`; never a header/body value, no process-local
  map or eviction), so the binding is exactly as durable as the
  identity repository and survives restart/second instance wherever
  that store does. Membership + tenant status are revalidated on
  every request; a binding that no longer validates is cleared from
  the record and that request proceeds contextless (a failed clear
  is logged and the request is still contextless; a failed bind
  write is an error, never a success claim). Member removal clears
  the member's bindings eagerly; suspension clears lazily on each
  bound session's next request. Logout, session revoke, closure and
  recovery revoke the record, so its binding dies with it. Acting in
  another tenant requires switching context first, even for its
  owner.
- **Membership ↔ RBAC.** Tenant membership is the authority for
  system tenant roles (owner/admin/manager/member/viewer ↔
  `tenant_owner`…`tenant_viewer`); create/add/change/remove mirror
  into RBAC via `rbac.syncTenantMembership`. The RBAC HTTP routes
  refuse direct assignment/revocation of tenant system roles
  (409 `TENANT_ROLE_VIA_MEMBERSHIP`) so the two cannot diverge;
  custom roles are assigned via RBAC, to tenant members only
  (422 `TARGET_NOT_TENANT_MEMBER`). Platform roles stay separate and
  are bootstrapped host-side (`app.services.rbac.bootstrapPlatformSuperAdmin`),
  never over HTTP.
- **Dotted gates on tenant routes** (`TENANT_ROUTE_PERMISSIONS` in
  `wiring.js`): e.g. settings `tenant.settings.update`, member add
  `tenant.member.invite`, role change `tenant.rbac.assign`, export
  `tenant.data.export`, custom-role CRUD `tenant.rbac.custom.*`.
  The gate is necessary, not sufficient — the tenant service
  re-checks its own roles and is stricter in places (member list is
  manager+ there although RBAC viewer holds `tenant.member.read`).
- **Cookie session only.** No bearer path: a presented
  `Authorization` header without the session cookie is 401.
  Spoofable headers (`x-user-id`, `x-tenant-id`, …) are ignored.

## Honest state — read before trusting anything

- **Persistence is in-memory by default; PostgreSQL is partial.**
  Without `DATABASE_URL`, identity/tenant repositories and every
  module store are in-memory: a restart loses everything, and
  **`GET /health/ready` answers 503** with
  `checks.persistence = { mode: "in-memory", ok: false }`.
  With `DATABASE_URL` set (Wave 17, `postgres-wiring.js`, enabled by
  `server.js` passing `{ env: process.env }`; tests inject
  `{ pool }`/`{ adapter }`), identity+tenant use their PostgreSQL
  repositories (genuinely durable), 26 modules hydrate a boot
  snapshot, and the 11 tenant-scoped modules (audit, billing, chat,
  exam, files, institution, language, learning, notifications,
  support, wallet) merged-hydrate every tenant from
  `tenant_tenants` into their single wired service
  (`tenant-persistence.js`; each service enforces tenant isolation
  per call, so merging changes no authorization semantics). All 37
  snapshot/tenant modules **write-through** (Wave 18 money/content
  batch, Wave 19 remaining-snapshot batch, Wave 19 tenant batch in
  `tenant-write-through.js`): mutating methods are async and
  resolve only after the diff is persisted through the module's
  postgres-store (`snapshot-write-through.js` engine); a
  persistence failure rolls memory back and answers 503
  `PERSISTENCE_FAILED`, never fake success, and no module is left
  purely in-memory. Readiness still stays **503** with
  `checks.persistence.mode = "postgres-partial"` plus the exact
  durable/snapshot/writeThrough/in-memory lists, and gains a live
  `checks.database` (fresh `SELECT 1` per call). An unreachable or
  unmigrated DB aborts boot; there is no silent in-memory fallback,
  and `app.close()` ends the pool. Readiness goes 200 only via the
  caller-declared `persistent: true` with durable stores/services
  injected for every module (refused without them). The
  session-context map is single-process memory in both modes.
  Wave 23 (`postgres-boot.js`): `DATABASE_APPLY_PLATFORM_MIGRATION=1`
  applies the platform scope (roles/grants/rate buckets) at boot
  before hydration — counted log, failure aborts boot, module
  migrations stay an operator step; `DATABASE_RUNTIME_ROLES=on`
  probes `main_app` (NOBYPASSRLS) / `main_service` (BYPASSRLS) and
  selects them per transaction (`SET LOCAL ROLE`): wiring work
  runs on the service path, the tenant app path is exposed as
  `app.database.withAppTenant`, and Wave 24 routes the pilot
  tenant modules (chat/exam/notifications — per-tenant hydrate
  reads + write-through mutations) through `main_app` +
  `app.tenant_id` via the tenant module adapter, their
  kill-switch platform ops staying on `main_service`. The other
  36 wired modules stay service-path for counted reasons
  (`docs/db/APP-PATH-MODULES.md`); readiness
  `databaseRoles.runtimeRoles` lists both sets, and roles off
  routes nothing. `DATABASE_SERVICE_URL` optionally splits the
  service login. Both flags default off; `checks.databaseRoles`
  stays `ok: false` until the platform migration is tracked
  applied AND roles are on and probed. Fake-pool proven only —
  live PostgreSQL proof is still `tools/pg-proof.mjs`.
- **Mail is wired from env (Wave 19 Dev5, `mail-wiring.js`).**
  `node server.js` passes `mail: { env: process.env }`: one real
  provider (SMTP/Resend, notifications module transports) serves
  identity (verification/recovery/existing-account mailer, BN+EN,
  token + `APP_BASE_URL` link when set) and the notifications email
  channel (host enqueues; HTTP enqueue stays in_app-only). A queue
  worker drains identity mail jobs + the notifications queue
  (`app.close()` stops it; `app.mail.drainOnce()` for hosts/tests).
  Honest states: `MAIL_PROVIDER` unset/none → register reports
  `verificationDelivery: "not_configured"` and the readiness
  `mail` check fails; a named-but-incomplete provider aborts boot
  (`MAIL_CONFIG_INVALID`, no secret in the message); complete
  config is only `configured_unverified` — readiness `mail` is ok
  **only after proof** (a provider acceptance with its message id,
  or an SMTP `app.mail.verify()` probe), and flips back to
  `send_failed` if a later send fails. `createWiredApp()` without
  the `mail` option keeps the old no-mailer behaviour and claims no
  mail check. No real provider account exists yet, so no live mail
  has been sent or claimed; proof so far is fake-Resend + loopback
  SMTP in `tests/mail-wiring.test.js` (9). Wave 23 adds the
  operator proof command: `MAIL_PROOF_TO=<own inbox>
  MAIL_PROOF_SEND=1 npm run mail:proof` sends one probe through the
  real transport and counts provider acceptance (exit 0 accepted
  1/1, 1 configured-but-failed, 2 proof PENDING with nothing sent;
  acceptance is not delivery — confirm inbox arrival).
- Modules not yet wired are discovered and imported but **not
  wired** — loading code is not wiring. `/health/modules` reports
  the exact wired set; do not trust a count written here.
- `createApp()` alone (no verifier) keeps the Wave 8/9 honest stub:
  login/register/logout 501 `AUTH_NOT_CONFIGURED`, readiness 503.
  `builtinAuthRoutes: "session"` mounts only `/auth/me` + `/auth/csrf`
  for when identity owns login/register/logout.

## Security pipeline (Wave 9: SEC-01, SEC-04, SEC-15 server half)

Every request, in order: **rate limit → routing → auth → permission →
CSRF/Origin → body guards → handler**.

1. **Rate limit** (`rate-limit.js`): per-IP fixed windows — global
   300/min (except `GET /health` liveness and OPTIONS preflight) plus
   a strict 30/15min bucket for credential endpoints
   (`POST /api/v1/auth/*`, `POST /api/v1/identity/accounts`), and a
   per-account 600/min bucket checked after session verification
   (Wave 14, SEC-15 residual) so one account cannot rotate IPs for
   unbounded throughput, plus strict named buckets (Wave 21):
   SSO token/introspect/revoke 60/15min, signed webhooks 300/min
   per module+provider, slug/domain claims + availability checks
   30/15min. 429
   `RATE_LIMITED` with `Retry-After` + `RateLimit-*` headers.
   Counters are in-memory per process by default (exact for one
   instance, multiplying across instances); inject
   `rateLimit.store` (`createPostgresRateLimitStore(adapter)`,
   table in `packages/db/migrations/0001_db_roles_grants.sql`) and
   every bucket — global, strict, account, identity declared —
   counts in the shared store. Store failure fails closed with
   503 `RATE_LIMIT_UNAVAILABLE`, never a silent per-process
   fallback. Not auto-wired from `DATABASE_URL`: the operator
   injects the store once the platform migration is applied. Identity routes
   also declare per-route buckets (ip/email/account/token, e.g.
   register 10/hour/IP + 5/hour/email); `wiring.js` enforces them on
   top, with a generic 429 that does not say which bucket tripped and
   token buckets keyed by SHA-256, never the raw token.
2. **Permission enforcement** (`permissions.js`): a route permission is
   exactly `public`, `public:signature-verified` (webhooks; the
   handler must verify the signature), `authenticated`, or a dotted
   code (`tenant.rbac.assign`, `platform.payout.decide`,
   `learning.course.read`). Anything else (`admin`, `*`, `wallet:ops`,
   `public:whatever`) is rejected at registration. Dotted codes are
   deny-by-default: the injected `permissionChecker` or an exact grant
   in the verifier's `permissions` list must prove access; no checker
   and no grants, a checker error, or `tenant.*` without a
   session-bound `tenantId` all deny 403 `PERMISSION_DENIED` with a
   machine reason. Note the RBAC catalog only holds `platform.*` /
   `tenant.*` today — other module codes deny as `unknown_permission`
   until the catalog grows; that is fail-closed, not a bug.
3. **Session cookie + CSRF** (`session.js`): handler results
   `setSessionToken` / `clearSessionCookie` emit cookies —
   `__Host-session` (HttpOnly, Secure, SameSite=Lax, Path=/, no
   Domain) plus `__Host-csrf` (JS-readable). The CSRF token is
   HMAC-bound to the session token, no server storage.
   Cookie-authenticated writes must send it as `x-csrf-token`; any
   write with a cross-origin `Origin` (not same-origin, not
   CORS-allowlisted) is refused 403 `CSRF_FORBIDDEN` (login CSRF
   included; public login itself needs no token, so a stale cookie
   can't lock a user out). Bearer-only writes are exempt (not
   ambient); signed webhooks are exempt from both checks.
   `GET /api/v1/auth/csrf` re-issues the token for cookie sessions.
   Behind a proxy, `Host` must be preserved for the Origin check.
   Duplicate-cookie rule (session design 2.1): the same cookie name
   twice with differing values is invalid — session, CSRF and
   trusted-device alike; the same value twice is that value. An
   ambiguous session cookie is a plain 401 (no value is guessed, a
   Bearer header cannot bypass it); an ambiguous CSRF cookie fails
   the CSRF check; an ambiguous device cookie grants no lock
   exemption. Dead-cookie logout (2.6): `POST /api/v1/auth/logout`
   with a dead/expired/absent session plus intent proof (a CSRF
   token bound to the presented token, or a same-origin/allowlisted
   Origin) answers 200 `{ loggedOut: true, alreadySignedOut: true }`
   and clears the session/CSRF cookies; without proof it is 401 and
   no cookie is touched; a live session's logout still requires the
   CSRF token. The `clearTrustedDeviceCookie` handler directive
   (password recovery, account closure) clears `__Host-device`;
   ordinary logout deliberately keeps it.

## Routes (wired app)

Built-in: `GET /` (public signpost only), `GET /api/v1` (route index
with permissions — ops-only, `platform.audit.read`; SEC-19),
`GET /api/v1/openapi.json` (Wave 20 Dev3: OpenAPI 3.1 generated from
the live route table by `openapi.js`, same ops-only gate; committed
copy `docs/api/openapi.json` via `npm run openapi:generate`,
drift-checked by `npm run openapi:check` + `tests/openapi.test.js`;
per-endpoint bodies are envelope-only, never invented — see
`docs/api/README.md`),
`GET /health`, `GET /health/ready`, `GET /health/modules?limit&offset`
(public answers minimal: status/ok-flags/module state+counts; full
detail only for a verified ops caller),
`GET /api/v1/auth/me` + `GET /api/v1/me`, `GET /api/v1/auth/csrf`.

Identity (`public` unless noted): `POST /api/v1/auth/register`
(alias of `POST /api/v1/identity/accounts`), `POST /api/v1/auth/login`,
`POST /api/v1/auth/logout` (authenticated, revokes this session),
`POST /api/v1/auth/recovery[/consume]`, handle/profile lookups, and
authenticated profile/contacts/verifications/sessions/backup-codes/
export/closure under `/api/v1/identity/*` + `/api/v1/auth/sessions`.

Tenant (authenticated; dotted gate where listed in `wiring.js`):
`POST|GET /api/v1/tenants`, `POST /api/v1/tenants/context`,
`GET /api/v1/tenants/:id`, `PATCH …/settings`, `GET|POST …/members`,
`PATCH …/members/:accountId/role`, `DELETE …/members/:accountId`
(self-leave allowed), `POST …/submit-review`, `POST …/suspension`,
`POST …/exports`, `GET …/quotas`.

Learning (Wave 11 Dev5, `content-wiring.js`; public health +
certificate verify, everything else tenant-gated): all module routes
under `/api/v1/learning/*` with `tenant.resource.*` dotted gates
checked against the session-bound tenant, and learning roles derived
per request from tenant membership (owner/admin =
institution_admin+teacher+learner, manager = teacher+learner,
member = learner, viewer = guardian read-only). No tenant context
denies `tenant_required`; platform roles grant no learning access.

Courses (Wave 11 Dev5): `GET /api/v1/courses` +
`GET …/by-slug/:slug` public published-only catalog,
`POST …/certificates/verify` public; authenticated instructor
(create/patch/publish/archive/lessons), learner (enrol,
confirm-payment, progress, certificate) and owner-checked
enrolment/certificate reads under `/api/v1/courses/*`;
`GET …/admin/summary` is `platform.billing.read`. Actor ids come
from the session only (body `actorId`/`learnerId`/`isAdmin` ignored);
moderation override is `platform.content.moderate`. No payment
verifier is configured by default, so paid enrolment honestly stays
`pending_payment` (`PAYMENT_VERIFIER_NOT_CONFIGURED`) until the host
injects `coursesDeps.paymentVerifier`. Refund handling, audit log
and kill-switch are not HTTP-exposed.

Books (Wave 11 Dev5): `GET /api/v1/books` public catalog (metadata
only, never chapter bodies); authenticated detail/reading (paid
gate: owner/free/preview/entitlement), authoring, progress,
bookmarks and library under `/api/v1/books/*`, with the book's
tenant forced to the session-bound tenant. Entitlement grant/revoke
(`POST|DELETE …/entitlements[/:id]`) is `platform.billing.refund`
only — no self-grant; `GET …/admin/stats` is `platform.billing.read`.

Wallet + billing + payments (Wave 11 Dev1, `money-wiring.js`):
wallet 20 routes (`tenant.wallet.read/write`
self-service in the bound tenant; top-up confirm, escrow resolve,
payout execute/reject, freeze/unfreeze are `platform.wallet.operate`,
points earn is `platform.wallet.points` — tenant owners cannot operate
their own money), billing 12 routes (`tenant.billing.read/write/sell`,
signed `POST …/billing/webhooks/:gateway`, refunds
`platform.billing.refund`), payments 9 routes (`tenant.payment.read/
write` payer-owned, signed `POST …/payments/webhooks/:provider`,
refund/reconcile `platform.payment.operate`, summary
`platform.payment.read`). Defaults are honest: no licensed wallet
provider (`pending_provider`), no billing gateway
(`GATEWAY_UNAVAILABLE`), no payments provider
(`PROVIDER_NOT_CONFIGURED`); hosts inject adapters via
`walletDeps`/`billingDeps`/`paymentsDeps` (see `money-wiring.js`).

Site-builder + miniapps + developer + search + reputation (Wave 12
Dev5, `platform-wiring.js`, 123 routes): public reads are
published-only (`GET /api/v1/site-builder/templates|sites/:id|
sites/:id/entries|sites/:id/render/:pageSlug`,
`GET /api/v1/miniapps/store[/:slug]`,
`GET /api/v1/developer/listings[/:slug]`, `POST /api/v1/search`,
`GET /api/v1/search/suggest`, reputation public profiles); every
member/owner view is a separate authenticated route because public
routes never see a session. Mutations are authenticated with
module ownership/membership re-checks (non-members get 404);
review/suspension/system-reputation actions are
`platform.content.moderate`, kill-switches
`platform.kill_switch.toggle`, audit/stats/ledger
`platform.audit.read`, tenant-wide mini-app installs
`tenant.integration.manage` in the session-bound tenant. Actor ids,
tenant, search reputation and site `isMember` are never taken from
the body (reputation is derived from the reputation service;
`isMember` only from a host-injected checker). Honest defaults: no
DNS checker (domain verify 503 `DOMAIN_CHECKER_NOT_CONFIGURED`,
stays `pending_dns`), no reputation credential secret (export/verify
503 until `reputationDeps.credentialSecret`), developer API keys are
issued hashed/revoked/verified but are not a session auth path, and
search document ownership is tracked in the wiring layer (seed
pre-indexed docs via `searchDeps.documentOwners`).

Institution + exam + attendance + fees + admission (Wave 12 Dev2,
`education-wiring.js`, 109 routes): tenant-bound education
operations with 15 new catalog codes. Institution reads
`tenant.institution.read`, onboarding/structure/audit
`.institution.manage` (owner/admin); exams `.exam.read` student
view (drafts + answer keys hidden), `.exam.attempt` own attempts,
`.exam.manage` author/mark/results; attendance `.attendance.read`
own records, `.self` check-in/leave, `.write` staff marking,
`.manage` roster/leave decisions; fees `.fees.read` own
invoices/receipts + plan catalog, `.fees.collect` accountant
issue/collect/four-eyes verify, `.fees.manage` plans/waivers/
voids/reversals. Admission is split: applying is authenticated +
own-application (applicants are not members yet) with a sanitized
open-cycle catalog, staff use `.admission.manage` (cycles/
capacity) and `.admission.review` (review/offers) in the bound
tenant. Membership role + effective permissions are re-read per
request and overwrite ctx; body actor/tenant/role/isAdmin fields
are never read; cross-tenant ids are 404. Staff codes
(`exam.manage`, `attendance.write`, `fees.collect`,
`admission.review`) are custom-role delegatable; `*.manage`
powers are not. No fees gateway verifier by default
(`PROVIDER_NOT_CONFIGURED`, nothing created; inject
`feesDeps.paymentVerifier`).

Shop + freelance + creator + portfolio + jobs + booking (Wave 12
Dev3, `marketplace-wiring.js`, 253 routes): platform-wide (no tenant
context). Public reads are published-only and redacted (shop
asset/stock/seller ids, freelance gig owner, creator payout/KYC
internals and locked paid bodies, portfolio published snapshot with
contact private by default, jobs board verified employers with no
application data, booking meeting link). Owner/party flows are
authenticated; the actor is always the session account — body
`ownerId`/`actorId`/`buyerId`/`isOps`/`isAdmin`/`entitlementRef`
etc. are never read, and forbidden physical/on-site/provenance/
raw-secret fields are forwarded so services reject them loudly.
Platform gates keep moderation and money separate:
`platform.content.moderate` (suspend/review/verify/reports) never
moves money; refunds/dispute splits need `platform.billing.refund`,
creator payout approval/eligibility `platform.wallet.operate`,
earnings recording/payout execution `platform.payment.operate`,
ledgers/summaries `platform.billing.read`, audit
`platform.audit.read`. Honest defaults: no shop payment verifier
(paid orders stay `pending_payment`, 503
`PAYMENT_VERIFIER_NOT_CONFIGURED`; inject
`shopDeps.verifyPayment`), no freelance escrow verifier (milestones
stay `pending_funding`; inject `freelanceDeps.verifyEscrow`), no
creator entitlement source (paid content stays locked; inject
`creatorDeps.entitlementFor`), no portfolio institution source
(`institution_confirmed` fails closed; inject
`portfolioDeps.institutionFor`), no booking payment
verifier/refund processor (paid bookings stay `pending_payment`,
refunds stay `pending`; inject `bookingDeps.paymentVerifier` /
`bookingDeps.refundProcessor`). Kill-switch toggles are not exposed
over HTTP. Proven in `tests/marketplace-wiring.test.js`.

Files + audit + domains + language (Wave 13 Dev3,
`infra-wiring.js`, 74 routes): files are tenant-bound
(`tenant.resource.*`, owner/admin membership = module isAdmin,
private files 404 for other members, `storageKey` never in a
response); bytes never pass through this JSON server, so complete
is 503 `UPLOAD_TRANSFER_NOT_CONFIGURED`, the scanner callback 503
`SCANNER_NOT_CONFIGURED`, and signed-link redeem 503
`BYTE_DELIVERY_NOT_CONFIGURED` (link not consumed) until the host
injects `filesDeps.confirmUploadReceived` /
`verifyScannerSignature` / `deliverBytes` (+ `deleteBytes`,
`signingSecret`; absent secret = ephemeral per-process, stated by
`GET /api/v1/files/scan-state`). Audit is read/export only over
HTTP in the bound tenant (`tenant.audit.read/export`; no append
route, so evidence cannot be forged; legal hold/retention are
owner-only `tenant.data.delete`), sharing the `auditDeps.service`
instance with the login-audit binding. Domains: slug
check/suggest/resolve authenticated, claim/rename/release and
custom-domain add/reissue/verify/ssl `tenant.settings.update`,
reserved/routing `platform.system.configure`, bans
`platform.content.moderate`; no DNS resolver/SSL provider by
default, so custom domains honestly stay `pending_dns` /
ssl `pending` (`domainsDeps.dnsResolver`/`sslProvider`/
`rootDomain`, root defaults to the tenant root domain). Language:
`tenant.resource.*` gates + membership actor (owner/admin/manager
= content admin, member/viewer = learner, viewer read-only),
zero shipped content (admin pack import with provenance), SRS +
frame drills + counted progress, module events relayed to the
tenant audit chain (queued, never dropped, while audit append is
kill-switched off). Every kill-switch is
`platform.kill_switch.toggle`, snapshots/internal audit logs
`platform.audit.read`. Proven in `tests/infra-wiring.test.js`.

SSO + ads + automation + analytics (Wave 13 Dev2,
`growth-wiring.js`, 93 routes): SSO client registry and
authorize/consent are authenticated (owner/end user = session
account, other owners' clients 404; anonymous authorize is 401 —
log in first, then retry); `prompt=login` is satisfied only by a
session younger than `ssoDeps.reauthWindowMs` (default 5 min,
host-derived, never a client flag). Token/revoke/introspect are
`public:signature-verified` (client Basic/JSON credentials + PKCE
verified in-handler; no password grant), userinfo is public Bearer
with claims mapped from identity through the scope allowlist.
OAuth fields live under the envelope's `data.*`; JSON bodies only.
Ads are platform-wide advertiser accounts: owner flows
authenticated with non-owner 404s, review/suspension
`platform.content.moderate` (self-review still refused), audit
`platform.audit.read`, public `GET /ads/eligible` serving
(category/language/ageBand only), and impression/click recording
authenticated with the viewer forced to the session account (body
viewer/isBot fields never read; anonymous events are not recorded,
`adsDeps.botDetector` is the only bot signal). Automation and
analytics are tenant-bound with the tenant forced from the session:
workflow/run/install and analytics ingestion are
`tenant.integration.manage` (owner/admin), analytics reads
`tenant.audit.read`, export `tenant.data.export`, privacy
mutations `tenant.data.delete` (owner only, never kill-gated).
Automation manual triggering fires manual workflows only; inbound
webhooks are signed (`x-automation-signature` +
`x-automation-event-id`) and answer 503 `NO_HANDLER` until
`automationDeps.secretResolver` is injected; paid template
installs need `automationDeps.paymentVerifier` (body
`paymentConfirmation` never read, else 402); no handlers by
default means handler steps end `no_handler`, and there is no
scheduler/worker — queued runs advance via `POST runs/:id/execute`.
Every kill-switch is `platform.kill_switch.toggle`, snapshots
`platform.audit.read`. Proven in `tests/growth-wiring.test.js`.

AI + earning (Wave 13 Dev4, `ai-earning-wiring.js`, 5 + 33 routes):
AI has **no provider, no model catalogue and a 0 micro-USD default
budget** — `GET /api/v1/ai/status` says so, `POST /api/v1/ai/complete`
and `/tutor` answer 503 `AI_PROVIDER_NOT_CONFIGURED`, never a
fabricated answer, until the host injects
`aiDeps { provider, models, defaultBudgetMicro }` (provider without
models fails boot; model ids/prices are operator config, never from
a request body, and the caller cannot pick a model, supply a system
prompt or name another userId — spend charges the session account
through reserve/settle after injection block + PII redaction, with
a per-account rate limit, default 30/min). `GET /api/v1/ai/usage`
is own-account; granting a budget
(`POST /api/v1/ai/admin/budgets/:userId`) is
`platform.system.configure` only. Tutor quiz mode returns only
schema-validated quiz JSON (invalid quiz = 502 with the charge
stated); provider error text is never echoed. Earning: public
published catalog + visible reviews are redacted (no seller/buyer
account ids, review notes or order ids); seller/buyer/affiliate
flows are authenticated + ownership-checked; listing
review/suspend/reinstate and review visibility are
`platform.content.moderate`, payout approve/reject/paid are
`platform.wallet.operate`, platform order read/refund need
`platform.billing.refund` — a moderator can never move money. The
internal payment-confirmed route is **not mounted over HTTP**: a
paid order stays `pending_payment` until the host calls
`app.services.earning.confirmPayment(...)` in-process after a real
gateway webhook is verified server-side; free orders settle with no
provider. Raw account/card-like payout `destinationRef` is
rejected. Proven in `tests/ai-earning-wiring.test.js`.

RBAC (authenticated; module enforces scope permissions, custom-role
CRUD additionally dotted-gated): `GET /api/v1/rbac/matrix`,
`GET /api/v1/rbac/me/effective`, `POST /api/v1/rbac/check` (self
only), `GET|POST /api/v1/rbac/assignments`,
`DELETE /api/v1/rbac/assignments/:id`,
`GET|POST /api/v1/rbac/custom-roles`,
`PATCH|DELETE /api/v1/rbac/custom-roles/:code`. Where a `tenantId`
is optional it defaults to the session-bound tenant.

Envelope (architecture 04): `{ data, requestId }` on success;
`{ error: { code, message: { en, bn }, details? }, requestId }` on
error. JSON bodies only, 1 MB cap, security headers, CORS allowlist
only (no wildcard; credentials + `x-csrf-token` allowed for listed
origins), 404/405(+`Allow`) handled, handler 5xx internals never leaked.

## Wiring another module (next waves)

```js
import { createWiredApp } from "./index.js";
const app = await createWiredApp({ corsOrigins: ["https://app.example.com"] });
app.registry.registerModule({ name: "example", routes: exampleRoutes(svc) });
await app.start(4000, "127.0.0.1");
```

Registration enforces `/api/v1/` paths, a valid permission on every
route, and no duplicate `method + path`; it is atomic (all routes
validated before any mounts). Handlers receive `{ method, path,
params, query, body, rawBody, headers, requestId, accountId, tenantId,
permissions, actor, authMethod, sessionId }` and return `{ status,
body, setSessionToken?, clearSessionCookie? }`. `createApp` lives in
`app.js`; `server.js` is the entry shim (the split avoids an
import cycle with `wiring.js`).

Not done / not claimed: live-PostgreSQL proof of the write-through
batches (`persistent: true` still requires injected
stores/services for every wired module, or the operator's
declaration after a real DB run), mail provider, a
configured courses payment verifier or books
payment flow, shared session contexts, TLS,
graceful drain beyond `close()`.
