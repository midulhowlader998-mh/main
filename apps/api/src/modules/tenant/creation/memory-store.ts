import { TenantError } from "../errors.ts";
import type { Tenant, TenantRepository } from "../types.ts";
import { CreationError } from "./errors.ts";
import type {
  AttemptKind,
  CreationAttempt,
  CreationAuditRecord,
  CreationRecord,
  CreationUnit,
  TenantCreationSeed,
  TenantCreationStore,
} from "./types.ts";

/**
 * In-memory TenantCreationStore. Atomicity within one process comes
 * from a mutex around the whole check+write sequence: slug, tenant id,
 * membership id and idempotency key are all re-checked inside the lock,
 * so concurrent creates cannot both pass (the old check-then-insert
 * race, and the id-overwrite hole in InMemoryTenantRepository, are
 * closed here). If the membership write still fails, compensation
 * closes the tenant and the failure is recorded honestly — the slug is
 * burned, never silently recycled; if compensation also fails the
 * record is "orphaned" for ops repair. Multi-instance memory mode has
 * no such guarantee: PostgreSQL (postgres-store.ts) is the real path.
 */
export class MemoryTenantCreationStore implements TenantCreationStore {
  private readonly repo: TenantRepository;
  private records = new Map<string, CreationRecord>();
  private attempts: CreationAttempt[] = [];
  private audit: CreationAuditRecord[] = [];
  private seeds = new Map<string, TenantCreationSeed>();
  /** Ids this store has committed; reuse would overwrite in the repo. */
  private committedIds = new Set<string>();
  private queue: Promise<void> = Promise.resolve();

  constructor(repo: TenantRepository) {
    this.repo = repo;
  }

  private key(accountId: string, idempotencyKey: string): string {
    return `${accountId}\n${idempotencyKey}`;
  }

