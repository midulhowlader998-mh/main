import type { Membership, Tenant, TenantRepository } from "./types.js";

/**
 * In-memory TenantRepository for tests and local development.
 * Records are cloned in and out. Production uses PostgreSQL with
 * tenant_id + row-level security behind the same port (ADR-004).
 */
export class InMemoryTenantRepository implements TenantRepository {
  private tenants = new Map<string, Tenant>();
  private memberships = new Map<string, Membership>();

  async insertTenant(tenant: Tenant): Promise<void> {
    this.tenants.set(tenant.id, structuredClone(tenant));
  }
  async updateTenant(tenant: Tenant): Promise<void> {
    this.tenants.set(tenant.id, structuredClone(tenant));
  }
  async findTenantById(id: string): Promise<Tenant | undefined> {
    const found = this.tenants.get(id);
    return found ? structuredClone(found) : undefined;
  }
  async findTenantBySlug(slug: string): Promise<Tenant | undefined> {
    for (const tenant of this.tenants.values()) {
      if (tenant.slug === slug) return structuredClone(tenant);
    }
    return undefined;
  }

  async insertMembership(membership: Membership): Promise<void> {
    this.memberships.set(membership.id, structuredClone(membership));
  }
  async updateMembership(membership: Membership): Promise<void> {
    this.memberships.set(membership.id, structuredClone(membership));
  }
  async deleteMembership(tenantId: string, accountId: string): Promise<void> {
    for (const [id, membership] of this.memberships) {
      if (membership.tenantId === tenantId && membership.accountId === accountId) {
        this.memberships.delete(id);
      }
    }
  }
  async findMembership(tenantId: string, accountId: string): Promise<Membership | undefined> {
    for (const membership of this.memberships.values()) {
      if (membership.tenantId === tenantId && membership.accountId === accountId) {
        return structuredClone(membership);
      }
    }
    return undefined;
  }
  async listMemberships(tenantId: string): Promise<Membership[]> {
    return [...this.memberships.values()]
      .filter((m) => m.tenantId === tenantId)
      .map((m) => structuredClone(m));
  }
  async listMembershipsForAccount(accountId: string): Promise<Membership[]> {
    return [...this.memberships.values()]
      .filter((m) => m.accountId === accountId)
      .map((m) => structuredClone(m));
  }
}
