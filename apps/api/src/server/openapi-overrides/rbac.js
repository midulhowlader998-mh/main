/**
 * rbac OpenAPI schema overrides (16 operations — every rbac route;
 * Wave 30 base 10, steps 31-35 added the 4 permission-matrix
 * operations and platform-gated the matrix read; steps 26-30 added
 * the me/roles + me/landing self views, lifecycle-guarded
 * assignment with host oracles, and mandatory expectedVersion on
 * custom-role PATCH).
 * Provenance/honesty rules are in the aggregator header,
 * ../openapi-overrides.js. Merged there with duplicate-key detection
 * — a key naming a route that no longer exists still fails
 * generation loudly (SPEC_DRIFT).
 *
 * Read from modules/rbac routes.js + service.js (explain,
 * effectivePermissions, matrix, listAssignments, assignRole,
 * revokeRole, custom-role CRUD) + catalog.js (permission/role
 * shapes) + validation.js (id/reason/expiry/custom-role bounds) +
 * kill-switch.js, and wiring.js rbacRoute adapters (tenantId
 * defaulting from the bound context, tenant system roles refused
 * with 409 TENANT_ROLE_VIA_MEMBERSHIP, custom-role target must be a
 * tenant member). Bootstrap and kill-switch toggling are host-only
 * and deliberately not routed. The actor is always the session
 * account; a body actorId is ignored.
 */
import {
  arr,
  bool,
  dateTime,
  enumOf,
  err,
  int,
  jsonBody,
  nullableDateTime,
  nullableStr,
  obj,
  ok,
  queryParam,
  str,
} from "./helpers.js";

const scopeField = enumOf(["platform", "tenant"]);
const permissionCode = str({
  description: "Dotted permission code from the catalog (platform.* / tenant.*); scopes never satisfy each other.",
});
const idField = (description) => str({
  minLength: 1, maxLength: 128,
  description: description ??
    "Id string, 1-128 chars, no whitespace/control characters (400 INVALID_ID otherwise).",
});
const reasonField = str({
  minLength: 3, maxLength: 500,
  description: "Trimmed before storing; 3-500 chars (400 INVALID_REASON otherwise).",
});
const tenantIdQuery = (description) => queryParam(
  "tenantId", { type: "string" },
  description ??
    "Tenant to scope to; defaults to the session-bound tenant when omitted (except scope=platform).",
);

const catalogPermission = obj(
  ["code", "scope", "description", "sensitive", "delegatable"],
  {
    code: permissionCode,
    scope: scopeField,
    description: str(),
    sensitive: bool(),
    delegatable: bool({
      description: "False means the permission may only come from a system role, never a tenant custom role.",
    }),
  },
);
const catalogRole = obj(
  ["code", "scope", "description", "system", "permissions"],
  {
    code: str(), scope: scopeField, description: str(),
    system: { const: true },
    permissions: arr(permissionCode),
  },
);
const customRole = obj(
  ["code", "name", "scope", "tenantId", "system", "permissions",
   "version", "createdBy", "createdAt", "updatedAt"],
  {
    code: str({ pattern: "^[a-z][a-z0-9_]{2,39}$" }),
    name: str({ minLength: 2, maxLength: 80 }),
    scope: { const: "tenant" },
    tenantId: str(),
    system: { const: false },
    permissions: arr(permissionCode, {
      description: "Sorted, unique, tenant-scope delegatable codes only.",
    }),
    version: int({ minimum: 1, description: "Bumped on every update." }),
    createdBy: str(),
    createdAt: dateTime(), updatedAt: dateTime(),
  },
);
const assignment = obj(
  ["id", "userId", "roleCode", "scope", "tenantId", "grantedBy",
   "canDelegate", "delegationDepth", "expiresAt", "createdAt",
   "revokedAt", "revokeReason", "active"],
  {
    id: str(), userId: str(), roleCode: str(),
    scope: scopeField,
    tenantId: nullableStr({ description: "Null for platform-scope assignments." }),
    grantedBy: str(),
    canDelegate: bool(),
    delegationDepth: int({ minimum: 0 }),
    expiresAt: nullableDateTime(),
    createdAt: dateTime(),
    revokedAt: nullableDateTime(),
    revokeReason: nullableStr(),
    active: bool({ description: "Not revoked and not expired at read time." }),
  },
);

