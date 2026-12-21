import { conflict, denied, fail } from "../errors.js";
import { ROLE_BY_CODE } from "../catalog.js";
import { assertCustomPermissions, assertId, assertReason, parseExpiry } from "../validation.js";
import { assertCustomRoleName, assertRoleNameAvailable } from "./names.js";
import { myRoles, resolveLanding } from "./landing.js";

/**
 * Role lifecycle guard layer (steps 26-30) over RbacService.
 *
 * The service already enforces the core delegation rules. This layer
 * closes the gaps proven against it (see the design doc):
 *  1. creating a PERMANENT custom role needs one permanent assignment
 *     holding custom.create + every permission of the new role
 *     (temporary admins and union-of-assignments no longer suffice);
 *  2. updating/deleting a custom role needs equal-or-higher rank over
 *     the role's CURRENT permissions, like revocation already did —
 *     a weak custom.update holder can no longer shrink or delete a
 *     powerful role;
 *  3. display-name impersonation and duplicate names are refused;
 *  4. tenant assignment requires a membership oracle, fail-closed;
 *  5. the last active holder of `<scope>.rbac.assign` cannot be
 *     revoked (last-admin protection beyond last owner/super-admin);
 *  6. custom-role updates are optimistic-concurrency checked
 *     (expectedVersion) and no-op updates change nothing;
 *  7. a post-mutation onRoleChange hook lets the host refresh
 *     sessions/screens; hook failure is reported honestly with
 *     mutationApplied: true, never as a fake rollback.
 *
 * Wiring requirement: HTTP/host paths for assignment, revocation and
 * custom-role mutation must go through this layer. Calling
 * RbacService directly bypasses these guards (the service file is
 * outside this step's exclusive files, so the guards live here and
 * the coordinator wires them in). Bootstrap and syncTenantMembership
 * stay host-only service calls; the membership mirror is governed by
 * the tenant module's own last-owner rule.
 */
export class RoleLifecycle {
  constructor({ service, isTenantMember = null, accountExists = null,
    onRoleChange = null } = {}) {
    if (!service) fail("LIFECYCLE_INVALID", "RoleLifecycle needs an RbacService");
    for (const [name, fn] of [["isTenantMember", isTenantMember],
      ["accountExists", accountExists], ["onRoleChange", onRoleChange]]) {
      if (fn !== null && typeof fn !== "function") {
        fail("LIFECYCLE_INVALID", `${name} must be a function or null`);
      }
    }
    this.service = service;
    this.isTenantMember = isTenantMember;
    this.accountExists = accountExists;
    this.onRoleChange = onRoleChange;
  }

  // ---------- helpers ----------

  /** Permissions one assignment grants, resolved like the service. */
  _assignmentPermissions(a) {
    const system = ROLE_BY_CODE.get(a.roleCode);
    if (system) return system.permissions;
    if (!a.tenantId) return [];
    const custom = this.service.listCustomRoles(a.tenantId)
      .find((r) => r.code === a.roleCode);
    return custom ? custom.permissions : [];
  }

  /**
   * One single active assignment of the actor in this tenant holding
   * every required permission. `permanentOnly` additionally requires
   * no expiry — the shape a permanent effect must derive from.
   */
  _covering(actorId, tenantId, required, { permanentOnly = false } = {}) {
    return this.service
      .listAssignments({ userId: actorId, scope: "tenant", tenantId, activeOnly: true })
      .filter((a) => !permanentOnly || a.expiresAt == null)
      .find((a) => {
        const perms = this._assignmentPermissions(a);
        return required.every((code) => perms.includes(code));
      }) ?? null;
  }

  /** Owner/admin-grade editor: may learn a custom role does not
   *  exist. A weak custom.update/delete holder may not — for them
   *  existing and nonexistent codes answer identically. */
  _isStrongEditor(actorId, tenantId) {
    return this.service
      .listAssignments({ userId: actorId, scope: "tenant", tenantId, activeOnly: true })
      .some((a) => a.roleCode === "tenant_owner" || a.roleCode === "tenant_admin");
  }

