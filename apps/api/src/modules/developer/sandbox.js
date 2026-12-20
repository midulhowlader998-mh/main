import { DeveloperError } from "./errors.js";
/**
 * Capability gate for plugin host calls. NOTE: this is permission checking,
 * not OS/process isolation — untrusted code must additionally run in a
 * separate sandboxed process/worker in production.
 */
export function assertPermission(granted, required) {
  if (!Array.isArray(granted) || !granted.includes(required))
    throw new DeveloperError("PERMISSION_DENIED", `missing permission: ${required}`);
}
export function createHostApi({ permissions = [], handlers = {} }) {
  if (!Array.isArray(permissions))
    throw new DeveloperError("PERMISSION_DENIED", "permissions must be an array");
  // Snapshot + freeze (SEC-27): pushing a permission into the caller's
  // array after creation must not widen this host API.
  const granted = Object.freeze([...new Set(permissions)]);
  const api = {};
  for (const [permission, fn] of Object.entries(handlers)) {
    api[permission] = async (...args) => { assertPermission(granted, permission); return fn(...args); };
  }
  return Object.freeze(api);
}
export async function runWithTimeout(fn, timeoutMs) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new DeveloperError("INVALID_TIMEOUT", "timeoutMs must be positive");
  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(fn),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new DeveloperError("SANDBOX_TIMEOUT", `exceeded ${timeoutMs}ms`)), timeoutMs); }),
    ]);
  } finally { clearTimeout(timer); }
}
export class WindowQuota {
  // Bounded (SEC-27): expired keys evicted first, then oldest at maxKeys.
  constructor({ limit, windowMs, maxKeys = 10000, now = () => Date.now() }) {
    if (!Number.isInteger(limit) || limit <= 0) throw new DeveloperError("INVALID_QUOTA", "limit must be a positive integer");
    if (!Number.isFinite(windowMs) || windowMs <= 0) throw new DeveloperError("INVALID_QUOTA", "windowMs must be positive");
    if (!Number.isInteger(maxKeys) || maxKeys <= 0) throw new DeveloperError("INVALID_QUOTA", "maxKeys must be a positive integer");
    this.limit = limit; this.windowMs = windowMs; this.maxKeys = maxKeys;
    this.now = now; this.hits = new Map();
  }
  #prune(t) {
    for (const [k, arr] of this.hits) {
      const live = arr.filter((x) => t - x < this.windowMs);
      if (live.length === 0) this.hits.delete(k);
      else if (live.length !== arr.length) this.hits.set(k, live);
    }
  }
  tryConsume(key) {
    const t = this.now();
    const existing = this.hits.get(key);
    const arr = (existing ?? []).filter((x) => t - x < this.windowMs);
    if (arr.length >= this.limit) { this.hits.set(key, arr); return false; }
    if (existing === undefined && this.hits.size >= this.maxKeys) {
      this.#prune(t);
      while (this.hits.size >= this.maxKeys) {
        const oldest = this.hits.keys().next().value;
        if (oldest === undefined) break;
        this.hits.delete(oldest);
      }
    }
    arr.push(t);
    this.hits.delete(key);
    this.hits.set(key, arr);
    return true;
  }
}
