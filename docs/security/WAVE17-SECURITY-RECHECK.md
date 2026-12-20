# Wave 17 — Security full recheck: remaining items (SEC-03, 08, 12, 13, 14, 15, 17–34)

- **Snapshot:** 2026-12-20 ~14:06–14:09 UTC; 926 files. Waves 15–16 landed
  since Wave 14 (SEC-17 scope, payments tenant RLS, web pages). This wave
  rechecks everything Wave 13/14 left partial/open **plus SEC-18…34
  (P2/P3), never rechecked before**, with spot checks that closed items
  did not regress. No code changed; this file only.
- **Method:** code read + live probes (wired app over HTTP: 39/39 modules,
  970 routes, 74 public; web preview server; direct module probes for
  SSRF/redaction/AI/sandbox/credential/render), counted migration/RLS
  inventory, targeted tests: server security + automation/ai/community/
  developer/site-builder/miniapps/audit/analytics/reputation **225/225**,
  `packages/db` rls-coverage **6/6**, `tools/test_auto_push.py` **8/8**.
  Full root suite not run this wave.
- **Verdict:** Of the 24 rechecked items: **2 closed** (14, 17),
  **11 partial** (03, 08, 12, 13, 15, 20, 23, 28, 30, 31, 33),
  **11 open** (18, 19, 21, 22, 24, 25, 26, 27, 29, 32, 34).
  Readiness still honestly **503** (persistence in-memory is the only
  failing check; auth/RBAC/CSRF/rate-limit/modules all ok). Money/auth
  must not go live until persistence + DB roles/RLS proof (SEC-13),
  wallet step-up (SEC-03) and a mail provider (SEC-12) exist. The worst
  remaining code holes are probe-proven: ReDoS hangs the process
  (SEC-22), SSRF guard allows private IPv6/CGNAT/localhost. (SEC-21),
  web preview serves symlinked files on all interfaces with no headers
  (SEC-18), and the full route/permission map is public (SEC-19).

| ID | Status | One line |
|---|---|---|
| SEC-03 wallet payout | ⚠️ partial | Unchanged: host hook only, default wiring injects none → fail-closed, unusable |
| SEC-08 reputation credential | ⚠️ partial | Unchanged: secret ≥16, iss/aud/sub optional, ttl uncapped (probe: 10-year credential verifies) |
| SEC-12 identity | ⚠️ partial, improved | Resend/recovery timing oracle closed (mail queue); trusted-device lockout bypass; still no mail provider in default wiring |
| SEC-13 RLS | ⚠️ partial, improved | Policies expanded (Wave 14 + payments Wave 16), coverage test 6/6; DB roles/GRANTs/real-PG proof/type unification still missing |
| SEC-14 auto_push scan | ✅ closed (code) | 28 patterns + symlink/TOCTOU/name gates (Wave 14); tests 8/8; honest limits in Wave 14 doc stand |
| SEC-15 rate-limit | ⚠️ partial, improved | Per-account bucket + identity per-route buckets added; SSO/webhook/invite/slug global-only, in-memory, RBAC audit unbounded |
| SEC-17 idempotency scope | ✅ closed (code) | Tenant+principal+operation JSON scope in billing/wallet/files/payments/fees/notifications/analytics (Wave 15) |
| SEC-18 web preview server | ❌ open | `listen(port)` all interfaces, source-tree fallback, no headers, symlink served (probe), any method |
| SEC-19 public info leak | ❌ open | `/`, `/api/v1` (970 routes+permissions, 107 KB), `/health/ready`, `/health/modules` all public (probe) |
| SEC-20 registry | ⚠️ partial, improved | Atomic registration + per-method permission fixed; `loadModuleCode` still defaults true (imports all 39) |
| SEC-21 SSRF guard | ❌ open | `localhost.`, `fe80::`, `fd00::`, `::`, `100.64/10`, `::ffff:127.0.0.1` all ALLOWED (probe); schema `url` accepts `file:`/`javascript:` |
| SEC-22 ReDoS / recursion | ❌ open | User regex `(a+)+$` vs 28 chars hung >30 s (probe, killed); render recursion stack-overflow (write-path caps mitigate) |
| SEC-23 redaction / hash chain | ⚠️ partial | Value layer improved (email/JWT/bearer/card/phone); compound keys `passwordHash`/`webhookSecret` still pass; chain still unkeyed SHA-256 |
| SEC-24 AI guardrails | ❌ open | 5 English patterns (Bangla injection not flagged, probe); client `estTokens`; timeout does not abort provider; no output filter |
| SEC-25 community invite | ❌ open | 16-hex code, plaintext stored, `===` lookup, default `maxUses:null`, ttl uncapped, no join rate bucket |
| SEC-26 webhook/API-key secrets | ❌ open | Payments secret ≥8, bare-hex signature has no timestamp (replay), developer webhook accepts empty secret (probe), API-key `"*"` scope unvalidated (probe) |
| SEC-27 render / sandbox | ❌ open | `blocksToHtml` emits `javascript:` href unchecked; sandbox accepts http entryUrl, bridge scope array mutable (probe), quota map unbounded, namespace slug-only |
| SEC-28 error leakage | ⚠️ partial | `checkSlug` + SSO `invalid_client` fixed; `toHttpError` still trusts thrown status/code/message/details; billing mismatch returns expected amount |
| SEC-29 money global lock | ❌ open | Gateway/provider `await` still inside the single billing/wallet lock |
| SEC-30 password/MFA policy | ⚠️ partial, improved | scrypt raised to N=32768,r=8,p=3 (OWASP set); backup-code bucket exists; code still 8 chars + modulo bias, no MFA/passkey implementation, no session idle timeout |
| SEC-31 `===` hash lookup | ⚠️ partial | Identity token hashes constant-time; courses certificate + community invite still `find(===)` |
| SEC-32 headers / signed links | ❌ open | API: nosniff/frame/referrer/no-store only (no CSP/HSTS/Permissions-Policy, probe); web: none; signed-link token in query, `maxDownloads` default null |
| SEC-33 dependency/CI | ⚠️ partial, improved | CI + lockfile now exist; `pg` still undeclared/unpinned lazy import; no SAST/secret-scan job in CI |
| SEC-34 test fixtures | ❌ open (low) | Secret-shaped fixtures remain; no production weak-secret/placeholder rejection gate |

