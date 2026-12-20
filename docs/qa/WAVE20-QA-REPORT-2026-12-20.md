# Wave 20 QA Report — MAIN (main-project): full recheck of `docs/qa/`

- Date/snapshot: 2026-12-20 14:36–14:44 UTC (20:36–20:44 Asia/Dhaka),
  Node v24.22.1. Scope: `~/workspace/main-project` only. QA wrote only
  this file under `docs/qa/`; no code changed, nothing pushed.
- ⚠️ Waves 18–20 were landing files throughout QA (identity
  `updateSession` 14:40, OpenAPI, `apps/mobile/`). Two full-suite runs
  during landing failed (wiring logout 500s; then 1594/1601, 7 fail,
  all `this.repo.updateSession is not a function` + 1 rate-limit
  count — a half-landed identity edit). After landing settled, the
  full suite passed clean (below). Re-run before acting on counts if
  more files land after 14:44 UTC.
- Rechecked: every defect in `WAVE8/WAVE10/WAVE13/WAVE17` QA reports
  and `steps-0001-0005-qa.md` / `steps-0006-0010-qa.md`, against the
  current tree by execution. Wave 19 security fixes and the Wave 20
  security recheck (28 closed / 6 partial) were treated as claims,
  spot-verified, not re-audited line by line.

## Verdict

Real progress since Wave 17: `pg` is now declared, mail wiring
exists, snapshot write-through landed, OpenAPI is generated and
drift-checked, a mobile core exists, web `dist/` is in sync, and the
suite is green at 1601. Still **NOT production-ready**: default
persistence is in-memory (restart = data loss, re-proven below;
`/health/ready` honestly 503), default mail is `MAIL_PROVIDER=none`
(`verificationDelivery: "not_configured"`), and no migration or
adapter SQL has ever run against a real PostgreSQL. Do not call this
production-ready. Customers 0, revenue 0, pilot 0.

## Counted evidence (executed this QA)

- Root `npm test`, settled run (14:42–14:43 UTC): **1601/1601 pass,
  0 fail/cancelled/skip/todo, 49 s**, 145 test files on disk
  (Wave 17: 1413). Two earlier runs failed only on half-landed
  concurrent edits (above) — a process risk worth noting: the tree
  is routinely broken mid-landing, so any single red run during a
  wave is not proof of a defect, and any green run is only valid for
  its snapshot.
