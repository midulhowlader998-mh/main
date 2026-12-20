# Wave 22 — Security recheck: the 6 Wave 20 partials (SEC-03/08/12/13/15/30)

- **Snapshot:** 2026-12-20 15:01–15:07 UTC, Node v24.22.1,
  `~/workspace/main-project` only. This recheck wrote only this file
  and `docs/qa/WAVE22-QA-REPORT-2026-12-20.md`; no code changed,
  nothing pushed. No secret values are printed anywhere below.
- **Method:** Wave 20's 6 partials as the claim list, Wave 21 fixes
  treated as claims and re-probed independently: full root suite
  **1627/1627** (67 s), typecheck exit 0, syntax 571/571, OpenAPI
  981 ops no drift, secret scan 996 files / 0 findings; live HTTP
  probes of default wiring (no test doubles, no host hooks) for
  step-up/destination/MFA/idle/rate-limit/mail shapes; direct module
  probes for the reputation credential (raw-HMAC forged tokens, the
  exact Wave 20 attack shapes); counted migration/RLS inventory.
  No real PostgreSQL, mail provider, payment gateway, or IdP was
  exercised — none exists in this workspace (no `psql`/`postgres`/
  `docker` binary).
- **Verdict: 3 closed (03, 08, 30), 3 partial (12, 13, 15), plus
  1 new defect SEC-35 (medium).** Wave 21 genuinely closed the
  step-up/destination flow, credential limits, and backup/MFA/idle.
  The 3 remaining partials share one shape: the mechanism now
  exists in code but is **not wired into the default boot path and
  never proven against a real external system** (mail provider,
  PostgreSQL roles/RLS, shared rate-limit store). None is a
  presently bypassable hole in default wiring — all fail closed /
  honestly unconfigured — but each blocks a live claim. SEC-35 is
  different: enrolled MFA can be bypassed with the password alone,
  probe-proven.

| ID | Status | One line |
|---|---|---|
| SEC-03 wallet payout | ✅ closed (live) | Step-up endpoint + destination register/ops-verify flow work in default wiring; body-flag spoof, stale step-up, self-verify, ops-own-verify, disabled destination all refused live; payout without provider honestly 409 |
| SEC-08 reputation credential | ✅ closed (probe) | 16-char secret, 10-year/91-day ttl, missing iss/aud/sub/iat/exp, wrong iss/aud, expired, future iat, tampered payload, repeated-pattern secret — all refused; valid 30d and exactly-90d verify |
| SEC-12 identity / mail | ⚠️ partial | Wiring + readiness gate honest (mail check false, incomplete config aborts boot), but default `MAIL_PROVIDER=none`, register still `not_configured`, no real provider proven |
| SEC-13 RLS | ⚠️ partial, improved | Roles/grants migration now exists (main_migrator/main_app/main_service, PUBLIC revoked, audit append-only) — but nothing applies it in the boot path, runtime never selects app/service role, no real-PG apply or cross-tenant denial proof |
| SEC-15 rate-limit | ⚠️ partial, improved | sso/webhook(per-provider)/slug strict buckets trip live; shared store fails closed 503 — but `server.js`/env never injects the store, so multi-instance default is still per-process; RBAC audit log still uncapped |
| SEC-30 password/MFA | ✅ closed (live), see SEC-35 | 16-char grouped backup codes (10, distinct), TOTP enroll/confirm/step-up live, replay refused, password-only disable refused, 30-min idle revoke live. Enforcement gap filed as SEC-35 |
| **SEC-35 MFA not enforced** | 🆕 **open, medium** | MFA enrolled+confirmed, yet password-only login 200, password-only step-up 200, password-only backup-code reissue 201 — MFA is an alternative proof, not a second factor |

## SEC-03 — closed (live, default wiring, no host hook)

Probe (tenant + member + platform ops bootstrapped host-side, as in
the Wave 21 test; no `walletDeps.actorContext`, no provider double):

- Body-flag spoof (`stepUpVerified:true,
  destinationOwnershipVerified:true`, unverified destination) →
  **403 `DESTINATION_NOT_VERIFIED`**.
- Step-up: wrong password 401; correct 200 `{method:"password"}`;
  two proofs at once 400; empty proof 400.
- Destination register with 6-minute-old step-up (wallet max age
  5 min) → **403 `STEP_UP_REQUIRED`**; after fresh step-up → 201
  `pending_verification`; duplicate register → 400.
- Member self-verify → 403 `PERMISSION_DENIED`; ops verify without
  `verificationRef` → 400; ops verify with ref → 200 `verified`;
  re-verify → 400.
- Ops registers own destination 201, ops verify **own** → **403
  `FORBIDDEN` (`cannot_verify_own_destination`)**.
- List isolation: member sees 1 (own), ops sees 2 (tenant-wide).
- Payout to verified destination with no licensed provider → **409
  `PAYOUT_REJECTED` (`no_licensed_provider`)**, wallet still
  `pending_provider` — honest refusal, no fake settlement. (Settled
  payout with a test-double provider is covered by the suite's
  SEC-03 test, green in the 1627.)
