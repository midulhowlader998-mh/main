# Wave 17 QA Report — MAIN (main-project): full recheck of `docs/qa/`

- Date/snapshot: 2026-12-20 14:06–14:12 UTC (20:06–20:12 Asia/Dhaka),
  Node v24.22.1. Scope: `~/workspace/main-project` only. QA wrote only
  this file under `docs/qa/`; no code changed, nothing pushed.
- ⚠️ Wave-17 files landed throughout QA (`postgres-wiring.js` 14:08,
  wiring/server integration 14:09, its test 14:11, web pages/tests
  14:09). Counts are given per run with times; re-run before acting
  if more files land after 14:12 UTC.
- Rechecked in full: `WAVE8`, `WAVE10`, `WAVE13` QA reports and
  `steps-0001-0005-qa.md` / `steps-0006-0010-qa.md` — every defect
  in them, re-verified against the current tree by execution, not by
  trusting the old reports.

## Verdict

Most Wave-8/10/13 defects are genuinely fixed and the suite is green
and fast again. Still **NOT production-ready**: default persistence
is in-memory (restart = data loss, proven below; `/health/ready`
honestly 503), there is no mail provider
(`verificationDelivery: "not_configured"`), and no migration or
adapter SQL has ever run against a real PostgreSQL — the new
Wave-17 postgres wiring cannot even connect in a default install
because the `pg` driver is not a dependency. Do not call this
production-ready. Customers 0, revenue 0, pilot 0.

## Counted evidence (executed this QA)

- Root `npm test`, run 1 (14:06 UTC, 120 test files): **1403/1403
  pass, 0 fail/skip/todo, 48 s** (fast-hash test setup). Run 2
  (started 14:09 UTC while Wave-17 files landed): **1413/1413 pass,
  0 fail, 143 s** under concurrent load; 123 test files on disk at
  14:12 UTC. The Wave-13 "suite does not finish in 280 s" defect is
  fixed at code level (sharded CI + test-only fast scrypt + a
  separate full-cost identity/login CI job), but wall-clock is
  load-sensitive on this shared VM: 48 s quiet vs 143 s busy.
- Syntax: `npm run check:syntax` **514/514 files parse** (14:07 UTC;
  `postgres-wiring.js`, landed after, separately `node --check` OK).
- Module index imports: **39/39 OK**, 0 load failures.
- Migrations through the project's own `loadMigrations`: **39/39
  module dirs OK, 84 migrations** (84 up + 84 down SQL files; the
  second set per module is the RLS wave). Still **not applied to a
  real PostgreSQL**.
- Live HTTP probe (`createWiredApp`, ephemeral port): `/` 200
  (`authConfigured: true`, 39 wired modules), `/health` 200,
  `/health/ready` **503** with every check ok except
  `persistence: { mode: "in-memory", ok: false }`,
  `/health/modules` 200 (discovered 39, loaded 39, loadFailed [],
  wired 39/39, `wiredRoutes: 970`), unknown route 404 BN+EN.
- Auth flow over real HTTP: register **202**
  `{accepted: true, emailVerified: false,
  verificationDelivery: "not_configured"}`, login **200**
  (`__Host-session`/`__Host-device` HttpOnly SameSite=Lax,
  `__Host-csrf` present), `GET /api/v1/auth/me` **200**, wrong
  password and unknown email both **401 `AUTH_INVALID`** with the
  identical BN+EN message (no existence oracle), tenant create
  without CSRF header **403 `CSRF_FORBIDDEN`**, with CSRF **201**
  (kind school, status draft, maxMembers 100), logout **200**,
  `me` after logout **401**.
- **Restart data loss proven:** register+login+tenant-create on one
  app instance, close it, boot a fresh instance, same credentials →
  **401 `AUTH_INVALID`**. The account is gone. This is the P0.
- Wave-17 postgres wiring probe: `createWiredApp({ database:
  { env: { DATABASE_URL: <unreachable> } } })` **fails fast** —
  boot aborts with `DB_DRIVER_MISSING: the 'pg' driver is not
  installed… Refusing to fall back to in-memory persistence.`
  Honest, no silent fallback — but it also proves the DATABASE_URL
  path cannot work in a default install today: zero dependencies,
  no `node_modules`, `pg` nowhere in any `package.json`. Its own
  test file passes standalone: **10/10** (fake pool).
- Steps 6–10 P3 (in-memory trusted-device cap): **FIXED, proven by
  independent probe** — cap NaN/±Infinity/0/negative → exactly 1
  live record after 5 inserts; 2.9 → 2; 10 → 5. Matches the
  PostgreSQL adapter's fail-closed normalisation now.