  async _changed(event) {
    if (!this.onRoleChange) return;
    try {
      await this.onRoleChange(structuredClone(event));
    } catch (err) {
      fail("ROLE_CHANGE_HOOK_FAILED",
        `role change applied but the session-refresh hook failed for ` +
        `${event.type}: ${err?.message ?? err}; retry the refresh, ` +
        `the change itself is not rolled back`,
        { status: 500, details: { mutationApplied: true, eventType: event.type } });
    }
  }

  // ---------- assignment ----------

  /**
   * Assign with target checks the service cannot do alone: a tenant
   * role only ever goes to a member of that tenant (oracle required,
   * fail-closed), a platform role only to an existing account when
   * the host supplies that oracle. Actor authority is checked BEFORE
   * the oracle runs, so unauthorized callers cannot probe membership.
   * All delegation limits remain the service's.
   */
  async assignRole(actorId, input = {}) {
    const { userId, roleCode, tenantId = null } = input;
    assertId("actorId", actorId); assertId("userId", userId);
    assertId("roleCode", roleCode);
    if (tenantId != null) assertId("tenantId", tenantId);

    const system = ROLE_BY_CODE.get(roleCode);
    // Membership is probed only for a role known to exist in this
    // tenant. An unknown code must not turn the oracle into a
    // membership/existence probe: authority first, then the
    // service's canonical ROLE_NOT_FOUND.
    const customExists = !system && tenantId != null &&
      this.service.listCustomRoles(tenantId).some((r) => r.code === roleCode);
    const isTenantRole = system ? system.scope === "tenant" : customExists;
    if (!system && !customExists && tenantId != null) {
      this.service.assertCan(actorId, "tenant.rbac.assign", { tenantId });
    }
    // Cheap local refusals before any oracle probe: self-assignment,
    // duplicate, bad expiry/reason, kill-switch. An authorized actor
    // must not be able to make the oracle answer questions the
    // assignment itself would refuse anyway.
    if ((isTenantRole && tenantId != null) || system?.scope === "platform") {
      this.service.killSwitch.assertEnabled("roleAssignment");
      if (actorId === userId) {
        fail("SELF_ASSIGNMENT_FORBIDDEN",
          "an actor cannot assign a role to themselves", { status: 403 });
      }
      assertReason(input.reason);
      parseExpiry(input.expiresAt ?? null, this.service.now(),
        input.canDelegate ? { maxMs: 90 * 24 * 60 * 60 * 1000 } : {});
      const scope = isTenantRole ? "tenant" : "platform";
      const duplicate = this.service
        .listAssignments({ userId, scope, activeOnly: true })
        .some((a) => a.roleCode === roleCode &&
          a.tenantId === (scope === "tenant" ? tenantId : null));
      if (duplicate) {
        conflict("ASSIGNMENT_CONFLICT",
          `${userId} already holds active role ${roleCode} in this scope`);
      }
    }
    if (isTenantRole && tenantId != null) {
      this.service.assertCan(actorId, "tenant.rbac.assign", { tenantId });
      if (!this.isTenantMember) {
        fail("MEMBERSHIP_ORACLE_REQUIRED",
          "tenant role assignment requires a membership check; refusing " +
          "to assign without one", { status: 503 });
      }
      let member;
      try {
        member = await this.isTenantMember(tenantId, userId);
      } catch (err) {
        fail("MEMBERSHIP_CHECK_FAILED",
          `membership check failed, nothing assigned: ${err?.message ?? err}`,
          { status: 503 });
      }
      if (!member) {
        fail("TARGET_NOT_TENANT_MEMBER",
          "role assignments require the target to be a member of the tenant",
          { status: 422, details: { tenantId } });
      }
    }
    if (system?.scope === "platform") {
      this.service.assertCan(actorId, "platform.rbac.assign", {});
      if (!this.accountExists) {
        fail("ACCOUNT_ORACLE_REQUIRED",
          "platform role assignment requires an account-existence " +
          "check; refusing to assign without one", { status: 503 });
      }
      let exists;
      try {
        exists = await this.accountExists(userId);
      } catch (err) {
        fail("ACCOUNT_CHECK_FAILED",
          `account check failed, nothing assigned: ${err?.message ?? err}`,
          { status: 503 });
      }
      if (!exists) {
        fail("ACCOUNT_NOT_FOUND", "target account does not exist",
          { status: 422 });
      }
    }
    const assignment = this.service.assignRole(actorId, input);
    // TOCTOU re-check: membership/account may have been removed
    // while the first oracle call was in flight. Verify again after
    // the grant; if it no longer holds, undo the grant at once.
    try {
      if (isTenantRole && tenantId != null &&
          !(await this.isTenantMember(tenantId, userId))) {
        this.service.revokeRole(actorId, assignment.id,
          { reason: "membership ended during assignment" });
        fail("TARGET_NOT_TENANT_MEMBER",
          "target stopped being a member during assignment; grant undone",
          { status: 422, details: { tenantId } });
      }
      if (system?.scope === "platform" &&
          !(await this.accountExists(userId))) {
        this.service.revokeRole(actorId, assignment.id,
          { reason: "account ended during assignment" });
        fail("ACCOUNT_NOT_FOUND",
          "target account stopped existing during assignment; grant undone",
          { status: 422 });
      }
    } catch (err) {
      if (err?.code === "TARGET_NOT_TENANT_MEMBER" ||
          err?.code === "ACCOUNT_NOT_FOUND") throw err;
      this.service.revokeRole(actorId, assignment.id,
        { reason: "recheck failed during assignment" });
      fail("MEMBERSHIP_CHECK_FAILED",
        `post-assignment recheck failed, grant undone: ${err?.message ?? err}`,
        { status: 503 });
    }
    await this._changed({
      type: "role_assigned", actorId, userId,
      tenantId: assignment.tenantId, roleCode,
      assignmentId: assignment.id,
    });
    return assignment;
  }