- Disable destination → payout again **403
  `DESTINATION_NOT_VERIFIED`**.

Residual (not a defect): ops verification is a human process — the
`verificationRef` is evidence asserted by ops, not checked against a
bank/provider; `destinationRef` is free-form up to 128 chars
(`apps/api/src/modules/wallet/money.ts:49`), so a full account
number pasted as a "ref" would rest in the store and be visible to
tenant ops. Masking guidance belongs in the ops runbook.

## SEC-08 — closed (direct probe, Wave 20 attack shapes)

Raw-HMAC forged tokens against `verifyCredential`
(`apps/api/src/modules/reputation/privacy.js`), bypassing
`signCredential` exactly as a pre-limit credential would:

- Valid 30-day credential, strong secret → verifies; exactly
  90-day ttl → verifies (cap is inclusive).
- **16-char secret** → sign throws `INVALID_CREDENTIAL`; verify
  `{ok:false, reason:"secret_not_configured"}`.
- **10-year ttl** and 91-day ttl → `ttl_exceeded`.
- Missing iss/aud/sub/iat/exp → `missing_iss` / `missing_aud` /
  `missing_sub` / `missing_iat` / `missing_exp`.
- Wrong iss → `issuer_mismatch`; wrong aud → `audience_mismatch`;
  expired → `expired`; future iat → `malformed`; tampered `sub`
  with original signature → `bad_signature`; 40-char
  repeated-pattern secret → `secret_not_configured`.

Default wiring still 503s credential routes until
`reputationDeps.credentialSecret` is injected
(`apps/api/src/server/platform-wiring.js:161,1034`) — fail-closed,
no ephemeral secret invented. Closed.

## SEC-12 — partial (unchanged in substance)

- Default (`MAIL_PROVIDER=none`): register 202
  `verificationDelivery:"not_configured"`; with the mail option
  passed (as `server.js` does) `/health/ready` is 503 with
  `mail:{ok:false}`, describe state `not_configured`,
  `sendsAccepted:0, provenAt:null`.
- Named-but-incomplete provider (`MAIL_PROVIDER=smtp`, nothing
  else) → **boot aborts `MAIL_CONFIG_INVALID`** — no fake-active
  SMTP.
- Note: `createWiredApp` **without** the mail option has no mail
  readiness check at all (ready checks list omits `mail`). The
  shipped entry `server.js` always passes it, so this is a
  host-integration footgun, not a default-wiring hole.
- Still missing: a real provider configured and probe-proven
  (register→mailbox→verify→login). Until then mail-backed
  verification/recovery does not exist. Partial stands.

## SEC-13 — partial, improved (roles exist; wiring + proof missing)

Counted inventory (my counting method: regex over up-migrations):
95 module up + 95 down across 39/39 dirs, plus
`packages/db/migrations/0001_db_roles_grants.sql` (+down);
291 `CREATE TABLE`, 133 `ENABLE ROW LEVEL SECURITY`, 143 `FORCE`,
167 `CREATE POLICY` statements (loops in migrations make statement
counts ≠ table counts; the suite's RLS coverage gate, green in the
1627, is the table-level check). `tenant_id` column definitions:
51 TEXT vs 15 UUID — the type split Wave 20 flagged still stands.

What Wave 21 added, verified by reading
`packages/db/migrations/0001_db_roles_grants.sql`: NOLOGIN group
roles `main_migrator` / `main_app` (NOBYPASSRLS) / `main_service`
(BYPASSRLS), attributes re-asserted via `ALTER ROLE`, PUBLIC
revoked on schema/tables/sequences, default privileges for future
tables, `schema_migrations` revoked from app/service, audit tables
append-only for `main_app`, `rate_limit_buckets` table. Sound
design; guarded/idempotent.

Why still partial:

1. **Nothing applies it.** No boot path, script, compose, or CI step
   runs `packages/db/migrations/`; the only runner is the manual
   per-directory CLI (`packages/db/src/cli.js`). Apply order
   ("after all module migrations") exists only as a comment.
2. **Runtime never selects a role.** No `SET ROLE` / `main_app` /
   `main_service` reference anywhere in `apps/api/src` or
   `packages/db/src` runtime code (grep: comments only). One
   `DATABASE_URL` pool serves everything, so the app/service split
   depends entirely on which login ops happens to connect as:
   connect as owner/superuser and RLS is void; connect as
   `main_app` only and cross-tenant hydrate/sweeps break.
3. **No real-PostgreSQL proof.** No server binary/docker here;
   apply/rollback and cross-tenant denial as `main_app` have never
   executed (tests use recording fakes, honestly labelled).

## SEC-15 — partial, improved (buckets live; shared store unwired)

Live probe with small limits (`ssoMax/webhookMax/slugMax = 2`):

- `POST /api/v1/sso/token` ×4 → `[400,400,429,429]`.
- `POST /api/v1/payments/webhooks/gw1` ×4 → `[503,503,429,429]`;
  `gw2` separately → `[503]` (per-provider sub-bucket works).
