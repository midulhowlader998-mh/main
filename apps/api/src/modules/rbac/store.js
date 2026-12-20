/**
 * In-memory reference store — the contract a production adapter implements
 * over migrations/0001_rbac_up.sql. Records are plain JSON-safe objects.
 * Custom roles are keyed per tenant: the same code in two tenants is two
 * unrelated roles.
 */
export class RbacStore {
  constructor() {
    this.assignments = new Map(); // id -> assignment
    this.customRoles = new Map(); // `${tenantId}:${code}` -> custom role
    this.auditLog = [];
  }
  customKey(tenantId, code) { return `${tenantId}:${code}`; }
  snapshot() {
    return structuredClone({
      assignments: [...this.assignments.values()],
      customRoles: [...this.customRoles.values()],
      auditLog: this.auditLog,
    });
  }
}
