# Wave 10 QA Report — MAIN (main-project)

- Date/snapshot: 2026-12-20 11:30–11:34 UTC (17:30–17:34 Asia/Dhaka), Node v24.22.1
- Scope: `~/workspace/main-project` only. QA wrote only this file under
  `docs/qa/`; no code changed, no build run.
- ⚠️ Concurrent waves were landing files throughout QA (web `src/api.js` +
  auth screens, db `apply-proof.test.js`, server `wiring.js`, identity
  migrations all appeared mid-run). Counts below are the final full re-run
  finishing 11:34 UTC. Re-run before acting if more files landed after.

## Verdict

Wave-9 fixes verified: the two P0 load failures and the 4 broken migration
sets are fixed, one root test command exists, and server security hardening
landed with tests. **852/852 tests pass.** But end-to-end it is still NOT a
usable product: **0/39 domain modules wired, auth is still an unconfigured
stub (login/register = 501), `/health/ready` honestly 503.** Do not call
this production-ready.

## Wave-9 fix recheck (against Wave-8 defect list)

| Wave-8 defect | Status | Evidence (executed) |
|---|---|---|
| P0-1 identity+tenant cannot load (`.js`→`.ts` imports) | ✅ FIXED | Imports now `./errors.ts` style; direct import of all 39 module indexes: **39/39 OK**; identity 21/21 + tenant 16/16 tests run and pass (were 0 run) |
| P0-2 0/39 wired, auth stub | ❌ STILL OPEN | Live server: `wiredModules: []`, `authConfigured: false`, POST login/register → 501 `AUTH_NOT_CONFIGURED`, `/health/ready` → 503. (`server/wiring.js` landed 11:33 UTC during QA but default app still wires nothing — recheck after that wave finishes) |
| P1-3 4 migration sets unloadable (chat, rbac, site-builder, sso) | ✅ FIXED | Renamed to `0001_<name>.down.sql`; project's own `loadMigrations` over every module dir: **34/34 OK** (33 at QA start + identity migrations landed mid-run), 0 bad |
| P1-4 persistence unproven / in-memory stores | ⚠️ PARTIAL | New `packages/db/tests/apply-proof.test.js`: every module migration loads, strips, applies scoped, reruns clean — but against the test adapter, **not a real PostgreSQL**. 74 non-test source files still reference `new Map`/InMemory/in-memory stores. Restart = data loss until real-PG apply+rollback is proven |
| P1-5 6 modules no migrations (ai, community, developer, earning, identity, tenant) | ⚠️ PARTIAL | identity got migrations mid-QA (up+down, loader-verified). Still none: **ai, community, developer, earning, tenant** (5) |
| P1-6 no root test command / no CI / 6 modules no package.json | ⚠️ PARTIAL | Root `package.json` exists; `npm test` runs everything (852 tests, exit 0). Still **no `.github/` CI, no lockfile**. Still no `package.json` in billing, community, earning, identity, tenant, wallet (6); identity/tenant tests still at module root, not `tests/` |
| P1-7 only 10/39 modules have routes file | ❌ STILL OPEN | Still exactly 10 (billing, community, earning, identity, learning, rbac, sso, support, tenant, wallet); 29 service-only, no HTTP contract |
| P2-8 mixed JS/TS conventions | ⚠️ PARTIAL | Load-breaking convention fixed; still mixed: 298 JS/MJS vs 74 TS files (apps+packages, excl. dist) |
| P2-9 7 separate `money.*` implementations | ❌ STILL OPEN | Still 7 (billing, creator, earning, fees, freelance, payments, wallet) |
| P2-10 kill-switch in 25/39 | ❌ STILL OPEN | Still 25/39 |
| P2-11 identity+tenant no README | ❌ STILL OPEN | Still 37/39 READMEs; identity + tenant missing |
| P2-12 `/health/modules` `wiredRoutes` misnomer | ❌ STILL OPEN | Now reports `wiredRoutes: 11` while `wired: []` — the 11 are built-in health/auth/index routes. Rename to `builtinRoutes` |
| P3-14 thinnest suites (developer 7, design 7, ai 8, web 8) | ⚠️ PARTIAL | Web grew 8→14 + new `api.test.js` 9. Still thin: developer 7, design 7, ai 8 |

