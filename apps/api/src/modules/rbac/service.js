import { randomUUID } from "node:crypto";
import { conflict, denied, fail, notFound } from "./errors.js";
import { KillSwitch } from "./kill-switch.js";
import { RbacStore } from "./store.js";
import {
  PERMISSION_BY_CODE, ROLE_BY_CODE, permissionMatrix,
} from "./catalog.js";
import {
  MAX_DELEGATABLE_MS, assertCustomPermissions, assertCustomRoleCode,
  assertId, assertReason, assertRoleName, parseExpiry,
} from "./validation.js";

export const AUDIT_EVENT_TYPES = Object.freeze([
  "role_assigned", "role_revoked", "custom_role_created", "custom_role_updated",
  "custom_role_deleted", "bootstrap_granted", "permission_denied",
  "kill_switch_changed",
]);

const iso = (ms) => (ms == null ? null : new Date(ms).toISOString());

/**
 * Wave 23 (SEC-15 tail): in-memory audit retention cap. The log was
 * unbounded — every denial appended forever, so a denial flood was
 * a memory-exhaustion vector. Default retains the newest 10,000
 * events; see _archiveAuditPrefix for the rotation policy.
 */
export const DEFAULT_AUDIT_LOG_MAX_ENTRIES = 10_000;

/**
 * RBAC engine: deny-by-default checks over role assignments in two strictly
 * separated scopes (platform / tenant). See catalog.js for the matrix and
 * README.md for delegation rules, audit-hook semantics and limitations.
 *
 * The host app authenticates users and passes trusted actor ids; this module
 * never authenticates anyone and never trusts an actor id from a request body
 * (routes.js takes it from the host session context only).
 */
export class RbacService {
  constructor({
    store = new RbacStore(),
    killSwitch = new KillSwitch(),
    onAudit = null,
    now = () => Date.now(),
    maxDelegationDepth = 3,
    auditDenials = true,
    auditLogMaxEntries = DEFAULT_AUDIT_LOG_MAX_ENTRIES,
    onAuditArchive = null,
  } = {}) {
    if (!Number.isInteger(auditLogMaxEntries) || auditLogMaxEntries < 1) {
      fail("AUDIT_CAP_INVALID",
        `auditLogMaxEntries must be a positive integer, got ${auditLogMaxEntries}`);
    }
    if (onAuditArchive !== null && typeof onAuditArchive !== "function") {
      fail("AUDIT_CAP_INVALID", "onAuditArchive must be a function or null");
    }
    this.store = store;
    this.killSwitch = killSwitch;
    this.onAudit = onAudit;
    this.now = now;
    this.maxDelegationDepth = maxDelegationDepth;
    this.auditDenials = auditDenials;
    this.auditLogMaxEntries = auditLogMaxEntries;
    this.onAuditArchive = onAuditArchive;
    // A hydrated/pre-filled store may already exceed the cap:
    // rotate the oldest prefix out now (same policy as _emit), so
    // memory is bounded from construction, not from first emit.
    this.store.auditTotalEmitted = Math.max(
      this.store.auditTotalEmitted ?? 0, this.store.auditLog.length);
    const overflow = this.store.auditLog.length - auditLogMaxEntries;
    if (overflow > 0) this._archiveAuditPrefix(overflow);
  }

  // ---------- audit hooks ----------
  /**
   * Fail-closed audit gate: the hook runs BEFORE the mutation commits, so a
   * throwing hook aborts the change instead of silently losing the record.
   * (The one exception is permission_denied: the denial stands even if the
   * hook fails — see assertCan.)
   */
  _emit(type, fields = {}) {
    const event = { type, at: iso(this.now()), ...fields };
    if (this.onAudit) {
      try { this.onAudit(structuredClone(event)); }
      catch (err) {
        fail("AUDIT_HOOK_FAILED", `audit hook failed for ${type}: ${err?.message ?? err}`,
          { status: 500 });
      }
    }
    // Rotation BEFORE the push: if the archive sink refuses, the
    // emit (and therefore the mutation) aborts with the log
    // untouched — fail-closed, never a silently lost record.
    const overflow = this.store.auditLog.length + 1 - this.auditLogMaxEntries;
    if (overflow > 0) this._archiveAuditPrefix(overflow);
    this.store.auditLog.push(event);
    this.store.auditTotalEmitted += 1;
    return event;
  }