- Secret scan (AWS keys, private keys, GitHub/OpenAI-shaped tokens)
  over non-test and test source: **0 hits**. TODO/FIXME: 0 (one
  `CERT-XXXXXX` fixture string only). ~8,685 `assert` occurrences.

## Full defect recheck (every prior QA defect)

| Prior defect | Status now | Evidence |
|---|---|---|
| W8 P0-1 identity+tenant cannot load | ✅ FIXED | 39/39 index imports; identity/tenant tests run in suite |
| W8/W10 P0-2 0/39 wired, auth 501 stub | ✅ FIXED | 39/39 wired, auth flow proven above |
| W8 P1-3 4 migration sets unloadable | ✅ FIXED | 39/39 dirs, 84 migrations load |
| W8/W10/W13 P1 persistence unproven / in-memory | ❌ OPEN (partial progress) | Default still in-memory; restart loss proven; ready 503. Wave-17 `postgres-wiring.js` now integrated (identity+tenant durable, 26 snapshot-hydrated, 11 stay in-memory, `postgres-partial`, fail-fast) but `pg` driver missing and real-PG apply/rollback still unproven |
| W8 P1-5 6 modules no migrations | ✅ FIXED | 39/39 have migrations |
| W8 P1-6 no root test / no CI / no lockfile | ✅ FIXED (files) / ⚠️ CI green unproven | Root `npm test` green; `.github/workflows/ci.yml` (4 shards × Node 22/24, full-cost hashing job, syntax job) and `package-lock.json` exist. But this checkout's git has **0 commits, everything untracked** — no CI run was verified from here |
| W8 P1-6b 6 modules no `package.json` | ⚠️ PARTIAL | Still 4: billing, community, earning, wallet. identity/tenant tests still at module root (only 2 without `tests/`) |
| W8/W10 P1-7 29/39 no routes file | ⚠️ PARTIAL | Still 15/39 without module `routes.*` (ads, ai, analytics, audit, automation, chat, developer, domains, files, language, miniapps, notifications, reputation, search, site-builder); HTTP contracts exist in server `*-wiring.js` adapters — 962 module routes total |
| W8 P2-8 mixed JS/TS, two conventions | ⚠️ PARTIAL | Load-breaking convention fixed; still 417 JS + 2 MJS vs 93 TS (apps+packages, excl. dist), **no `tsconfig.json`, no typecheck gate** — TS is strip-only |
| W8 P2-9 7 duplicate `money.*` | ❌ OPEN | Still 7 (billing, creator, earning, fees, freelance, payments, wallet) |
| W8 P2-10 kill-switch 25/39 | ⚠️ PARTIAL | Now mentioned in 33/39 non-test source; missing ai, community, developer, earning, identity, tenant (Wave 13 said 5 missing — it counted identity via a migration comment naming `chat_kill_switches`, not a real switch) |
| W8 P2-11 identity+tenant no README | ✅ FIXED | READMEs 39/39 |
| W8 P2-12 `wiredRoutes` misnomer | ❌ OPEN | Still `wiredRoutes: 970` = 962 module routes + 8 built-ins; rename/split still not done |
| W8 P3-14 thinnest suites | ⚠️ PARTIAL | developer/ai grew via migration+postgres-store tests (7+3+8, 8+3+7 declared); web grew to 9 test files. Design package still 7 tests |
| W10 P2-11 web no-fake-numbers regex entity-fragile | ❌ OPEN | `apps/web/tests/web.test.js:135` still `/\b\d{2,}\b/` — an HTML entity like `&#39;` in copy re-breaks it |
| W10/W13 P3 stale committed web `dist/` | ⚠️ PARTIAL | `dist/` is now gitignored (not committed), but the local `apps/web/dist` (13:58 UTC) is again stale vs `src/` (14:09 UTC) — a deploy serving local `dist/` without building ships old code |
| W13 P0-2 no mail provider | ❌ OPEN | Register still `verificationDelivery: "not_configured"`; email can never verify, recovery mail never arrives |
| W13 P1-3 suite >280 s, no CI/lockfile | ✅ FIXED | 1403/1403 in 48 s quiet (143 s under concurrent load); CI + lockfile exist (green run unproven, above) |
| W13 P1-5 honest-503 external providers absent | ❌ OPEN | AI, file byte/scan ports, DNS/SSL, payment gateways still absent by default; routes wired, services behind them are not |
| Steps 1–5 P1 existence-oracle (resend/recovery) | ✅ FIXED | Register 202 one-shape; wrong-password vs unknown-email identical 401 (probe above); suite green |
| Steps 1–5 P1 tenant empty `accountId` | ✅ FIXED | Covered by green suite (tenant tests); not re-probed at service level this QA |
| Steps 1–5 blocked: mail, real PG, mobile screens, real terms text, avatar host allowlist | ❌ OPEN | Mail/PG as above; `TERMS_VERSION = "v1"` placeholder still in `apps/web/src/register.js`; no mobile app screens; avatar URL validation exists (private-IP refusal) but no approved-host allowlist |
| Steps 6–10 P1 trusted-device methods missing in PG adapter | ✅ FIXED | 44/44 repository methods present (per steps QA + green `postgres-repository.test.ts` in suite) |
| Steps 6–10 P3 in-memory cap NaN/Infinity | ✅ FIXED | Independent probe above: non-finite cap → 1 live record |
| Steps 6–10 blocked: real PG, step-up verification, audit persistence in default wiring, role destinations, mobile/keyboard, multi-instance rate limit | ❌ OPEN | Login audit still bound only with injected `auditDeps` (default unbound, honestly reported); step-up needs mail/CAPTCHA provider; rest unchanged |

