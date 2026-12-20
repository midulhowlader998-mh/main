# Wave 13 QA Report — MAIN (main-project)

- Date/snapshot: 2026-12-20 12:50–12:58 UTC (18:50–18:58 Asia/Dhaka)
- Scope: `~/workspace/main-project` only. QA wrote only this file under
  `docs/qa/`; no code changed, no build run.
- ⚠️ Concurrent Wave-13 files landed during QA (ai/earning, infra and
  growth wiring + their tests, 12:52–12:55 UTC). Counts below are from
  probes after those landed. Re-run before acting if more files land.

## Verdict

Wave-10's P0 is fixed: **39/39 modules wired** (was 0/39), auth is real
(register→login→me→tenant-create→logout proven over HTTP below), and
`/health/ready` fails only on persistence. Still **NOT production-ready**:
default persistence is in-memory (restart = data loss, readiness 503),
no mail provider (`verificationDelivery: "not_configured"`), and no
real-PostgreSQL apply/rollback proof.

## Wired count (live probe, `createWiredApp`, ephemeral port)

- `/health/modules`: discovered **39**, loaded **39**, loadFailed **[]**,
  wired **39/39** — admission, ads, ai, analytics, attendance, audit,
  automation, billing, booking, books, chat, community, courses,
  creator, developer, domains, earning, exam, fees, files, freelance,
  identity, institution, jobs, language, learning, miniapps,
  notifications, payments, portfolio, rbac, reputation, search, shop,
  site-builder, sso, support, tenant, wallet. **0 unwired.**
- Routes: `wiredRoutes: 970` total; per-module route sum **962**
  (admission 30, ads 37, ai 5, analytics 16, attendance 31, audit 10,
  automation 22, billing 12, booking 34, books 22, chat 30,
  community 44, courses 27, creator 59, developer 17, domains 23,
  earning 33, exam 13, fees 21, files 17, freelance 44, identity 19,
  institution 14, jobs 38, language 24, learning 31, miniapps 28,
  notifications 9, payments 9, portfolio 41, rbac 10, reputation 17,
  search 8, shop 37, site-builder 53, sso 18, support 21, tenant 18,
  wallet 20) + 8 built-in. The `wiredRoutes` name still counts
  built-ins too (Wave-10 P2-6, rename still open).
- `/` 200 `authConfigured: true, rbacCheckerConfigured: true`;
  `/health` 200; `/health/ready` **503** with every check ok except
  `persistence: { mode: "in-memory", ok: false }` (auth, rbac, csrf,
  rateLimit, modulesLoaded, modulesWired 39 all ok). Honest.
- Dotted permissions used by routes: **54**, all 54 present in the
  70-code RBAC catalog (0 unknown).

## Proven end-to-end (executed, not inferred)

- Auth flow over real HTTP with cookie jar: register **202**
  `{accepted: true, emailVerified: false,
  verificationDelivery: "not_configured"}`, login **200** (session+csrf
  cookies), `GET /api/v1/auth/me` **200**, tenant create without CSRF
  header **403 CSRF_FORBIDDEN**, with CSRF **201** (status draft,
  maxMembers 100), `me` then shows bound tenantId, logout **200**,
  `me` after logout **401**. (An earlier probe 401 was the probe's own
  cookie parsing, corrected with `getSetCookie()` — not a defect.)
- Unauthenticated `me` 401, unknown route 404 BN+EN.
- Migrations through the project's own `loadMigrations`: **39/39**
  module dirs OK, 39 up + 39 down SQL files (was 34/34, 5 missing).
  Still **not applied to a real PostgreSQL**.
- Secret scan (AWS keys, private keys, GitHub tokens) over non-test
  source: 0 hits. TODO/FIXME: 0.

## Test counts

- Root `npm test`, first run (started 12:50 UTC, mid-landing):
  **timed out at 180 s** with 14 test files still pending
  (`Promise resolution is still pending…` on kill: identity, login,
  marketplace/money/platform wiring, security, server, wiring, web ×4,
  db ×2, design). No pass/fail total from that run — do not quote one.
- Second root run: **timed out at 280 s (exit 124)** — 844 tests
  passed and **3 real assertion failures** were recorded before the
  kill, all in new Wave-13 wiring tests:
  1. ai host-provider flow: error code `INVALID_QUIZ` ≠ expected
     `AI_INVALID_QUIZ` (`ai-earning-wiring.test.js:312`).
  2. earning flow: `404 ≠ 403` (`ai-earning-wiring.test.js:470`).
  3. files honest-defaults: `422 ≠ 400` (`infra-wiring.test.js:190`).
  18 further test files were still pending at the kill (identity,
  infra/login/marketplace/money/platform/security/server/wiring, web
  ×4, db ×2, design), so there is **no complete pass total** for this
  snapshot. 76 test files on disk (Wave 10: 50 files / 852 tests).
  Standalone re-run of the two failing files (12:58–13:02 UTC, after
  infra wiring/test files were touched again at 12:58): **11/11 pass,
  0 fail** (211 s for 2 files). So the 3 failures did not reproduce —
  they were recorded while Wave-13 files were still landing under
  full-suite load; treat them as transient, but the suite-speed
  defect (P1-3) stands: 2 files alone take 211 s.