New since Wave 8 (verified passing): server security suite
(`security.test.js`, 19 tests — rate limit, CSRF/session cookie, CORS,
body guards), billing 17→18, exam 14→15, files 17→18, rbac 14→16,
reputation 18→19, sso 26→30 tests; web auth screens + API client with
honest 501/401 handling; db apply-proof suite.

Transient defect seen mid-QA, fixed by the landing wave before final run:
web dashboard test failed 3/3 standalone (`&#39;` entity matched the
no-invented-numbers regex `\b\d{2,}\b`) at 11:31 UTC; final run passes.
Recorded here so the regex fragility is not lost — any future apostrophe
in dashboard copy re-breaks it.

## Test counts (counted)

Final root run (`npm test`, one command, 11:34 UTC): **852 tests,
852 pass, 0 fail, 0 skipped, 0 cancelled, 0 todo, exit 0** (~25 s).
50 test files. Wave-8 comparison: 765 pass / 2 file-load fails / 37 never
ran → now everything runs.

Per-module (one process per file, TAP; web/db updated for files that
landed mid-QA and re-verified in the final root run):

| Module | Tests | Pass | | Module | Tests | Pass |
|---|---:|---:|---|---|---:|---:|
| admission | 15 | 15 | | learning (3 files) | 42 | 42 |
| ads | 26 | 26 | | miniapps | 26 | 26 |
| ai | 8 | 8 | | notifications | 22 | 22 |
| analytics | 25 | 25 | | payments | 32 | 32 |
| attendance | 13 | 13 | | portfolio | 22 | 22 |
| audit | 23 | 23 | | rbac | 16 | 16 |
| automation | 23 | 23 | | reputation | 19 | 19 |
| billing | 18 | 18 | | search | 14 | 14 |
| booking | 16 | 16 | | shop | 18 | 18 |
| books | 12 | 12 | | site-builder | 18 | 18 |
| chat | 20 | 20 | | sso | 30 | 30 |
| community (2 files) | 20 | 20 | | support | 23 | 23 |
| courses | 20 | 20 | | tenant | 16 | 16 |
| creator | 21 | 21 | | wallet | 16 | 16 |
| developer | 7 | 7 | | server (2 files) | 36 | 36 |
| domains | 23 | 23 | | web (2 files) | 23 | 23 |
| earning (2 files) | 23 | 23 | | db package (2 files) | 20* | 20 |
| exam | 15 | 15 | | design package | 7 | 7 |
| fees | 10 | 10 | | identity | 21 | 21 |
| files | 18 | 18 | | institution | 11 | 11 |
| freelance | 14 | 14 | | jobs | 27 | 27 |
| language | 23 | 23 | | | | |

\* db: 14 (`db.test.js`) + 6 top-level apply-proof tests; root-run total
852 is authoritative. ~4,202 `assert` occurrences across test files
(counted before web/api + apply-proof landed, so now higher).
Coverage not re-measured this wave (files changing under QA); Wave-8
baseline was lines 94.20% / branches 79.13% / functions 87.88% excluding
the then-unloadable modules — branch coverage remains the weak axis.

## Proven end-to-end (actually executed, not inferred)

- Server started on an ephemeral port (default `createApp()`):
  `/` 200 (`authConfigured:false, wiredModules:[]`), `/health` 200,
  `/health/ready` **503** (auth not configured, wired=[]; modulesLoaded
  39/39 ok, csrf+rateLimit ok), `/health/modules` 200 (discovered 39,
  loaded 39, loadFailed=[], wired=[], wiredRoutes=11), unknown route 404
  BN+EN, POST `/api/v1/auth/login` 501, POST `/api/v1/auth/register` 501,
  GET `/api/v1/auth/me` 401, GET `/api/v1/me` 401.
