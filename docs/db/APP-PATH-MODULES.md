# App-path (main_app) module routing — counted state (Wave 28)

With `DATABASE_RUNTIME_ROLES=on`, runtime SQL selects a role per
transaction: service path `SET LOCAL ROLE main_service`
(BYPASSRLS), app path `SET LOCAL ROLE main_app` (NOBYPASSRLS) +
`app.tenant_id`, so FORCE RLS policies scope every row.

**This is still not a finished migration, and still has no live
PostgreSQL proof.** Of the 39 wired modules, **14** route their
tenant writes through the app path and **25** still run on
the service path, each for a counted reason below. Wave 24
piloted chat/exam/notifications; Wave 25 audited the remaining
tenant modules store by store and routed every non-money one
(audit/files/institution/language/learning/support), separating
platform-row, pre-context and purge operations onto the service
path. Wave 28 routed the five cleanest snapshot modules from
the Wave 27 write audit (admission/analytics/attendance/
automation/domains): their runtime tenant writes run under
`main_app`, while whole-store boot hydrate, kill-switch writes
and tenantless platform rows stay on `main_service` — hydrate
still loads every tenant cross-tenant at boot, so snapshot
scale is unchanged. Readiness
(`checks.databaseRoles.runtimeRoles`) reports both lists live;
roles off routes nothing and says so. Source of truth in code:
`POSTGRES_APP_PATH_MODULES` / `POSTGRES_SERVICE_PATH_REASONS`
in `apps/api/src/server/postgres-wiring.js` (a test asserts
14 + 25 = 39 wired modules, disjoint).

## App path (14)

| Module | Tenant reads/writes | Platform ops staying on main_service |
|---|---|---|
| audit | per-tenant hydrate + append/read via `withTenant` | retention purge + legal-hold set/release dispatched whole-method to the service store (`routeServiceMethods`); kill-switch history load/append (deny-all for main_app) |
| chat | per-tenant hydrate + write-through via `withTenant` | `chat_kill_switches` load/flip (read-only for main_app) |
| exam | per-tenant hydrate + write-through via `withTenant` | `exam_kill_switch_history` load/append (deny-all) |
| files | per-tenant hydrate (files/quota/signed links) + write-through via `withTenant`; signed-link redemption derives its tenant from the file record, then runs scoped | `files_audit_log` platform rows (`tenant_id NULL`); `files_kill_switches` load/flip (read-only) |
| institution | per-tenant hydrate + onboarding bundle + structure write-through via `withTenant` | `institution_kill_switch` load/flip (read-only) |
| language | per-tenant hydrate + write-through via `withTenant` (snapshot kill-switch read rides the tenant tx under its read-only policy) | `language_kill_switches` load/flip (read-only) |
| learning | per-tenant hydrate + write-through via `withTenant`; tenant ids must be UUIDs (uuid-shaped RLS policy and column — a non-uuid tenant matches no rows and inserts fail on the column either way) | certificate serial verification (`findCertificateBySerial`) is a cross-tenant pre-context read on plain `query` |
| notifications | per-tenant hydrate + write-through via `withTenant` | `notification_kill_switches` load/flip (read-only) |
| support | per-tenant hydrate + write-through via `withTenant`, incl. tenant audit rows | `support_audit_log` platform rows (`tenant_id NULL`, incl. the tenantless boot list) and `support_kill_switch_history` (deny-all) |
| admission | cycles/applications/documents/reviews + tenant audit via `withTenant(institutionId)` | whole-store hydrate; `admission_kill_switch_history` (deny-all); tenantless audit rows |
| analytics | events/opt-outs/erase/purge via `withTenant(tenantId)` | whole-store hydrate; `analytics_kill_switch_history` (deny-all) |
| attendance | routines/slots/members/leave/sessions/records + tenant audit via `withTenant(scopeId)` | whole-store hydrate; `attendance_kill_switch_history` (deny-all); tenantless audit rows |
| automation | workflows/templates (author tenant)/installs/runs/steps/quota + tenant audit via `withTenant(tenantId)` | whole-store hydrate; `automation_kill_switches` (read-only); tenantless audit rows |
| domains | slug claims/custom domains + tenant audit via `withTenant(tenantId)`; foreign slug `ON CONFLICT` claim fails closed (unique/RLS refusal, never takeover) | whole-store hydrate; reserved names + kill switch (read-only); tenantless slug tombstones + audit rows |