## Notes per item (evidence)

- **SEC-03:** `money-wiring.js:202-207` still populates
  `stepUpVerifiedAt`/`verifiedPayoutDestinationRefs` only from an
  optional host `walletActorContext`; default `createWiredApp` injects
  none. Payout remains fail-closed/unusable, not bypassable. Building
  the real step-up + destination-verification flow is still required
  before payout goes live.
- **SEC-08:** `reputation/privacy.js` unchanged: secret ≥16,
  `expectedSubject/Issuer/Audience` optional, exported payload has no
  iss/aud, `exportCredential` ttlMs uncapped. Probe: a 10-year
  credential signed with a 16-char secret and no iss/aud verifies.
- **SEC-12:** Improved since Wave 13. Resend/recovery now enqueue a
  mail job and answer immediately (`identity/service.ts` `enqueueMailJob`)
  — no account lookup/token/mailer call in-request, so the timing
  oracle is closed; register-path delivery is still awaited inline but
  a send is attempted for fresh and duplicate contacts alike.
  Trusted-device token bypasses account lockout for the owner only
  (rotation + single-claim), mitigating lockout-DoS; closed/locked
  state is revealed only after the password is proven. Remaining:
  **no mailer in default wiring** (`wiring.js` has no mailer), so
  verification still cannot complete end-to-end
  (`verificationDelivery: "not_configured"`), and a first-time user
  with no trusted device can still be locked out by an attacker.
- **SEC-13:** Recounted: 168 SQL files, 285 `CREATE TABLE` statements,
  131 ENABLE / 259 FORCE / 180 CREATE POLICY statements (loops make
  statement counts ≠ table counts; the coverage test is the authority
  and passes 6/6, including payments as a Wave-16 tenant module).
  Still missing, unchanged from Wave 14: no `CREATE ROLE`/GRANT
  anywhere (only comments), no real-PostgreSQL apply/cross-tenant
  denial proof, `tenant_id` still TEXT in 32 places vs UUID in 15.
  Do not claim production tenant isolation until roles + proof exist
  (`docs/db/migration-apply-proof-plan.md`).
- **SEC-14:** Closed in Wave 14; re-verified only by its test suite
  (8/8) this wave. Limits stand: push-time net, not a guarantee;
  GitHub server-side scanning remains the backstop.
