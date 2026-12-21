# App-path (main_app) module routing — counted state (Wave 30)

With `DATABASE_RUNTIME_ROLES=on`, runtime SQL selects a role per
transaction: service path `SET LOCAL ROLE main_service`
(BYPASSRLS), app path `SET LOCAL ROLE main_app` (NOBYPASSRLS) +
`app.tenant_id`, so FORCE RLS policies scope every row.

**This is still not a finished migration, and still has no live
PostgreSQL proof.** Of the 39 wired modules, **18** route their
tenant writes through the app path and **21** still run on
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
scale is unchanged. Wave 29 routed the last two category-A
snapshot modules (miniapps, search) and split the payments/
rbac stores on the same surface without routing them (below).
Wave 30 routed the two category-B modules whose tenant writes
move no gateway money (books, fees): books routes only
tenant-owned book/chapter writes (public catalogue,
entitlements — the paid gate — and the other user-scoped
tables stay service, now deny-all for `main_app` since books
migration 0004), fees routes its tenant records (plans/
invoices/collections/idempotency/tenant audit; no gateway is
configured in fees, collections are recorded/verified records
behind DB triggers). Payments/rbac stay unrouted behind the
live pg-proof gate and billing/wallet behind money sequencing,
exactly as before — Wave 30 did not flip them.
Readiness
(`checks.databaseRoles.runtimeRoles`) reports both lists live;
roles off routes nothing and says so. Source of truth in code:
`POSTGRES_APP_PATH_MODULES` / `POSTGRES_SERVICE_PATH_REASONS`
in `apps/api/src/server/postgres-wiring.js` (a test asserts
18 + 21 = 39 wired modules, disjoint).

## App path (18)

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
| miniapps | installs + consent history (the install audit trail) via `withTenant(tenantId)`; tenant-carrying audit entries via `withTenant` with `tenant_id` set | whole-store hydrate; app/version catalogue + platform kill switch (SELECT-only); registry audit rows (`tenant_id NULL`, publisher/platform events) |
| search | published tenant-visibility documents + postings, steady state only, via `withTenant(tenantId)` (UUID tenants); published-tenant delete likewise | whole-store hydrate; tenantless/public/private/shared documents (even with a tenantId), draft/archived documents, visibility/tenant boundary transitions (e.g. draft→published — the existing row is SELECT-invisible under main_app), owner purge, kill switch (no write policy) |
| books | tenant-owned books + chapters via `withTenant(tenantId)` (UUID tenants; tenantId immutable in the service, so no public↔tenant boundary transition; a foreign claim on the global book id fails closed) | whole-store hydrate; public catalogue (`tenant_id NULL`); entitlements/progress/bookmarks/saves (user-scoped, deny-all for `main_app` since migration 0004); `books_settings` kill switch (SELECT-only) |
| fees | plans/invoices/collections/idempotency claims + tenant audit via `withTenant(tenantId)` | whole-store hydrate; `fees_kill_switch_history` (deny-all) |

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

## Still service path (21), counted by reason

### Global registry (2) — cross-tenant by design

- **identity** — accounts/sessions span tenants; login is
  pre-tenant-context.
- **tenant** — the tenant registry itself; enumeration and
  membership are cross-tenant.

### Snapshot hydrate still service-path (17 of 26)

These hydrate one merged store for all tenants at boot and mix
platform/public rows with tenant rows. The per-module audit of
which writes are tenant vs platform/public is done (Wave 27):
`docs/db/SNAPSHOT-MODULE-AUDIT-WAVE27.md` counts 8 app-path
write-ready, 3 shape-ready but money-sequenced, 0 needing a
store refactor, and 15 with no tenant dimension. Wave 28
routed the 5 cleanest write-ready modules, Wave 29 the
remaining two (miniapps, search, above), and Wave 30 the two
category-B modules with no gateway-money movement (books,
fees, above). The only unrouted category-A/B snapshot modules
left are rbac (A) and payments (B), both split in Wave 29 and
held behind the live pg-proof gate below.

ads, ai, booking, community, courses, creator, developer,
earning, freelance, jobs, payments, portfolio, rbac,
reputation, shop, site-builder, sso.