  /**
   * Bounded-memory rotation, append-only preserved: retained
   * entries are never mutated, reordered or removed except as the
   * oldest prefix leaving memory in emission order. Policy:
   *  - with onAuditArchive(entries): the prefix is handed to the
   *    host sink first (durable archive / SIEM / DB export); only
   *    acceptance removes it from memory. A throwing sink aborts
   *    the emit (AUDIT_ARCHIVE_FAILED) — memory may exceed the cap
   *    only while the sink is broken, and mutations stop rather
   *    than lose audit records.
   *  - without a sink: the prefix is truncated and counted as
   *    dropped. In PostgreSQL wiring every event is already in
   *    rbac_audit_log (append-only table) before success, so the
   *    DB is the archive and truncation loses nothing durable;
   *    in pure in-memory mode the host accepts that the retained
   *    window is the whole record. auditLogStats() says which.
   */
  _archiveAuditPrefix(count) {
    const entries = this.store.auditLog.slice(0, count);
    if (this.onAuditArchive) {
      try { this.onAuditArchive(structuredClone(entries)); }
      catch (err) {
        fail("AUDIT_ARCHIVE_FAILED",
          `audit archive sink refused ${entries.length} oldest ` +
          `entr${entries.length === 1 ? "y" : "ies"}: ${err?.message ?? err}; ` +
          `mutation aborted, audit log untouched`,
          { status: 500 });
      }
      this.store.auditArchivedCount += entries.length;
    } else {
      this.store.auditDroppedCount += entries.length;
    }
    this.store.auditLog.splice(0, count);
    this.store.auditLastArchivedAt =
      entries.at(-1)?.at ?? iso(this.now());
  }

  /** Retained window only (newest auditLogMaxEntries events). */
  auditLog() { return structuredClone(this.store.auditLog); }

  /** Counted retention state: what left memory, and how. */
  auditLogStats() {
    const log = this.store.auditLog;
    return {
      retained: log.length,
      maxEntries: this.auditLogMaxEntries,
      totalEmitted: this.store.auditTotalEmitted,
      archived: this.store.auditArchivedCount,
      dropped: this.store.auditDroppedCount,
      lastArchivedAt: this.store.auditLastArchivedAt,
      firstRetainedAt: log[0]?.at ?? null,
      lastRetainedAt: log.at(-1)?.at ?? null,
      policy: this.onAuditArchive
        ? "archive-callback (fail-closed)"
        : "truncate-oldest (counted as dropped)",
    };
  }

  // ---------- role / assignment lookup ----------
  _resolveRole(roleCode, tenantId) {
    const system = ROLE_BY_CODE.get(roleCode);
    if (system) return { ...system, permissions: [...system.permissions] };
    if (tenantId) {
      const custom = this.store.customRoles.get(this.store.customKey(tenantId, roleCode));
      // A custom role from another tenant is "not found", never revealed.
      if (custom) return { ...custom, system: false, permissions: [...custom.permissions] };
    }
    return null;
  }
  _isActive(a, nowMs = this.now()) {
    return !a.revokedAt && (a.expiresAt == null || a.expiresAt > nowMs);
  }
  _assignmentsFor(userId, scope, tenantId) {
    return [...this.store.assignments.values()].filter((a) =>
      a.userId === userId && a.scope === scope &&
      (scope === "platform" ? a.tenantId == null : a.tenantId === tenantId));
  }
  _activeAssignments(userId, scope, tenantId) {
    return this._assignmentsFor(userId, scope, tenantId).filter((a) => this._isActive(a));
  }
  _permissionsOfAssignment(a) {
    const r = this._resolveRole(a.roleCode, a.tenantId);
    return r ? r.permissions : []; // deleted custom role => grants nothing
  }
  _effectivePermissionsRaw(userId, scope, tenantId) {
    const out = new Set();
    for (const a of this._activeAssignments(userId, scope, tenantId)) {
      for (const code of this._permissionsOfAssignment(a)) out.add(code);
    }
    return out;
  }

