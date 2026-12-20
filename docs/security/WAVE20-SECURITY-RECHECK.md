# Wave 20 — Security recheck: all SEC-01…34 closed?

- **Snapshot:** 2026-12-20 ~14:37–14:41 UTC; 993 files at count time.
  Other waves were actively writing during this recheck (identity,
  openapi, snapshot write-through files changed mid-run; two wiring
  tests failed 500 at 14:39 and passed on rerun at 14:40 after those
  edits landed). Verdicts below are for the tree as probed; anything
  landing after ~14:41 UTC is not covered.
- **Method:** Wave 8 audit + Wave 13/17 rechecks + Wave 19 fix note as
  the claim list, verified independently: code read of every item
  Wave 17 left partial/open, live HTTP probe of the wired app
  (39/39 modules wired, 971 routes), direct module probes
  (SSRF list, ReDoS timing, reputation credential, render/sandbox,
  webhook/API-key, redaction, error scrubbing, register→login→
  logout→401), counted migration/RLS inventory, targeted tests:
  server sec-hardening/security + shared url-safety/safe-regex/
  secret-policy + web server-security + AI/audit/analytics/community/
  files/billing/wallet SEC tests **59/59**; payments/developer/
  miniapps/site-builder/reputation/automation/RLS-coverage/mail
  **166/166**; `tools/test_auto_push.py` **8/8**; wiring+server
  **29/31 then 2/2 on rerun** (concurrent-edit transient, above).
  Full root suite not run.
- **Verdict: NO — not all closed. 28 closed (code, several live-probed),
  6 partial, 0 fully open.** Wave 19's claimed fixes
  (20, 23, 24, 25, 28, 29, 31, 32, 33, 34) and the other Wave 18/19
  fixes (18, 19, 21, 22, 26, 27) all verified. The 6 partials are
  03, 08, 12, 13, 15, 30 — none is a presently bypassable hole in
  default wiring (03/12 fail closed / honestly unconfigured), but
  each blocks a live claim: payout, portable credential trust,
  mail-backed verification, production tenant isolation,
  multi-instance rate limiting, MFA.