  private async withLock<T>(fn: () => Promise<T>): Promise<T> {
    let release!: () => void;
    const next = new Promise<void>((resolve) => { release = resolve; });
    const previous = this.queue;
    this.queue = previous.then(() => next);
    await previous;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  async findRecord(
    accountId: string,
    idempotencyKey: string,
  ): Promise<CreationRecord | undefined> {
    const found = this.records.get(this.key(accountId, idempotencyKey));
    return found ? structuredClone(found) : undefined;
  }

  async commitCreation(unit: CreationUnit): Promise<void> {
    await this.withLock(async () => {
      const { tenant, ownerMembership, record } = unit;
      const prior = this.records.get(
        this.key(record.accountId, record.idempotencyKey));
      if (prior) {
        // Lost an idempotency race: the service re-reads the record and
        // either replays it (same fingerprint) or conflicts honestly.
        throw new CreationError("IDEMPOTENCY_CONFLICT");
      }
      if (await this.repo.findTenantBySlug(tenant.slug)) {
        throw new TenantError("SUBDOMAIN_TAKEN", { slug: tenant.slug });
      }
      // Quota re-check inside the lock: the service count may be stale
      // by the time a concurrent create reaches commit. Lifetime comes
      // from creation history (records), not current membership, so
      // transferring ownership away cannot reset the cap.
      const memberships =
        await this.repo.listMembershipsForAccount(record.accountId);
      const myRecords = [...this.records.values()]
        .filter((r) => r.accountId === record.accountId);
      const recordedTenantIds = new Set(
        myRecords.map((r) => r.tenantId).filter(Boolean));
      let ownedOpen = 0;
      let ownedUnrecorded = 0;
      for (const membership of memberships) {
        if (membership.role !== "owner") continue;
        const existing = await this.repo.findTenantById(membership.tenantId);
        if (!existing) continue;
        if (!recordedTenantIds.has(existing.id)) ownedUnrecorded++;
        if (existing.status !== "closed") ownedOpen++;
      }
      // Lifetime = creation history + still-owned tenants with no
      // record (legacy, created before this layer). Disjoint sets, so
      // sum, not max. A legacy tenant transferred away entirely is
      // invisible to the memory repo port (no creator enumeration):
      // accepted limit here, exact in PostgreSQL via created_by.
      const ownedLifetime = myRecords.length + ownedUnrecorded;
      if (ownedOpen >= unit.quota.maxOpenOwned ||
          ownedLifetime >= unit.quota.maxLifetimeOwned) {
        throw new TenantError("QUOTA_EXCEEDED", {
          tenantCount: ownedOpen,
          maxTenants: unit.quota.maxOpenOwned,
        });
      }
      if (await this.repo.findTenantById(tenant.id)) {
        // Never overwrite an existing tenant through an id collision.
        throw new CreationError("CREATION_FAILED", {
          reason: "tenant id collision",
        });
      }
      // Membership/audit ids likewise: the in-memory repo keys
      // memberships by id, so a reused membership id would silently
      // overwrite another tenant's owner row. Ids committed through
      // this store are registered; pre-existing rows from other paths
      // cannot be enumerated through the repo port (honest limit).
      for (const id of [tenant.id, ownerMembership.id, unit.audit.id]) {
        if (this.committedIds.has(id)) {
          throw new CreationError("CREATION_FAILED", {
            reason: "id collision",
          });
        }
      }
      try {
        await this.repo.insertTenant(structuredClone(tenant));
      } catch (err) {
        // A repo that writes then throws must not leave an ownerless
        // live tenant with no record: compensate and record honestly.
        let landed: Tenant | undefined;
        let readFailed = false;
        try {
          landed = await this.repo.findTenantById(tenant.id);
        } catch { readFailed = true; }
        let orphaned = readFailed;
        if (landed) {
          try {
            await this.repo.updateTenant({
              ...landed, status: "closed", updatedAt: tenant.updatedAt,
            });
          } catch { orphaned = true; }
        }
        // Always record: a raw repo error with no record would leave
        // the caller unable to learn the honest state by key.
        const failed: CreationRecord = {
          ...record,
          status: orphaned ? "orphaned" : "failed",
          tenantId: landed ? tenant.id : undefined,
          failure: orphaned
            ? "tenant write failed and state could not be verified; ops repair required"
            : landed
              ? "tenant write failed after landing; tenant closed, slug not recycled"
              : "tenant write failed before landing; nothing created",
        };
        this.records.set(
          this.key(record.accountId, record.idempotencyKey),
          structuredClone(failed));
        throw new CreationError("CREATION_FAILED", {
          reason: failed.failure,
        });
      }
      try {
        if (await this.repo.findMembership(tenant.id, ownerMembership.accountId)) {
          throw new Error("owner membership already exists");
        }
        await this.repo.insertMembership(structuredClone(ownerMembership));
      } catch (err) {
        // Compensation: no ownerless live tenant. The slug stays burned
        // (closed tenants keep their slug), recorded honestly.
        let orphaned = false;
        try {
          await this.repo.updateTenant({
            ...structuredClone(tenant),
            status: "closed",
            updatedAt: tenant.updatedAt,
          });
        } catch {
          orphaned = true;
        }
        const failed: CreationRecord = {
          ...record,
          status: orphaned ? "orphaned" : "failed",
          tenantId: tenant.id,
          failure: orphaned
            ? "owner membership failed and compensation failed; ops repair required"
            : "owner membership failed; tenant closed, slug not recycled",
        };
        this.records.set(
          this.key(record.accountId, record.idempotencyKey),
          structuredClone(failed));
        throw new CreationError("CREATION_FAILED", {
          reason: failed.failure,
        });
      }
      for (const id of [tenant.id, ownerMembership.id, unit.audit.id]) {
        this.committedIds.add(id);
      }
      this.seeds.set(tenant.id, structuredClone(unit.seed));
      this.audit.push(structuredClone(unit.audit));
      this.records.set(
        this.key(record.accountId, record.idempotencyKey),
        structuredClone(record));
    });
  }

  async recordFailure(record: CreationRecord): Promise<void> {
    await this.withLock(async () => {
      const k = this.key(record.accountId, record.idempotencyKey);
      if (!this.records.has(k)) {
        this.records.set(k, structuredClone(record));
      }
    });
  }

  async reserveAttempt(
    accountId: string,
    kind: AttemptKind,
    max: number,
    sinceMs: number,
    nowMs: number,
  ): Promise<boolean> {
    return this.withLock(async () => {
      const used = this.attempts.filter(
        (a) => a.accountId === accountId && a.kind === kind &&
          a.createdAtMs >= sinceMs,
      ).length;
      if (used >= max) return false;
      this.attempts.push({
        accountId, kind, outcome: "attempted", createdAtMs: nowMs,
      });
      return true;
    });
  }

  async countCreationsByAccount(accountId: string): Promise<number> {
    return [...this.records.values()]
      .filter((r) => r.accountId === accountId).length;
  }

  async getSeed(tenantId: string): Promise<TenantCreationSeed | undefined> {
    return this.seedFor(tenantId);
  }

  async countAttempts(
    accountId: string,
    kind: AttemptKind,
    sinceMs: number,
  ): Promise<number> {
    return this.attempts.filter(
      (a) => a.accountId === accountId && a.kind === kind &&
        a.createdAtMs >= sinceMs,
    ).length;
  }

  async listAuditRecords(tenantId: string): Promise<CreationAuditRecord[]> {
    return this.audit
      .filter((a) => a.tenantId === tenantId)
      .map((a) => structuredClone(a));
  }

  /** Seed written at creation (test/ops inspection). */
  seedFor(tenantId: string): TenantCreationSeed | undefined {
    const seed = this.seeds.get(tenantId);
    return seed ? structuredClone(seed) : undefined;
  }
}