  /**
   * SEC-05 (Wave11): the ONE actor assignment a grant/revoke derives from.
   * It must carry EVERY required permission by itself and outlive the
   * effect (`expiryMs` null = permanent effect needs a permanent source).
   * Checking the actor's UNION of assignments instead let a permanent
   * tenant_admin + 1-day tenant_owner mint a PERMANENT tenant_owner: the
   * subset test saw the union, the expiry test only saw the permanent
   * admin assignment carrying rbac.assign (Wave10 probe).
   */
  _coveringAssignment(actorId, scope, tenantId, requiredPerms,
      { expiryMs = null, eligible = null } = {}) {
    return this._activeAssignments(actorId, scope, tenantId)
      .filter((a) => !eligible || eligible(a))
      .filter((a) => a.expiresAt == null || (expiryMs != null && expiryMs <= a.expiresAt))
      .filter((a) => {
        const perms = this._permissionsOfAssignment(a);
        return requiredPerms.every((code) => perms.includes(code));
      })
      .sort((x, y) => x.delegationDepth - y.delegationDepth)[0] ?? null;
  }

  // ---------- checks (deny-by-default) ----------
  /**
   * Decision with a machine-readable reason. Reasons: granted,
   * unknown_permission, module_disabled, tenant_required, expired,
   * scope_mismatch (would be granted in another scope/tenant), not_granted.
   * Internal/admin surface — routes only expose a caller's own decision.
   */
  explain(userId, permission, { tenantId = null } = {}) {
    const base = { allowed: false, userId, permission, tenantId, viaRoles: [] };
    const perm = PERMISSION_BY_CODE.get(permission);
    if (!perm) return { ...base, reason: "unknown_permission" };
    if (!this.killSwitch.isEnabled("module")) return { ...base, reason: "module_disabled" };
    if (perm.scope === "tenant" && !tenantId) return { ...base, reason: "tenant_required" };
    const scopeTenant = perm.scope === "platform" ? null : tenantId;
    const via = this._activeAssignments(userId, perm.scope, scopeTenant)
      .filter((a) => this._permissionsOfAssignment(a).includes(permission));
    if (via.length) {
      return { ...base, allowed: true, reason: "granted", viaRoles: via.map((a) => a.roleCode) };
    }
    const expired = this._assignmentsFor(userId, perm.scope, scopeTenant)
      .some((a) => !a.revokedAt && a.expiresAt != null && a.expiresAt <= this.now() &&
        this._permissionsOfAssignment(a).includes(permission));
    if (expired) return { ...base, reason: "expired" };
    const elsewhere = [...this.store.assignments.values()].some((a) =>
      a.userId === userId && this._isActive(a) &&
      !(a.scope === perm.scope && a.tenantId === scopeTenant) &&
      this._permissionsOfAssignment(a).includes(permission));
    if (elsewhere) return { ...base, reason: "scope_mismatch" };
    return { ...base, reason: "not_granted" };
  }
  can(userId, permission, opts) { return this.explain(userId, permission, opts).allowed; }
  assertCan(userId, permission, opts = {}) {
    const decision = this.explain(userId, permission, opts);
    if (decision.allowed) return decision;
    let auditFailed = false;
    if (this.auditDenials) {
      try {
        this._emit("permission_denied", {
          actorId: userId, userId, tenantId: opts.tenantId ?? null,
          detail: { permission, reason: decision.reason },
        });
      } catch { auditFailed = true; } // denial stands regardless of the hook
    }
    denied(`permission denied: ${permission} (${decision.reason})`,
      { permission, reason: decision.reason, ...(auditFailed ? { auditFailed: true } : {}) });
  }
  /** Sorted effective permissions; [] while the module kill-switch is off. */
  effectivePermissions(userId, { scope, tenantId = null } = {}) {
    if (!this.killSwitch.isEnabled("module")) return [];
    if (scope === "tenant" && !tenantId) fail("TENANT_REQUIRED", "tenant scope requires tenantId");
    if (scope !== "platform" && scope !== "tenant") fail("INVALID_SCOPE", `unknown scope: ${scope}`);
    return [...this._effectivePermissionsRaw(userId, scope, scope === "platform" ? null : tenantId)].sort();
  }
  matrix(tenantId = null) {
    const m = permissionMatrix();
    if (tenantId) m.customRoles = this.listCustomRoles(tenantId);
    return m;
  }