| ID | Status | One line |
|---|---|---|
| SEC-01 permission enforcement | ✅ closed (live) | Deny-by-default + catalog + RBAC checker; wiring/security tests pass |
| SEC-02 actor boundary | ✅ closed (live) | Session→tenant-context→RBAC actor, 39/39 wired |
| SEC-03 wallet payout | ⚠️ partial | Body-trust gone, fail-closed; still host-hook only (`money-wiring.js:202`), default wiring injects no step-up/destination flow → payout unusable, not bypassable |
| SEC-04 cookie + CSRF | ✅ closed (live) | Probe: register→login (`__Host-` session/csrf/device)→logout 200→me 401; CSRF tests pass |
| SEC-05 RBAC temp admin | ✅ closed (code) | Wave 13 verdict; no contrary evidence; rbac wiring tests pass |
| SEC-06 billing trial | ✅ closed (code) | Wave 13 verdict stands |
| SEC-07 files write | ✅ closed | Wave 13 verdict stands |
| SEC-08 reputation credential | ⚠️ partial | **Probe-proven still:** 10-year credential, 16-char secret, no iss/aud verifies (`privacy.js` secret ≥16, expected iss/aud/sub optional, ttl uncapped) |
| SEC-09 DB TLS | ✅ closed (code) | Wave 13 verdict stands |
| SEC-10 SSO | ✅ closed (code) | Wave 13 verdict stands |
| SEC-11 tenant review/suspension | ✅ closed | Platform-gated; wiring tests pass |
| SEC-12 identity / mail | ⚠️ partial, improved | Mail now wired (`mail-wiring.js`: SMTP/Resend from `MAIL_*`, readiness only after provider acceptance/SMTP verify probe, mail tests pass) — but default `MAIL_PROVIDER=none`, no real provider configured/proven, register still answers `verificationDelivery:"not_configured"` (probe); first-time lockout-DoS residual stands |
| SEC-13 RLS | ⚠️ partial, improved | Coverage test passes (every tenant table ENABLE+FORCE or named exemption); recounted 288 CREATE TABLE, 132 ENABLE / 260 FORCE / 183 CREATE POLICY statements; still **no CREATE ROLE/GRANT** (one comment only), no real-PostgreSQL apply/cross-tenant denial proof, `tenant_id` TEXT 33 vs UUID 15 |
| SEC-14 auto_push scan | ✅ closed (code) | Tests 8/8; Wave 14 honest limits stand |
| SEC-15 rate-limit | ⚠️ partial, improved | Global + auth + per-account + identity per-route + invite-join strict bucket (`rate-limit.js` `isAuthSensitive` now covers community join); still global-only for SSO token/introspect, webhooks, slug/domain claims; counters per-process memory; RBAC `store.auditLog.push` (`rbac/service.js:63`) still uncapped |
| SEC-16 exam answer-key | ✅ closed | Wave 13 verdict stands |
| SEC-17 idempotency scope | ✅ closed (code) | Wave 17 verdict stands |
| SEC-18 web preview server | ✅ closed (code) | Binds 127.0.0.1 default, dist-only (503 if unbuilt), realpath containment, GET/HEAD only, security headers; server-security tests pass |
| SEC-19 public info leak | ✅ closed (code), residual by design | Probe: `/` signpost only (117 B), `/api/v1` route map 401 anonymous, `/health/ready` ok-flags only (503, persistence false), detail ops-only. Residual: `/health/modules` public module names/state/route-counts (3.3 KB) — deliberate for web nav, documented in `health.js` |
| SEC-20 registry | ✅ closed (code) | `loadModuleCode=false` default in `createApp`/`createWiredApp`; atomic registration |
| SEC-21 SSRF guard | ✅ closed (code) | Probe: `localhost.`, `fe80::1`, `fd00::1`, `::`, `100.64.0.1`, `::ffff:127.0.0.1`, `file:`, `javascript:` all blocked, public https passes; shared `url-safety.js` + DNS-rebinding contract (no outbound transport exists yet to enforce it at connect time) |
| SEC-22 ReDoS / recursion | ✅ closed (code) | Probe: `(a+)+$` vs 28 chars = false in 5 ms (linear NFA, `safe-regex.js`); automation schema + AI eval use it; render/redact/template depth caps |
| SEC-23 redaction / hash chain | ✅ closed (code), deployment caveat | Probe: `passwordHash`/`webhookSecret`/`userEmail` redacted, `tokenCount` kept; HMAC keyed chain v2. Caveat: default wiring chain key is ephemeral per process (`infra-wiring.js:280`) — durable deployment must inject `auditDeps.chainKey` outside the DB or exports won't verify after restart |
| SEC-24 AI guardrails | ✅ closed (code), heuristic | Multilingual injection detection, server-computed reservation, AbortSignal timeout, output filtering; tests pass. Pattern detection remains a speed bump, not a proof |
| SEC-25 community invite | ✅ closed (code) | 256-bit code, SHA-256 hash only, migration `0002_sec25_invite_code_hash`, bounded uses/ttl, join rate buckets; tests pass. Migration not applied to a real DB |
| SEC-26 webhook/API-key secrets | ✅ closed (code) | Probe: developer empty secret refused, API-key `*` scope refused, payments bare-hex signature refused; ≥32 secret floor everywhere, mandatory timestamp, prefix no longer exposes key material |
| SEC-27 render / sandbox | ✅ closed (code) | Probe: `javascript:` href not emitted, http entryUrl refused; frozen scope snapshot, tenant+user+slug namespace, bounded quota map |
| SEC-28 error leakage | ✅ closed (code) | Probe: thrown 500 with leaky code/message/details collapses to plain `INTERNAL`; amount-mismatch no longer returns expected amounts |
| SEC-29 money global lock | ✅ closed (code) | Claim-under-lock / call-unlocked / settle-under-lock in billing + wallet; sec29-lock tests pass |
| SEC-30 password/MFA policy | ⚠️ partial | scrypt OWASP set stands; backup code still 8 chars, `byte % 31` modulo bias (`identity/secrets.ts:101-106`); no MFA/passkey implementation (error codes only); no session idle timeout |
| SEC-31 `===` hash lookup | ✅ closed (code) | Constant-time compare for invite + certificate + identity tokens |
| SEC-32 headers / signed links | ✅ closed (code) | Probe: API CSP + Permissions-Policy + HSTS + nosniff/frame/referrer/no-store present; web shell same set + CSP meta; signed links default download budget, token in body not URL |
| SEC-33 dependency/CI | ✅ closed (code), CI-only proof | `pg` 8.23.1 exact-pinned root + `packages/db`, lockfile, Docker lockfile-exact; CI `security` job runs secret scan + `npm audit --audit-level=high`. `npm audit` itself not run here (registry policy); it is a GitHub CI gate, not yet a proven green run |
| SEC-34 test fixtures | ✅ closed (code) | Shared `secret-policy.js` gate refuses weak/placeholder/repeated secrets; test-marked fixtures refused in production; tests pass |

## Remaining work (priority order)

1. **Live blockers (unchanged):** real PostgreSQL + DB roles/GRANTs +
   cross-tenant RLS denial proof (SEC-13), wallet step-up +
   destination-verification flow (SEC-03), real mail provider
   configured and probe-proven (SEC-12). Readiness correctly stays
   **503** (persistence check false in default wiring, probe-proven)
   until then — do not claim production-ready.
2. **Credential hardening (SEC-08):** iss/aud/sub mandatory in the
   exported payload, secret ≥32 via `secret-policy.js`, ttl cap.
   Small, self-contained; do next.
3. **Rate-limit tail (SEC-15):** strict buckets for SSO
   token/introspect, webhooks, slug/domain claims; cap/rotate RBAC
   audit log; shared counter store before multi-instance.
4. **MFA tail (SEC-30):** longer unbiased backup codes
   (rejection sampling), MFA/passkey implementation, session idle
   timeout.
5. **Deployment wiring:** inject durable audit `chainKey` (SEC-23),
   apply migration 0002 (SEC-25) on the real DB, confirm the CI
   `security` job actually runs green on GitHub (SEC-33).

## Not verified (honest limits)

- No real PostgreSQL, mail provider, payment gateway, AI provider,
  or IdP exercised; probes were local HTTP + direct module calls +
  code read + targeted tests (59 + 166 + 8, wiring/server rerun).
  Full root suite not run.
- SEC-05/06/07/09/10/16/17 carried from Wave 13/17 verdicts with
  spot checks only, not re-probed end to end this wave.
- Tree was moving under concurrent waves during the recheck
  (see snapshot note); re-verify the 6 partials and the wiring
  tests once the tree settles before any live claim.