Routing mechanism: `createTenantModuleAdapter`
(`apps/api/src/server/postgres-boot.js`). `withTenant(tenantId)`
→ app path, refusing an empty tenant context before any
statement; plain `query`/`transaction` (the platform surface
above) → service path; `withClient`/`connect` refused so the
role is never ambiguous. The adapter is only sound for a store
whose tenant SQL really goes through `withTenant` with a
`tenant_id` filter — that split was audited per module, and the
fake-pool tests assert every app-path tenant-table statement ran
under `main_app` with the acting tenant as context and every
platform statement under `main_service`. Caller-injected
app-path services are not routed and are not claimed in
readiness.

Audit is the one module the adapter alone cannot split: purge
and legal-hold arrive through `withTenant` like tenant ops, but
UPDATE/DELETE on `audit_entries`/`audit_anchors`/
`audit_legal_holds` are revoked from `main_app` on purpose
(append-only), and the purge transaction (advisory lock + hold
check + DELETE + anchor) must stay atomic. So
`tenant-persistence.js` builds the audit store twice when roles
are on and `routeServiceMethods` dispatches `purgePrefix` /
`setLegalHold` whole to the service-path store (main_service +
tenant context); append/read/hydrate stay on the app store.
Roles off, audit keeps its single store exactly as before.

## Still service path (25), counted by reason

### Global registry (2) — cross-tenant by design

- **identity** — accounts/sessions span tenants; login is
  pre-tenant-context.
- **tenant** — the tenant registry itself; enumeration and
  membership are cross-tenant.

### Snapshot hydrate still service-path (21 of 26)

These hydrate one merged store for all tenants at boot and mix
platform/public rows with tenant rows. The per-module audit of
which writes are tenant vs platform/public is done (Wave 27):
`docs/db/SNAPSHOT-MODULE-AUDIT-WAVE27.md` counts 7 app-path
write-ready, 2 shape-ready but money-sequenced, 2 needing a
store refactor, and 15 with no tenant dimension. Wave 28
routed the 5 cleanest write-ready modules (above); miniapps
and search are write-ready but not routed yet (install audit
appends write plain; tenantless documents + owner purge are
plain cross-tenant service work).

ads, ai, booking, books, community, courses, creator,
developer, earning, fees, freelance, jobs, miniapps, payments,
portfolio, rbac, reputation, search, shop, site-builder, sso.

Notable sub-reasons: public catalogue rows are tenantless
(books, courses, shop); marketplace/public rows cross tenants
(freelance, jobs, portfolio, community, reputation, search);
platform registries/catalogues (developer, miniapps, rbac, ai,
sso); money-adjacent (payments, fees, earning) deferred
with wallet/billing below.

### Tenant modules not routed (2) — the money pair

- **billing** — money-deferred: `billing_webhook_events` is
  tenantless deny-all; the money path waits for live-PostgreSQL
  proof of the app path.
- **wallet** — money-deferred: ledger/escrow/payout after live
  app-path proof; settlement sweeps are cross-tenant service
  work.

These two are the only tenant modules left unrouted, and the
reason is sequencing, not shape: no live server has run the
app path yet, and money does not go first.

## Proof state (honest)

- Fake-pool tests (`apps/api/src/server/tests/tenant-app-path.test.js`
  for the 9 tenant modules,
  `apps/api/src/server/tests/snapshot-app-path-wave28.test.js`
  for the 5 snapshot modules incl. the domains slug race)
  prove statement shapes, role/context per statement (hydrate
  reads, runtime writes, platform/purge ops on the service
  path), refusal without tenant context, and emulated-RLS
  denial. They do **not** prove live PostgreSQL semantics.
- Live gate: `tools/pg-proof.mjs` on a disposable database
  includes the `app-path-pilot-modules` step — seeded A/B rows
  in one head table per app-path module (9 tables:
  `audit_entries`, `chat_conversations`, `exam_exams`,
  `files_files`, `institution_institutions`,
  `language_enrollments`, `learning_courses` on its own UUID
  tenant pair, `notifications`, `support_tickets`); `main_app`
  under A sees only A per table, foreign insert is denied
  (42501) per table, foreign update touches 0 rows (audit:
  UPDATE grant-denied outright), unset context sees 0, and
  platform writes as `main_app` are denied or touch 0 rows
  (kill-switch history/tables, tenant_id-NULL platform audit
  rows, audit purge DELETE). The Wave 28
  `app-path-snapshot-modules` step adds the same denial shape
  for the 5 snapshot head tables (`admission_cycles` draft,
  `attendance_routines`, `automation_workflows`,
  `analytics_events`, `domains_slugs`), platform-write denial
  (kill-switch history/tables, reserved names, tenant_id-NULL
  audit rows + slug tombstones), and the domains slug race
  (foreign `ON CONFLICT` claim refused 23505/42501, owner row
  unchanged). **Not yet run against a live server** (none
  exists in this workspace); until it passes there, the app
  path is code-proven only, and billing/wallet stay deferred
  behind that gate.