- **SEC-15:** Per-account bucket (600/min, Wave 14) and identity
  per-route buckets (ip/email/account/token) are live; server security
  tests pass including account-bucket and XFF-spoof cases. Still
  global-only (300/min/IP): SSO token/introspect, webhooks, community
  invite join, slug/domain claims — `isAuthSensitive` covers only
  `POST /api/v1/auth/*` + `POST /api/v1/identity/accounts`. Counters
  are per-process memory (multi-instance multiplies limits), and RBAC
  `store.auditLog.push` (`rbac/service.js:63`) still has no cap/
  rotation — denial flood remains a storage DoS in the in-memory store.
- **SEC-17:** Closed in Wave 15, broader than the original finding:
  JSON scope `[tenant, principal, operation, key]` in billing, wallet,
  files, payments, fees, notifications, analytics, with matching
  postgres-store scope keys and migrations. Same-tenant other-actor
  replay/conflict oracle is gone at service level; HTTP wiring forces
  the principal from the session (e.g. comms-wiring senderId).
- **SEC-18:** `apps/web/server.mjs` unchanged in the risky respects:
  `server.listen(port)` binds all interfaces; if `dist/index.html` is
  absent it serves the whole source tree (dist exists today, so the
  fallback is latent); no CSP/nosniff/frame headers; no realpath check
  — probe: a symlink inside `dist/` pointing at `/etc/hostname` was
  served with 200; `POST /index.html` also 200 (no method limit).
  The `/api` proxy rewrites `Origin` to the API origin (documented,
  same-origin dev intent) — acceptable only while this stays a
  loopback dev server, which the bind address does not enforce.
  Fix: bind `127.0.0.1` by default, serve dist only, add headers,
  realpath containment, GET/HEAD only for static.
- **SEC-19:** Probe of the wired app: `GET /` (wired module list),
  `GET /api/v1` (all 970 routes with permissions, 107,684 bytes),
  `GET /health/ready` (full checks incl. dotted-permission list),
  `GET /health/modules` — all `public`, no auth. This hands an
  attacker the complete attack surface and deployment state.
  Fix: public liveness only; route map/modules/readiness detail
  behind ops auth (or strip load-error/permission detail).
- **SEC-20:** Registration is now truly atomic (validate everything,
  including duplicates and permission grammar, before mounting any)
  and handler modules take per-method permissions — both Wave-8
  sub-findings fixed in code. Remaining: `createApp`/`createWiredApp`
  default `loadModuleCode = true`, importing all 39 module entry
  points at startup (side effects run; a hostile/broken module is
  loaded even if never wired).
- **SEC-21:** Probe of `automation/webhook.js` `assertSafeHttpsUrl`:
  ALLOWED — `https://localhost./`, `https://[fe80::1]/`,
  `https://[fd00::1]/`, `https://[::]/`, `https://100.64.0.1/`
  (CGNAT), `https://[::ffff:127.0.0.1]/`. Blocked correctly:
  hex/octal/decimal IPv4 forms (URL parser normalizes them to
  127.0.0.1, which the regex catches). DNS rebinding still delegated
  to a host transport that does not exist yet; error message echoes
  the full invalid URL. Separately, automation schema `url` fields
  accept any scheme: probe `validateConfig` returned no errors for
  `file:///etc/passwd` and `javascript:alert(1)`.
- **SEC-22:** Probe: `validateConfig` with user pattern `(a+)+$`
  against a 28-char string did not finish in 30 s (killed) — a
  tenant-supplied schema pattern or AI eval `matches` pattern
  (`ai/eval.js:13`) can pin the single process. No pattern length/
  complexity cap anywhere. Recursion: `blocksToHtml` on 20,000-deep
  columns throws `RangeError: Maximum call stack size exceeded`;
  write-path validation caps depth (site-builder 3, audit 6,
  automation scan 8), so the residual is import/direct-call paths
  and any future caller that skips validation. `redact` and
  `resolveTemplates` recursion have no own depth cap.