- Every module index imported directly: 39/39 OK.
- Migrations through the project's own `loadMigrations`: 34/34 dirs OK.
  34 up + 34 down; every up has CREATE TABLE, every down has DROP
  (checked). No migration applied to a real PostgreSQL — unproven.
- Syntax: 299 JS/MJS files `node --check`, 0 bad (TS files load via
  Node type-stripping in tests; no `tsconfig`/typecheck gate exists).
- Secret scan (AWS keys, private keys, bearer literals): 0 hits.
  Password/api-key-shaped literals: only test fixtures + one validation
  message string in `apps/web/src/api.js` (field-error text, not a
  credential; value not reproduced).
- TODO/FIXME markers: 0.

## Defect list (current, priority order)

### P0 — blocks product use
1. **0/39 domain modules wired; auth unconfigured.** No domain route is
   reachable over HTTP; login/register return 501; no session can be
   issued/verified; readiness 503. Web now has real auth forms + API
   client, so the first user flow (register→login→dashboard) is provably
   broken end-to-end until identity+tenant are wired with a real verifier.
   Fix order: wire identity (with its new migrations) + tenant first,
   prove register/login/me/logout over HTTP, then one module at a time.

### P1 — must fix before real use
2. **Persistence unproven on real PostgreSQL.** Apply-proof uses the test
   adapter; 74 source files use in-memory/Map stores; pg driver is
   injected/lazily imported. Prove apply+rollback of all 34 sets against
   a throwaway PostgreSQL and record it.
3. **5 modules have no migrations:** ai, community, developer, earning,
   tenant (tenant is foundation — blocks P0 wiring persistence).
4. **No CI, no lockfile.** Root test command exists but nothing gates a
   push; 6 modules still lack `package.json`.
5. **29/39 modules have no routes file** — no HTTP contract to wire or
   test (see P1-7 above).

### P2 — consistency / maintainability
6. `wiredRoutes: 11` misnomer while `wired: []` (rename `builtinRoutes`).
7. 7 duplicate `money.*` implementations — rounding/currency drift risk.
8. Kill-switch only 25/39 modules.
9. identity + tenant: no README, no `package.json`, tests at module root
   instead of `tests/` (the two foundation modules are the least
   documented).
10. Mixed JS (298) / TS (74) with no typecheck gate; TS safety is
    strip-only at runtime.
11. Web dashboard no-fake-numbers regex `\b\d{2,}\b` false-positives on
    HTML entities (`&#39;`) — seen failing mid-QA; make it entity-aware.

### P3 — watch
12. Thinnest suites: developer 7, design 7, ai 8 tests for whole
    subsystems.
13. `apps/web/dist/` is a committed build output that lags `src/` between
    builds (was stale mid-QA, rebuilt 11:33 UTC) — stale-dist risk if a
    deploy serves `dist/` without building.

## Not checked (do not infer pass)

- Real PostgreSQL apply/rollback; real payment/mail/push/AI providers.
- Browser/visual/mobile QA of `apps/web` (unit tests only; no screenshot,
  no real-device check). Web build not run by QA (writes outside
  `docs/qa/`).
- The `server/wiring.js` + identity-migration work landing at/after
  11:33 UTC — default app still wired nothing at final probe; whatever
  that wave completes needs its own recheck.
- Load, concurrency, penetration, accessibility in a real browser.
- Anything landing after the 11:34 UTC snapshot.

## Recommended fix order

1. Wire identity+tenant+auth verifier; prove register→login→me→logout
   over HTTP; `/health/ready` expecting 200 (P0-1).
2. Tenant (+ ai/community/developer/earning) migrations; real-PostgreSQL
   apply+rollback proof for all sets (P1-2/3).
3. CI gate running root `npm test` + lockfile (P1-4).
4. Routes for the 29 service-only modules, wired one system at a time
   with HTTP end-to-end proof each (P1-5).