- Syntax: `npm run check:syntax` **563/563 files parse**.
- Secret scan (the project's own CI gate): `python3
  tools/secret_scan.py` → **966 files scanned, 0 findings**, exit 0.
- OpenAPI: `npm run openapi:check` → **ok, 971 operations, 837
  paths, 40 modules, 1,330,160 bytes, no drift**. Honest limit in
  the document itself: per-endpoint body schemas are envelope-only
  (route table carries no body schemas; none invented).
- Migrations on disk: **92 up + 92 down** SQL files across 39/39
  module dirs (Wave 17: 84; new: community invite-hash, kill-switch
  history, language event relay). Still **not applied to a real
  PostgreSQL**.
- Live HTTP probe (`createWiredApp`, ephemeral port): `/` 200
  signpost only, `/health` 200, `/health/ready` **503** (every check
  ok except `persistence: { ok: false }`), `/health/modules` 200
  (discovered 39, loaded 39, loadFailed 0, wired 39/39,
  `wiredRoutes: 971`), unknown route 404 BN+EN,
  `/api/v1/openapi.json` 401 anonymous.
- Auth flow over real HTTP: register **202**
  `{accepted: true, emailVerified: false,
  verificationDelivery: "not_configured"}`, login **200**
  (`__Host-session`/`__Host-device` HttpOnly, `__Host-csrf`
  present), `GET /api/v1/auth/me` **200**, logout **200**, `me`
  after logout **401**.
- **Restart data loss re-proven:** register+login on one instance,
  close, fresh instance, same credentials → **401 `AUTH_INVALID`**.
  Default persistence is still in-memory. This remains the P0.
- Postgres path: `pg` 8.23.1 is now exact-pinned in root
  `package.json` + lockfile, peer-declared in `packages/db`, and
  `npm ci` is wired in Dockerfile + CI — the Wave-17 "driver not a
  dependency" defect is fixed at declaration level. But this
  checkout has **no `node_modules`**, so booting with
  `DATABASE_URL` set still fails fast here
  (`DB_DRIVER_MISSING … Refusing to fall back to in-memory
  persistence.` — honest, no silent fallback). Nobody has yet run
  `npm ci` + a real PostgreSQL + apply/rollback + restart-survival
  end to end; that proof is still missing.
- Mail: `mail-wiring.js` + SMTP/Resend transports + tests landed
  (Wave 18/19), readiness gated on provider acceptance. Default
  remains `MAIL_PROVIDER=none`; register probe above still answers
  `not_configured`. Wiring fixed, provider still absent.
- Mobile: `apps/mobile/` landed (api-client, BN/EN i18n, navigation,
  session, screen models, 3 test files, in the root suite). It is
  honestly code-only: **no native shell** (React Native/Expo not
  bundled), no APK/AAB/IPA, no real-device check. The steps 1–10
  "no mobile screens" blocker is now "screen models exist, app does
  not".
- Web `dist/`: byte-identical to `src/` for every file checked
  (Wave-17 staleness fixed at this snapshot; still gitignored, so
  build-step discipline, not a repo guarantee).

## Full defect recheck (every prior QA defect)

| Prior defect | Status now | Evidence |
|---|---|---|
| W8 P0-1 identity+tenant cannot load | ✅ FIXED | 39/39 wired/loaded in probe; suite green |
| W8/W10 P0-2 0/39 wired, auth 501 stub | ✅ FIXED | 39/39 wired, 971 routes, auth flow proven above |
| W8 P1-3 migration sets unloadable | ✅ FIXED | 92 up + 92 down across 39/39 dirs; suite green |
| W8/W10/W13/W17 P1 persistence in-memory | ❌ OPEN (progress) | Default still in-memory, restart loss re-proven, ready 503. `pg` declared + write-through landed, but not installed here and real-PG apply/rollback/restart-survival still unproven |
| W8 P1-5 6 modules no migrations | ✅ FIXED | 39/39 have migrations |
| W8 P1-6 no root test / CI / lockfile | ✅ FIXED (files) / ⚠️ CI green unproven | `npm test` 1601/1601; CI + lockfile + security job exist. This checkout's git still has **0 commits, everything untracked** — no CI run verified from here |
| W8 P1-6b modules no `package.json` | ⚠️ PARTIAL | Still 4: billing, community, earning, wallet. Identity/tenant tests still at module root (7 files, only 2 modules without `tests/`) |
| W8/W10 P1-7 modules no routes file | ⚠️ PARTIAL | Still 15/39 without module `routes.*` (ads, ai, analytics, audit, automation, chat, developer, domains, files, language, miniapps, notifications, reputation, search, site-builder); contracts in server wiring adapters |
| W8 P2-8 mixed JS/TS, no typecheck | ⚠️ PARTIAL | 462 JS vs 96 TS (apps+packages, excl. dist), still **no `tsconfig.json`, no typecheck gate** — TS is strip-only |
| W8 P2-9 duplicate `money.*` | ❌ OPEN | Still 7 (billing, creator, earning, fees, freelance, payments, wallet) |
| W8 P2-10 kill-switch coverage | ⚠️ PARTIAL | Mentioned in 33/39 modules; still missing ai, community, developer, earning, identity, tenant |
| W8 P2-11 identity+tenant no README | ✅ FIXED | READMEs 39/39 (Wave 17) |
| W8 P2-12 `wiredRoutes` misnomer | ❌ OPEN | Still `wiredRoutes: 971` including built-ins; rename/split not done. OpenAPI's 971 operations now matches it, which at least makes the number consistent |
| W8 P3-14 thinnest suites | ⚠️ PARTIAL | Suite grew to 1601; design package still 7 tests |
| W10 P2-11 web no-fake-numbers regex | ❌ OPEN | `apps/web/tests/web.test.js:135` still `/\b\d{2,}\b/` — entity-fragile (`&#39;`) |
| W10/W13/W17 P3 stale web `dist/` | ✅ FIXED at snapshot | `dist/` byte-identical to `src/` this QA (gitignored; discipline issue remains) |
| W13/W17 P0-2 no mail provider | ⚠️ PARTIAL | Mail wiring/transports/tests landed; default `MAIL_PROVIDER=none`, register still `not_configured`, no real mailbox proof |
| W13 P1-3 suite >280 s | ✅ FIXED | 1601/1601 in 49 s settled (load-sensitive under concurrent waves) |
| W13 P1-5 honest-503 external providers | ❌ OPEN | AI, file byte/scan ports, DNS/SSL, payment gateways still absent by default; routes wired, services behind them are not |
| Steps 1–5 P1 existence-oracle | ✅ FIXED | Register 202 one-shape; suite green |
| Steps 1–5 P1 tenant empty `accountId` | ✅ FIXED | Green suite (tenant tests) |
| Steps 1–5 blocked: mail, real PG, mobile, terms, avatar allowlist | ⚠️ PARTIAL | Mail wiring + mobile screen models landed; real provider/PG/native app still absent; `TERMS_VERSION = "v1"` placeholder still in `apps/web/src/register.js`; no avatar host allowlist |
| Steps 6–10 P1 trusted-device PG methods | ✅ FIXED | Green suite incl. `postgres-repository.test.ts` |
| Steps 6–10 P3 in-memory cap NaN/Infinity | ✅ FIXED | Wave-17 probe; suite green |
| Steps 6–10 blocked: real PG, step-up, audit persistence, role destinations, mobile/keyboard, multi-instance rate limit | ❌ OPEN | Unchanged in substance; audit chain key ephemeral in default wiring (Wave-20 security recheck SEC-23 caveat) |

## Current defect list (priority order)

### P0 — blocks real use
1. **In-memory persistence by default; restart loses everything**
   (re-proven). `pg` is declared and write-through exists, but
   `npm ci` + real PostgreSQL + 92-migration apply/rollback +
   register→restart→login survival has never been executed.
   `/health/ready` correctly stays 503 until then.
2. **No mail provider configured.** Wiring exists; default
   `MAIL_PROVIDER=none`, verification/recovery mail never arrives.

### P1 — must fix before real use
3. **CI green unproven from this checkout** (0 local commits,
   everything untracked). Show one green CI run (incl. the
   `security` job / `npm audit`) on the pushed tree.
4. **External providers absent by default** (AI, file storage/scan,
   DNS/SSL, payment gateways) — honest 503s, flows do not exist.
5. **No typecheck gate** for 96 TS files (strip-only runtime).
6. **Mobile is screen models only** — no native shell, no device
   proof; do not present it as an app.

### P2 — consistency / maintainability
7. 15 modules' HTTP contracts in server wiring adapters, not the
   module; 4 modules without `package.json`; identity/tenant tests
   at module root.
8. `wiredRoutes: 971` counts built-ins; 7 duplicate `money.*`;
   kill-switch absent in 6 modules (incl. identity, tenant).
9. Tree is routinely broken mid-landing under concurrent waves
   (two red full-suite runs this QA from half-landed edits) —
   snapshot discipline needed before any green/red claim.

### P3 — watch
10. Web no-fake-numbers regex still entity-fragile (`&#39;`).
11. Design package still 7 tests; OpenAPI body schemas envelope-only.
12. `TERMS_VERSION "v1"` placeholder; no avatar host allowlist;
    ephemeral audit chain key in default wiring.

## Not checked (do not infer pass)

- Real PostgreSQL apply/rollback/restart-survival; real
  mail/payment/push/AI providers; a green GitHub CI run.
- Browser/visual/mobile-device QA (unit tests only; no screenshot,
  no real device). Each of the 971 routes individually.
- Load, concurrency beyond the suite, penetration, accessibility.
- Anything landing after the 14:44 UTC snapshot — waves were still
  writing during QA.

## Recommended fix order

1. `npm ci`, throwaway real PostgreSQL, apply all 92 migrations,
   prove register→restart→login survives with `DATABASE_URL` set,
   rollback clean; `/health/ready` 200 only when truly durable (P0-1).
2. Real mail provider; prove register→verify→login with a real
   mailbox (P0-2).
3. Show one green CI run on the pushed tree (P1-3); add a typecheck
   gate (P1-5).
4. Rename/split `wiredRoutes`, unify `money.*`, kill-switch for the
   6 missing modules (P2-8).