  // ---------- bootstrap (host-only, never routed) ----------
  /**
   * First platform_super_admin / tenant_owner. Allowed only while no ACTIVE
   * holder exists in that scope/tenant, so it doubles as break-glass recovery
   * after an expiry lapse — and can never mint a second root beside a live
   * one. Not kill-switch gated (recovery), but always audited with a reason.
   */
  bootstrapPlatformSuperAdmin(userId, { by = "system", reason } = {}) {
    return this._bootstrap(userId, "platform_super_admin", "platform", null, by, reason);
  }
  bootstrapTenantOwner(tenantId, userId, { by = "system", reason } = {}) {
    assertId("tenantId", tenantId);
    return this._bootstrap(userId, "tenant_owner", "tenant", tenantId, by, reason);
  }
  _bootstrap(userId, roleCode, scope, tenantId, by, reason) {
    assertId("userId", userId); assertId("by", by);
    const cleanReason = assertReason(reason, { required: true });
    const holders = [...this.store.assignments.values()].filter((a) =>
      a.roleCode === roleCode && a.scope === scope && a.tenantId === tenantId && this._isActive(a));
    if (holders.length) {
      conflict("BOOTSTRAP_NOT_AVAILABLE",
        `an active ${roleCode} already exists; use assignRole instead`);
    }
    const assignment = this._newAssignment({
      userId, roleCode, scope, tenantId, grantedBy: by,
      canDelegate: true, delegationDepth: 0, expiresAt: null,
    });
    this._emit("bootstrap_granted", {
      actorId: by, userId, tenantId, roleCode, assignmentId: assignment.id,
      detail: { reason: cleanReason },
    });
    this.store.assignments.set(assignment.id, assignment);
    return this._publicAssignment(assignment);
  }

  // ---------- assignment ----------
  _newAssignment(fields) {
    return {
      id: `asg_${randomUUID()}`, revokedAt: null, revokeReason: null,
      createdAt: this.now(), ...fields,
    };
  }
  _publicAssignment(a) {
    return { ...a, expiresAt: iso(a.expiresAt), createdAt: iso(a.createdAt),
      revokedAt: iso(a.revokedAt), active: this._isActive(a) };
  }
  listAssignments({ userId = null, scope = null, tenantId = null, activeOnly = false } = {}) {
    return [...this.store.assignments.values()]
      .filter((a) => (!userId || a.userId === userId) && (!scope || a.scope === scope) &&
        (tenantId == null || a.tenantId === tenantId) && (!activeOnly || this._isActive(a)))
      .map((a) => this._publicAssignment(a));
  }