- `POST /api/v1/tenants` (slug) ×4 anonymous → `[401,401,429,429]`.
- Auth bucket covers all `POST /api/v1/auth/*`
  (`apps/api/src/server/rate-limit.js:186`), including step-up,
  MFA, and backup-code endpoints.
- Shared-store failure (injected throwing store) → login **503
  `RATE_LIMIT_UNAVAILABLE`** (fail closed, no silent per-process
  fallback); `GET /health` stays 200 (liveness exempt by design).

Why still partial:

1. **Store never injected by default.** `createPostgresRateLimitStore`
   exists (`rate-limit.js:255`) and `rate_limit_buckets` exists in
   the roles migration, but `server.js` passes only
   `config.rateLimit` from env, and `configFromEnv`
   (`apps/api/src/server/app.js:577-585`) has no store setting —
   even with `DATABASE_URL` set, counters stay per-process and
   multi-instance limits multiply by instance count.
2. RBAC audit log still uncapped: `this.store.auditLog.push(event)`
   (`apps/api/src/modules/rbac/service.js:63`), no rotation/cap;
   PG hydrate loads up to 100,000 rows into memory
   (`apps/api/src/modules/rbac/postgres-store.js:305`).

## SEC-30 — closed (live), enforcement gap filed as SEC-35

- Backup codes: issue requires password (wrong/none → 401); **10
  codes, each 16 chars grouped 4-4-4-4, all distinct** (format
  checked without printing values). Rejection sampling verified by
  code read in Wave 21; single-use covered by suite.
- TOTP live end to end: enroll wrong password 401; enroll 201
  (32-char base32 secret shown once); confirm wrong code 401,
  correct code 200 `enabled:true`; step-up replaying the confirm
  code → **401** (replay refused); step-up with next-window code →
  200 `{method:"totp"}`; disable with password only → **401**.
- Idle timeout live with injected clock: activity at +20m and +40m
  keeps session (200); +31m since last activity → **401**; winding
  the clock back does not revive it (revocation persisted).
- Residuals (documented, not defects): no passkeys/WebAuthn;
  `MFA_ENCRYPTION_KEY` unset = ephemeral per-process key
  (`apps/api/src/modules/identity/service.ts:202`), so with durable
  PG storage but no key set, enrollments become undecryptable after
  restart — ops must set it; `server.js` wires it from env when
  present.

## SEC-35 — NEW, open, medium: enrolled MFA does not gate password-only access

Probe-proven live: user enrolls + confirms TOTP MFA
(`GET /api/v1/auth/mfa` → `enabled:true`), logs out. Then, with
**only the password** (the stolen-password scenario MFA exists for):

- `POST /api/v1/auth/login` → **200** (full session; login never
  consults MFA state).
- `POST /api/v1/auth/step-up {password}` → **200
  `{method:"password"}`** — so the SEC-03 payout gate is satisfied
  without the second factor (`stepUp` accepts password
  unconditionally: `apps/api/src/modules/identity/service.ts:1161-1163`).
- `POST /api/v1/auth/backup-codes {password}` → **201**, 10 fresh
  codes — silently invalidating the owner's existing set
  (`issueBackupCodes`, `service.ts:1185`).
- Only MFA **disable** correctly refuses password-only (401).

Wave 21's note disclosed "admin-mandatory MFA enforcement is not
wired", but not that **voluntarily enrolled** MFA also changes
nothing against password theft. As shipped, MFA is an alternative
step-up proof, not a second factor. Fix direction (next wave, not
done here): when an active MFA credential exists, require
TOTP/backup **in addition to** password at login and/or step-up,
and require the second factor for backup-code reissue. Severity
medium: no bypass without the password, but the feature's core
promise is currently false.

## Remaining work (priority order)

1. **SEC-35**: enforce enrolled MFA at login/step-up/backup-reissue.
2. **SEC-13**: apply-all path incl. roles migration; app/service
   connection split (`SET ROLE` or two pools); real-PG proof —
   apply 95+1, cross-tenant denial as `main_app`, rollback.
3. **SEC-15**: inject `createPostgresRateLimitStore` in `server.js`
   when `DATABASE_URL` is set; cap/rotate RBAC audit log.
4. **SEC-12**: real mail provider, mailbox-proven
   register→verify→login.
5. Deployment: set `MFA_ENCRYPTION_KEY` + durable audit `chainKey`
   (SEC-23 caveat stands); confirm CI `security` job green on the
   pushed tree (unverifiable from this 0-commit checkout).

## Not verified (honest limits)

- No real PostgreSQL/mail/payment/AI/IdP exercised; probes were
  local HTTP + direct module calls + code read + full suite.
- SEC-01/02/04–07/09–11/14/16–29/31–34 not re-probed this wave;
  Wave 20 verdicts stand unless the suite contradicts them (it
  does not: 1627/1627).
- Anything landing after the 15:07 UTC snapshot.
