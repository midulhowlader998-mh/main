/**
 * Permission-matrix service: guarded grid view/export and cell-level
 * grant/revoke on tenant custom roles, on top of the existing
 * RbacService (catalog/service.js are not reimplemented here).
 *
 * Gaps this closes (see docs/architecture steps 0031-0035 design):
 *  - the platform matrix needed no permission to read over HTTP;
 *  - custom-role editing checked only the NEW set against the actor, so a
 *    low-privilege editor holding tenant.rbac.custom.update could shrink
 *    a richer custom role; cell edits require the actor to hold the
 *    role's whole current set (equal-or-higher), and granting a cell
 *    additionally needs ONE permanent actor assignment covering the whole
 *    resulting set — never the union, never a temporary admin minting a
 *    permanent grant;
 *  - no version/etag existed to invalidate cached effective permissions.
 *
 * System roles are immutable through this API: changing the system matrix
 * is a catalog code change plus migration, never a runtime edit.
 */
import { PERMISSION_BY_CODE, ROLE_BY_CODE } from "../catalog.js";
import { fail } from "../errors.js";
import { assertId, assertReason } from "../validation.js";
import { assertScope, buildMatrix, cellState } from "./matrix.js";

export const MATRIX_AUDIT_EVENT_TYPES = Object.freeze([
  "matrix_permission_granted", "matrix_permission_revoked", "matrix_exported",
  "matrix_change_rolled_back",
]);
export const DEFAULT_MATRIX_AUDIT_LOG_MAX_ENTRIES = 10_000;

export class PermissionMatrixService {
  constructor({ rbac, onAudit = null, now = () => Date.now(),
    auditLogMaxEntries = DEFAULT_MATRIX_AUDIT_LOG_MAX_ENTRIES } = {}) {
    if (!rbac?.store || typeof rbac.assertCan !== "function" ||
        typeof rbac.updateCustomRole !== "function" ||
        typeof rbac.listCustomRoles !== "function") {
      throw new TypeError("PermissionMatrixService needs an RbacService-shaped rbac");
    }
    if (onAudit !== null && typeof onAudit !== "function") {
      throw new TypeError("onAudit must be a function or null");
    }
    this.rbac = rbac;
    this.onAudit = onAudit;
    this.now = now;
    if (!Number.isInteger(auditLogMaxEntries) || auditLogMaxEntries < 1) {
      fail("AUDIT_CAP_INVALID",
        `auditLogMaxEntries must be a positive integer, got ${auditLogMaxEntries}`);
    }
    this.auditLogMaxEntries = auditLogMaxEntries;
    this.auditDroppedCount = 0;
    this.versions = new Map(); // `${scope}:${tenantId ?? ""}` -> integer >= 1
    this.auditLog = [];
  }

  version(scope, tenantId = null) {
    assertScope(scope);
    return this.versions.get(`${scope}:${tenantId ?? ""}`) ?? 1;
  }

