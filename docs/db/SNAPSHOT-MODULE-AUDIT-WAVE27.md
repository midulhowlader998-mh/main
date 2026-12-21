# Snapshot-module write audit — tenant vs platform (Wave 27 Dev3)

The 26 snapshot-hydrate modules (`POSTGRES_SNAPSHOT_MODULES` in
`apps/api/src/server/postgres-wiring.js`) still run every write on
the service path (`main_service`, BYPASSRLS) when
`DATABASE_RUNTIME_ROLES=on`, because nobody had audited which of
their writes are tenant writes and which are platform writes. This
document is that audit. It changes no routing by itself: the
app-path list stays the 9 tenant modules in
`docs/db/APP-PATH-MODULES.md` until a later wave routes the
ready modules below with fake-pool routing tests and live
`tools/pg-proof.mjs` rows, exactly like Wave 24/25 did.
(Wave 28 update: the five cleanest category-A modules —
admission, analytics, attendance, automation, domains — are
now routed, 14/39, with fake-pool tests and a pg-proof denial
step; live PostgreSQL proof is still pending. Miniapps/search
remain unrouted. See `docs/db/APP-PATH-MODULES.md`.)
(Wave 29 update: miniapps/search are now routed too, 16/39 —
miniapps audit split by tenant_id, search app-path only for
published tenant-visibility documents. The two category-C
stores were split on the same surface: payments is now
category B (shape-ready, money-sequenced) and rbac category A
(shape-ready, routing flip after the live pg-proof store-split
step); neither is routed yet, so their withTenant writes still
run under main_service + app.tenant_id. Counted categories
below are therefore A8 + B3 + C0 + D15 = 26. Live PostgreSQL
proof is still pending.)
(Wave 30 update: the two category-B modules whose tenant
writes move no gateway money — books and fees — are now routed
too, 18/39. Books routes tenant book/chapters only (public
catalogue, entitlements/progress/bookmarks/saves and kill
switch stay service; migration 0004 makes the user-scoped
tables deny-all for main_app). Fees routes plans/invoices/
collections/idempotency/tenant audit (kill-switch history
deny-all service). Payments (B) and rbac (A) remain unrouted
behind the live pg-proof gate; categories below are unchanged
A8 + B3 + C0 + D15 = 26. Live PostgreSQL proof is still
pending.)

Method: for each module, every write method of its
`postgres-store` was classified by (1) the adapter surface it runs
on — `db.withTenant(tenantId)` (tenant surface) vs plain
`db.query`/`db.transaction` (platform surface), which is exactly
the split `createTenantModuleAdapter`
(`apps/api/src/server/postgres-boot.js`) routes on; (2) whether
its migrations put FORCE RLS + a tenant policy on the written
tables; (3) whether the write-through diff
(`remaining-snapshot-write-through.js` /
`money-content-write-through.js`) derives the tenant context from
the record itself, never from a request. Boot hydrate is
whole-store cross-tenant for all 26 and stays on the service path
in every category — that is the adapter's platform surface, not a
blocker. Kill-switch writes are plain-query platform writes in
every module that has one and likewise stay on the service path.

## Categories (counted: 8 + 3 + 0 + 15 = 26, Wave 29)

- **A — app-path write-ready (8):** tenant writes already run
  through `withTenant` with FORCE RLS tenant policies on the
  written tables; platform writes (kill switch, tenantless rows,
  hydrate) already run on plain query/transaction. Routing needs
  only the Wave 24/25 treatment: add to
  `POSTGRES_APP_PATH_MODULES`, fake-pool statement tests, pg-proof
  rows. No store refactor.
- **B — shape-ready, money-sequenced (3):** same split as A, but
  the writes move money/entitlements, so they wait behind live
  app-path proof like billing/wallet.
- **C — tenant rows exist, store writes are not split (0):** RLS
  policies exist, but the store writes on plain query/transaction;
  needs a store refactor (tenant writes to `withTenant`, platform
  rows staying plain) before routing. Wave 29 split the last two
  (payments, rbac), so this category is empty — kept so the
  counted table still sums to 26 and a future unsplit store has
  somewhere honest to land.
- **D — no tenant dimension (15):** tables carry no `tenant_id`
  and no RLS; rows are platform/marketplace/owner-scoped by
  design. There is no tenant write to route; the service path is
  correct, and isolation stays service-enforced. Routing these
  under `main_app` would add no RLS boundary.

## Per-module table

