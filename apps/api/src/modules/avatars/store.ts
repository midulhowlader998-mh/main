import type { AuditEvent, AvatarAsset } from "./types.ts";

/**
 * Reference in-memory store (tests/dev only — NOT persistent; production
 * metadata belongs in PostgreSQL per migrations/0001_avatars.sql and bytes
 * in the host object-storage provider). All mutating methods are
 * synchronous so check-and-record steps (rate reservation, idempotency,
 * publish swap) cannot be raced within one process. A PostgreSQL adapter
 * must preserve the same atomicity with UNIQUE constraints/transactions.
 */
export class MemoryAvatarStore {
  #assets = new Map<string, AvatarAsset>();
  #current = new Map<string, string>(); // accountId -> assetId
  #byIdempotency = new Map<string, string>(); // accountId\0key -> assetId
  #attempts = new Map<string, number[]>(); // accountId -> epoch ms list
  #audit: AuditEvent[] = [];

  /** Atomically count-and-record an upload attempt. Returns false when the
   *  window budget is exhausted (the attempt is still recorded, so bursts
   *  cannot probe for free). */
  reserveAttempt(accountId: string, nowMs: number, windowMs: number,
                 limit: number): boolean {
    const list = (this.#attempts.get(accountId) ?? [])
      .filter((t) => nowMs - t < windowMs);
    list.push(nowMs);
    this.#attempts.set(accountId, list);
    return list.length <= limit;
  }
  attemptCount(accountId: string, nowMs: number, windowMs: number): number {
    return (this.#attempts.get(accountId) ?? [])
      .filter((t) => nowMs - t < windowMs).length;
  }

  saveAsset(asset: AvatarAsset): void {
    this.#assets.set(asset.assetId, structuredClone(asset));
    this.#byIdempotency.set(
      `${asset.accountId}\0${asset.idempotencyKey}`, asset.assetId);
  }
  getAsset(assetId: string): AvatarAsset | null {
    const a = this.#assets.get(assetId);
    return a ? structuredClone(a) : null;
  }
  findByIdempotency(accountId: string, key: string): AvatarAsset | null {
    const id = this.#byIdempotency.get(`${accountId}\0${key}`);
    return id ? this.getAsset(id) : null;
  }
  /** Single-step swap of the current pointer; returns the previous asset. */
  publishCurrent(accountId: string, assetId: string): AvatarAsset | null {
    const prevId = this.#current.get(accountId);
    this.#current.set(accountId, assetId);
    return prevId && prevId !== assetId ? this.getAsset(prevId) : null;
  }
  clearCurrent(accountId: string): AvatarAsset | null {
    const prevId = this.#current.get(accountId);
    this.#current.delete(accountId);
    return prevId ? this.getAsset(prevId) : null;
  }
  currentAsset(accountId: string): AvatarAsset | null {
    const id = this.#current.get(accountId);
    return id ? this.getAsset(id) : null;
  }
  assetCount(): number { return this.#assets.size; }

  audit(event: AuditEvent): void { this.#audit.push({ ...event }); }
  auditLog(): AuditEvent[] { return this.#audit.map((e) => ({ ...e })); }
}