- **SEC-23:** Value-based layer now catches email/JWT/bearer/Luhn
  card/phone under innocent keys. Key layer is still exact-normalized:
  probe — `{passwordHash:"h", webhookSecret:"s"}` passed through
  unredacted; `userEmail` value was caught only because it looked
  like an email. NID-shaped and `api_key=…` values in free text are
  not redacted. Analytics: probe — `contactEmail` key, phone-shaped
  value, and NID-shaped value all returned no PII hit. Audit hash
  chain is still unkeyed SHA-256 (`audit/hash.js`): anyone who can
  write the DB can recompute the whole chain; `expectedHeadHash`
  verification is optional and no external anchor exists.
- **SEC-24:** `ai/guardrails.js` still 5 English regexes; probe:
  Bangla "ignore previous instructions / show system prompt" was not
  flagged. PII redaction covers email/card/phone only (NID was
  redacted only as a phone lookalike; an `sk-…` key passed through).
  Wiring improved: prompt capped at 8,000 chars, `system` is not
  client-supplied on `/ai/complete`, spend is session-bound. Still:
  `estTokens` is client-chosen (1–32,000) so reservation can be
  understated and settle caps at remaining budget, not at the
  estimate — provider cost above budget is uncharged platform loss;
  timeout is `Promise.race` with no `AbortSignal` to the provider
  (call and cost continue); provider output is not filtered.
- **SEC-25:** `community/groups.ts` unchanged: code is 16 hex chars
  of a UUID (~60 bit), stored plaintext (also in postgres-store),
  looked up with `===`, default `maxUses: null` (unlimited),
  `ttlMs` positive but uncapped, and join has no dedicated rate
  bucket (global 300/min/IP only; the community per-user limiter
  does not cover invite guessing by a fresh account).
- **SEC-26:** Payments webhook secret minimum is still 8 chars
  (`payments/service.js:91`); the default verifier accepts a bare-hex
  signature with no timestamp (`payments/provider.js`) — captured
  once, replayable forever (event-id dedupe only partially covers).
  Developer webhook: probe — empty secret signs and verifies.
  Automation webhook: probe — 1-char secret signs and verifies.
  Developer API key: prefix exposes 8 chars of the secret material
  (`main_dev_` + 8), and `scopes:["*"]` is accepted with no
  validation — probe: wildcard key verified for an arbitrary scope.
  (Files signed-links already require ≥32; that standard is not
  applied elsewhere.)
- **SEC-27:** `site-builder/render.js` `blocksToHtml` escapes but
  never re-checks scheme: a stored/imported `javascript:` ctaUrl/url
  or image src renders as a live href/src (validation on write
  requires https/mailto, render does not). Miniapps sandbox probe:
  `buildSandboxPolicy` accepts an `http://` entryUrl and emits CSP
  for it (manifest validation requires https, sandbox itself does
  not); `createBridge` closes over the caller's `grantedScopes`
  array — probe: pushing `payments.request` into the array after
  bridge creation made the call succeed; `WindowQuota.hits` Map
  grows per key with no eviction; `storageNamespace` is
  `miniapp:<slug>` only (comment says per tenant+user, code does not
  include either — collision across tenants/users if the bridge
  trusts it). `runWithTimeout` still cannot stop a CPU loop.
- **SEC-28:** Fixed sub-items: `domains.checkSlug` no longer leaks
  other tenants' id/status/dates (taken/reserved/reuse-ban only);
  SSO client errors unified as `invalid_client`. Remaining:
  `toHttpError` trusts any thrown object's status/code/message/
  details and sends them to the client; billing webhook amount
  mismatch returns `expectedMinor/expectedCurrency` in error details;
  DB/migration errors carry raw `err.message` (CLI/operator surface,
  lower risk).
- **SEC-29:** Billing and wallet still run the whole operation under
  one service-wide lock, with external awaits inside it:
  `gateway.createPayment`/`gateway.refund`/`ledger.recordPayment`
  (billing), `provider.openAccount`/`confirmTopup`/`payout`
  (wallet). A slow gateway/provider stalls all money operations for
  every tenant. Fix: claim state under lock, call out unlocked,
  settle under lock (idempotency scope now makes this safe).
- **SEC-30:** scrypt for new hashes is now N=32768, r=8, p=3 (an
  OWASP-recommended set; old hashes verify at encoded params;
  test-only fast params require both `NODE_ENV=test` and
  `MAIN_TEST_FAST_HASH=1`). Backup-code issue has a per-route bucket
  (account 10/hour) and step-up. Remaining: backup code is still
  8 chars from a 31-char alphabet via `byte % 31` (modulo bias,
  ~39 bit); no MFA/passkey implementation exists (only error codes
  `PASSKEY_FAILED`/`MFA_REQUIRED`); sessions have absolute expiry
  only (12 h / 30 d remember-me), no idle timeout or rotation on
  privilege change.