// Steps 26-30 self-view role descriptor (roles/landing.js
// describeAssignment): one ACTIVE assignment of the caller.
// roleMissing marks a custom-role assignment whose role was deleted
// — it grants nothing, has no destination, and never wins landing.
const myRole = obj(
  ["assignmentId", "roleCode", "scope", "tenantId", "system",
   "roleMissing", "rank", "destination", "labels", "expiresAt"],
  {
    assignmentId: str(), roleCode: str(), scope: scopeField,
    tenantId: nullableStr({ description: "Null for platform-scope assignments." }),
    system: bool(), roleMissing: bool(),
    rank: int({ description: "Landing rank (tenant owner 40 … viewer 0, custom 15; -1 when roleMissing)." }),
    destination: nullableStr({
      description: "Destination screen key (platform-admin, tenant-admin, tenant-home, …); null when roleMissing.",
    }),
    labels: obj(["bn", "en"], { bn: str(), en: str() }),
    expiresAt: nullableDateTime(),
  },
);

const matrixGrid = (exported) => obj(
  ["format", "scope", "tenantId", "version", "permissions", "roles",
   "counts", "etag", ...(exported ? ["exportFormat"] : [])],
  {
    format: { const: "permission-matrix/v1" },
    ...(exported
      ? { exportFormat: { const: "permission-matrix-export/v1" } } : {}),
    scope: scopeField,
    tenantId: nullableStr({ description: "Null for platform scope." }),
    version: int({ minimum: 1, description: "Per-scope/tenant matrix version; bumped by every applied cell edit." }),
    permissions: arr(obj(
      ["code", "scope", "sensitive", "delegatable", "labelEn", "labelBn"],
      {
        code: permissionCode, scope: scopeField,
        sensitive: bool(), delegatable: bool(),
        labelEn: str(), labelBn: str(),
      })),
    roles: arr(obj(
      ["roleCode", "system", "permissions", "cells", "grantCount"],
      {
        roleCode: str(), system: bool(),
        permissions: arr(permissionCode),
        cells: arr(bool(), {
          description: "One boolean per permissions column, same order; true only for an explicit grant (default-deny, no wildcards/inheritance).",
        }),
        grantCount: int({ minimum: 0 }),
      })),
    counts: obj(
      ["permissions", "roles", "systemRoles", "customRoles", "grants"],
      {
        permissions: int({ minimum: 0 }), roles: int({ minimum: 0 }),
        systemRoles: int({ minimum: 0 }),
        customRoles: int({ minimum: 0 }), grants: int({ minimum: 0 }),
      }),
    etag: str({ pattern: "^sha256:[0-9a-f]{64}$" }),
  });
const matrixScopeParams = [
  queryParam("scope", { type: "string" },
    "platform or tenant; defaults to tenant. Anything else is 400 INVALID_SCOPE."),
  tenantIdQuery("Tenant for tenant scope; defaults to the session-bound tenant. Platform scope must not carry one (403 SCOPE_MISMATCH)."),
];

