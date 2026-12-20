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
  const api = {};
  for (const [permission, fn] of Object.entries(handlers)) {
    api[permission] = async (...args) => { assertPermission(permissions, permission); return fn(...args); };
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
  constructor({ limit, windowMs, now = () => Date.now() }) { this.limit = limit; this.windowMs = windowMs; this.now = now; this.hits = new Map(); }
  tryConsume(key) {
    const t = this.now();
    const arr = (this.hits.get(key) ?? []).filter((x) => t - x < this.windowMs);
    if (arr.length >= this.limit) { this.hits.set(key, arr); return false; }
    arr.push(t); this.hits.set(key, arr); return true;
  }
}
