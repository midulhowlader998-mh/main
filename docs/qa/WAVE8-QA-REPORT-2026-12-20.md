# Wave 8 QA Report — MAIN (main-project)

- Date/snapshot: 2026-12-20 11:24–11:25 UTC (17:24–17:25 Asia/Dhaka), Node v24.22.1
- Scope: `~/workspace/main-project` only. QA wrote only this file under `docs/qa/`; no code changed.
- Note: other waves were landing files during QA (server/web/db appeared mid-run). Counts below are the final full re-run at 11:24 UTC; re-run before acting if more files landed after.

## Verdict

Unit-level: strong. End-to-end: NOT ready. 765 tests pass, but the two foundation
modules (identity, tenant) do not even load, 0 of 39 domain modules are wired into
the server, auth is an unconfigured stub, and `/health/ready` honestly answers 503.
Do not call this production-ready.

## Test counts (counted, `node --test --test-reporter=tap`, one process per file)

| Module | Test files | Tests | Pass | Fail |
|---|---:|---:|---:|---:|
| admission | 1 | 15 | 15 | 0 |
| ads | 1 | 26 | 26 | 0 |
| ai | 1 | 8 | 8 | 0 |
| analytics | 1 | 25 | 25 | 0 |
| attendance | 1 | 13 | 13 | 0 |
| audit | 1 | 23 | 23 | 0 |
| automation | 1 | 23 | 23 | 0 |
| billing | 1 | 17 | 17 | 0 |
| booking | 1 | 16 | 16 | 0 |
| books | 1 | 12 | 12 | 0 |
| chat | 1 | 20 | 20 | 0 |
| community | 2 | 20 | 20 | 0 |
| courses | 1 | 20 | 20 | 0 |
| creator | 1 | 21 | 21 | 0 |
| developer | 1 | 7 | 7 | 0 |
| domains | 1 | 23 | 23 | 0 |
| earning | 2 | 23 | 23 | 0 |
| exam | 1 | 14 | 14 | 0 |
| fees | 1 | 10 | 10 | 0 |
| files | 1 | 17 | 17 | 0 |
| freelance | 1 | 14 | 14 | 0 |
| identity | 1 | 1 | 0 | 1 |
| institution | 1 | 11 | 11 | 0 |
| jobs | 1 | 27 | 27 | 0 |
| language | 1 | 23 | 23 | 0 |
| learning | 3 | 42 | 42 | 0 |
| miniapps | 1 | 26 | 26 | 0 |
| notifications | 1 | 22 | 22 | 0 |
| payments | 1 | 32 | 32 | 0 |
| portfolio | 1 | 22 | 22 | 0 |
| rbac | 1 | 14 | 14 | 0 |
| reputation | 1 | 18 | 18 | 0 |
| search | 1 | 14 | 14 | 0 |
| shop | 1 | 18 | 18 | 0 |
| site-builder | 1 | 18 | 18 | 0 |
| sso | 1 | 26 | 26 | 0 |
| support | 1 | 23 | 23 | 0 |
| tenant | 1 | 1 | 0 | 1 |
| wallet | 1 | 16 | 16 | 0 |
| server | 1 | 17 | 17 | 0 |
| web | 1 | 8 | 8 | 0 |
| db(package) | 1 | 14 | 14 | 0 |
| design(package) | 1 | 7 | 7 | 0 |
| **TOTAL** | **47** | **767** | **765** | **2** |

- Skipped: 0. Todo: 0. Cancelled: 0.
- The 2 "fails" are whole-file load failures (identity, tenant), each counted by
  Node as 1 failed test. Their 37 declared tests (identity 21 + tenant 16) never
  ran, so the true intended total is at least 802 and those 37 are unverified.
- Coverage (all passing files in one run, identity/tenant excluded because they
  cannot load): lines 94.20%, branches 79.13%, functions 87.88%. Excluding the
  two unloadable modules inflates this; their real coverage is 0%.
- ~4,031 `assert` occurrences across test files. Thinnest: developer 7 tests,
  design 7, ai 8, web 8.

## Proven end-to-end (actually executed, not inferred)

- Server started on an ephemeral port: `/` 200, `/health` 200,
  `/health/ready` 503 (auth not configured, identity+tenant load-failed,
  wired=[]), `/health/modules` 200 (discovered 39, loaded 37,
  loadFailed=[identity, tenant], wired=[]), unknown route 404 with BN+EN message.
- Every module `index.js/index.ts` imported directly: 37/39 OK,
  identity + tenant FAIL `ERR_MODULE_NOT_FOUND`.
