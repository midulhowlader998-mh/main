/**
 * Effective-permission cache with version + fingerprint invalidation.
 *
 * The failure this prevents: a permission is revoked (assignment revoked,
 * custom role shrunk, kill-switch off) but a cached/session copy keeps
 * granting it. An entry is served only when ALL of these still hold:
 *  - the matrix version for its scope/tenant is unchanged;
 *  - its fingerprint is unchanged — kill-switch state, the user's own
 *    assignments (id/role/expiry/revocation) and the version+set of every
 *    custom role those assignments reference;
 *  - it is inside its validity window: the smaller of the TTL and the
 *    nearest assignment expiry, so a grant never outlives its assignment
 *    through the cache.
 * Fingerprint re-checking means correctness does not depend on the host
 * remembering to wire handleAuditEvent; that hook is an optimisation that
 * also drops entries early. Honest cost: the fingerprint reads the user's
 * assignment list, so the cache saves the permission-set union/sort, not
 * the store read. While the module kill-switch is off the cache serves
 * nothing: the answer is the empty set, never a cached grant.
 */
import { createHash } from "node:crypto";
import { ROLE_BY_CODE } from "../catalog.js";
import { fail } from "../errors.js";
import { assertId } from "../validation.js";
import { assertScope } from "./matrix.js";

export const DEFAULT_CACHE_TTL_MS = 30_000;
export const DEFAULT_CACHE_MAX_ENTRIES = 1_000;

export class EffectivePermissionCache {
  constructor({ rbac, matrixService = null, ttlMs = DEFAULT_CACHE_TTL_MS,
    maxEntries = DEFAULT_CACHE_MAX_ENTRIES, now = () => Date.now() } = {}) {
    if (!rbac?.store || typeof rbac.effectivePermissions !== "function") {
      throw new TypeError("EffectivePermissionCache needs an RbacService-shaped rbac");
    }
    if (!Number.isFinite(ttlMs) || ttlMs < 1) {
      fail("CACHE_INVALID", `ttlMs must be a positive number, got ${ttlMs}`);
    }
    if (!Number.isInteger(maxEntries) || maxEntries < 1) {
      fail("CACHE_INVALID", `maxEntries must be a positive integer, got ${maxEntries}`);
    }
    this.rbac = rbac;
    this.matrixService = matrixService;
    this.ttlMs = ttlMs;
    this.maxEntries = maxEntries;
    this.now = now;
    this.entries = new Map(); // key -> entry, insertion order = eviction order
    this.stats = { hits: 0, misses: 0, invalidations: 0, evictions: 0 };
  }