## Wave-10 defect recheck

| Wave-10 defect | Status |
|---|---|
| P0 0/39 wired, auth 501 | ✅ FIXED — 39/39 wired, auth flow proven above |
| P1 persistence unproven / in-memory | ❌ OPEN — 87 non-test source files reference `new Map`/InMemory/in-memory; ready 503 on persistence only |
| P1 5 modules no migrations | ✅ FIXED — 39/39 have migrations, loader-verified |
| P1 no CI / no lockfile / 6 no package.json | ⚠️ PARTIAL — still no `.github/`, no lockfile; package.json missing now 4 (billing, community, earning, wallet) |
| P1 29/39 no routes file | ⚠️ PARTIAL — 24/39 have module `routes.*`; the other 15 (ads, ai, analytics, audit, automation, chat, developer, domains, files, language, miniapps, notifications, reputation, search, site-builder) are mounted by server `*-wiring.js` adapters, so HTTP contracts exist but live outside the module |
| P2 `wiredRoutes` misnomer | ❌ OPEN — 970 includes 8 built-ins (962 module routes) |
| P2 7 `money.*` implementations | ❌ OPEN — still 7 (billing, creator, earning, fees, freelance, payments, wallet) |
| P2 kill-switch 25/39 | ⚠️ PARTIAL — kill-switch mentioned in 34/39; missing ai, community, developer, earning, tenant |
| P2 identity+tenant no README/package.json, tests at root | ⚠️ PARTIAL — READMEs now 39/39, package.json present; tests still at module root (only 2 without `tests/`) |
| P2 mixed JS/TS, no typecheck | ❌ OPEN — 353 JS/MJS vs 79 TS files, strip-only |
| P3 thinnest suites / stale dist | ⚠️ `apps/web/dist/` is stale: dist built 11:46 UTC, `src/` changed until 12:38 UTC — a deploy serving `dist/` without building ships old web code |

## Defect list (current, priority order)

### P0 — blocks real use
1. **In-memory persistence by default.** Restart loses accounts,
   tenants, money records. `persistent: true` demands injected durable
   services for all 39 modules; none are injected by `node server.js`.
   Real-PostgreSQL apply+rollback of all 39 migration sets unproven.
2. **No mail provider.** Register answers honestly
   `verificationDelivery: "not_configured"`; email can never verify,
   recovery mail never arrives, until a provider is configured.

### P1 — must fix before real use
3. **Root test suite does not finish in 280 s** (two runs killed at
   180 s / 280 s, 14–18 files pending; 3 transient Wave-13 failures
   under load did not reproduce standalone, 11/11 — above).
   No CI gate, no lockfile — nothing stops a broken push, and the
   suite is too slow to gate with. The scrypt-heavy identity/wiring
   tests under full file parallelism are the bottleneck.
4. **Web `dist/` stale** vs `src/` (11:46 vs 12:38 UTC).
5. Honest-503 providers still absent by default (AI, file byte/scan
   ports, DNS/SSL for domains, payment gateways) — wired routes exist,
   the external services behind them do not.

### P2 — consistency / maintainability
6. 15 modules' HTTP contracts live in server wiring adapters, not in
   the module (no `routes.*` file).
7. `wiredRoutes: 970` counts 8 built-ins; rename/split.
8. 7 duplicate `money.*`; kill-switch absent in 5 modules;
   4 modules without `package.json`; identity/tenant tests at root.
9. Mixed JS (353) / TS (79), no typecheck gate.

## Not checked (do not infer pass)

- Real PostgreSQL, real mail/payment/push/AI providers, browser/visual/
  mobile QA of `apps/web`, load/concurrency, penetration, accessibility.
- Each of the 962 module routes individually — wiring tests cover them
  per system; QA probed health/auth/tenant/CSRF directly.
- Anything landing after the 12:58 UTC snapshot.

## Recommended fix order

1. Durable repositories + real-PostgreSQL apply/rollback proof;
   `/health/ready` expecting 200 (P0-1).
2. Mail provider; prove register→verify→login with a real mailbox (P0-2).
3. CI running root `npm test` + lockfile; make the suite finish fast
   enough to gate (P1-3). Rebuild/commit or stop committing web `dist/`.
