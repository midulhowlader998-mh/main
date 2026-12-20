# RBAC — roles, permission matrix, tenant + platform scopes

Deny-by-default role-based access control for the whole platform. Access only
ever comes from an **active role assignment in the exact scope** — there are
no wildcards, no direct per-user permission grants, and no implicit
inheritance resolved at runtime (the matrix is explicit sets).

## Two strictly separated scopes

| Scope | Meaning | Assignment |
|---|---|---|
| `platform` | operates the whole platform | `tenantId = null` |
| `tenant` | operates inside exactly one tenant | carries that `tenantId`, grants nothing elsewhere |

A platform permission **never** satisfies a tenant check and vice versa — not
even for `platform_super_admin` or `tenant_owner`. Platform staff therefore
cannot read tenant data through RBAC alone, and a tenant owner cannot touch
platform operations. Permission codes are scope-prefixed (`platform.*` /
`tenant.*`) so the separation shows in every log line and is enforced again
by a SQL trigger in the migration.

## Matrix (70 permissions: 24 platform + 46 tenant; 9 system roles, 197 grants)

| Role | Scope | Permissions | Notes |
|---|---|---|---|
| `platform_super_admin` | platform | 24 | every platform permission |
| `platform_ops` | platform | 13 | no role assignment, config, kill-switch, refund, tenant delete, money operation (wallet/payment read only) |
| `platform_support` | platform | 5 | support desk only |
| `platform_auditor` | platform | 8 | read/export only |
| `tenant_owner` | tenant | 46 | every tenant permission |
| `tenant_admin` | tenant | 44 | no `tenant.billing.manage`, no `tenant.data.delete` |
| `tenant_manager` | tenant | 28 | members + resources + selling + education staff (`tenant.exam.manage`, `tenant.attendance.write`, `tenant.fees.collect`, `tenant.admission.review`), cannot assign roles |
| `tenant_member` | tenant | 18 | own wallet/billing/payments, student codes (`tenant.exam.attempt`, `tenant.attendance.self`), cannot sell |
| `tenant_viewer` | tenant | 11 | read-only, incl. own money/education records |

Full matrix: `permissionMatrix()` in `catalog.js`, `GET /rbac/matrix`, and the
seed in `migrations/0001_rbac.sql` (a test asserts seed == code matrix).

**Custom roles** are tenant-scoped only, created per tenant (same code in two
tenants = two unrelated roles). They may only contain tenant permissions that
are marked delegatable: sensitive system-only powers (`tenant.rbac.assign`,
`tenant.billing.manage`, `tenant.data.delete`, `tenant.integration.manage`,
…) can never be put in a custom role. Wave 11 money codes: self-service
`tenant.wallet.*` / `tenant.billing.write|sell` / `tenant.payment.*` are
tenant-scoped; operating powers (`platform.wallet.operate`,
`platform.wallet.points`, `platform.payment.operate`,
`platform.billing.refund`) are platform-scoped, sensitive and
non-delegatable, so no tenant role — owner included — can execute its own
payout, confirm its own top-up, mint points or refund itself. Wave 12 education codes: `tenant.institution.*`, `tenant.exam.*`,
`tenant.attendance.*`, `tenant.fees.*`, `tenant.admission.*` — staff
codes (`exam.manage`, `attendance.write`, `fees.collect`,
`admission.review`) are delegatable for teacher/accountant/reviewer
custom roles; the `*.manage` powers are sensitive, non-delegatable,
owner/admin only. Reserved codes (`admin`, `owner`,
system codes, …) are refused. Editing a custom role bumps its version and
immediately changes every assignee — the new set must still pass the subset
rule below. Deleting a role with active assignments is refused.

## Deny-by-default checks

`can(userId, permission, {tenantId})`, `assertCan(...)` (throws
`PERMISSION_DENIED` 403) and `explain(...)` returning a machine-readable
reason: `granted`, `unknown_permission`, `module_disabled`,
`tenant_required`, `expired`, `scope_mismatch` (would be granted in another
scope/tenant), `not_granted`. Unknown permissions, expired/revoked
assignments, cross-tenant assignments and a disabled module all deny.
`explain` is an internal/admin surface; the HTTP route only ever returns the
caller's **own** decision, so it cannot be used as a permission oracle.