  /**
   * Grant a role. Delegation limits, all enforced here:
   *  - actor needs `<scope>.rbac.assign` in the SAME scope (and tenant);
   *  - the role's permissions must be a subset of the actor's own effective
   *    permissions there (no privilege escalation, incl. via custom roles);
   *  - no self-assignment;
   *  - delegation depth is bounded (maxDelegationDepth) so assign-power
   *    cannot be replicated down an endless chain;
   *  - a delegatable grant (canDelegate) needs an actor assignment that is
   *    itself delegatable, must expire within 90 days, and may not outlive
   *    the actor assignment it derives from;
   *  - NO grant may outlive the actor assignment it derives from: a
   *    temporary (expiring) admin can only make grants that expire no
   *    later than their own, and a PERMANENT grant (expiresAt null)
   *    requires a permanent granting assignment. (Previously a null
   *    expiry slipped past the outlive check, so a temp admin could mint
   *    a permanent admin — Wave9.)
   *  - The grant derives from ONE actor assignment that by itself holds
   *    rbac.assign AND every permission of the granted role for at least
   *    the grant's whole lifetime. The actor's union of assignments does
   *    not count (SEC-05/Wave11): permanent admin + 1-day owner cannot
   *    mint a permanent owner, only an owner grant ending within that day
   *    (derived from the owner assignment itself).
   */
  assignRole(actorId, { userId, roleCode, tenantId = null, expiresAt = null,
    canDelegate = false, reason = null } = {}) {
    this.killSwitch.assertEnabled("roleAssignment");
    assertId("actorId", actorId); assertId("userId", userId); assertId("roleCode", roleCode);
    if (tenantId != null) assertId("tenantId", tenantId);
    const cleanReason = assertReason(reason);
    const role = this._resolveRole(roleCode, tenantId);
    if (!role) fail("ROLE_NOT_FOUND", `role not found: ${roleCode}`, { status: 404 });
    if (role.scope === "platform" && tenantId != null) {
      fail("SCOPE_MISMATCH", "platform role assignments cannot carry a tenantId", { status: 403 });
    }
    if (role.scope === "tenant" && !tenantId) {
      fail("TENANT_REQUIRED", "tenant role assignments require a tenantId");
    }
    if (actorId === userId) {
      fail("SELF_ASSIGNMENT_FORBIDDEN", "an actor cannot assign a role to themselves",
        { status: 403 });
    }
    const scope = role.scope;
    const scopeTenant = scope === "platform" ? null : tenantId;
    this.assertCan(actorId, `${scope}.rbac.assign`, { tenantId: scopeTenant });

    const actorPerms = this._effectivePermissionsRaw(actorId, scope, scopeTenant);
    const exceeding = role.permissions.filter((code) => !actorPerms.has(code));
    if (exceeding.length) {
      fail("DELEGATION_EXCEEDS_ACTOR",
        "cannot assign a role holding permissions the actor does not hold",
        { status: 403, details: { exceeding } });
    }
    const duplicate = this._activeAssignments(userId, scope, scopeTenant)
      .some((a) => a.roleCode === roleCode);
    if (duplicate) {
      conflict("ASSIGNMENT_CONFLICT", `${userId} already holds active role ${roleCode} in this scope`);
    }
    const nowMs = this.now();
    const expiryMs = parseExpiry(expiresAt, nowMs,
      canDelegate ? { maxMs: MAX_DELEGATABLE_MS } : {});
    if (canDelegate && expiryMs == null) {
      fail("DELEGATION_LIMIT", "a delegatable assignment must have an expiresAt (<= 90 days)",
        { status: 403 });
    }
    // The granting assignment this grant derives from: ONE actor assignment
    // carrying rbac.assign + the role's full permission set, covering the
    // grant's whole lifetime (see _coveringAssignment — union does not
    // count), within depth and delegatability limits.
    const granting = this._coveringAssignment(actorId, scope, scopeTenant,
      [`${scope}.rbac.assign`, ...role.permissions],
      { expiryMs, eligible: (a) => a.delegationDepth < this.maxDelegationDepth &&
          (!canDelegate || a.canDelegate) });
    if (!granting) {
      fail("DELEGATION_LIMIT",
        canDelegate
          ? "no delegatable actor assignment can cover this grant (depth/expiry limit)"
          : "no single actor assignment can cover this grant (depth limit, or grant would outlive the assignment holding its permissions; permanent grants need a permanent assignment holding the full role)",
        { status: 403 });
    }
    const assignment = this._newAssignment({
      userId, roleCode, scope, tenantId: scopeTenant, grantedBy: actorId,
      canDelegate: Boolean(canDelegate),
      delegationDepth: granting.delegationDepth + 1, expiresAt: expiryMs,
    });
    this._emit("role_assigned", {
      actorId, userId, tenantId: scopeTenant, roleCode, assignmentId: assignment.id,
      detail: { canDelegate: assignment.canDelegate,
        delegationDepth: assignment.delegationDepth,
        expiresAt: iso(expiryMs), reason: cleanReason },
    });
    this.store.assignments.set(assignment.id, assignment);
    return this._publicAssignment(assignment);
  }