  /**
   * Revoke with last-admin protection: if this assignment is the only
   * active source of `<scope>.rbac.assign` in its scope/tenant,
   * revoking it would leave nobody able to manage roles (the service
   * already protects the last owner / super-admin; this covers the
   * sole remaining admin after the owner's grant lapses). Self-revoke
   * is not exempt. Already-revoked assignments stay idempotent.
   */
  async revokeRole(actorId, assignmentId, opts = {}) {
    assertId("actorId", actorId); assertId("assignmentId", assignmentId);
    assertReason(opts.reason, { required: true });
    const target = this.service.listAssignments({})
      .find((a) => a.id === assignmentId);
    // Authority BEFORE the last-admin answer (QA finding): otherwise
    // an unauthorized caller probing assignment ids learns which one
    // is the sole assign-holder from LAST_ADMIN_PROTECTED instead of
    // a plain denial. Only a caller the service would accept (self,
    // or one assignment holding revoke + every target permission for
    // the target's whole lifetime) reaches the last-admin check;
    // everyone else falls through to the service's own denial.
    const authorized = target && (actorId === target.userId ||
      this.service
        .listAssignments({ userId: actorId, scope: target.scope,
          tenantId: target.tenantId, activeOnly: true })
        .filter((a) => a.expiresAt == null ||
          (target.expiresAt != null && target.expiresAt <= a.expiresAt))
        .some((a) => {
          const perms = this._assignmentPermissions(a);
          return perms.includes(`${target.scope}.rbac.revoke`) &&
            this._assignmentPermissions(target)
              .every((code) => perms.includes(code));
        }));
    if (target?.active && authorized) {
      const assignPerm = `${target.scope}.rbac.assign`;
      const targetPerms = this._assignmentPermissions(target);
      if (targetPerms.includes(assignPerm)) {
        const holders = this.service
          .listAssignments({ scope: target.scope, activeOnly: true })
          .filter((a) => a.tenantId === target.tenantId &&
            this._assignmentPermissions(a).includes(assignPerm));
        if (holders.length <= 1) {
          conflict("LAST_ADMIN_PROTECTED",
            `cannot revoke the last active holder of ${assignPerm} in ` +
            `this ${target.scope === "tenant" ? "tenant" : "platform"}; ` +
            `assign a successor first`);
        }
        // A temporary successor is no successor for a permanent
        // holder: when the temporary grant lapses the tenant would
        // be orphaned. Permanent holders need a permanent successor.
        if (target.expiresAt == null &&
            !holders.some((a) => a.id !== target.id && a.expiresAt == null)) {
          conflict("LAST_ADMIN_PROTECTED",
            `cannot revoke the last permanent holder of ${assignPerm}; ` +
            `a temporary successor would leave this ` +
            `${target.scope === "tenant" ? "tenant" : "platform"} ` +
            `unmanaged when it lapses — assign a permanent successor first`);
        }
      }
    }
    const result = this.service.revokeRole(actorId, assignmentId, opts);
    if (!result.alreadyRevoked) {
      await this._changed({
        type: "role_revoked", actorId, userId: result.userId,
        tenantId: result.tenantId, roleCode: result.roleCode,
        assignmentId: result.id,
      });
    }
    return result;
  }