## Delegation limits (privilege-escalation defences)

`assignRole` enforces all of:

- actor needs `<scope>.rbac.assign` in the **same scope and tenant**;
- the granted role's permissions must be a **subset of the actor's own**
  effective permissions there (a tenant admin cannot mint a tenant owner;
  the error lists the exceeding permissions);
- **no self-assignment**;
- **bounded delegation depth** (`maxDelegationDepth`, default 3; bootstrap
  grants are depth 0) so assign-power cannot be replicated down an endless
  chain of admins;
- a **delegatable** grant (`canDelegate: true`) requires a delegatable actor
  assignment, must expire within **90 days**, and may not outlive the actor
  assignment it derives from. Ordinary assignments may expire up to 365 days;
- **no grant outlives its source** (Wave9): a temporary admin can only grant
  roles expiring no later than their own assignment, and a permanent grant
  (`expiresAt: null`) requires a permanent granting assignment — likewise a
  temporary admin cannot expand a custom role (a permanent grant to its
  assignees), only shrink/rename it;
- **one covering assignment, never the union** (SEC-05/Wave11): the grant
  derives from a single actor assignment holding `rbac.assign` *and* every
  permission of the granted role for the grant's whole lifetime. A
  permanent `tenant_admin` plus a 1-day `tenant_owner` therefore cannot
  mint a permanent owner — only an owner grant ending within that day.

Revocation needs `<scope>.rbac.revoke` in the same scope/tenant (or is a
self-revoke), requires a reason, is idempotent, and the **last active
`tenant_owner` / `platform_super_admin` cannot be revoked** — assign a
successor first, so a tenant/platform is never orphaned. Since Wave11
(SEC-05) a non-self revoke additionally needs **equal-or-higher rank**:
one actor assignment holding `rbac.revoke` and every permission of the
target assignment, covering the target's whole lifetime — a tenant admin
cannot revoke the tenant owner, and a temporary owner/admin cannot revoke
a permanent assignment.

**Bootstrap** (`bootstrapPlatformSuperAdmin`, `bootstrapTenantOwner`) is
host-only, never routed, reason-required, and only works while no active
holder exists in that scope/tenant — first setup and break-glass recovery
after an expiry lapse, never a second root beside a live one.

## Audit hooks

Every mutation and every `assertCan` denial emits an event (`role_assigned`,
`role_revoked`, `custom_role_created/updated/deleted`, `bootstrap_granted`,
`permission_denied`, `kill_switch_changed`) to the internal log and the
optional `onAudit` hook. The hook runs **before** the mutation commits:
if it throws, the change is aborted (`AUDIT_HOOK_FAILED`) instead of silently
losing the record. The one exception is `permission_denied` — the denial
stands even if the hook fails. Denial auditing can be turned off with
`auditDenials: false` (not recommended). The SQL audit table is append-only
(update/delete raise).

**Bounded memory (Wave 23).** The in-memory log retains the newest
`auditLogMaxEntries` events (default 10,000); retained entries are never
mutated or reordered — rotation removes only the oldest prefix, in
emission order. With `onAuditArchive(entries)` the prefix is handed to
the host sink first and only acceptance removes it (a throwing sink
aborts the mutation, `AUDIT_ARCHIVE_FAILED`, log untouched); without a
sink it is truncated and counted as dropped — in PostgreSQL wiring the
append-only `rbac_audit_log` table is the archive, so nothing durable
is lost. `auditLogStats()` reports retained/total/archived/dropped and
the policy. Hydrate loads only the newest window plus the durable
total and the latest `kill_switch_changed` event per flag, so rotation
can never lose kill-switch state across a restart. Kill-switch history
is likewise capped (`maxHistory`, default 10,000, drops counted).

## Kill-switch

