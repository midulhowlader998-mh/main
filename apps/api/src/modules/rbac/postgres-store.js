import { createHash } from "node:crypto";
import { RbacError, conflict, fail } from "./errors.js";
import { RbacStore } from "./store.js";
import { DEFAULT_AUDIT_LOG_MAX_ENTRIES } from "./service.js";

/**
 * PostgreSQL persistence for RBAC over the packages/db adapter port.
 *
 * Host wiring (coordinator-owned):
 *   import { createPostgresAdapter } from ".../packages/db/src/index.js";
 *   const pg = new PostgresRbacStore(createPostgresAdapter({ env }));
 *   const store = await pg.hydrate();          // RbacStore for RbacService
 *   const service = new RbacService({ store });
 * Requires migrations 0001 + 0002 applied (0002 lets a deleted custom
 * role leave assignment history with role_id NULL).
 *
 * Honest scope: RbacService is synchronous over the in-memory RbacStore,
 * so this adapter is the durable layer beside it, NOT a drop-in store:
 * hydrate() loads a snapshot at boot and the write methods below persist
 * each mutation (assignment insert/revoke, custom-role upsert/delete,
 * audit append) in the same shapes the service produces. Wiring every
 * service mutation through to these writes (or making the service async)
 * is host/coordinator work; nothing here claims the live service is
 * already database-backed.
 *
 * Record shapes match store.js exactly: assignment timestamps are epoch
 * ms (expiresAt/createdAt/revokedAt, null when absent), custom roles
 * carry a sorted permissions array, audit events keep the _emit shape
 * ({ type, at, actorId?, userId?, tenantId?, roleCode?, assignmentId?,
 * detail? }) with absent fields absent, not null.
 *
 * Isolation: 0003 puts FORCE RLS on assignments/audit (direct
 * tenant policy) and roles/permissions (system rows readable,
 * own-tenant custom rows writable). Wave 29 split the store on
 * exactly that boundary (the surface createTenantModuleAdapter
 * routes on): tenant assignment insert/revoke, custom-role
 * upsert/delete and tenant audit appends run through
 * db.withTenant(tenantId); platform assignments/audit
 * (tenant_id NULL), kill-switch audit events and the whole-store
 * hydrate/list/count reads run on the plain connection, which
 * must be the BYPASSRLS service role when roles are on -- the
 * platform permission checker must never run under a tenant
 * context. Wiring does NOT route rbac to main_app yet (first
 * step: split proven by statement shape + pg-proof denial rows;
 * the routing flip is a later counted step), so today
 * withTenant runs under main_service + app.tenant_id. Every
 * tenant-scoped statement also filters tenant_id explicitly,
 * and scope separation is additionally enforced by the 0001
 * triggers.
 */

const ASSIGNMENT_COLS =
  "id, user_id, role_code, scope, tenant_id, granted_by, can_delegate, " +
  "delegation_depth, expires_at, revoked_at, revoke_reason, created_at";

/** pg returns Date for timestamptz; fakes may return ISO strings / ms. */
function toMs(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number") return value;
  return new Date(value).getTime();
}
function isoOf(ms) {
  return ms === null || ms === undefined ? null : new Date(ms).toISOString();
}
function iso(value) {
  if (value instanceof Date) return value.toISOString();
  return new Date(value).toISOString();
}