## Current defect list (priority order)

### P0 — blocks real use
1. **In-memory persistence by default; restart loses everything**
   (proven). Wave-17 postgres wiring is integrated and honest
   (`postgres-partial`, fail-fast, readiness stays 503), but the
   `pg` driver is not installed/declared, 11 modules stay
   in-memory and 26 are snapshot-hydrated without write-through
   even with a database, and no migration/adapter SQL has run
   against a real PostgreSQL. Until a real-PG apply+rollback+
   restart-survival proof exists, persistence is unproven.
2. **No mail provider.** Verification/recovery mail never arrives;
   `verificationDelivery: "not_configured"` is honest but blocking.

### P1 — must fix before real use
3. **CI green unproven from this checkout** (0 local commits,
   everything untracked; auto-push state not verified by QA).
   A green CI run on the pushed tree needs to be shown, not assumed.
4. **External providers absent by default** (AI, file storage/scan,
   DNS/SSL, payment gateways) — wired routes answer honest 503s;
   the product flows behind them do not exist yet.
5. **No typecheck gate** for 93 TS files (strip-only runtime);
   type errors ship silently.

### P2 — consistency / maintainability
6. 15 modules' HTTP contracts live in server wiring adapters, not
   the module; 4 modules without `package.json`; identity/tenant
   tests at module root.
7. `wiredRoutes: 970` counts 8 built-ins; 7 duplicate `money.*`;
   kill-switch absent in 6 modules (incl. identity, tenant — the
   two foundation modules).
8. Local web `dist/` stale vs `src/` again (gitignored, so a
   build-step discipline issue, not a repo issue).

### P3 — watch
9. Web no-fake-numbers regex still entity-fragile (`&#39;`).
10. Design package still 7 tests; suite wall-clock load-sensitive
    (48 s → 143 s under concurrent waves on this VM).
11. `TERMS_VERSION "v1"` placeholder; no avatar host allowlist;
    login audit unbound in default wiring (honestly reported).

## Not checked (do not infer pass)

- Real PostgreSQL apply/rollback/restart-survival; real
  mail/payment/push/AI providers; a green GitHub CI run.
- Browser/visual/mobile QA of `apps/web` (unit tests only; no
  screenshot, no real-device check). Each of the 962 module routes
  individually (wiring tests cover them per system; QA probed
  health/auth/tenant/CSRF/restart/postgres-fail-fast directly).
- Load, concurrency beyond the suite, penetration, accessibility.
- Anything landing after the 14:12 UTC snapshot — Wave 17 was still
  landing files during QA.

## Recommended fix order

1. Declare/install `pg`, apply all 84 migrations to a throwaway
   real PostgreSQL, prove register→restart→login survives with
   `DATABASE_URL` set, then write-through for the 26 snapshot
   modules and a plan for the 11 in-memory ones; `/health/ready`
   expecting 200 only when truly durable (P0-1).
2. Mail provider; prove register→verify→login with a real mailbox
   (P0-2).
3. Show one green CI run on the pushed tree (P1-3); add a typecheck
   gate (P1-5).
4. Rename/split `wiredRoutes`, unify `money.*`, kill-switch for the
   6 missing modules (P2-7).
