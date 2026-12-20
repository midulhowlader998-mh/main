# Wave 22 QA Report — MAIN (main-project): full suite + live probe recheck

- Date/snapshot: 2026-12-20 15:01–15:07 UTC (21:01–21:07 Asia/Dhaka),
  Node v24.22.1. Scope: `~/workspace/main-project` only (separate from
  UKEEA). QA wrote only this file and
  `docs/security/WAVE22-SECURITY-RECHECK.md`; no code changed, nothing
  pushed. This checkout's git still has **0 commits, everything
  untracked** (15 top-level entries), so the coordinator's push claim
  (17b57bb) could not be verified from here.
- Method: coordinator/Wave 21 claims treated as claims, re-executed:
  full root suite, typecheck, syntax, OpenAPI drift, secret scan,
  counted migration/test inventory, and live HTTP probes of the
  **default wiring** (`createWiredApp({ loadModuleCode: false })`,
  ephemeral port, no test doubles, no host hooks) — health/ready/
  modules, register→login→step-up→me→logout, wallet destination flow,
  MFA/backup/idle (detail in the security recheck), restart.

## Verdict

Wave 21's work is real: the suite is green at 1627, the typecheck
gate exists and passes, step-up + payout-destination + TOTP MFA +
idle timeout all work live over HTTP in default wiring, and money
logic is deduped into `packages/money` (module `money.*` files are
now 23–112-line thin adapters). Still **NOT production-ready**:
default persistence is in-memory (**restart data loss re-proven
below**; `/health/ready` honestly 503), default mail is
`MAIL_PROVIDER=none` (`verificationDelivery: "not_configured"`), no
migration has ever run against a real PostgreSQL (no server binary
or docker in this workspace), no licensed wallet/payment provider,
and enrolled MFA does not gate password-only login/step-up
(SEC-35, security recheck). Do not call this production-ready.
**Customers 0, revenue 0, pilot 0.**

## Counted evidence (executed this QA)

- Root `npm test`: **1627/1627 pass, 0 fail/cancelled/skipped/todo,
  67 s** — matches the coordinator gate exactly. 152 test files on
  disk (124 `.test.js` + 28 `.test.ts`; Wave 20: 145 files / 1601).
- Typecheck: `npm run typecheck` (`tsc -p tsconfig.json`) **exit 0**
  — the Wave 20 P1 "no typecheck gate" is fixed.
- Syntax: `npm run check:syntax` **571/571 files parse** (coordinator
  said 568; the tree measured 571 at QA time — counts are snapshot
  values, re-run before quoting).
- OpenAPI: `npm run openapi:check` → **ok, 981 operations, 846 paths,
  40 modules, 1,344,059 bytes, no drift** (Wave 20: 971/837).
  Per-endpoint body schemas remain envelope-only.
- Secret scan (project CI gate): `python3 tools/secret_scan.py` →
  **996 files scanned, 0 findings**, exit 0.
- Migrations on disk: **95 up + 95 down** across 39/39 module dirs
  (Wave 20: 92+92), plus `packages/db/migrations/0001_db_roles_grants`
  up+down (SEC-13). Still **not applied to a real PostgreSQL**.
- `node_modules` is now installed (`pg`, `typescript` present) — the
  Wave 20 "driver declared but not installed here" gap is closed at
  install level; a real-DB boot is still unproven.
- All 39/39 modules now have `package.json` (Wave 20: 4 missing);
  25/39 have a module `routes.*` file (Wave 20: 24/39), the rest
  still carry HTTP contracts in server wiring adapters.
- Web `dist/src` byte-identical to `apps/web/src` (`diff -rq` clean;
  still gitignored, so build discipline, not a repo guarantee).

## Live HTTP probe (default wiring, no doubles)

- `GET /` 200 (117 B signpost), `/health` 200 `{status:"ok"}`,
  `/health/ready` **503** — checks auth/rbac/csrf/rateLimit/
  modulesLoaded/modulesWired all ok, **`persistence: {ok:false}`**
  (and `mail: {ok:false}` when the mail option is passed, as
  `server.js` does; without the option there is no mail check at
  all). `/health/modules` 200: discovered 39, loaded 39, loadFailed
  0, wired 39, `wiredRoutes: 981`. Unknown route 404,
  `/api/v1/openapi.json` 401 anonymous.
- Auth flow: register **202** `{accepted:true, emailVerified:false,
  verificationDelivery:"not_configured"}` (note: `dateOfBirth` is now
  a required field — omitting it is a 400 `VALIDATION_ERROR` naming
  the field), login **200** (`__Host-session`/`__Host-csrf`/
  `__Host-device` cookies), `GET /api/v1/auth/me` 200, step-up wrong
  password **401**, step-up correct **200**
  `{method:"password", stepUpVerifiedAt:…}`, step-up with two proofs
  **400**, step-up empty **400**, logout 200, `me` after logout
  **401**.
- Wallet destination flow, honest refusals (no provider configured):
  tenant create 201 → context 200 → wallet account 201
  `pending_provider` → destination register (fresh step-up) 201
  `pending_verification` → payout with body flags
  `stepUpVerified:true, destinationOwnershipVerified:true` **403
  `DESTINATION_NOT_VERIFIED`** (body self-certification still does
  nothing) → self-verify **403 `PERMISSION_DENIED`** → ops-verified
  destination + payout **409 `PAYOUT_REJECTED`
  (`no_licensed_provider`)** — verification passes, money honestly
  cannot move without a licensed provider. Full adversarial detail
  (stale step-up, ops-own-destination, disable) in the security
  recheck.