Flags `module`, `roleAssignment`, `customRoles` (actor + reason required to
disable, audited). `module` off is **fail-closed**: every check denies and no
new assignments/custom-role changes are accepted. Revocation is **never**
gated (de-escalation must always work; its authority check ignores the
switch), and toggling is host-level, deliberately not gated by an RBAC check
inside this module — with the module off every check denies, so the switch
could otherwise never be turned back on. The host must gate the call itself
(`platform.kill_switch.toggle` while on, break-glass procedure while off).
Bootstrap is likewise not kill-switch gated, for recovery.

## Routes

Framework-agnostic `createRbacRoutes(service)`; `actorId` comes from the host
session context only — a body `actorId`/`userId` is never trusted for the
caller. `GET /rbac/matrix`, `GET /rbac/me/effective`, `POST /rbac/check`
(self only), `GET|POST /rbac/assignments`, `DELETE /rbac/assignments/:id`,
`GET|POST /rbac/custom-roles`, `PATCH|DELETE /rbac/custom-roles/:code`.
Bootstrap and kill-switch are not routed (403).

## Host membership sync (Wave 10)

`syncTenantMembership({ tenantId, userId, roleCode, actorId, reason, force })`
is host-only (never routed), like bootstrap. The tenant module owns who
belongs to a tenant with which system role; the server wiring mirrors
each create/add/role-change/remove through this method so RBAC and
tenant membership cannot diverge. Idempotent; custom-role assignments
survive a system-role change but are revoked with the member
(`roleCode: null`), so re-joining cannot resurrect old grants. Not
kill-switch gated (the mirror must stay correct while checks deny).
Syncing away the last `tenant_owner` is refused unless `force` — the
wiring passes `force` only after the tenant module enforced its own
LAST_OWNER rule. In the wired server, direct HTTP assignment/revocation
of tenant system roles is refused (409 `TENANT_ROLE_VIA_MEMBERSHIP`);
custom roles are assigned over HTTP to tenant members only.

## Honest limitations

- **PostgreSQL persistence exists beside the in-memory store.**
  `postgres-store.js` (`PostgresRbacStore`) persists assignments, tenant
  custom roles and audit events over a packages/db adapter and
  `hydrate()` loads an `RbacStore` the synchronous service can decide
  with; `migrations/0002_rbac_pg_adapter.sql` lets a deleted custom role
  leave assignment history (`role_id` SET NULL). Verified over a
  recording fake pool (`tests/postgres-store.test.js`, 10 tests), NOT a
  live PostgreSQL. Honest scope: the service is still synchronous
  in-memory, so wiring every mutation through to these writes (or
  making the service async) remains host/coordinator work -- the live
  service is not database-backed yet.
- **No ABAC / row-level rules.** RBAC answers "may this role do X in this
  tenant"; ownership checks ("only your own posts") belong to each module,
  on top of these checks.
- **No caching layer.** Checks read the store directly; a production adapter
  that caches effective permissions must invalidate on assignment/custom-role
  change and on kill-switch toggle, or revocation will lag.
- The host app owns authentication, session actor ids, tenant existence, and
  gating the host-only bootstrap/kill-switch calls.
- Custom-role permission changes apply to assignees immediately (no staged
  rollout / approval workflow).

## Layout

| File | Purpose |
|---|---|
| `catalog.js` | permission catalog, system matrix, invariants, `permissionMatrix()` |
| `service.js` | `RbacService`: checks, assign/revoke, custom roles, bootstrap, audit, kill-switch |
| `routes.js` | framework-agnostic HTTP handler |
| `validation.js` | ids, expiry bounds, custom-role code/permission rules |
| `kill-switch.js`, `errors.js`, `store.js` | flags; stable error codes; in-memory store |
| `postgres-store.js` | PostgreSQL persistence over packages/db: assignment/custom-role/audit writes + `hydrate()` |
| `migrations/` | PostgreSQL up/down (`rbac_*` tables, matrix seed, 0002 deleted-role history) |
| `tests/` | `node --test` suites (service + postgres-store fake-pool tests) |

## Run tests

```sh
node --test tests/*.test.js   # or: npm test
```