| Module | Category | Tenant writes (withTenant) | Platform / service writes (plain) | Blocker or next step |
|---|---|---|---|---|
| admission | A | cycles, applications, documents, reviews, tenant audit (`#institution(institutionId)`) | kill-switch history, tenantless audit, hydrate | route + tests |
| ads | D | none — advertiser-scoped, no tenant_id/RLS | advertisers, campaigns, ads, events, audit, kill switch, hydrate | none; service path correct |
| ai | D | none — platform ledger/router, user-scoped, no tenant_id/RLS | models, budgets, reservations, requests, evals, kill switch, hydrate | none; service path correct |
| analytics | A | events, opt-outs, erase, purge (`#tenant(tenantId)`) | kill-switch history, hydrate | route + tests |
| attendance | A | routines, slots, members, leave, sessions, records, tenant audit (`#scope(scopeId)`) | kill-switch history, tenantless audit, hydrate | route + tests |
| automation | A | workflows, templates (author tenant), installs, runs/steps, quota, tenant audit (`#tenant(tenantId)`) | kill switch, tenantless audit, hydrate | route + tests |
| booking | D | none — host/client-scoped, no tenant_id/RLS | offerings, availability, blackouts, slots, bookings, audit, kill switch, hydrate | none; service path correct |
| books | B | tenant books + chapters (`#scopedBook(tenantId)`) | public catalogue (tenant_id NULL), entitlements/progress/bookmarks/saves (user-scoped, deny-all for main_app since 0004), kill switch, hydrate | routed Wave 30 |
| community | D | none — platform groups, no tenant_id/RLS | groups, memberships, invites, reactions, votes, reports, blocks, suspensions, snapshots, kill switch, hydrate | none; service path correct |
| courses | D | none — platform catalogue, no tenant_id/RLS | courses, lessons, prerequisites, enrolments, progress, certificates, audit, kill switch, hydrate | none; service path correct |
| creator | D | none — owner/profile-scoped, no tenant_id/RLS | follows, earnings, payouts, allocations, debits, audit, kill switch, hydrate | none; service path correct |
| developer | D | none — platform marketplace registry, no tenant_id/RLS | developers, listings, versions, publications, api keys, kill switch, hydrate | none; service path correct |
| domains | A | slug claims, custom domains, tenant audit (`#scoped(tenantId)`) | tenantless slug tombstones, reserved names, kill switch, hydrate | route + tests |
| earning | D | none — marketplace orders, no tenant_id/RLS | orders, ledger entries, refunds, kill switch, hydrate | none; service path correct (money, but no tenant dimension) |
| fees | B | plans, invoices, collections, idempotency claims, audit (`#tenant(tenantId)`) | kill-switch history, hydrate | routed Wave 30 |
| freelance | D | none — party-scoped marketplace, no tenant_id/RLS | gigs, proposals, contracts, milestones, disputes, evidence, ledger, audit, kill switch, hydrate | none; service path correct |
| jobs | D | none — employer/applicant-scoped, no tenant_id/RLS | employers, employer members, jobs, applications, notes, saved, reports, audit, kill switch, hydrate | none; service path correct |
| miniapps | A | installs + consent (`saveInstall` withTenant), tenant audit entries | app/version registry, platform kill switch, tenantless audit, hydrate | routed Wave 29 |
| payments | B | tenant payments/refunds + settlement (tenant derived from payment) via withTenant (Wave 29 split) | providers, webhook events (deny-all), audit, kill switch, NULL-tenant platform charges, hydrate | money sequencing + live proof; not routed yet |
| portfolio | D | none — owner-scoped, no tenant_id/RLS | portfolios, projects, cv entries, skills, reports, idempotency, audit, kill switch, hydrate | none; service path correct |
| rbac | A | tenant assignments, custom roles, tenant audit via withTenant (Wave 29 split) | platform assignments/audit (tenant_id NULL), hydrate/list/count | routing flip after live pg-proof store-split step; not routed yet |
| reputation | D | none — portable across tenants by design, no tenant_id/RLS | events, disputes, badges, privacy, module state, hydrate | none; service path correct |
| search | A | published tenant-visibility documents + postings (steady state) via withTenant | tenantless/public/private/shared/draft documents, boundary transitions, owner purge, kill switch, hydrate | routed Wave 29 |
| shop | D | none — owner/buyer-scoped marketplace, no tenant_id/RLS | shops, products, orders, entitlements, refunds, ledger, audit, kill switch, hydrate | none; service path correct |
| site-builder | D | none — site is the isolation unit, no tenant_id/RLS | sites, site members, entries, terms, revisions, audit, kill switch, hydrate | none; service path correct |
| sso | D | none — client/user-scoped IdP, no tenant_id/RLS | clients, authorization codes, tokens, consents, audit, kill switch, hydrate | none; service path correct |