  /**
   * Revoke an assignment. NEVER kill-switch gated: de-escalation must work
   * even while the module is off, so authority is checked against the raw
   * assignments, ignoring the switch. The last active tenant_owner /
   * platform_super_admin cannot be revoked (no orphaned tenant/platform).
   * Idempotent for an already-revoked assignment (authority still checked
   * first, so assignment ids cannot be probed by unauthorized actors).
   *
   * SEC-05 (Wave11): holding `<scope>.rbac.revoke` alone is not enough —
   * a tenant_admin could revoke the real tenant_owner. A non-self revoke
   * needs ONE actor assignment that holds rbac.revoke AND every permission
   * of the target assignment (equal-or-higher rank, no union), covering
   * the target's whole remaining lifetime: revoking a permanent assignment
   * is a permanent effect, so a temporary owner/admin cannot do it.
   * Self-revoke is exempt (last-holder guard still applies).
   */
  revokeRole(actorId, assignmentId, { reason } = {}) {
    assertId("actorId", actorId); assertId("assignmentId", assignmentId);
    const cleanReason = assertReason(reason, { required: true });
    const a = this.store.assignments.get(assignmentId);
    if (!a) notFound("assignment");
    const isSelf = actorId === a.userId;
    if (!isSelf) {
      const actorPerms = this._effectivePermissionsRaw(actorId, a.scope, a.tenantId);
      if (!actorPerms.has(`${a.scope}.rbac.revoke`)) {
        denied(`permission denied: ${a.scope}.rbac.revoke`,
          { permission: `${a.scope}.rbac.revoke`, reason: "not_granted" });
      }
      const targetPerms = this._permissionsOfAssignment(a);
      const covering = this._coveringAssignment(actorId, a.scope, a.tenantId,
        [`${a.scope}.rbac.revoke`, ...targetPerms], { expiryMs: a.expiresAt });
      if (!covering) {
        const exceeding = targetPerms.filter((code) => !actorPerms.has(code));
        denied(
          "cannot revoke an assignment holding permissions beyond a single " +
          "assignment of the actor covering its lifetime (equal-or-higher rank required)",
          { permission: `${a.scope}.rbac.revoke`, reason: "revoke_exceeds_actor",
            ...(exceeding.length ? { exceeding } : {}) });
      }
    }
    if (a.revokedAt) return { ...this._publicAssignment(a), alreadyRevoked: true };
    if (this._isActive(a) &&
        (a.roleCode === "tenant_owner" || a.roleCode === "platform_super_admin")) {
      const holders = [...this.store.assignments.values()].filter((x) =>
        x.roleCode === a.roleCode && x.scope === a.scope &&
        x.tenantId === a.tenantId && this._isActive(x));
      if (holders.length <= 1) {
        conflict("LAST_HOLDER_PROTECTED",
          `cannot revoke the last active ${a.roleCode}; assign a successor first`);
      }
    }
    this._emit("role_revoked", {
      actorId, userId: a.userId, tenantId: a.tenantId, roleCode: a.roleCode,
      assignmentId: a.id, detail: { reason: cleanReason, selfRevoke: isSelf },
    });
    a.revokedAt = this.now();
    a.revokeReason = cleanReason;
    return { ...this._publicAssignment(a), alreadyRevoked: false };
  }

