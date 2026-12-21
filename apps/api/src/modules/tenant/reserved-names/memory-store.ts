import type {
  DynamicReservedName,
  ReservedAuditRecord,
  ReservedNamesStore,
} from "./types.ts";

/**
 * In-memory ReservedNamesStore. Reference implementation for tests and
 * single-instance dev; production wiring uses the PostgreSQL store so
 * ops-added names survive restarts and are shared across instances.
 */
export class InMemoryReservedNamesStore implements ReservedNamesStore {
  private readonly dynamic = new Map<string, DynamicReservedName>();
  private readonly audit: ReservedAuditRecord[] = [];

  async listDynamic(): Promise<DynamicReservedName[]> {
    return [...this.dynamic.values()].map((r) => ({ ...r }));
  }

  async addDynamicWithAudit(
    record: DynamicReservedName,
    audit: ReservedAuditRecord,
  ): Promise<void> {
    this.dynamic.set(record.name, { ...record });
    this.audit.push({ ...audit });
  }

  async removeDynamicWithAudit(
    name: string,
    audit: ReservedAuditRecord,
  ): Promise<boolean> {
    if (!this.dynamic.delete(name)) return false;
    this.audit.push({ ...audit });
    return true;
  }

  async listAudit(): Promise<ReservedAuditRecord[]> {
    return this.audit.map((r) => ({ ...r }));
  }
}