## Decision: at least 5 modules are app-path write-eligible

Yes — 7 are (category A), and the 5 cleanest were verified
method by method. "Eligible" means the existing split is already
the adapter's split; it does not mean routed, and it does not
mean live-proven.

1. **admission** — `PostgresAdmissionStore.#institution`
   (`modules/admission/postgres-store.js:166`) runs every tenant
   write through `db.withTenant(institutionId)`; the institution
   is the tenant. FORCE RLS tenant policies cover cycles,
   cycle reviewers, required documents, applications, documents,
   reviews and audit (`migrations/0002_rls_tenant_isolation.sql`).
   Kill-switch history and tenantless audit (`institutionId`
   null) already write plain. Write-through derives the
   institution from the cycle record
   (`remaining-snapshot-write-through.js` `attachAdmissionWriteThrough`).
2. **attendance** — `#scope(scopeId)`
   (`modules/attendance/postgres-store.js:160`) wraps routines,
   slots, members, leave, sessions, records and tenant audit;
   FORCE RLS by `scope_id` (`migrations/0002_rls_tenant_isolation.sql`,
   slots/records through their routine/session). Kill-switch
   history and tenantless audit write plain. Write-through
   derives scope from the routine/session record.
3. **automation** — `#tenant(tenantId)`
   (`modules/automation/postgres-store.js:136`) wraps workflows,
   templates (under the author tenant — including platform
   review/install-count updates to a template row, which stay
   scoped to that row's author tenant), installs, runs, run
   steps, quota usage and tenant audit. FORCE RLS by text
   `tenant_id`, templates with author-tenant write policies
   (`migrations/0002_rls_tenant_isolation.sql`). Kill switch and
   tenantless audit write plain.
4. **analytics** — `#tenant(tenantId)`
   (`modules/analytics/postgres-store.js:107`) wraps event
   insert, opt-out set/delete, identity erase and retention
   purge; FORCE RLS on events/opt-outs
   (`migrations/0001_analytics.sql`, `0002_rls_tenant_isolation.sql`).
   There is no cross-tenant read or write method. Kill-switch
   history writes plain. Write-through groups erase/purge
   deletions per tenant before calling the store.
5. **domains** — `#scoped(tenantId)`
   (`modules/domains/postgres-store.js:120`) routes slug claims,
   custom domains and tenant audit through `withTenant` when a
   tenant id is present and falls back to a plain transaction
   for tenantless tombstones — exactly the platform surface.
   FORCE RLS by text `tenant_id`; reserved names and kill switch
   are SELECT-only for the app role
   (`migrations/0002_rls_tenant_isolation.sql`). Caveat for the
   routing wave: slug claim is `ON CONFLICT (slug) DO UPDATE`
   against a global unique; under RLS a slug owned by another
   tenant is invisible, so a racing claim must fail closed
   (policy/unique refusal), never take over — prove that shape
   in the fake-pool test and on live PG before claiming it.

The other two A modules have one extra wrinkle each, still no
refactor: **miniapps** audit appends write plain even for
install events (they stay service-path, like platform audit rows
elsewhere), and **search** owner-document purge and kill-switch
writes are plain cross-tenant service work by design.

## Honest limits

- This is a code audit, not a routing change and not live
  proof. No module above is claimed app-path until it is added
  to `POSTGRES_APP_PATH_MODULES` with the Wave 24/25 fake-pool
  statement tests and a `tools/pg-proof.mjs` run against a real
  server (which still does not exist in this workspace).
- Several A-store helpers fall back to a plain transaction when
  `db.withTenant` is absent. With the tenant module adapter
  `withTenant` is always present and refuses an empty tenant id,
  so a write whose derived tenant context is missing fails
  closed instead of silently downgrading — the routing wave
  must keep that property and test it.
- Hydrate stays whole-store on the service path for all 26, so
  boot still needs the BYPASSRLS connection and still loads
  every tenant into memory. App-path routing scopes runtime
  writes; it does not fix snapshot scale.
- Category D is a statement about the current schema (no
  tenant dimension), not about product shape: if e.g.
  site-builder sites later bind to tenants, that is a schema
  migration plus a re-audit, not a routing flip.
- The classification is guarded by
  `apps/api/src/server/tests/snapshot-module-audit-wave27.test.js`,
  which recounts this table against `POSTGRES_SNAPSHOT_MODULES`
  and re-checks the withTenant/FORCE-RLS evidence for category
  A/B and the no-tenant evidence for category D, so the document
  cannot silently drift from the code.
