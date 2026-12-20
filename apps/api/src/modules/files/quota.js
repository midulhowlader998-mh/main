import { fail } from "./errors.js";

// Per-tenant storage quota with reservation: bytes are reserved at upload
// initiation (so parallel initiations cannot oversubscribe), committed when
// the upload completes, and released on abort/expiry/rejection/delete.
// Reserved + stored both count against the cap — a pending upload is real
// committed capacity, not free. All operations are synchronous, so a
// check-then-reserve cannot interleave within this process; the SQL mirror
// enforces the same accounting transactionally for the DB-backed host.
export const DEFAULT_QUOTA = Object.freeze({
  maxStorageBytes: 1024 * 1024 * 1024, // 1 GiB
  maxFiles: 10_000,
  maxPendingUploads: 100,
});
export class Quota {
  constructor({ defaults = {} } = {}) {
    this.defaults = { ...DEFAULT_QUOTA, ...defaults };
    this.validateLimits(this.defaults);
    this.overrides = new Map(); // tenantId -> limits
    this.usage = new Map();     // tenantId -> {reservedBytes, storedBytes, fileCount, pendingCount}
  }
  validateLimits(l) {
    for (const k of Object.keys(DEFAULT_QUOTA))
      if (!Number.isInteger(l[k]) || l[k] < 0) fail("QUOTA_INVALID", `${k} must be a non-negative integer`);
  }
  setLimits(tenantId, limits) {
    const merged = { ...this.limitsFor(tenantId), ...limits };
    this.validateLimits(merged);
    this.overrides.set(tenantId, merged);
    return { ...merged };
  }
  limitsFor(tenantId) { return { ...(this.overrides.get(tenantId) ?? this.defaults) }; }
  #u(tenantId) {
    let u = this.usage.get(tenantId);
    if (!u) { u = { reservedBytes: 0, storedBytes: 0, fileCount: 0, pendingCount: 0 }; this.usage.set(tenantId, u); }
    return u;
  }
  usageFor(tenantId) {
    const u = this.#u(tenantId), limits = this.limitsFor(tenantId);
    return { ...u, usedBytes: u.reservedBytes + u.storedBytes, limits,
             remainingBytes: Math.max(0, limits.maxStorageBytes - u.reservedBytes - u.storedBytes) };
  }
  /** Reserve for a pending upload. Returns {ok} or {ok:false, exceeded, usage}. */
  reserve(tenantId, bytes) {
    const u = this.#u(tenantId), limits = this.limitsFor(tenantId);
    if (u.pendingCount + 1 > limits.maxPendingUploads)
      return { ok: false, exceeded: "pendingUploads", usage: this.usageFor(tenantId) };
    if (u.fileCount + 1 > limits.maxFiles)
      return { ok: false, exceeded: "files", usage: this.usageFor(tenantId) };
    if (u.reservedBytes + u.storedBytes + bytes > limits.maxStorageBytes)
      return { ok: false, exceeded: "storageBytes", usage: this.usageFor(tenantId) };
    u.reservedBytes += bytes; u.fileCount += 1; u.pendingCount += 1;
    return { ok: true, usage: this.usageFor(tenantId) };
  }
  commit(tenantId, bytes) { // pending -> stored
    const u = this.#u(tenantId);
    u.reservedBytes = Math.max(0, u.reservedBytes - bytes);
    u.storedBytes += bytes; u.pendingCount = Math.max(0, u.pendingCount - 1);
    return this.usageFor(tenantId);
  }
  releaseReservation(tenantId, bytes) { // aborted/expired/rejected pending upload
    const u = this.#u(tenantId);
    u.reservedBytes = Math.max(0, u.reservedBytes - bytes);
    u.fileCount = Math.max(0, u.fileCount - 1);
    u.pendingCount = Math.max(0, u.pendingCount - 1);
    return this.usageFor(tenantId);
  }
  releaseStored(tenantId, bytes) { // deleted/quarantine-purged stored file
    const u = this.#u(tenantId);
    u.storedBytes = Math.max(0, u.storedBytes - bytes);
    u.fileCount = Math.max(0, u.fileCount - 1);
    return this.usageFor(tenantId);
  }
}