export const RBAC_OVERRIDES = Object.freeze({
  "GET /api/v1/rbac/matrix": {
    summary: "Permission/role matrix (plus a tenant's custom roles when named)",
    parameters: [queryParam("tenantId", { type: "string" },
      "Optional. Without it, this is the platform matrix and platform.rbac.read is required. With it, tenant.rbac.read in that tenant is required and its customRoles are included; no bound-tenant defaulting on this route.")],
    responses: {
      "200": ok("System scopes, permissions and roles (explicit sets, no inheritance, no wildcards). Returned even while the rbac kill switch is off; checks deny, the catalog still reads.",
        obj(["scopes", "permissions", "roles"], {
          scopes: arr(scopeField),
          permissions: arr(catalogPermission),
          roles: arr(catalogRole),
          customRoles: arr(customRole, {
            description: "Present only when tenantId was supplied.",
          }),
        })),
      "403": err("403 PERMISSION_DENIED — platform matrix without platform.rbac.read, or tenantId supplied without tenant.rbac.read in that tenant (or module kill switch off)."),
    },
  },

  "GET /api/v1/rbac/permission-matrix": {
    summary: "Guarded permission-matrix grid (steps 31-35)",
    parameters: matrixScopeParams,
    responses: {
      "200": ok("The grid enforcement decides with: explicit grants only, no user/assignment/creator fields. Platform scope needs platform.rbac.read; tenant scope needs tenant.rbac.read in that exact tenant.",
        matrixGrid(false)),
      "400": err("400 INVALID_SCOPE, or TENANT_REQUIRED (tenant scope with no tenantId and no bound tenant)."),
      "403": err("403 PERMISSION_DENIED (scope read permission missing) or SCOPE_MISMATCH (platform scope carrying a tenantId)."),
    },
  },

  "GET /api/v1/rbac/permission-matrix/export": {
    summary: "Audited permission-matrix export (steps 31-35)",
    parameters: matrixScopeParams,
    responses: {
      "200": ok("Same guarded grid plus exportFormat. The export is audited before it leaves; a failing audit hook fails the export (500 AUDIT_HOOK_FAILED) — an unaudited sensitive read never ships. Declared rate limit: 30/hour per IP and per account.",
        matrixGrid(true)),
      "400": err("400 INVALID_SCOPE, or TENANT_REQUIRED."),
      "403": err("403 PERMISSION_DENIED or SCOPE_MISMATCH, as the grid view."),
      "429": err("429 RATE_LIMITED — declared export bucket (30/hour IP + account)."),
      "500": err("500 AUDIT_HOOK_FAILED — the audit sink refused; no grid was returned."),
    },
  },

  "GET /api/v1/rbac/permission-matrix/cell": {
    summary: "One guarded matrix cell (steps 31-35)",
    parameters: [
      ...matrixScopeParams,
      queryParam("roleCode", { type: "string" },
        "System role code, or a custom role of the named tenant.", true),
      queryParam("permission", { type: "string" },
        "Permission code of the requested scope.", true),
    ],
    responses: {
      "200": ok("Whether the role explicitly grants the permission; a known pair with no grant is granted:false (default-deny).",
        obj(["scope", "tenantId", "roleCode", "permission", "granted",
             "version", "etag"],
          {
            scope: scopeField, tenantId: nullableStr(),
            roleCode: str(), permission: permissionCode,
            granted: bool(), version: int({ minimum: 1 }),
            etag: str({ pattern: "^sha256:[0-9a-f]{64}$" }),
          })),
      "400": err("400 INVALID_SCOPE, TENANT_REQUIRED, or UNKNOWN_PERMISSION (unknown code is an error, never a silent false)."),
      "403": err("403 PERMISSION_DENIED or SCOPE_MISMATCH, as the grid view."),
      "404": err("404 ROLE_NOT_FOUND — no such role in the scope/tenant."),
    },
  },

  "POST /api/v1/rbac/permission-matrix/cells": {
    summary: "Grant/revoke one permission cell on a tenant custom role (steps 31-35)",
    requestBody: jsonBody({
      type: "object",
      required: ["roleCode", "permission", "action", "reason"],
      properties: {
        tenantId: idField("Tenant owning the custom role; defaults to the session-bound tenant."),
        roleCode: str({ description: "Tenant custom role code. System roles are immutable here (403 SYSTEM_ROLE_IMMUTABLE)." }),
        permission: permissionCode,
        action: enumOf(["grant", "revoke"]),
        reason: reasonField,
        expectedVersion: int({ minimum: 1, description: "Optional optimistic-concurrency guard; a stale version on a real change is 409 MATRIX_VERSION_CONFLICT. Idempotent no-ops answer changed:false even when stale." }),
      },
    }, "Needs tenant.rbac.custom.update plus equal-or-higher: the actor must hold the role's whole current set (and the granted cell), and a grant needs ONE permanent actor assignment covering the whole resulting set. Declared rate limit: 120/hour per IP and per account."),
    responses: {
      "200": ok("The applied (or idempotent no-op) cell change with the role's resulting set and the new matrix version/etag.",
        obj(["changed", "tenantId", "roleCode", "permission",
             "permissions", "version", "etag"],
          {
            changed: bool(), tenantId: str(), roleCode: str(),
            permission: permissionCode,
            permissions: arr(permissionCode),
            version: int({ minimum: 1 }),
            etag: str({ pattern: "^sha256:[0-9a-f]{64}$" }),
          })),
      "400": err("400 INVALID_ACTION, INVALID_ID, INVALID_REASON, or UNKNOWN_PERMISSION."),
      "403": err("403 PERMISSION_DENIED, SYSTEM_ROLE_IMMUTABLE, SCOPE_MISMATCH (platform permission on a tenant role), PERMISSION_NOT_DELEGATABLE, DELEGATION_EXCEEDS_ACTOR, or DELEGATION_LIMIT (no single permanent covering assignment)."),
      "404": err("404 ROLE_NOT_FOUND — another tenant's custom role reads as not found."),
      "409": err("409 MATRIX_VERSION_CONFLICT (stale expectedVersion) or MATRIX_EMPTY_ROLE (revoking the last permission; delete the role instead)."),
      "429": err("429 RATE_LIMITED — declared cell-edit bucket (120/hour IP + account)."),
      "500": err("500 AUDIT_HOOK_FAILED — the change was rolled back; no unaudited edit stands."),
      "503": err("503 MODULE_DISABLED — rbac customRoles kill switch off."),
    },
  },

  "GET /api/v1/rbac/me/effective": {
    summary: "Caller's own effective permissions in one scope",
    parameters: [
      queryParam("scope", { type: "string" },
        "platform or tenant; defaults to tenant. Anything else is 400 INVALID_SCOPE."),
      tenantIdQuery("Tenant for tenant scope; defaults to the session-bound tenant. Echoed as sent for platform scope but ignored there."),
    ],
    responses: {
      "200": ok("Sorted effective permission codes from active assignments. An empty list (not an error) while the module kill switch is off — checks fail closed.",
        obj(["userId", "scope", "tenantId", "permissions"], {
          userId: str({ description: "The session account; never body/query supplied." }),
          scope: scopeField,
          tenantId: nullableStr(),
          permissions: arr(permissionCode),
        })),
      "400": err("400 INVALID_SCOPE, or TENANT_REQUIRED (tenant scope with no tenantId and no bound tenant)."),
    },
  },

  "GET /api/v1/rbac/me/roles": {
    summary: "Caller's own active roles, grouped (self only, steps 26-30)",
    responses: {
      "200": ok("Active assignments only (expired/revoked never appear): platform roles, then tenant roles grouped per tenant, each group rank-ordered. Self only — no userId is read, another user's roles would be an authority oracle.",
        obj(["userId", "roles"], {
          userId: str({ description: "The session account; never query supplied." }),
          roles: obj(["userId", "platform", "tenants"], {
            userId: str(),
            platform: arr(myRole),
            tenants: arr(obj(["tenantId", "roles"], {
              tenantId: str(), roles: arr(myRole),
            })),
          }),
        })),
    },
  },

  "GET /api/v1/rbac/me/landing": {
    summary: "Caller's own post-login landing decision (self only, steps 26-30)",
    parameters: [queryParam("tenantId", { type: "string" },
      "Optional. Named: highest-ranked usable role in that tenant, or onboarding/no_active_role_in_tenant — never a silent fallback to another tenant. Omitted: the global decision (platform screen, else single tenant, else choose-workspace picker, else onboarding). No bound-tenant defaulting on this route.")],
    responses: {
      "200": ok("The deterministic destination the host renders; choices lists the alternatives in the same order. While the rbac kill switch is off the destination is service-unavailable (reason module_disabled), never an admin screen.",
        obj(["userId", "landing"], {
          userId: str({ description: "The session account; never query supplied." }),
          landing: obj(
            ["userId", "destination", "reason", "tenantId", "role", "choices"],
            {
              userId: str(),
              destination: str({
                description: "Screen key: platform-admin/ops/support/audit, tenant-admin/manage/home/view, choose-workspace, onboarding or service-unavailable.",
              }),
              reason: enumOf([
                "tenant_role", "platform_role", "single_tenant",
                "multiple_tenants", "no_active_role",
                "no_active_role_in_tenant", "module_disabled",
              ]),
              tenantId: nullableStr(),
              role: { oneOf: [myRole, { type: "null" }] },
              choices: arr(myRole),
            }),
        })),
    },
  },

  "POST /api/v1/rbac/check": {
    summary: "Check the caller's own permission decision (self only)",
    requestBody: jsonBody({
      type: "object",
      properties: {
        permission: permissionCode,
        tenantId: idField("Tenant for a tenant-scope permission; defaults to the session-bound tenant. Ignored for platform permissions."),
      },
    }, "Self-check only — checking others would be a permission oracle, so no userId field is read. An unknown/missing permission is a 200 denial (reason unknown_permission), never an error."),
    responses: {
      "200": ok("The decision with its machine-readable reason.",
        obj(["allowed", "userId", "tenantId", "viaRoles", "reason"], {
          allowed: bool(),
          userId: str(),
          permission: {
            description: "Echoed as sent; absent when the request omitted it.",
          },
          tenantId: nullableStr(),
          viaRoles: arr(str(), { description: "Role codes granting it; empty when denied." }),
          reason: enumOf([
            "granted", "unknown_permission", "module_disabled",
            "tenant_required", "expired", "scope_mismatch", "not_granted",
          ]),
        })),
    },
  },

  "GET /api/v1/rbac/assignments": {
    summary: "List role assignments (needs <scope>.rbac.read)",
    parameters: [
      queryParam("scope", { type: "string" },
        "platform or tenant; defaults to tenant. Anything else is 400 INVALID_SCOPE."),
      tenantIdQuery(),
      queryParam("userId", { type: "string" }, "Optional exact user filter."),
      queryParam("activeOnly", { type: "string" },
        "Only exact \"true\" filters to active (not revoked/expired) assignments; anything else lists all."),
    ],
    responses: {
      "200": ok("Assignments in the scope (platform scope lists platform assignments; tenant scope only that tenant's), unpaginated.",
        obj(["assignments"], { assignments: arr(assignment) })),
      "400": err("400 INVALID_SCOPE."),
      "403": err("403 PERMISSION_DENIED — <scope>.rbac.read required in that scope/tenant (tenant scope without a tenantId denies as tenant_required)."),
    },
  },

  "POST /api/v1/rbac/assignments": {
    summary: "Assign a platform or tenant custom role (tenant system roles go via membership)",
    requestBody: jsonBody({
      type: "object",
      required: ["userId", "roleCode"],
      properties: {
        userId: idField("Account receiving the role; must already be a member of the tenant for tenant custom roles (422 TARGET_NOT_TENANT_MEMBER). Self-assignment is 403."),
        roleCode: idField("Platform system role code, or a custom role code of the tenant. Tenant system roles (tenant_owner/admin/manager/member/viewer) are refused 409 TENANT_ROLE_VIA_MEMBERSHIP — membership endpoints own those."),
        tenantId: idField("Required for tenant custom roles; defaults to the bound tenant unless roleCode starts with platform_. A platform role carrying a tenantId is 403 SCOPE_MISMATCH."),
        expiresAt: {
          description:
            "Optional ISO date-time string or epoch-ms number; must be future, at most 365 days out (90 when canDelegate). Absent/null is a permanent grant, which needs a permanent granting assignment. Invalid is 400 INVALID_EXPIRY.",
        },
        canDelegate: bool({
          description: "Coerced with Boolean(). A delegatable grant must expire within 90 days and derive from a delegatable actor assignment.",
        }),
        reason: reasonField,
      },
    }, "Delegation limits: the role's permissions must be a subset of the actor's, derived from ONE actor assignment holding rbac.assign plus the full role for the grant's whole lifetime (no union, no outliving the grantor, bounded depth)."),
    responses: {
      "201": ok("The new active assignment.", assignment),
      "400": err("400 INVALID_ID, INVALID_REASON, INVALID_EXPIRY or TENANT_REQUIRED."),
      "403": err("403 PERMISSION_DENIED (no <scope>.rbac.assign), SELF_ASSIGNMENT_FORBIDDEN, SCOPE_MISMATCH, DELEGATION_EXCEEDS_ACTOR or DELEGATION_LIMIT."),
      "404": err("404 ROLE_NOT_FOUND — unknown role, or a custom role of another tenant (indistinguishable)."),
      "409": err("409 ASSIGNMENT_CONFLICT (already holds the active role) or TENANT_ROLE_VIA_MEMBERSHIP."),
      "422": err("422 TARGET_NOT_TENANT_MEMBER — custom-role grants require tenant membership first (host membership oracle, steps 26-30); or ACCOUNT_NOT_FOUND — a platform grant's target account does not exist or is closed (host account oracle). Authority is checked before either oracle, so unauthorized callers cannot probe membership/existence."),
      "503": err("503 MODULE_DISABLED — module or roleAssignment kill switch off; or MEMBERSHIP_CHECK_FAILED / ACCOUNT_CHECK_FAILED — the host oracle itself failed and nothing was assigned (fail-closed)."),
    },
  },

  "DELETE /api/v1/rbac/assignments/:id": {
    summary: "Revoke a role assignment (or your own; never kill-switch gated)",
    parameters: [queryParam("reason", { type: "string" },
      "Alternative to the body reason (body wins when present). One of the two is required.")],
    requestBody: jsonBody({
      type: "object",
      properties: { reason: reasonField },
    }, "Revocation is the recovery path: it works even while the module kill switch is off. Tenant system-role assignments are refused 409 TENANT_ROLE_VIA_MEMBERSHIP (membership removal owns those)."),
    responses: {
      "200": ok("The revoked assignment; alreadyRevoked true on an idempotent replay (authority is still checked first, so ids cannot be probed).",
        obj([...assignment.required, "alreadyRevoked"], {
          ...assignment.properties,
          alreadyRevoked: bool(),
        })),
      "400": err("400 INVALID_ID or REASON_REQUIRED/INVALID_REASON (reason is mandatory, 3-500 chars)."),
      "403": err("403 PERMISSION_DENIED — non-self revoke needs <scope>.rbac.revoke plus equal-or-higher rank covering the target's lifetime."),
      "404": err("404 NOT_FOUND — unknown assignment id."),
      "409": err("409 LAST_HOLDER_PROTECTED (last active tenant_owner/platform_super_admin) or TENANT_ROLE_VIA_MEMBERSHIP."),
    },
  },

  "GET /api/v1/rbac/custom-roles": {
    summary: "List a tenant's custom roles",
    parameters: [tenantIdQuery()],
    responses: {
      "200": ok("Custom roles of the tenant, unpaginated.",
        obj(["customRoles"], { customRoles: arr(customRole) })),
      "400": err("400 INVALID_ID — no tenantId and no bound tenant."),
      "403": err("403 PERMISSION_DENIED — tenant.rbac.read required in that tenant."),
    },
  },

  "POST /api/v1/rbac/custom-roles": {
    summary: "Create a tenant custom role (delegatable tenant permissions only)",
    requestBody: jsonBody({
      type: "object",
      required: ["code", "name", "permissions"],
      properties: {
        tenantId: idField("Tenant owning the role; defaults to the session-bound tenant."),
        code: str({
          pattern: "^[a-z][a-z0-9_]{2,39}$",
          description: "3-40 chars; system/reserved codes (admin, owner, root, …) are 400 CUSTOM_ROLE_INVALID.",
        }),
        name: str({ description: "Trimmed; 2-80 chars after trim." }),
        permissions: arr(permissionCode, {
          minItems: 1,
          description: "Non-empty, unique, known tenant-scope delegatable codes, all held by the actor in this tenant. Platform codes are 403 SCOPE_MISMATCH, non-delegatable codes 403 PERMISSION_NOT_DELEGATABLE, unknown codes 400 UNKNOWN_PERMISSION, duplicates 400 CUSTOM_ROLE_INVALID.",
        }),
      },
    }),
    responses: {
      "201": ok("The created custom role at version 1.", customRole),
      "400": err("400 INVALID_ID, CUSTOM_ROLE_INVALID or UNKNOWN_PERMISSION."),
      "403": err("403 PERMISSION_DENIED (tenant.rbac.custom.create), SCOPE_MISMATCH, PERMISSION_NOT_DELEGATABLE or DELEGATION_EXCEEDS_ACTOR."),
      "409": err("409 CUSTOM_ROLE_EXISTS — code already used in this tenant."),
      "503": err("503 MODULE_DISABLED — module or customRoles kill switch off."),
    },
  },

  "PATCH /api/v1/rbac/custom-roles/:code": {
    summary: "Rename and/or re-permission a tenant custom role",
    parameters: [tenantIdQuery("Tenant owning the role; query wins over body tenantId, else the bound tenant.")],
    requestBody: jsonBody({
      type: "object",
      required: ["expectedVersion"],
      properties: {
        tenantId: idField("Used only when the tenantId query parameter is absent."),
        expectedVersion: int({
          minimum: 1,
          description: "REQUIRED (steps 26-30 optimistic concurrency): the role version you read. Missing/non-integer/<1 is 400 VERSION_REQUIRED; a real change against a stale version is 409 VERSION_CONFLICT (details.currentVersion names the live version — re-read before updating). A no-op update (name/permissions absent, null or already equal) answers 200 unchanged:true with no version bump, even when expectedVersion is stale.",
        }),
        name: {
          type: ["string", "null"],
          description: "Absent/null leaves the name unchanged; otherwise trimmed 2-80 chars, impersonation/duplicate display names refused (400 ROLE_NAME_RESERVED / 409 ROLE_NAME_EXISTS).",
        },
        permissions: {
          type: ["array", "null"],
          items: permissionCode,
          description: "Absent/null leaves permissions unchanged; otherwise the full new set (same rules as create). The editor needs ONE assignment holding custom.update plus every permission before AND after (equal-or-higher rank); expanding additionally needs that cover to be permanent — a temporary admin may shrink/rename but not expand.",
        },
      },
    }, "expectedVersion is mandatory; name/permissions are each optional (both absent/null is a no-op 200 unchanged:true, not an error)."),
    responses: {
      "200": ok("The updated custom role with version bumped (existing assignees get the new set immediately), or the unchanged role with unchanged:true on a no-op.",
        obj([...customRole.required], {
          ...customRole.properties,
          unchanged: bool({ description: "Present (true) only on a no-op update; no version bump, no audit noise." }),
        })),
      "400": err("400 VERSION_REQUIRED (expectedVersion missing/not an integer >= 1), INVALID_ID, CUSTOM_ROLE_INVALID, ROLE_NAME_RESERVED or UNKNOWN_PERMISSION."),
      "403": err("403 PERMISSION_DENIED (tenant.rbac.custom.update — also the answer for a nonexistent code unless the caller is tenant owner/admin, so weak editors cannot probe existence), SCOPE_MISMATCH, PERMISSION_NOT_DELEGATABLE, DELEGATION_EXCEEDS_ACTOR or DELEGATION_LIMIT (no single assignment covering custom.update + the before/after sets, or expansion without permanent cover)."),
      "404": err("404 ROLE_NOT_FOUND — no such custom role in this tenant (owner/admin callers only; see 403)."),
      "409": err("409 VERSION_CONFLICT (stale expectedVersion on a real change) or ROLE_NAME_EXISTS (duplicate display name)."),
      "503": err("503 MODULE_DISABLED — module or customRoles kill switch off."),
    },
  },

  "DELETE /api/v1/rbac/custom-roles/:code": {
    summary: "Delete a tenant custom role (no active assignments)",
    parameters: [tenantIdQuery("Tenant owning the role; query wins over body tenantId, else the bound tenant.")],
    requestBody: jsonBody({
      type: "object",
      properties: {
        tenantId: idField("Used only when the tenantId query parameter is absent."),
      },
    }, "No other body fields are read."),
    responses: {
      "200": ok("Role deleted.",
        obj(["deleted", "code", "tenantId"], {
          deleted: { const: true }, code: str(), tenantId: str(),
        })),
      "400": err("400 INVALID_ID — no tenantId and no bound tenant."),
      "403": err("403 PERMISSION_DENIED — tenant.rbac.custom.delete required."),
      "404": err("404 ROLE_NOT_FOUND — no such custom role in this tenant."),
      "409": err("409 ROLE_IN_USE — active assignments exist; revoke them first."),
      "503": err("503 MODULE_DISABLED — module or customRoles kill switch off."),
    },
  },
});