  // ---------- host membership sync (never routed) ----------
  /**
   * Mirror tenant-module membership into RBAC (Wave 10 wiring). The
   * tenant module is the authority for WHO belongs to a tenant with
   * WHICH system role (owner/admin/manager/member/viewer); this method
   * makes the tenant-scope system-role assignment match, so the server
   * permission checker and the tenant service never disagree.
   *
   * Host-only, like bootstrap: no HTTP route reaches it, and the HTTP
   * assignment routes refuse tenant system roles (membership endpoints
   * own those). Custom-role assignments are left untouched on a role
   * change (separately granted), but roleCode=null (member removed)
   * revokes EVERY tenant-scope assignment for the user in that tenant,
   * so a later re-join cannot resurrect old grants.
   *
   * Not kill-switch gated: the mirror must stay correct while the
   * module is off (checks deny while off; re-enabling must not revive
   * a removed member). Last-owner guard: syncing the last active
   * tenant_owner away is refused unless force=true — the wiring layer
   * passes force only after the tenant module itself enforced its
   * LAST_OWNER rule; direct host callers get the guard.
   * Idempotent: syncing the role already held changes nothing.
   */
  syncTenantMembership({ tenantId, userId, roleCode = null, actorId = "system", reason, force = false } = {}) {
    assertId("tenantId", tenantId); assertId("userId", userId); assertId("actorId", actorId);
    const cleanReason = assertReason(reason, { required: true });
    let role = null;
    if (roleCode !== null) {
      role = ROLE_BY_CODE.get(roleCode) ?? null;
      if (!role) fail("ROLE_NOT_FOUND", `role not found: ${roleCode}`, { status: 404 });
      if (role.scope !== "tenant") {
        fail("SCOPE_MISMATCH", `sync only mirrors tenant system roles, not ${roleCode}`, { status: 403 });
      }
    }
    const active = this._activeAssignments(userId, "tenant", tenantId);
    const isSystemTenant = (a) => ROLE_BY_CODE.get(a.roleCode)?.scope === "tenant";
    const keep = roleCode === null
      ? null
      : active.find((a) => a.roleCode === roleCode) ?? null;
    const toRevoke = active.filter((a) =>
      a !== keep && (roleCode === null || isSystemTenant(a)));
    if (!force && toRevoke.some((a) => a.roleCode === "tenant_owner")) {
      const holders = [...this.store.assignments.values()].filter((x) =>
        x.roleCode === "tenant_owner" && x.scope === "tenant" &&
        x.tenantId === tenantId && this._isActive(x));
      if (holders.length <= 1) {
        conflict("LAST_HOLDER_PROTECTED",
          "cannot sync away the last active tenant_owner; assign a successor first");
      }
    }
    const revoked = [];
    for (const a of toRevoke) {
      this._emit("role_revoked", {
        actorId, userId, tenantId, roleCode: a.roleCode, assignmentId: a.id,
        detail: { sync: true, reason: cleanReason },
      });
      a.revokedAt = this.now();
      a.revokeReason = cleanReason;
      revoked.push(a.id);
    }
    let assignment = keep;
    let created = false;
    if (roleCode !== null && !keep) {
      assignment = this._newAssignment({
        userId, roleCode, scope: "tenant", tenantId, grantedBy: actorId,
        canDelegate: true, delegationDepth: 0, expiresAt: null,
      });
      this._emit("role_assigned", {
        actorId, userId, tenantId, roleCode, assignmentId: assignment.id,
        detail: { sync: true, reason: cleanReason },
      });
      this.store.assignments.set(assignment.id, assignment);
      created = true;
    }
    return {
      tenantId, userId, roleCode,
      assignmentId: assignment?.id ?? null, created, revoked,
    };
  }