  // ---------- tenant custom roles ----------

  async createCustomRole(actorId, { tenantId, code, name, permissions } = {}) {
    assertId("actorId", actorId); assertId("tenantId", tenantId);
    // Authority first: unauthorized callers learn nothing about which
    // names or codes already exist in the tenant.
    this.service.assertCan(actorId, "tenant.rbac.custom.create", { tenantId });
    const cleanName = assertCustomRoleName(name);
    const perms = assertCustomPermissions(permissions);
    if (!this._covering(actorId, tenantId,
      ["tenant.rbac.custom.create", ...perms], { permanentOnly: true })) {
      fail("DELEGATION_LIMIT",
        "creating a custom role is a permanent grant: it needs one " +
        "permanent actor assignment holding custom.create and every " +
        "permission of the new role (temporary or split assignments " +
        "cannot create permanent roles)", { status: 403 });
    }
    assertRoleNameAvailable(cleanName, this.service.listCustomRoles(tenantId));
    const role = this.service.createCustomRole(actorId,
      { tenantId, code, name: cleanName, permissions: perms });
    await this._changed({
      type: "custom_role_created", actorId, tenantId, roleCode: code,
    });
    return role;
  }

  /**
   * Update (rename and/or permission set) with rank + version guards.
   * expectedVersion is required: two editors cannot silently overwrite
   * each other. A no-op update returns the role unchanged with
   * `unchanged: true` — no version bump, no audit noise, no hook.
   */
  async updateCustomRole(actorId, { tenantId, code, name = null,
    permissions = null, expectedVersion } = {}) {
    assertId("actorId", actorId); assertId("tenantId", tenantId);
    assertId("code", code);
    if (!Number.isInteger(expectedVersion) || expectedVersion < 1) {
      fail("VERSION_REQUIRED",
        "expectedVersion (the version you read) is required to update a custom role");
    }
    // Authority before existence, always: an outsider must not learn
    // whether a custom role code exists in this tenant.
    this.service.assertCan(actorId, "tenant.rbac.custom.update", { tenantId });
    const existing = this.service.listCustomRoles(tenantId)
      .find((r) => r.code === code);
    if (!existing) {
      if (!this._isStrongEditor(actorId, tenantId)) {
        denied("permission denied: tenant.rbac.custom.update",
          { permission: "tenant.rbac.custom.update", reason: "not_granted" });
      }
      fail("ROLE_NOT_FOUND", `custom role not found: ${code}`, { status: 404 });
    }
    const cleanName = name == null ? existing.name : assertCustomRoleName(name);
    const newPerms = permissions == null
      ? [...existing.permissions] : assertCustomPermissions(permissions);
    const sameName = cleanName === existing.name;
    const samePerms = newPerms.length === existing.permissions.length &&
      newPerms.every((p, i) => p === [...existing.permissions].sort()[i]);
    // Equal-or-higher rank over BOTH sets, from one assignment: the
    // editor must themselves hold everything the role grants now and
    // everything it would grant after. Expansion additionally passes
    // the service's permanent-cover rule.
    const required = [...new Set([
      "tenant.rbac.custom.update", ...existing.permissions, ...newPerms,
    ])];
    if (!this._covering(actorId, tenantId, required)) {
      fail("DELEGATION_LIMIT",
        "updating a custom role requires one actor assignment holding " +
        "custom.update and every permission of the role before and " +
        "after the change (equal-or-higher rank)", { status: 403 });
    }
    if (sameName && samePerms) {
      return { ...existing, permissions: [...existing.permissions], unchanged: true };
    }
    if (existing.version !== expectedVersion) {
      fail("VERSION_CONFLICT",
        `custom role ${code} is at version ${existing.version}, not ` +
        `${expectedVersion}; re-read before updating`,
        { status: 409, details: { currentVersion: existing.version } });
    }
    if (!sameName) {
      assertRoleNameAvailable(cleanName,
        this.service.listCustomRoles(tenantId), code);
    }
    const role = this.service.updateCustomRole(actorId, {
      tenantId, code,
      name: sameName ? null : cleanName,
      permissions: samePerms ? null : newPerms,
    });
    await this._changed({
      type: "custom_role_updated", actorId, tenantId, roleCode: code,
    });
    return role;
  }

