# Wave 13 — Security Recheck (SEC-01…17)

- **Snapshot:** 2026-12-20 12:50–12:58 UTC; 730 files. Wave-13 wiring
  (ai/earning, infra, growth) landed 12:52–12:55 UTC during the recheck;
  probes below ran after that. P2/P3 (SEC-18…34) not rechecked.
- **Method:** code read + live probe of the wired app (health/modules,
  register→login→me→tenant→logout, CSRF), permission/catalog diff,
  migration/RLS counts, secret scan. No code changed; this file only.
- **Verdict:** **39/39 modules wired** (Wave 10: 0/39), auth verifier +
  RBAC checker live by default. Of SEC-01…17: **10 closed**
  (01, 02, 04, 05, 06, 07, 09, 10, 11, 16), **4 partial**
  (03, 08, 12, 15), **3 open** (13, 14, 17). Money/auth must not go
  live until persistence (in-memory, readiness 503), RLS (SEC-13) and
  idempotency scope (SEC-17) are fixed.

| ID | Status | One line |
|---|---|---|
| SEC-01 permission enforcement | ✅ closed (live) | 54 dotted permissions used, 54/54 in the 70-code catalog; checker live |
| SEC-02 actor boundary | ✅ closed (live) | Session→tenant-context→RBAC actor for all 39 wired modules |
| SEC-03 wallet payout body-trust | ⚠️ partial | Body flags ignored; step-up/destination only via host hook, default wiring injects none → payout fail-closed |
| SEC-04 cookie + CSRF | ✅ closed (live) | Proven: write without CSRF 403, with CSRF 201, logout revokes |
| SEC-05 RBAC temp admin | ✅ closed (code) | Union-grant + revoke-rank holes fixed (`_coveringAssignment`) |
| SEC-06 billing trial | ✅ closed (code) | Seller-set, ≤90 days, once per account+product |
| SEC-07 files tenant-visible write | ✅ closed | Owner-or-admin write; files wired via infra adapter |
| SEC-08 reputation credential | ⚠️ partial | Secret still ≥16 chars, iss/aud/sub optional, ttl uncapped |
| SEC-09 DB TLS | ✅ closed (code) | Remote default `verify-full`; explicit `disable` refused off-loopback |
| SEC-10 SSO | ✅ closed (code) | Code revoked on disable/consent-revoke/scope-narrow; state mandatory; prompt=login reauth; SSO now wired |
| SEC-11 tenant review/suspension | ✅ closed | Activate/suspend/reactivate platform-gated; invite-accept; maxMembers from plan/ceiling; per-account tenant quota |
| SEC-12 identity verification/recovery | ⚠️ partial | Token/recovery/enumeration-shape closed; timing oracle + lockout-DoS + no mail provider remain |
| SEC-13 RLS | ❌ **open** | 271 tables, only 71 RLS-enabled, FORCE 17; tenant_id text 83 / uuid 15 |
| SEC-14 auto_push secret scan | ❌ **open** | Still 6 content patterns, no symlink reject, `secrets.ts` name missed |
| SEC-15 rate-limit | ⚠️ partial | Global + auth buckets + identity per-route buckets; SSO/webhook/invite/slug global-only, counters in-memory, RBAC audit log unbounded |
| SEC-16 exam answer-key | ✅ closed | Staff-actor author view; exam wired with membership-derived roles |
| SEC-17 idempotency scope | ❌ **open** | Still `${tenantId}:${key}` in billing, wallet, files — not actor-scoped |

## Notes per item (evidence)

- **SEC-01:** Live router permission set diffed against
  `rbac/catalog.js` PERMISSIONS (70 codes): 54 dotted codes used,
  0 outside catalog; colon permissions (`wallet:ops` etc.) survive only
  inside wallet/billing services, mapped to dotted gates in
  money-wiring. Residual: a typo'd dotted code still registers
  (grammar check only) but can never be granted → 403, not bypass.
- **SEC-02:** All 39 modules mounted through wiring adapters deriving
  actor from the verified session + server-side tenant-context binding
  (revalidated per request); no body/header actor trust found in
  wiring/routes grep. Residual: service-layer host-asserted fields
  (`isAdmin`, `actorRole`, scan `signatureVerified`) remain internal
  contracts — safe only while adapters keep deriving them.
- **SEC-03:** `money-wiring.js` populates `stepUpVerifiedAt` /
  `verifiedPayoutDestinationRefs` only from a host `walletActorContext`
  hook; default `createWiredApp` injects none, so payout is
  fail-closed/unusable, not bypassable. Real step-up + destination
  verification flow still to build before payout goes live.
