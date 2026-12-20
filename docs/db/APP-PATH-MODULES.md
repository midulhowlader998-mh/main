# App-path (main_app) module routing — counted state (Wave 24)

With `DATABASE_RUNTIME_ROLES=on`, runtime SQL selects a role per
transaction: service path `SET LOCAL ROLE main_service`
(BYPASSRLS), app path `SET LOCAL ROLE main_app` (NOBYPASSRLS) +
`app.tenant_id`, so FORCE RLS policies scope every row.

**This is a pilot, not a finished migration.** Of the 39 wired
modules, **3** route their tenant reads/writes through the app
path and **36** still run on the service path, each for a counted
reason below. Readiness (`checks.databaseRoles.runtimeRoles`)
reports both lists live; roles off routes nothing and says so.
Source of truth in code: `POSTGRES_APP_PATH_MODULES` /
`POSTGRES_SERVICE_PATH_REASONS` in
`apps/api/src/server/postgres-wiring.js` (a test asserts
3 + 36 = 39 wired modules, disjoint).

## Pilot: app path (3)

| Module | Tenant reads/writes | Platform ops staying on main_service |
|---|---|---|
| chat | per-tenant hydrate + write-through via `withTenant` | `chat_kill_switches` load/flip (read-only for main_app) |
| exam | per-tenant hydrate + write-through via `withTenant` | `exam_kill_switch_history` load/append (deny-all for main_app) |
| notifications | per-tenant hydrate + write-through via `withTenant` | `notification_kill_switches` load/flip (read-only for main_app) |

Routing mechanism: `createTenantModuleAdapter`
(`apps/api/src/server/postgres-boot.js`). `withTenant(tenantId)`
→ app path, refusing an empty tenant context before any
statement; plain `query`/`transaction` (the platform surface
above) → service path; `withClient`/`connect` refused so the
role is never ambiguous. The adapter is only sound for a store
whose tenant SQL really goes through `withTenant` with a
`tenant_id` filter — that split was audited per pilot module,
and the fake-pool tests assert every pilot tenant-table
statement ran under `main_app` with the acting tenant as
context and every kill-switch statement under `main_service`.
Caller-injected pilot services are not routed and are not
claimed in readiness.

## Still service path (36), counted by reason

### Global registry (2) — cross-tenant by design

- **identity** — accounts/sessions span tenants; login is
  pre-tenant-context.
- **tenant** — the tenant registry itself; enumeration and
  membership are cross-tenant.

### Snapshot hydrate (26) — whole-store boot hydrate is cross-tenant

These hydrate one merged store for all tenants at boot and mix
platform/public rows with tenant rows; several already scope
individual writes with `withTenant`, but routing them needs a
per-module audit of which writes are tenant vs platform/public
first. Not done yet — do not read this list as "impossible".

admission, ads, ai, analytics, attendance, automation, booking,
books, community, courses, creator, developer, domains, earning,
fees, freelance, jobs, miniapps, payments, portfolio, rbac,
reputation, search, shop, site-builder, sso.

Notable sub-reasons: public catalogue rows are tenantless
(books, courses, shop); marketplace/public rows cross tenants
(freelance, jobs, portfolio, community, reputation, search);
platform registries/catalogues (developer, miniapps, rbac, ai,
sso, domains); money-adjacent (payments, fees, earning) deferred
with wallet/billing below.

### Tenant modules not in the pilot (8)

- **audit** — app-role-denied on purpose: retention purge
  `DELETE` and anchor/legal-hold `UPDATE` are revoked from
  `main_app` (append-only). Append/read could route; purge and
  legal hold cannot.
- **billing** — platform rows + money-deferred:
  `billing_webhook_events` is tenantless deny-all; the money
  path waits for live-PostgreSQL proof of the pilot.
- **files** — platform rows: `files_audit_log` platform rows
  (`tenant_id NULL`) are service-only; signed-link redemption is
  pre-context.
- **institution** — sequencing: onboarding bundle + ops reads
  need their own audit; routable in shape after pilot proof.
- **language** — sequencing: routable in shape (kill-switch
  platform ops aside); after pilot proof.
- **learning** — platform rows: certificate serial verification
  is a cross-tenant pre-context read; tenant ids must be UUIDs.
- **support** — platform rows: `support_audit_log` platform
  rows (`tenant_id NULL`) and kill-switch history are deny-all
  for `main_app`.
- **wallet** — money-deferred: ledger/escrow/payout after live
  pilot proof; settlement sweeps are cross-tenant service work.

## Proof state (honest)

- Fake-pool tests (`apps/api/src/server/tests/tenant-app-path.test.js`)
  prove statement shapes, role/context per statement, refusal
  without tenant context, and emulated-RLS denial. They do
  **not** prove live PostgreSQL semantics.
- Live gate: `tools/pg-proof.mjs` on a disposable database now
  includes the `app-path-pilot-modules` step — seeded A/B rows
  in `chat_conversations` / `exam_exams` / `notifications`;
  `main_app` under A sees only A per table, foreign insert is
  denied (42501) per table, foreign update touches 0 rows,
  unset context sees 0, and a kill-switch history write as
  `main_app` is denied. **Not yet run against a live server**
  (none exists in this workspace); until it passes there, the
  app path is code-proven only.