function toAssignment(r) {
  return {
    id: r.id, userId: r.user_id, roleCode: r.role_code, scope: r.scope,
    tenantId: r.tenant_id ?? null, grantedBy: r.granted_by,
    canDelegate: r.can_delegate, delegationDepth: r.delegation_depth,
    expiresAt: toMs(r.expires_at), revokedAt: toMs(r.revoked_at),
    revokeReason: r.revoke_reason ?? null, createdAt: toMs(r.created_at),
  };
}
function toCustomRole(r) {
  return {
    code: r.code, name: r.name, scope: "tenant", tenantId: r.tenant_id,
    system: false,
    permissions: [...(r.permissions ?? [])].sort(),
    version: r.version, createdBy: r.created_by,
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function toAuditEvent(r) {
  const event = { type: r.type, at: iso(r.created_at) };
  if (r.actor_id !== null && r.actor_id !== undefined) event.actorId = r.actor_id;
  if (r.user_id !== null && r.user_id !== undefined) event.userId = r.user_id;
  // _emit always carries tenantId (null for platform) on scoped events,
  // but kill_switch_changed has none; the table cannot tell those apart,
  // so tenantId is always present after a round-trip. Callers must treat
  // null and absent alike (the service already does: `?? null`).
  event.tenantId = r.tenant_id ?? null;
  if (r.role_code !== null && r.role_code !== undefined) event.roleCode = r.role_code;
  if (r.assignment_id !== null && r.assignment_id !== undefined) {
    event.assignmentId = r.assignment_id;
  }
  const detail = typeof r.detail === "string" ? JSON.parse(r.detail) : r.detail;
  if (detail && Object.keys(detail).length) event.detail = detail;
  return event;
}

/** Deterministic custom-role row id (the record itself carries no id). */
export function customRoleRowId(tenantId, code) {
  const hash = createHash("sha256").update(`${tenantId}\0${code}`).digest("hex");
  return `role_custom_${hash.slice(0, 32)}`;
}

function pgCause(err) {
  return err?.cause ?? err;
}

export class PostgresRbacStore {
  constructor(db) {
    if (!db || typeof db.query !== "function" || typeof db.transaction !== "function") {
      throw new TypeError(
        "PostgresRbacStore needs a packages/db adapter ({ query, transaction, withTenant })");
    }
    this.db = db;
  }

  /**
   * Tenant write: db.withTenant(tenantId) inside one transaction
   * when the record carries a tenant; plain transaction for
   * platform rows (tenant_id NULL).
   */
  async #scopedTx(tenantId, fn) {
    if (tenantId && typeof this.db.withTenant === "function") {
      return this.db.withTenant(tenantId, fn);
    }
    return this.db.transaction(fn);
  }

  /** Single-statement variant of #scopedTx. */
  async #scoped(tenantId, fn) {
    if (tenantId && typeof this.db.withTenant === "function") {
      return this.db.withTenant(tenantId, fn);
    }
    return fn(this.db);
  }

  // ---------- assignments ----------

  /**
   * Persist one assignment (the shape _newAssignment produces).
   * Resolves role_id from rbac_roles (system seed or the tenant's custom
   * role) and refuses scope/tenant mismatches before inserting; the 0001
   * trigger re-checks. An expired-but-unrevoked assignment for the same
   * user+role+scope+tenant is first closed as revoked-at-expiry, because
   * the one-active partial unique index cannot see expiry (now() is not
   * immutable) while the service allows re-granting after expiry.
   * Duplicate active assignment -> ASSIGNMENT_CONFLICT.
   */
  async insertAssignment(assignment) {
    try {
      return await this.#scopedTx(assignment.tenantId ?? null, async (tx) => {
        const role = await tx.query(
          "SELECT id, scope, tenant_id, is_system FROM rbac_roles WHERE code = $1 " +
            "AND (is_system OR tenant_id = $2) ORDER BY is_system DESC LIMIT 1",
          [assignment.roleCode, assignment.tenantId ?? null]);
        if (!role.rows.length) {
          fail("ROLE_NOT_FOUND", `role not found: ${assignment.roleCode}`, { status: 404 });
        }
        const r = role.rows[0];
        if (r.scope !== assignment.scope) {
          fail("SCOPE_MISMATCH",
            `assignment scope ${assignment.scope} does not match role scope ${r.scope}`,
            { status: 403 });
        }
        if (!r.is_system && r.tenant_id !== assignment.tenantId) {
          fail("SCOPE_MISMATCH", "custom role assignment must stay in its tenant",
            { status: 403 });
        }
        await tx.query(
          "UPDATE rbac_role_assignments SET revoked_at = expires_at, " +
            "revoke_reason = 'expired' WHERE user_id = $1 AND role_code = $2 " +
            "AND scope = $3 AND tenant_id IS NOT DISTINCT FROM $4 " +
            "AND revoked_at IS NULL AND expires_at IS NOT NULL AND expires_at <= $5",
          [assignment.userId, assignment.roleCode, assignment.scope,
            assignment.tenantId ?? null, isoOf(assignment.createdAt)]);
        const inserted = await tx.query(
          `INSERT INTO rbac_role_assignments (id, user_id, role_id, role_code, scope, ` +
            "tenant_id, granted_by, can_delegate, delegation_depth, expires_at, " +
            `revoked_at, revoke_reason, created_at) ` +
            "VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) " +
            `RETURNING ${ASSIGNMENT_COLS}`,
          [assignment.id, assignment.userId, r.id, assignment.roleCode,
            assignment.scope, assignment.tenantId ?? null, assignment.grantedBy,
            Boolean(assignment.canDelegate), assignment.delegationDepth,
            isoOf(assignment.expiresAt), isoOf(assignment.revokedAt),
            assignment.revokeReason ?? null, isoOf(assignment.createdAt)]);
        return toAssignment(inserted.rows[0]);
      });
    } catch (err) {
      if (err instanceof RbacError) throw err;
      const cause = pgCause(err);
      if (cause?.code === "23505" &&
          String(cause.constraint ?? "").includes("assignments_active")) {
        conflict("ASSIGNMENT_CONFLICT",
          `${assignment.userId} already holds active role ${assignment.roleCode} in this scope`);
      }
      throw err;
    }
  }

  /**
   * Conditional revoke: true only for the caller that actually
   * revoked. { tenantId } is the assignment's tenant (the
   * write-through passes the record's, null for platform): a
   * tenant revoke runs through db.withTenant and filters
   * tenant_id, so a foreign assignment id touches 0 rows;
   * omitted keeps the legacy plain-connection shape.
   */
  async revokeAssignment(assignmentId, revokedAtMs, reason,
      { tenantId } = {}) {
    const scoped = tenantId !== undefined;
    const { rows } = await this.#scoped(tenantId ?? null, (q) => q.query(
      "UPDATE rbac_role_assignments SET revoked_at = $2, revoke_reason = $3 " +
        "WHERE id = $1 AND revoked_at IS NULL" +
        (scoped ? " AND tenant_id IS NOT DISTINCT FROM $4" : "") +
        " RETURNING id",
      scoped
        ? [assignmentId, isoOf(revokedAtMs), reason, tenantId]
        : [assignmentId, isoOf(revokedAtMs), reason]));
    return rows.length > 0;
  }

  async listAssignments({ userId = null, scope = null, tenantId = undefined,
    activeOnly = false, nowMs = Date.now() } = {}) {
    const where = [];
    const params = [];
    const add = (clause, value) => { params.push(value); where.push(clause.replace("?", `$${params.length}`)); };
    if (userId !== null) add("user_id = ?", userId);
    if (scope !== null) add("scope = ?", scope);
    if (tenantId !== undefined) {
      if (tenantId === null) where.push("tenant_id IS NULL");
      else add("tenant_id = ?", tenantId);
    }
    if (activeOnly) {
      where.push("revoked_at IS NULL");
      add("(expires_at IS NULL OR expires_at > ?)", isoOf(nowMs));
    }
    const { rows } = await this.db.query(
      `SELECT ${ASSIGNMENT_COLS} FROM rbac_role_assignments` +
        (where.length ? ` WHERE ${where.join(" AND ")}` : "") +
        " ORDER BY created_at, id",
      params);
    return rows.map(toAssignment);
  }

  // ---------- tenant custom roles ----------

  /**
   * Insert or replace one custom role + its permission rows atomically.
   * The caller (service) has already validated permissions/delegatability;
   * the scope trigger still refuses platform.* codes in a tenant role.
   */
  async upsertCustomRole(role) {
    return this.#scopedTx(role.tenantId, async (tx) => {
      const id = customRoleRowId(role.tenantId, role.code);
      const upserted = await tx.query(
        "INSERT INTO rbac_roles (id, code, scope, tenant_id, name, is_system, " +
          "version, created_by, created_at, updated_at) " +
          "VALUES ($1,$2,'tenant',$3,$4,false,$5,$6,$7,$8) " +
          "ON CONFLICT (tenant_id, code) WHERE NOT is_system DO UPDATE SET " +
          "name = EXCLUDED.name, version = EXCLUDED.version, " +
          "updated_at = EXCLUDED.updated_at " +
          "RETURNING id, code, tenant_id, name, version, created_by, created_at, updated_at",
        [id, role.code, role.tenantId, role.name, role.version, role.createdBy,
          role.createdAt, role.updatedAt]);
      const row = upserted.rows[0];
      await tx.query("DELETE FROM rbac_role_permissions WHERE role_id = $1", [row.id]);
      if (role.permissions.length) {
        await tx.query(
          "INSERT INTO rbac_role_permissions (role_id, permission_code) " +
            "SELECT $1, unnest($2::text[])",
          [row.id, [...role.permissions].sort()]);
      }
      return toCustomRole({ ...row, permissions: role.permissions });
    });
  }

  /**
   * Delete a tenant custom role. Permission rows cascade; assignment
   * history keeps role_code with role_id set NULL (migration 0002).
   * Returns false when no such role exists in that tenant.
   */
  async deleteCustomRole(tenantId, code) {
    const { rows } = await this.#scoped(tenantId, (q) => q.query(
      "DELETE FROM rbac_roles WHERE tenant_id = $1 AND code = $2 AND NOT is_system " +
        "RETURNING id",
      [tenantId, code]));
    return rows.length > 0;
  }

  async listCustomRoles(tenantId) {
    const { rows } = await this.db.query(
      "SELECT r.code, r.tenant_id, r.name, r.version, r.created_by, " +
        "r.created_at, r.updated_at, " +
        "COALESCE(json_agg(p.permission_code ORDER BY p.permission_code) " +
        "FILTER (WHERE p.permission_code IS NOT NULL), '[]'::json) AS permissions " +
        "FROM rbac_roles r LEFT JOIN rbac_role_permissions p ON p.role_id = r.id " +
        "WHERE r.tenant_id = $1 AND NOT r.is_system " +
        "GROUP BY r.id ORDER BY r.code",
      [tenantId]);
    return rows.map(toCustomRole);
  }

  // ---------- audit (append-only table) ----------

  async appendAudit(event) {
    await this.#scoped(event.tenantId ?? null, (q) => q.query(
      "INSERT INTO rbac_audit_log (type, actor_id, user_id, tenant_id, role_code, " +
        "assignment_id, detail, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8)",
      [event.type, event.actorId ?? null, event.userId ?? null,
        event.tenantId ?? null, event.roleCode ?? null,
        event.assignmentId ?? null, JSON.stringify(event.detail ?? {}),
        event.at ?? new Date().toISOString()]));
  }

  async listAudit({ tenantId = undefined, limit = 1000, latest = false } = {}) {
    if (!Number.isInteger(limit) || limit < 1) {
      throw new TypeError(`listAudit limit must be a positive integer, got ${limit}`);
    }
    const params = [];
    let where = "";
    if (tenantId !== undefined) {
      if (tenantId === null) where = " WHERE tenant_id IS NULL";
      else { params.push(tenantId); where = " WHERE tenant_id = $1"; }
    }
    params.push(limit);
    // latest=true: newest `limit` rows, returned oldest-first so
    // the retained window keeps emission order (Wave 23 cap).
    const { rows } = await this.db.query(
      "SELECT type, actor_id, user_id, tenant_id, role_code, assignment_id, " +
        `detail, created_at FROM rbac_audit_log${where} ` +
        `ORDER BY id ${latest ? "DESC" : "ASC"} LIMIT $${params.length}`,
      params);
    const events = rows.map(toAuditEvent);
    return latest ? events.reverse() : events;
  }

  /** Total durable audit rows (the archive the cap rotates into). */
  async countAudit() {
    const { rows } = await this.db.query(
      "SELECT count(*)::int AS n FROM rbac_audit_log");
    return rows[0]?.n ?? 0;
  }

  /**
   * Latest kill_switch_changed event per flag. Loaded separately
   * from the retained window so audit-cap rotation can never lose
   * flag state across a restart (flags replay from these events).
   */
  async latestKillSwitchEvents() {
    const { rows } = await this.db.query(
      "SELECT DISTINCT ON (detail->>'flag') type, actor_id, user_id, " +
        "tenant_id, role_code, assignment_id, detail, created_at " +
        "FROM rbac_audit_log WHERE type = 'kill_switch_changed' " +
        "ORDER BY detail->>'flag', id DESC");
    return rows.map(toAuditEvent);
  }

  // ---------- snapshot / hydrate ----------

  /**
   * Whole-store snapshot in RbacStore.snapshot() shape. The audit
   * window is bounded (Wave 23): newest `auditLimit` events plus
   * the durable total and latest kill-switch events, never the
   * whole append-only table into memory.
   */
  async loadSnapshot({ auditLimit = DEFAULT_AUDIT_LOG_MAX_ENTRIES } = {}) {
    const assignments = await this.listAssignments();
    const { rows } = await this.db.query(
      "SELECT r.code, r.tenant_id, r.name, r.version, r.created_by, " +
        "r.created_at, r.updated_at, " +
        "COALESCE(json_agg(p.permission_code ORDER BY p.permission_code) " +
        "FILTER (WHERE p.permission_code IS NOT NULL), '[]'::json) AS permissions " +
        "FROM rbac_roles r LEFT JOIN rbac_role_permissions p ON p.role_id = r.id " +
        "WHERE NOT r.is_system GROUP BY r.id ORDER BY r.tenant_id, r.code");
    const auditLog = await this.listAudit({ limit: auditLimit, latest: true });
    const auditTotal = await this.countAudit();
    const killSwitchAuditEvents = await this.latestKillSwitchEvents();
    return {
      assignments, customRoles: rows.map(toCustomRole), auditLog,
      auditTotal, killSwitchAuditEvents,
    };
  }

  /** Load a ready-to-use in-memory RbacStore for RbacService. */
  async hydrate(store = new RbacStore(), { auditLimit } = {}) {
    const snapshot = await this.loadSnapshot(
      auditLimit === undefined ? {} : { auditLimit });
    for (const a of snapshot.assignments) store.assignments.set(a.id, a);
    for (const r of snapshot.customRoles) {
      store.customRoles.set(store.customKey(r.tenantId, r.code), r);
    }
    store.auditLog.push(...snapshot.auditLog);
    // Events older than the retained window are archived in the
    // append-only table itself — counted, never silently vanished.
    store.auditTotalEmitted = snapshot.auditTotal;
    store.auditArchivedCount = Math.max(
      0, snapshot.auditTotal - snapshot.auditLog.length);
    store.auditLastArchivedAt = store.auditArchivedCount > 0
      ? snapshot.auditLog[0]?.at ?? null : null;
    store.killSwitchAuditEvents = snapshot.killSwitchAuditEvents;
    return store;
  }
}

export function createPostgresRbacStore(db) {
  return new PostgresRbacStore(db);
}