- **Restart data loss re-proven:** register+login on one instance,
  close, fresh instance, same credentials → **401 `AUTH_INVALID`**,
  ready still 503. Default persistence is still in-memory. This
  remains the P0.
- MFA/backup/idle live results (enroll→confirm→TOTP step-up, replay
  refused, 10×16-char backup codes, 30-min idle revoke) are in
  `docs/security/WAVE22-SECURITY-RECHECK.md` SEC-30 — including the
  SEC-35 finding that password alone still logs in and steps up
  after MFA enrollment.

## Prior QA defects — status now

| Prior defect | Status now | Evidence |
|---|---|---|
| W8/W10/W13/W17/W20 P0 persistence in-memory | ❌ OPEN | Restart loss re-proven; ready 503. `pg` installed, write-through + roles migration exist, real-PG apply/restart-survival still unproven |
| W13/W17/W20 P0 no mail provider | ⚠️ PARTIAL | Wiring + readiness gate proven (SEC-12); default `none`, register `not_configured`, no real mailbox proof |
| W20 P1 CI green unproven | ❌ OPEN | 0 local commits, all untracked; no CI run verifiable from here |
| W20 P1 external providers absent | ❌ OPEN | Wallet payout 409 `no_licensed_provider` live; AI/files/DNS/payment gateways still absent by default, honest refusals |
| W20 P1 no typecheck gate | ✅ FIXED | `npm run typecheck` exit 0 |
| W20 P1 mobile screen-models only | ❌ OPEN | `apps/mobile/src` still JS core (api-client/navigation/screens/session); no native shell, no device proof |
| W20 P2 contracts in wiring adapters | ⚠️ PARTIAL | 25/39 modules have `routes.*`; 14 still adapter-only |
| W20 P2 4 modules no `package.json` | ✅ FIXED | 39/39 have one |
| W20 P2 duplicate `money.*` (7) | ✅ FIXED in substance | 7 files remain but are thin adapters over `packages/money` |
| W20 P2 `wiredRoutes` misnomer | ❌ OPEN | Still 981 incl. built-ins; matches OpenAPI ops count |
| W20 P3 web no-fake-numbers regex | ❌ OPEN | `apps/web/tests/web.test.js:135` still `/\b\d{2,}\b/` |
| W20 P3 `TERMS_VERSION "v1"` placeholder | ❌ OPEN | `apps/web/src/register.js:26` still `"v1"` |
| Steps blocked: step-up flow | ✅ FIXED | Live step-up + destination flow (SEC-03) |
| Steps blocked: multi-instance rate limit | ⚠️ PARTIAL | Shared store + strict buckets exist; not auto-wired from env/`DATABASE_URL` (SEC-15) |

## Current defect list (priority order)

### P0 — blocks real use
1. **In-memory persistence by default; restart loses everything**
   (re-proven). Real PostgreSQL + 95+1 migration apply/rollback +
   register→restart→login survival has never been executed.
   `/health/ready` correctly stays 503 until then.
2. **No mail provider configured.** Default `MAIL_PROVIDER=none`;
   verification/recovery mail never arrives.

### P1 — must fix before real use
3. **Enrolled MFA does not gate password-only login/step-up**
   (SEC-35, probe-proven) — MFA is currently an alternative proof,
   not a second factor.
4. **CI green unproven from this checkout** (0 commits). Show one
   green CI run incl. the `security` job on the pushed tree.
5. **External providers absent by default** (licensed wallet/payment,
   AI, file storage/scan, DNS/SSL) — honest refusals, flows do not
   exist.
6. **Mobile is screen models only** — no native shell/device proof;
   do not present it as an app.
7. **Shared rate-limit store and DB roles are not wired into the
   default boot path** (SEC-13/SEC-15): `server.js` never injects
   `rateLimit.store`, and nothing applies
   `packages/db/migrations/0001_db_roles_grants.sql` or selects
   app/service roles per connection.

### P2/P3 — consistency / watch
8. 14 modules' HTTP contracts in wiring adapters; `wiredRoutes`
   counts built-ins; RBAC `store.auditLog.push`
   (`apps/api/src/modules/rbac/service.js:63`) still uncapped.
9. Web no-fake-numbers regex entity-fragile; `TERMS_VERSION "v1"`
   placeholder; OpenAPI body schemas envelope-only; ephemeral audit
   chain key + ephemeral MFA encryption key in default wiring.

## Not checked (do not infer pass)

- Real PostgreSQL apply/rollback/restart-survival/RLS denial; real
  mail/payment/push/AI providers; a green GitHub CI run; the
  coordinator's push (17b57bb) — unverifiable from this checkout.
- Browser/visual/mobile-device QA; each of the 981 routes
  individually; load/concurrency beyond the suite; penetration;
  accessibility.
- Anything landing after the 15:07 UTC snapshot.

## Recommended fix order

1. Throwaway real PostgreSQL: apply all 95 module migrations +
   roles/grants, prove cross-tenant RLS denial as `main_app`,
   register→restart→login survival with `DATABASE_URL` set,
   rollback clean; ready 200 only when truly durable (P0-1).
2. Real mail provider; prove register→verify→login with a real
   mailbox (P0-2).
3. SEC-35: when MFA is active, login and/or step-up must require
   TOTP/backup in addition to password; backup-code reissue must
   require the second factor too.
4. Wire shared rate-limit store + role selection into `server.js`
   boot when `DATABASE_URL` is set (SEC-13/15); show one green CI
   run (P1-4).