  #bumpVersion(scope, tenantId) {
    const next = this.version(scope, tenantId) + 1;
    this.versions.set(`${scope}:${tenantId ?? ""}`, next);
    return next;
  }

  /** Fail-closed audit gate, same contract as RbacService._emit. */
  #emit(type, fields) {
    const event = { type, at: new Date(this.now()).toISOString(), ...fields };
    if (this.onAudit) {
      try { this.onAudit(structuredClone(event)); }
      catch (err) {
        fail("AUDIT_HOOK_FAILED",
          `audit hook failed for ${type}: ${err?.message ?? err}`, { status: 500 });
      }
    }
    this.#pushAudit(event);
    return event;
  }

  /** Bounded retained window; oldest prefix dropped and counted. */
  #pushAudit(event) {
    this.auditLog.push(event);
    const overflow = this.auditLog.length - this.auditLogMaxEntries;
    if (overflow > 0) {
      this.auditLog.splice(0, overflow);
      this.auditDroppedCount += overflow;
    }
  }
  auditLogStats() {
    return { retained: this.auditLog.length,
      maxEntries: this.auditLogMaxEntries, dropped: this.auditDroppedCount };
  }

  #customRoles(tenantId) {
    return tenantId ? this.rbac.listCustomRoles(tenantId) : [];
  }

  #build(scope, tenantId) {
    return buildMatrix({
      scope, tenantId,
      customRoles: this.#customRoles(tenantId),
      version: this.version(scope, tenantId),
    });
  }

  /**
   * Guarded grid view. Platform needs platform.rbac.read; tenant needs
   * tenant.rbac.read in that exact tenant. The grid carries no user,
   * assignment or creator fields.
   */
  view(actorId, args = {}) {
    const { scope, tenantId = null } = args && typeof args === "object" ? args : {};
    assertId("actorId", actorId);
    assertScope(scope);
    if (scope === "tenant" && !tenantId) {
      fail("TENANT_REQUIRED", "tenant matrix requires tenantId");
    }
    if (scope === "platform" && tenantId != null) {
      fail("SCOPE_MISMATCH", "platform matrix cannot carry a tenantId", { status: 403 });
    }
    this.rbac.assertCan(actorId, `${scope}.rbac.read`,
      { tenantId: scope === "tenant" ? tenantId : null });
    return this.#build(scope, scope === "tenant" ? tenantId : null);
  }

  /**
   * Export = the same guarded grid, audited before it leaves. A failing
   * audit hook fails the export; an unaudited sensitive read never ships.
   */
  exportMatrix(actorId, args = {}) {
    const { scope, tenantId = null } = args && typeof args === "object" ? args : {};
    const matrix = this.view(actorId, { scope, tenantId });
    this.#emit("matrix_exported", {
      actorId, tenantId: matrix.tenantId,
      detail: { scope, version: matrix.version, etag: matrix.etag,
        counts: matrix.counts },
    });
    return { ...matrix, exportFormat: "permission-matrix-export/v1" };
  }

  /** Guarded single-cell read for screens (same read permission as view). */
  cell(actorId, args = {}) {
    const { scope, tenantId = null, roleCode, permission } =
      args && typeof args === "object" ? args : {};
    const matrix = this.view(actorId, { scope, tenantId });
    return {
      scope, tenantId: matrix.tenantId, roleCode, permission,
      granted: cellState(matrix, roleCode, permission),
      version: matrix.version, etag: matrix.etag,
    };
  }

  grantPermission(actorId, args = {}) {
    return this.#changeCell(actorId, "grant", args);
  }

  revokePermission(actorId, args = {}) {
    return this.#changeCell(actorId, "revoke", args);
  }

  #resolveCustomRole(tenantId, roleCode) {
    const system = ROLE_BY_CODE.get(roleCode);
    if (system) return { system: true, role: system };
    const custom = this.rbac.store.customRoles.get(
      this.rbac.store.customKey(tenantId, roleCode));
    // Another tenant's custom role is "not found", never revealed.
    if (custom) return { system: false, role: custom };
    return null;
  }

  /** Permissions of one stored assignment, [] for a deleted custom role. */
  #assignmentPermissions(a) {
    const system = ROLE_BY_CODE.get(a.roleCode);
    if (system) return system.permissions;
    const custom = this.rbac.store.customRoles.get(
      this.rbac.store.customKey(a.tenantId, a.roleCode));
    return custom ? custom.permissions : [];
  }

  #changeCell(actorId, action, args = {}) {
    const { tenantId, roleCode, permission, reason,
      expectedVersion = null } = args && typeof args === "object" ? args : {};
    assertId("actorId", actorId);
    assertId("tenantId", tenantId);
    assertId("roleCode", roleCode);
    const cleanReason = assertReason(reason, { required: true });
    // Kill-switch pre-check before any audit emission, so an audit event
    // is never written for a change the inner service then refuses.
    this.rbac.killSwitch?.assertEnabled("customRoles");

    const resolved = this.#resolveCustomRole(tenantId, roleCode);
    if (!resolved) {
      // Authority first for unknown roles too: an actor without update
      // power learns nothing about which codes exist.
      this.rbac.assertCan(actorId, "tenant.rbac.custom.update", { tenantId });
      fail("ROLE_NOT_FOUND", `role not found: ${roleCode}`, { status: 404 });
    }
    if (resolved.system) {
      this.rbac.assertCan(actorId, `${resolved.role.scope}.rbac.read`,
        { tenantId: resolved.role.scope === "tenant" ? tenantId : null });
      fail("SYSTEM_ROLE_IMMUTABLE",
        `system role ${roleCode} cannot be edited at runtime; ` +
        "change the catalog and ship a migration", { status: 403 });
    }
    const role = resolved.role;
    this.rbac.assertCan(actorId, "tenant.rbac.custom.update", { tenantId });

    const perm = PERMISSION_BY_CODE.get(permission);
    if (!perm) fail("UNKNOWN_PERMISSION", `unknown permission: ${permission}`);
    if (perm.scope !== "tenant") {
      fail("SCOPE_MISMATCH",
        `tenant custom role cannot hold platform permission: ${permission}`,
        { status: 403 });
    }
    if (action === "grant" && !perm.delegatable) {
      fail("PERMISSION_NOT_DELEGATABLE",
        `permission may only come from a system role, not a custom role: ${permission}`,
        { status: 403 });
    }

    const currentVersion = this.version("tenant", tenantId);
    const current = [...role.permissions].sort();
    const has = current.includes(permission);
    const actorPerms = new Set(this.rbac.effectivePermissions(actorId,
      { scope: "tenant", tenantId }));

    // Equal-or-higher FIRST, before any idempotent answer: the actor must
    // hold the role's whole current set (and, for a grant, the new cell
    // too). Nobody edits a richer role, nobody grants a permission they
    // do not hold, and the no-op answer (which carries the role's set)
    // never leaks that set to a lower editor without rbac.read.
    const required = action === "grant" ? [...current, permission] : current;
    const exceeding = required.filter((code) => !actorPerms.has(code));
    if (exceeding.length) {
      fail("DELEGATION_EXCEEDS_ACTOR",
        "cannot edit a custom role holding permissions the actor does not hold",
        { status: 403, details: { exceeding } });
    }

    // Idempotent double-submit: a no-op stays a no-op even when the
    // caller's expectedVersion is stale — nothing is being applied.
    if ((action === "grant" && has) || (action === "revoke" && !has)) {
      return this.#result(false, tenantId, roleCode, permission, current);
    }

    if (expectedVersion != null && expectedVersion !== currentVersion) {
      fail("MATRIX_VERSION_CONFLICT",
        `matrix version is ${currentVersion}, expected ${expectedVersion}; ` +
        "re-read the grid before editing", { status: 409 });
    }

    let next;
    if (action === "grant") {
      // A grant is a permanent effect on every assignee: one permanent
      // actor assignment must cover custom.update + the whole new set.
      // The union of assignments does not count.
      const covering = [...this.rbac.store.assignments.values()].some((a) => {
        if (a.userId !== actorId || a.scope !== "tenant" ||
            a.tenantId !== tenantId || a.revokedAt ||
            a.expiresAt != null) return false;
        const perms = this.#assignmentPermissions(a);
        return perms.includes("tenant.rbac.custom.update") &&
          required.every((code) => perms.includes(code));
      });
      if (!covering) {
        fail("DELEGATION_LIMIT",
          "granting a permission requires one permanent actor assignment " +
          "covering the whole resulting set (temporary admins cannot make " +
          "permanent grants, and the union of assignments does not count)",
          { status: 403 });
      }
      next = [...current, permission].sort();
    } else {
      next = current.filter((code) => code !== permission);
      if (next.length === 0) {
        fail("MATRIX_EMPTY_ROLE",
          "cannot revoke the last permission of a custom role; delete the role instead",
          { status: 409 });
      }
    }

    const nextVersion = currentVersion + 1;
    // Inner change FIRST: its own audit gate runs before it commits, so
    // an inner audit failure leaves no matrix audit record behind (no
    // false history). The inner service re-validates (subset,
    // delegatable, kill-switch) and emits custom_role_updated; both
    // records are intentional.
    const snapshot = structuredClone(role);
    this.rbac.updateCustomRole(actorId,
      { tenantId, code: roleCode, permissions: next });
    try {
      this.#emit(action === "grant"
        ? "matrix_permission_granted" : "matrix_permission_revoked", {
        actorId, tenantId, roleCode,
        detail: { permission, reason: cleanReason,
          before: current, after: next,
          versionFrom: currentVersion, versionTo: nextVersion },
      });
    } catch (err) {
      // Matrix audit sink refused after the inner change committed:
      // restore the exact prior role record (single-threaded, already
      // fully validated) so no unaudited change stands, and note the
      // rollback in the retained log without the failing hook.
      this.rbac.store.customRoles.set(
        this.rbac.store.customKey(tenantId, roleCode), snapshot);
      const correction = { type: "matrix_change_rolled_back",
        at: new Date(this.now()).toISOString(), actorId, tenantId, roleCode,
        detail: { permission, reason: cleanReason,
          before: next, after: current } };
      this.#pushAudit(correction);
      // The inner custom_role_updated already reached the rbac sink/log
      // and cannot be unsent; put the correction beside it in the same
      // sink and retained log so neither record stands uncorrected.
      try {
        if (this.rbac.onAudit) this.rbac.onAudit(structuredClone(correction));
        this.rbac.store.auditLog.push(structuredClone(correction));
      } catch { /* correction already in the matrix log; sink is failing */ }
      throw err;
    }
    const bumped = this.#bumpVersion("tenant", tenantId);
    return this.#result(true, tenantId, roleCode, permission, next, bumped);
  }

  #result(changed, tenantId, roleCode, permission, permissions, version = null) {
    const matrix = this.#build("tenant", tenantId);
    return {
      changed, tenantId, roleCode, permission,
      permissions: [...permissions],
      version: version ?? matrix.version,
      etag: matrix.etag,
    };
  }
}
