/**
 * In-memory reference store — the contract a production adapter implements
 * over migrations/0001_support.sql. Records are plain JSON-safe objects.
 *
 * Tenant isolation is structural: every record lives in exactly one tenant
 * bucket and there is no cross-tenant read path at all. A lookup with the
 * wrong tenantId finds nothing (the service reports NOT_FOUND, so the
 * existence of another tenant's ticket is never revealed).
 */
export class SupportStore {
  #tenants = new Map(); // tenantId -> bucket

  bucket(tenantId, create = false) {
    let b = this.#tenants.get(tenantId);
    if (!b && create) {
      b = {
        tickets: new Map(),       // id -> ticket
        macros: new Map(),        // id -> macro
        idempotency: new Map(),   // `${requesterId}:${key}` -> ticketId
        slaPolicies: null,        // null => DEFAULT_SLA_POLICIES
        auditLog: [],
      };
      this.#tenants.set(tenantId, b);
    }
    return b ?? null;
  }

  ticket(tenantId, ticketId) {
    return this.bucket(tenantId)?.tickets.get(ticketId) ?? null;
  }
  macro(tenantId, macroId) {
    return this.bucket(tenantId)?.macros.get(macroId) ?? null;
  }
  tickets(tenantId) {
    return [...(this.bucket(tenantId)?.tickets.values() ?? [])];
  }
  macros(tenantId) {
    return [...(this.bucket(tenantId)?.macros.values() ?? [])];
  }

  snapshot() {
    const out = {};
    for (const [tenantId, b] of this.#tenants) {
      out[tenantId] = structuredClone({
        tickets: [...b.tickets.values()],
        macros: [...b.macros.values()],
        slaPolicies: b.slaPolicies,
        auditLog: b.auditLog,
      });
    }
    return out;
  }
}