- Syntax: 286 JS/MJS files `node --check`, 0 bad.
- Migrations through the project's own `packages/db` `loadMigrations`:
  29/33 module migration dirs load, 4 FAIL (below). No migration was applied
  to a real PostgreSQL — that is unproven.
- Secret scan (AWS keys, private keys, bearer literals): 0 hits. 7
  password/api-key-shaped literals exist, all inside test files (fixtures);
  values not reproduced here.

## Defects

### P0 — blocks everything
1. **identity + tenant cannot load at all.** Their `.ts` files import
   `"./errors.js"`-style specifiers; Node cannot resolve `.js` to the `.ts`
   files on disk, and there is no `tsconfig.json`, build step, or loader in the
   repo. Result: `ERR_MODULE_NOT_FOUND` on import, 37 tests never run, server
   readiness 503. Fix direction: import `.ts` specifiers like billing/learning
   do, or add a real TS build — one convention for all TS modules.
2. **0/39 domain modules wired; auth is a stub.** Passing service tests prove
   in-memory logic only. No domain route is reachable over HTTP, no session can
   be issued/verified. Until wiring + real auth exist, there is no usable product
   surface, however green the unit tests are.

### P1 — must fix before real use
3. **4 migration sets are unloadable by the project's own db loader:**
   chat, rbac, site-builder, sso use `0001_<name>_up.sql` / `0001_<name>_down.sql`;
   `packages/db` expects `0001_<name>.sql` / `0001_<name>.down.sql` and throws
   `MIGRATION_DUPLICATE` (both files parse as version 1). Proven by running
   `loadMigrations` on all 33 dirs: 29 OK, these 4 FAIL. Rename to the majority
   convention (29 modules already use `.down.sql`).
4. **Persistence unproven.** 33 up + 33 down migrations exist (every up has
   CREATE TABLE, every down has DROP — checked), but none was applied/rolled
   back against real PostgreSQL in this QA; 68 source files use in-memory/Map
   stores; the db package's pg driver is injected/lazily imported. Restart =
   data loss until proven otherwise.
5. **6 modules have no migrations:** ai, community, developer, earning,
   identity, tenant.
6. **No single test command / no CI.** No root `package.json`, no lockfile, no
   `.github/`. 6 modules (billing, community, earning, identity, tenant,
   wallet) have no `package.json`, so even per-module `npm test` is impossible
   there; identity/tenant tests also sit at module root instead of `tests/`.
   This QA had to discover and run 47 files itself — regressions will slip
   through without one command + CI gate.
7. **Only 10/39 modules have a routes file** (billing, community, earning,
   identity, learning, rbac, sso, support, tenant, wallet). The other 29 are
   service-only with no HTTP contract to test.

### P2 — consistency / maintainability
8. Mixed JS/TS with two import conventions: 264 JS vs 74 TS files under
   `apps/api/src/modules`; billing/community/earning/learning/wallet TS loads
   fine, identity/tenant TS does not (defect 1).
9. 7 separate `money.*` implementations (billing, creator, earning, fees,
   freelance, payments, wallet) — rounding/currency rules can drift.
10. Kill-switch present in only 25/39 modules.
11. identity + tenant have no README (other 37 modules do).
12. `/health/modules` reports `wiredRoutes: 10` while `wired: []` — the 10 are
    built-in health/auth/index routes; the naming invites misreading as domain
    wiring. Rename to e.g. `builtinRoutes` + `wiredRoutes`.
13. Branch coverage 79.13% is the weak axis; error/edge branches are where the
    untested behaviour lives.

### P3 — watch
14. Thinnest suites: developer (7), design (7), ai (8), web (8) tests for
    whole subsystems.
15. No TODO/FIXME/not-implemented markers in code (0 found) — good; "fake"
    appears only in honest-state comments refusing fake success.

## Not checked (do not infer pass)

- Real PostgreSQL apply/rollback, real payment/mail/push/AI providers.
- Browser/visual/mobile QA of `apps/web` (only its 8 unit tests ran; no
  screenshot, no real-device check). Web build was not run (QA must not write
  outside `docs/qa/`).
- Load, concurrency, security penetration, accessibility in a real browser.
- Anything landing after the 11:25 UTC snapshot.

## Recommended fix order

1. identity/tenant import convention (P0-1) → their 37 tests run.
2. Rename the 4 migration pairs (P1-3) → 33/33 load; then apply+rollback all
   against a throwaway PostgreSQL and record it.
3. Root `package.json` with one `test` command over all 47+ files + CI gate (P1-6).
4. Wire modules + real auth one system at a time, proving each flow over HTTP
   end to end (P0-2); only then re-check `/health/ready` expecting 200.