- **SEC-04:** Live-proven this wave (see QA report). Residual:
  public login/register writes need no CSRF token and Origin check is
  skipped when the header is absent (narrow login-CSRF path,
  SameSite=Lax mitigates).
- **SEC-05:** `rbac/service.js` `_coveringAssignment`: one actor
  assignment must hold rbac.assign/revoke AND the full permission set
  covering the grant/target lifetime — union and admin-revokes-owner
  probes from Wave 10 are closed in code. (Suite result pending in QA
  report addendum.)
- **SEC-08:** `reputation/privacy.js` unchanged on the residual points:
  secret ≥16, `expectedSubject/Issuer/Audience` optional, exported
  payload carries no iss/aud, `exportCredential` ttlMs uncapped.
- **SEC-09:** `packages/db/src/config.js`: unset → `verify-full`
  remote / `disable` loopback only; explicit remote `disable` throws;
  `require` still `rejectUnauthorized: false` but now carries an
  explicit MITM warning field. No real-PostgreSQL connection proven.
- **SEC-10:** Code revocation on client-disable, consent-revoke and
  scope-narrow, exchange-time scope/redirect re-check, mandatory
  `state`, `prompt=login` without reauth returns `login_required`.
  SSO is wired (18 routes) — but no live IdP flow was exercised.
- **SEC-11:** `platform.tenant.review` / `platform.tenant.suspend`
  gates on activate/suspend/reactivate routes + service re-check;
  invite→accept flow; client-supplied `maxMembers` rejected (plan
  limit / ceiling); `maxTenantsPerAccount` quota in config.
- **SEC-12:** Verification/recovery tokens hashed, single live token,
  reset kills all, duplicate-contact answers shape-identical, contact
  claims unverified-until-proven. Remaining from steps-0001-0005
  security return cycle: resend/recovery timing oracle (mail sent
  in-request), account lockout usable to DoS the owner, closed/locked
  state revealed after correct password, and no mail provider
  (`verificationDelivery: "not_configured"` live) so verification
  cannot complete end-to-end.
- **SEC-13:** Recounted: 78 SQL files, **271 CREATE TABLE, 71 ENABLE
  RLS, 17 FORCE, 71 policies** (Wave 10: 224/69/17 — tables grew,
  coverage ratio fell). App-role non-owner binding still unproven;
  no migration applied to real PostgreSQL.
- **SEC-14:** `tools/auto_push.py` unchanged: 6 patterns
  (private-key, `ghp_`, `github_pat_`, `AKIA`, `sk-`, `xox[baprs]-`);
  generic `api_key=`, DB URL with password, JWT, `sk_live_` still
  pass; no symlink/realpath check; `secrets.ts` evades name hints.
- **SEC-15:** Global 300/min/IP + auth 30/15min/IP + identity
  per-route buckets (ip/email/account/token, hashed token keys).
  Still global-only: SSO token/introspect, webhooks, invites,
  slug/domain claims. Counters per-process memory; RBAC
  `store.auditLog.push` has no cap/rotation (denial-flood storage DoS).
- **SEC-17:** Unchanged index keys: billing `service.ts:135,144`,
  wallet `service.ts:228,301,311`, files service — all
  `${tenantId}:${key}`. Same-tenant other-actor replay/conflict
  oracle remains, now reachable over HTTP since billing/wallet/files
  are wired. **Fix before money goes live:** scope =
  tenant+actor+operation, ownership check before replay.

## Remaining work (priority order)

1. **Persistence + RLS (SEC-13):** durable repositories, real-PG
   apply/rollback, RLS+FORCE on every tenant table, non-owner app
   role, one tenant_id type, cross-tenant policy test.
2. **Idempotency actor-scope (SEC-17)** + wallet step-up/destination
   flow (SEC-03) before any live money movement.
3. **Mail provider + identity residuals (SEC-12):** async mail queue
   (timing), lockout-DoS mitigation.
4. **Rate-limit buckets (SEC-15)** for SSO/webhook/invite/claim,
   shared counter store before scaling, RBAC audit cap.
5. **Credential hardening (SEC-08):** iss/aud/sub mandatory,
   secret ≥32, ttl cap. **Push scan (SEC-14):** more patterns,
   symlink reject, `secrets.*` names.

## Not verified (honest limits)

- No exploit run against a live deployment (none exists); probes were
  local HTTP + code read. No real PostgreSQL, mail, payment, IdP.
- Root test suite: two runs timed out (180 s / 280 s); 844 passed,
  3 Wave-13 wiring assertions failed (ai/earning/files), 18 files
  still pending at kill — no complete total. SEC-05 union/revoke
  regression tests were among the passes.
- SEC-18…34 (P2/P3) not rechecked this wave.
- Anything landing after the 12:58 UTC snapshot.
