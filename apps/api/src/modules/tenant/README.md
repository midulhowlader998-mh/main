# Tenant module — tenants, slugs, membership, isolation

Multi-tenancy core: tenant creation under a unique subdomain slug, a
status state machine, role-based membership inside each tenant, host
resolution, and tenant-scoped export. TypeScript ESM with explicit `.ts`
import specifiers (the same convention as the identity module), zero
runtime dependencies, Node built-in test runner.

Run: `node --test tenant.test.ts migrations.test.ts postgres-repository.test.ts`
(or `npm test` in this directory).

## What exists

| File | Purpose |
|---|---|
| `types.ts` | `Tenant`, `Membership`, kinds (12), status machine, roles/permissions, repository port, config |
| `service.ts` | `TenantService`: create/list/get, transitions, settings, members, context switch, host resolution, export |
| `slug.ts` | Slug rule (3–40 chars), reserved system subdomains, confusable/look-alike rejection, host-label parsing |
| `routes.ts` | Framework-agnostic route table: 18 routes under `/api/v1/tenants`; activate/suspension declare dotted platform permissions, the rest `authenticated` |
| `memory-repository.ts` | In-memory `TenantRepository` (clones in/out) for tests and local development |
| `postgres-repository.ts` | PostgreSQL `TenantRepository` over packages/db: `withTenant` RLS context for tenant-known ops, pre-context slug/account/invite lookups plain, DB backstops mapped to port errors |
| `migrations/0002_tenant_invites.sql` | Invite table 0001 lacked (SEC-11): one-pending partial unique index + tenant RLS |
| `errors.ts` | 20 stable error codes with HTTP status and English/Bangla messages |
| `index.ts` | Public exports |
| `tenant.test.ts` | 23 tests: kinds, reserved slugs, isolation, state machine, suspension, quota, escalation, last owner, context revalidation, settings, host routing, export, routes, blank account ids |

Behaviour that is implemented and test-covered:

- A tenant starts as `draft` with its creator as `owner`;
  `draft -> pending_review -> active`, suspension preserves all data and
  memberships, reactivation restores the pre-suspension status, `closed`
  is terminal. Invalid transitions are rejected (`INVALID_TRANSITION`).
- Isolation: a non-member gets `TENANT_NOT_FOUND`, exactly like a missing
  tenant — existence is never leaked across the boundary. Context
  switching revalidates membership and status on every switch.
- Membership: one role per account per tenant
  (`owner`/`admin`/`manager`/`member`/`viewer`, least-privilege
  permission sets), no self-escalation, nobody grants above their own
  rank, the last owner cannot be removed or demoted, blank account ids
  are rejected. Joining is invite-accept only (SEC-11): `inviteMember`
  creates no membership; the invited account must accept for itself,
  invites expire (default 7 days) and can be declined/revoked, and
  acceptance re-checks quota, tenant status and the inviter's rank.
- Slugs: reserved system panels (`student`, `ops`, `api`, …),
  confusable folds (`adm1n`), one-edit neighbours (`admln`) and
  impersonating hyphen tokens (`official-school`) are refused
  (`NAME_RESERVED`); a taken slug is `SUBDOMAIN_TAKEN`.
- Host resolution: system labels route to system panels, known tenant
  labels resolve to that tenant, unknown/foreign/nested hosts get
  `HOST_NOT_FOUND` and no tenant data.
- Export contains only the caller's own tenant and its members.
- SEC-11: review activation (`platform.tenant.review`) and
  suspension/reactivation (`platform.tenant.suspend`) are platform
  decisions — a tenant owner/admin cannot activate or un-suspend
  their own tenant, and mutations stop while suspended. `maxMembers`
  comes from the owner's plan (`planLimits` port) or server config;
  a client-supplied value is refused. Tenant creation is quota-bound
  per account (default 5 owned tenants, plan-overridable).

## Honest limits — what does not exist yet

- **PostgreSQL adapter exists, live server not proven.**
  `postgres-repository.ts` implements `TenantRepository` over packages/db
  (slug/member/quota/last-owner/invite backstops mapped to port errors;
  verified over a recording fake pool, 6 tests), and
  `migrations/0002_tenant_invites.sql` adds the invite table 0001 lacked.
  No live PostgreSQL exists in this environment, and the wired server
  still uses the in-memory repository until the coordinator swaps it, so
  a restart still loses tenants today. Creation atomicity (tenant +
  owner membership in one transaction) is a service/port change, not
  something the adapter alone can do: `createTenant` still writes them
  as two calls.
- **Server wiring lives outside this module.** `tenantRoutes()` is only a
  route table; this module does not bind it to HTTP, authenticate
  sessions, or apply rate limits. The host server
  (`apps/api/src/server/wiring.js`, owned by the coordinator) currently
  mounts these routes over the in-memory repository, so the HTTP path
  exists but inherits the in-memory limit above. Nothing in this module
  proves a production deployment.
- **Host wiring must supply the platform grants.** Activate/suspension
  routes read `ctx.platformPermissions`, which the host must derive
  from the session + RBAC on every request (never from the body), and
  the RBAC catalog needs a `platform.tenant.review` grant. The invite
  route (`POST /:id/members`, 202) must not mirror any role grant —
  mirroring belongs to invite acceptance. Until the coordinator wires
  that, these paths are service-proven, not live-proven.
- **Creation is not atomic.** `createTenant` checks slug availability,
  then inserts the tenant and the owner membership as separate writes:
  a failure between them leaves a tenant without an owner, and two
  concurrent creates with the same slug can both pass the availability
  check (there is no unique constraint behind the in-memory store).
  The same check-then-write shape applies to member duplicate/quota
  checks under concurrency.
- **Smaller gaps:** an invalid `locale` in `createTenant` silently falls
  back to `"bn"` instead of a validation error; `checkSlugAvailable`
  and `resolveHost` have no routes; settings updates do not re-check
  tenant status, so a suspended or closed tenant's settings can still be
  changed by a permitted member.

Customers 0, revenue 0, pilot 0. Nothing here is a claim of production
readiness.