  /** Rename only — the name-change path with the same guards. */
  async renameCustomRole(actorId, { tenantId, code, name, expectedVersion } = {}) {
    return this.updateCustomRole(actorId,
      { tenantId, code, name, permissions: null, expectedVersion });
  }

  async deleteCustomRole(actorId, { tenantId, code } = {}) {
    assertId("actorId", actorId); assertId("tenantId", tenantId);
    assertId("code", code);
    const existing = this.service.listCustomRoles(tenantId)
      .find((r) => r.code === code);
    this.service.assertCan(actorId, "tenant.rbac.custom.delete", { tenantId });
    if (!existing) {
      if (!this._isStrongEditor(actorId, tenantId)) {
        denied("permission denied: tenant.rbac.custom.delete",
          { permission: "tenant.rbac.custom.delete", reason: "not_granted" });
      }
      fail("ROLE_NOT_FOUND", `custom role not found: ${code}`, { status: 404 });
    }
    const required = ["tenant.rbac.custom.delete", ...existing.permissions];
    // Deleting a role is a permanent effect: a temporary admin may
    // shrink or rename, never delete.
    if (!this._covering(actorId, tenantId, required, { permanentOnly: true })) {
      fail("DELEGATION_LIMIT",
        "deleting a custom role requires one actor assignment holding " +
        "custom.delete and every permission of the role " +
        "(equal-or-higher rank)", { status: 403 });
    }
    const inUse = this.service
      .listAssignments({ scope: "tenant", tenantId, activeOnly: true })
      .filter((a) => a.roleCode === code).length;
    if (inUse > 0) {
      fail("ROLE_IN_USE",
        `custom role has ${inUse} active assignment(s); revoke them first`,
        { status: 409, details: { activeAssignments: inUse } });
    }
    const result = this.service.deleteCustomRole(actorId, { tenantId, code });
    await this._changed({
      type: "custom_role_deleted", actorId, tenantId, roleCode: code,
    });
    return result;
  }

  // ---------- read side ----------

  listCustomRoles(tenantId) { return this.service.listCustomRoles(tenantId); }
  myRoles(userId) { return myRoles(this.service, userId); }
  resolveLanding(userId, opts) { return resolveLanding(this.service, userId, opts); }
}
