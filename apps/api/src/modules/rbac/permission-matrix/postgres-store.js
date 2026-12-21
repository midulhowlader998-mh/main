/**
 * PostgreSQL persistence for matrix versions + the append-only cell-change
 * ledger (migration 0006_permission_matrix.sql), over the packages/db
 * adapter port. Tenant rows run through db.withTenant(tenantId) so RLS
 * binds them; platform rows (tenant_id NULL) run on the plain connection,
 * which must be the BYPASSRLS service role when roles are on — the same
 * boundary as postgres-store.js.
 *
 * Honest scope: verified over a recording fake pool in tests, NOT a live
 * PostgreSQL. Wiring every cell edit through bumpAndRecord (and reading
 * the shared version across instances) is coordinator work; nothing here
 * claims the live service is already database-backed.
 */
import { PERMISSION_BY_CODE } from "../catalog.js";
import { fail } from "../errors.js";
import { assertId, assertReason } from "../validation.js";
import { assertScope } from "./matrix.js";

export class PostgresPermissionMatrixStore {
  constructor(db) {
    if (!db || typeof db.query !== "function" || typeof db.transaction !== "function") {
      throw new TypeError(
        "PostgresPermissionMatrixStore needs a packages/db adapter " +
        "({ query, transaction, withTenant })");
    }
    this.db = db;
  }

  async #scopedTx(tenantId, fn) {
    if (tenantId && typeof this.db.withTenant === "function") {
      return this.db.withTenant(tenantId, fn);
    }
    return this.db.transaction(fn);
  }

  async #scoped(tenantId, fn) {
    if (tenantId && typeof this.db.withTenant === "function") {
      return this.db.withTenant(tenantId, fn);
    }
    return fn(this.db);
  }

  #checkScopeTenant(scope, tenantId) {
    assertScope(scope);
    if (scope === "tenant" && !tenantId) {
      fail("TENANT_REQUIRED", "tenant matrix version requires tenantId");
    }
    if (scope === "platform" && tenantId != null) {
      fail("SCOPE_MISMATCH", "platform matrix version cannot carry a tenantId",
        { status: 403 });
    }
  }

  /** Current shared version; 1 when no change has ever been recorded. */
  async getVersion(scope, tenantId = null) {
    this.#checkScopeTenant(scope, tenantId);
    const { rows } = await this.#scoped(tenantId, (q) => q.query(
      "SELECT version FROM rbac_permission_matrix_versions " +
        "WHERE scope = $1 AND tenant_id IS NOT DISTINCT FROM $2",
      [scope, tenantId]));
    return rows.length ? Number(rows[0].version) : 1;
  }

  /**
   * Atomically bump the version and append the change-ledger row, so a
   * version number never exists without its recorded reason, and a change
   * is never recorded without the version it produced. Returns the new
   * version. `expectedVersion` (when given) is checked inside the same
   * transaction: a concurrent edit makes this fail with
   * MATRIX_VERSION_CONFLICT instead of half-applying.
   */
  async bumpAndRecord({ scope, tenantId = null, roleCode, permission,
    action, actorId, reason, expectedVersion = null } = {}) {
    this.#checkScopeTenant(scope, tenantId);
    if (action !== "grant" && action !== "revoke") {
      fail("INVALID_ACTION", `action must be "grant" or "revoke", got: ${action}`);
    }
    assertId("roleCode", roleCode);
    assertId("actorId", actorId);
    assertReason(reason, { required: true });
    const perm = PERMISSION_BY_CODE.get(permission);
    if (!perm) fail("UNKNOWN_PERMISSION", `unknown permission: ${permission}`);
    if (perm.scope !== scope) {
      fail("SCOPE_MISMATCH",
        `${perm.scope} permission ${permission} cannot change in ${scope} matrix`,
        { status: 403 });
    }
    return this.#scopedTx(tenantId, async (tx) => {
      // Seed the version row first: SELECT ... FOR UPDATE cannot lock a
      // row that does not exist, so two concurrent first edits could
      // both read version 1 and both write version 2. The insert takes
      // the row lock (or waits on the unique index) before the read.
      await tx.query(
        "INSERT INTO rbac_permission_matrix_versions " +
          "(scope, tenant_id, version, updated_by, updated_at) " +
          "VALUES ($1, $2, 1, $3, now()) " +
          "ON CONFLICT (scope, tenant_key) DO NOTHING",
        [scope, tenantId, actorId]);
      const current = await tx.query(
        "SELECT version FROM rbac_permission_matrix_versions " +
          "WHERE scope = $1 AND tenant_id IS NOT DISTINCT FROM $2 FOR UPDATE",
        [scope, tenantId]);
      const currentVersion = current.rows.length
        ? Number(current.rows[0].version) : 1;
      if (expectedVersion != null && expectedVersion !== currentVersion) {
        fail("MATRIX_VERSION_CONFLICT",
          `matrix version is ${currentVersion}, expected ${expectedVersion}`,
          { status: 409 });
      }
      const nextVersion = currentVersion + 1;
      await tx.query(
        "INSERT INTO rbac_permission_matrix_versions " +
          "(scope, tenant_id, version, updated_by, updated_at) " +
          "VALUES ($1, $2, $3, $4, now()) " +
          "ON CONFLICT (scope, tenant_key) DO UPDATE SET " +
          "version = EXCLUDED.version, updated_by = EXCLUDED.updated_by, " +
          "updated_at = now()",
        [scope, tenantId, nextVersion, actorId]);
      await tx.query(
        "INSERT INTO rbac_permission_matrix_changes " +
          "(scope, tenant_id, role_code, permission_code, action, actor_id, " +
          "reason, matrix_version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
        [scope, tenantId, roleCode, permission, action, actorId, reason,
          nextVersion]);
      return nextVersion;
    });
  }

  /** Change ledger for one scope/tenant, oldest first, bounded. */
  async listChanges({ scope, tenantId = null, limit = 1000 } = {}) {
    this.#checkScopeTenant(scope, tenantId);
    if (!Number.isInteger(limit) || limit < 1 || limit > 10_000) {
      throw new TypeError(`listChanges limit must be 1..10000, got ${limit}`);
    }
    const { rows } = await this.#scoped(tenantId, (q) => q.query(
      "SELECT scope, tenant_id, role_code, permission_code, action, " +
        "actor_id, reason, matrix_version, created_at " +
        "FROM rbac_permission_matrix_changes " +
        "WHERE scope = $1 AND tenant_id IS NOT DISTINCT FROM $2 " +
        "ORDER BY id ASC LIMIT $3",
      [scope, tenantId, limit]));
    return rows.map((r) => ({
      scope: r.scope,
      tenantId: r.tenant_id ?? null,
      roleCode: r.role_code,
      permission: r.permission_code,
      action: r.action,
      actorId: r.actor_id,
      reason: r.reason,
      matrixVersion: Number(r.matrix_version),
      createdAt: r.created_at instanceof Date
        ? r.created_at.toISOString() : r.created_at,
    }));
  }
}

export function createPostgresPermissionMatrixStore(db) {
  return new PostgresPermissionMatrixStore(db);
}