Notable sub-reasons: public catalogue rows are tenantless
(courses, shop); marketplace/public rows cross tenants
(freelance, jobs, portfolio, community, reputation);
platform registries/catalogues (developer, rbac, ai, sso);
money-adjacent (payments, earning) deferred with
wallet/billing below.

### Store split done, routing not flipped (2)

Wave 29 split both stores on the tenant-adapter surface, so
their tenant writes already carry `app.tenant_id` through
`withTenant` — but wiring still passes the service adapter, so
those writes run under `main_service` + tenant context, **not**
`main_app`. The split is proven by statement shape
(fake-pool) and by the pg-proof `store-split-tenant-tables`
denial step; the flip itself waits on that step passing live.

- **payments** — tenant payment/refund insert/update and
  tenant settlement insert (tenant derived from its payment by
  the write-through) via `withTenant`; provider catalogue,
  webhook dedupe + audit (deny-all for main_app), kill switch
  and NULL-tenant platform charges/refunds/settlements plain.
  Routing additionally waits on money sequencing (live proof
  first, like billing/wallet).
- **rbac** — tenant assignment insert/revoke (revoke filters
  `tenant_id`), custom-role upsert/delete and tenant audit via
  `withTenant`; platform assignments/audit (`tenant_id NULL`),
  kill-switch audit and hydrate/list/count plain. Routing flip
  after the live store-split step passes.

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
  for the 5 snapshot modules incl. the domains slug race,
  `apps/api/src/server/tests/snapshot-app-path-wave29.test.js`
  for miniapps/search routing + the payments/rbac split,
  `apps/api/src/server/tests/snapshot-app-path-wave30.test.js`
  for books/fees routing)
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
  for the 9 snapshot head tables (`admission_cycles` draft,
  `attendance_routines`, `automation_workflows`,
  `analytics_events`, `domains_slugs`, `miniapps_installs`,
  `search_documents` and `books` on UUID tenant pairs — books
  seeded draft/tenant so the published-public SELECT policy
  cannot mask foreign invisibility — and `fees_plans`),
  tenant-write success shapes (book chapter, fees invoice/
  collection/idempotency/audit under A), platform-write
  denial (kill-switch history/tables, reserved names,
  tenant_id-NULL audit rows + slug tombstones, miniapps
  catalogue/audit, tenantless search document, search
  settings/foreign postings, books public catalogue row,
  `books_settings`, deny-all `book_entitlements`/
  `book_progress`, foreign book chapter, fees kill-switch
  history + foreign audit), and the domains slug race
  (foreign `ON CONFLICT` claim refused 23505/42501, owner row
  unchanged). The Wave 29 `store-split-tenant-tables` step
  adds payments/rbac: A/B `payments_payments` +
  `rbac_role_assignments` denial shape, tenant
  settlement/refund/custom-role/permission/audit writes
  succeeding as main_app under A, and provider/webhook/audit/
  NULL-tenant/platform writes denied. **Not yet run against a
  live server** (none exists in this workspace; no
  `DATABASE_URL`, no psql/docker); until it passes there, the
  app path is code-proven only, billing/wallet stay deferred
  behind that gate, and payments/rbac stay unrouted.

## Readiness checklist (what remains, counted)

1. Live pg-proof run on a disposable PostgreSQL (superuser
   login, `PG_PROOF_DISPOSABLE=1`): 11 steps incl.
   `app-path-snapshot-modules` (9 tables) and
   `store-split-tenant-tables` (2 tables). Blocker: no live
   server in this workspace.
2. After (1) passes: flip rbac to the app path (19/39) with
   the same fake-pool statement tests; payments stays behind
   money sequencing with billing/wallet.
3. Snapshot hydrate still loads every tenant cross-tenant at
   boot on `main_service` for all 9 routed snapshot modules —
   app-path routing scopes runtime writes, not boot scale.
4. Search service-path document shapes (tenantless/private/
   shared/draft/boundary transitions) are counted service work
   by design (no `app.account_id` in RLS); narrowing them needs
   an owner-context policy design, not a routing flip.
