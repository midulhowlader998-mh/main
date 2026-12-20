/**
 * In-memory reference store — the contract a production adapter implements
 * over migrations/0001_rbac.sql. Records are plain JSON-safe objects.
 * Custom roles are keyed per tenant: the same code in two tenants is two
 * unrelated roles.
 */
export class RbacStore {
  constructor() {
    this.assignments = new Map(); // id -> assignment
    this.customRoles = new Map(); // `${tenantId}:${code}` -> custom role
    this.auditLog = [];
    // Wave 23 audit cap bookkeeping (service.js owns the policy):
    // entries that left memory through rotation, split by whether
    // the host archive callback accepted them (archived) or they
    // were truncated with no archive sink (dropped). The durable
    // record in PostgreSQL mode is rbac_audit_log; these counters
    // only describe this process's retained window.
    this.auditTotalEmitted = 0;
    this.auditArchivedCount = 0;
    this.auditDroppedCount = 0;
    this.auditLastArchivedAt = null;
    // Latest kill_switch_changed event per flag, loaded separately
    // at hydrate so cap rotation can never lose flag state.
    this.killSwitchAuditEvents = [];
  }
  customKey(tenantId, code) { return `${tenantId}:${code}`; }
  snapshot() {
    return structuredClone({
      assignments: [...this.assignments.values()],
      customRoles: [...this.customRoles.values()],
      auditLog: this.auditLog,
      auditStats: {
        totalEmitted: this.auditTotalEmitted,
        archived: this.auditArchivedCount,
        dropped: this.auditDroppedCount,
        lastArchivedAt: this.auditLastArchivedAt,
      },
    });
  }
}