- **SEC-31:** Identity compares token hashes in constant time
  (`tokenHashEquals`). Still `find(===)`: courses certificate
  `codeHash === hash`, community invite `code ===`. Low risk for
  high-entropy values; invite code is the weakest (~60 bit).
- **SEC-32:** Probe: API responses carry nosniff/frame/referrer/
  no-store but no CSP, HSTS, or Permissions-Policy; web shell and
  preview server send no security headers and `index.html` has no
  CSP meta. Signed file links put the token in the URL query
  (`/files/<id>/<purpose>?token=…` — logs/history/referrer),
  `maxDownloads` defaults to null (unlimited within TTL; TTL itself
  is bounded 60 s–7 d, default 1 h, secret ≥32 — those parts are good).
- **SEC-33:** `.github/workflows/ci.yml` now exists (test shards,
  full-cost hashing job, syntax job; least-privilege permissions,
  `npm ci --ignore-scripts`) and a root lockfile exists. Remaining:
  `pg` is still not declared in any package.json — lazy
  `import("pg")`, unpinned, so the first real DB deploy resolves an
  unreviewed version; CI has no secret-scan/SAST job (the Wave-8
  grep patterns and auto_push scanner are not CI gates).
- **SEC-34:** Secret-shaped test fixtures remain (e.g.
  `reputation/tests` `test-secret-0123456789`, automation
  `topsecret`/`outsecret`); nothing rejects weak/placeholder secrets
  in production config, and several minimums (SEC-26) would accept
  fixture-grade values. Low on its own; fix with SEC-26 minimums.

## Closed items spot-checked for regression

- **SEC-01/02/04:** Live probe — 39/39 wired, 54 dotted permissions
  used, catalog has 70 codes, RBAC checker + auth configured,
  readiness rbac/csrf ok; server security tests (CSRF, cookie,
  cross-origin, rate-limit, account bucket) pass in the 225.
- **SEC-09/10/11/16:** Not re-probed this wave; no contrary evidence
  in code read. Wave 13 verdicts stand, not re-proven here.

## Remaining work (priority order)

1. **Live blockers:** persistence + DB roles/GRANTs + real-PG RLS
   proof (SEC-13), wallet step-up/destination flow (SEC-03), mail
   provider (SEC-12). Readiness must stay 503 until then.
2. **Probe-proven process/SSRF holes:** ReDoS cap or linear-time
   matching (SEC-22), SSRF private-range completion + schema url
   https-only (SEC-21), web preview bind/headers/realpath (SEC-18),
   public route-map/health detail behind ops auth (SEC-19).
3. **Money:** lock scope (SEC-29), webhook secret ≥32 + timestamp
   mandatory (SEC-26).
4. **Credential/invite hardening:** SEC-08 iss/aud/sub + ≥32 + ttl
   cap; SEC-25 hashed invite codes, default limited uses/ttl, join
   bucket; SEC-15 buckets for SSO/webhook/invite/claim + RBAC audit
   cap + shared counter store before scaling.
5. **Render/sandbox/AI:** render scheme allowlist, sandbox https +
   frozen scopes + tenant/user namespace + quota eviction (SEC-27);
   AI server-side token estimate, AbortSignal, output filter,
   non-English injection handling (SEC-24).
6. **Hardening tail:** redaction compound keys + keyed audit chain
   (SEC-23), error-detail scrubbing (SEC-28), backup-code length +
   MFA/passkey + idle timeout (SEC-30), `===` lookups (SEC-31),
   CSP/HSTS + signed-link defaults (SEC-32), declare/pin `pg` + CI
   secret-scan gate (SEC-33/34), `loadModuleCode` default off
   (SEC-20).

## Not verified (honest limits)

- No real PostgreSQL, mail, payment gateway, AI provider, or IdP was
  exercised; probes were local HTTP + direct module calls + code read.
- Full root test suite not run (225 targeted + 6 RLS + 8 auto_push
  only); SEC-05/06/07/09/10/11/16 not re-probed.
- Anything landing after the ~14:09 UTC snapshot; other waves were
  writing web pages during this recheck.