  // ---------- tenant custom roles ----------
  listCustomRoles(tenantId) {
    assertId("tenantId", tenantId);
    return [...this.store.customRoles.values()]
      .filter((r) => r.tenantId === tenantId)
      .map((r) => ({ ...r, permissions: [...r.permissions] }));
  }
  getCustomRole(tenantId, code) {
    const r = this.store.customRoles.get(this.store.customKey(tenantId, code));
    if (!r) fail("ROLE_NOT_FOUND", `custom role not found: ${code}`, { status: 404 });
    return { ...r, permissions: [...r.permissions] };
  }
  _assertCustomSubset(actorId, tenantId, permissions) {
    const actorPerms = this._effectivePermissionsRaw(actorId, "tenant", tenantId);
    const exceeding = permissions.filter((code) => !actorPerms.has(code));
    if (exceeding.length) {
      fail("DELEGATION_EXCEEDS_ACTOR",
        "custom role cannot hold permissions the actor does not hold in this tenant",
        { status: 403, details: { exceeding } });
    }
  }
  createCustomRole(actorId, { tenantId, code, name, permissions } = {}) {
    this.killSwitch.assertEnabled("customRoles");
    assertId("actorId", actorId); assertId("tenantId", tenantId);
    assertCustomRoleCode(code);
    const cleanName = assertRoleName(name);
    const cleanPerms = assertCustomPermissions(permissions);
    this.assertCan(actorId, "tenant.rbac.custom.create", { tenantId });
    this._assertCustomSubset(actorId, tenantId, cleanPerms);
    const key = this.store.customKey(tenantId, code);
    if (this.store.customRoles.has(key)) {
      conflict("CUSTOM_ROLE_EXISTS", `custom role already exists in this tenant: ${code}`);
    }
    const custom = {
      code, name: cleanName, scope: "tenant", tenantId, system: false,
      permissions: cleanPerms, version: 1, createdBy: actorId,
      createdAt: iso(this.now()), updatedAt: iso(this.now()),
    };
    this._emit("custom_role_created", {
      actorId, tenantId, roleCode: code, detail: { permissions: cleanPerms },
    });
    this.store.customRoles.set(key, custom);
    return { ...custom, permissions: [...cleanPerms] };
  }
  updateCustomRole(actorId, { tenantId, code, name = null, permissions = null } = {}) {
    this.killSwitch.assertEnabled("customRoles");
    assertId("actorId", actorId); assertId("tenantId", tenantId);
    const existing = this.store.customRoles.get(this.store.customKey(tenantId, code));
    if (!existing) fail("ROLE_NOT_FOUND", `custom role not found: ${code}`, { status: 404 });
    if (name == null && permissions == null) {
      fail("CUSTOM_ROLE_INVALID", "nothing to update: pass name and/or permissions");
    }
    const cleanName = name == null ? existing.name : assertRoleName(name);
    const cleanPerms = permissions == null
      ? [...existing.permissions] : assertCustomPermissions(permissions);
    this.assertCan(actorId, "tenant.rbac.custom.update", { tenantId });
    // Expanding a custom role expands every assignee, so the NEW set must
    // still be a subset of the editor's own permissions.
    this._assertCustomSubset(actorId, tenantId, cleanPerms);
    // Expansion is a permanent grant to existing (possibly permanent)
    // assignees, so a temporary admin may shrink/rename but not expand:
    // expansion needs a permanent actor assignment covering the new set.
    const expanding = cleanPerms.some((code) => !existing.permissions.includes(code));
    if (expanding) {
      const permanentCover = this._activeAssignments(actorId, "tenant", tenantId)
        .filter((a) => a.expiresAt == null)
        .some((a) => {
          const perms = this._permissionsOfAssignment(a);
          return perms.includes("tenant.rbac.custom.update") &&
            cleanPerms.every((code) => perms.includes(code));
        });
      if (!permanentCover) {
        fail("DELEGATION_LIMIT",
          "expanding a custom role requires a permanent actor assignment (temporary admins cannot make permanent grants)",
          { status: 403 });
      }
    }
    const updated = { ...existing, name: cleanName, permissions: cleanPerms,
      version: existing.version + 1, updatedAt: iso(this.now()) };
    this._emit("custom_role_updated", {
      actorId, tenantId, roleCode: code,
      detail: { before: [...existing.permissions], after: cleanPerms, version: updated.version },
    });
    this.store.customRoles.set(this.store.customKey(tenantId, code), updated);
    return { ...updated, permissions: [...cleanPerms] };
  }
  deleteCustomRole(actorId, { tenantId, code } = {}) {
    this.killSwitch.assertEnabled("customRoles");
    assertId("actorId", actorId); assertId("tenantId", tenantId);
    const key = this.store.customKey(tenantId, code);
    if (!this.store.customRoles.has(key)) {
      fail("ROLE_NOT_FOUND", `custom role not found: ${code}`, { status: 404 });
    }
    this.assertCan(actorId, "tenant.rbac.custom.delete", { tenantId });
    const inUse = [...this.store.assignments.values()].some((a) =>
      a.roleCode === code && a.scope === "tenant" && a.tenantId === tenantId && this._isActive(a));
    if (inUse) {
      conflict("ROLE_IN_USE", "custom role has active assignments; revoke them first");
    }
    this._emit("custom_role_deleted", { actorId, tenantId, roleCode: code, detail: {} });
    this.store.customRoles.delete(key);
    return { deleted: true, code, tenantId };
  }

  // ---------- kill-switch (host-level) ----------
  /**
   * Host-level control: deliberately NOT gated by an RBAC check inside this
   * module, because with the module off every check denies and the switch
   * could never be turned back on. The host must gate the call itself
   * (platform.kill_switch.toggle while on, break-glass procedure while off).
   */
  setKillSwitch(actorId, flag, value, { reason = null } = {}) {
    assertId("actorId", actorId);
    return this.killSwitch.set(flag, value, {
      by: actorId, reason,
      onChange: (rec) => this._emit("kill_switch_changed", {
        actorId, detail: { flag: rec.flag, value: rec.value, reason: rec.reason },
      }),
    });
  }
}