  #key(userId, scope, tenantId) {
    return `${scope}\0${tenantId ?? ""}\0${userId}`;
  }

  #version(scope, tenantId) {
    return this.matrixService ? this.matrixService.version(scope, tenantId) : null;
  }

  /** Everything a cached answer depends on, hashed. */
  #fingerprint(userId, scope, tenantId) {
    const store = this.rbac.store;
    const assignments = [...store.assignments.values()]
      .filter((a) => a.userId === userId && a.scope === scope &&
        (scope === "platform" ? a.tenantId == null : a.tenantId === tenantId))
      .map((a) => [a.id, a.roleCode, a.expiresAt, a.revokedAt])
      .sort((x, y) => String(x[0]).localeCompare(String(y[0])));
    const custom = [];
    for (const a of assignments) {
      if (ROLE_BY_CODE.has(a[1])) continue;
      const role = store.customRoles.get(store.customKey(tenantId, a[1]));
      custom.push(role
        ? [role.code, role.version, [...role.permissions].sort()]
        : [a[1], null, []]); // deleted custom role grants nothing
    }
    const canonical = JSON.stringify({
      module: this.rbac.killSwitch?.isEnabled("module") ?? true,
      assignments,
      custom: custom.sort((x, y) => String(x[0]).localeCompare(String(y[0]))),
    });
    return createHash("sha256").update(canonical).digest("hex");
  }

  #nearestExpiry(userId, scope, tenantId, nowMs) {
    let nearest = null;
    for (const a of this.rbac.store.assignments.values()) {
      if (a.userId !== userId || a.scope !== scope || a.revokedAt) continue;
      if (scope === "platform" ? a.tenantId != null : a.tenantId !== tenantId) continue;
      if (a.expiresAt != null && a.expiresAt > nowMs &&
          (nearest == null || a.expiresAt < nearest)) {
        nearest = a.expiresAt;
      }
    }
    return nearest;
  }

  /**
   * Effective permissions for one user/scope/tenant, cached when provably
   * fresh. Returns { permissions, version, cached, validUntil } where
   * validUntil is epoch ms after which the answer must be re-asked.
   */
  get(userId, args = {}) {
    const { scope, tenantId = null } = args && typeof args === "object" ? args : {};
    assertId("userId", userId);
    assertScope(scope);
    if (scope === "platform" && tenantId != null) {
      fail("SCOPE_MISMATCH", "platform cache cannot carry a tenantId", { status: 403 });
    }
    if (scope === "tenant" && !tenantId) {
      fail("TENANT_REQUIRED", "tenant scope requires tenantId");
    }
    const scopeTenant = scope === "platform" ? null : tenantId;
    const version = this.#version(scope, scopeTenant);
    if (this.rbac.killSwitch && !this.rbac.killSwitch.isEnabled("module")) {
      this.#drop(this.#key(userId, scope, scopeTenant));
      return { permissions: [], version, cached: false, validUntil: this.now() };
    }
    const nowMs = this.now();
    const key = this.#key(userId, scope, scopeTenant);
    const fingerprint = this.#fingerprint(userId, scope, scopeTenant);
    const entry = this.entries.get(key);
    if (entry && entry.fingerprint === fingerprint &&
        entry.version === version && nowMs < entry.validUntil) {
      this.stats.hits += 1;
      // Refresh eviction order.
      this.entries.delete(key);
      this.entries.set(key, entry);
      return { permissions: [...entry.permissions], version,
        cached: true, validUntil: entry.validUntil };
    }
    if (entry) this.#drop(key);
    this.stats.misses += 1;
    const permissions = this.rbac.effectivePermissions(userId,
      { scope, tenantId: scopeTenant });
    const nearest = this.#nearestExpiry(userId, scope, scopeTenant, nowMs);
    const validUntil = Math.min(nowMs + this.ttlMs, nearest ?? Infinity);
    this.entries.set(key, { permissions: [...permissions], fingerprint,
      version, validUntil, userId, scope, tenantId: scopeTenant });
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      this.entries.delete(oldest);
      this.stats.evictions += 1;
    }
    return { permissions, version, cached: false, validUntil };
  }

  #drop(key) {
    if (this.entries.delete(key)) this.stats.invalidations += 1;
  }

  /** Drop one user's entries (all scopes/tenants), or everything. */
  invalidate(userId = null) {
    if (userId == null) {
      this.stats.invalidations += this.entries.size;
      this.entries.clear();
      return;
    }
    for (const [key, entry] of [...this.entries]) {
      if (entry.userId === userId) this.#drop(key);
    }
  }

  /**
   * Audit-hook integration: wire the RBAC/matrix audit stream here so
   * changes drop entries immediately. Correctness never depends on it
   * (fingerprint re-check), it only avoids serving-then-rechecking.
   */
  handleAuditEvent(event) {
    if (!event || typeof event.type !== "string") return;
    switch (event.type) {
      case "role_assigned":
      case "role_revoked":
        if (event.userId) this.invalidate(event.userId);
        break;
      case "custom_role_created":
      case "custom_role_updated":
      case "custom_role_deleted":
      case "matrix_permission_granted":
      case "matrix_permission_revoked":
        for (const [key, entry] of [...this.entries]) {
          if (entry.scope === "tenant" && entry.tenantId === event.tenantId) {
            this.#drop(key);
          }
        }
        break;
      case "kill_switch_changed":
      case "bootstrap_granted":
        this.invalidate();
        break;
      default:
        break;
    }
  }

  snapshotStats() {
    return { ...this.stats, entries: this.entries.size,
      ttlMs: this.ttlMs, maxEntries: this.maxEntries };
  }
}
