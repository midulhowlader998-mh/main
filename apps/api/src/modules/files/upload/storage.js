import { createHash } from "node:crypto";
import { fail } from "../errors.js";

// Storage port (ধাপ 81): the host injects a real object-storage adapter
// implementing status/begin/write/finalize/abort/remove. Until then the
// honest state is BLOCKED — an upload must never be reported stored when
// no storage exists. finalize() must return the size and SHA-256 of the
// bytes actually stored; completion trusts that stat, not the declaration.
export class BlockedStorage {
  constructor(reason = "object storage is not configured") { this.reason = reason; }
  status() { return { configured: false, durable: false, kind: "none", reason: this.reason }; }
  async begin() { fail("STORAGE_NOT_CONFIGURED", this.reason, { statusCode: 503 }); }
  async write() { fail("STORAGE_NOT_CONFIGURED", this.reason, { statusCode: 503 }); }
  async finalize() { fail("STORAGE_NOT_CONFIGURED", this.reason, { statusCode: 503 }); }
  async abort() { /* nothing was ever written */ }
  async remove() { fail("STORAGE_NOT_CONFIGURED", this.reason, { statusCode: 503 }); }
}

// Opaque keys only: tenant/fileId.ext shaped by FilesService. A user
// filename or a traversal segment must never reach storage as a path.
export function assertStorageKey(key) {
  if (typeof key !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(key) ||
      key.split("/").some((seg) => seg === ".." || seg === "." || seg === ""))
    fail("STORAGE_KEY_INVALID", "storage key is not an opaque safe key", { statusCode: 500 });
  return key;
}

// Process-local storage for tests/dev ONLY. status() says durable:false
// plainly; it must never be presented as production object storage.
export class InMemoryStorage {
  constructor() { this.objects = new Map(); }
  status() {
    return { configured: true, durable: false, kind: "memory",
             reason: "in-memory storage: bytes are lost on restart; not production storage" };
  }
  async begin({ storageKey, declaredSizeBytes }) {
    assertStorageKey(storageKey);
    if (this.objects.has(storageKey))
      fail("STORAGE_KEY_EXISTS", "storage key already exists", { statusCode: 409 });
    this.objects.set(storageKey, { chunks: [], sizeBytes: 0, declaredSizeBytes, finalized: false });
  }
  async write(storageKey, chunk) {
    const o = this.objects.get(assertStorageKey(storageKey));
    if (!o || o.finalized) fail("STORAGE_OBJECT_MISSING", "no open storage object", { statusCode: 409 });
    if (o.sizeBytes + chunk.length > o.declaredSizeBytes)
      fail("STORAGE_SIZE_EXCEEDED", "stored bytes would exceed the declared size", { statusCode: 413 });
    o.chunks.push(Buffer.from(chunk)); o.sizeBytes += chunk.length;
    return { storedBytes: o.sizeBytes };
  }
  async finalize(storageKey) {
    const o = this.objects.get(assertStorageKey(storageKey));
    if (!o) fail("STORAGE_OBJECT_MISSING", "no storage object to finalize", { statusCode: 409 });
    o.finalized = true;
    const bytes = Buffer.concat(o.chunks);
    return { sizeBytes: bytes.length,
             sha256: createHash("sha256").update(bytes).digest("hex"),
             headerBytes: bytes.subarray(0, 16) };
  }
  async abort(storageKey) { this.objects.delete(storageKey); }
  async remove(storageKey) { return { removed: this.objects.delete(storageKey) }; }
  // Test/inspection helper: does an object exist, and how big is it?
  stat(storageKey) {
    const o = this.objects.get(storageKey);
    return o ? { exists: true, sizeBytes: o.sizeBytes, finalized: o.finalized } : { exists: false };
  }
}

export function assertStoragePort(storage) {
  if (!storage) return new BlockedStorage();
  for (const m of ["status", "begin", "write", "finalize", "abort", "remove"])
    if (typeof storage[m] !== "function")
      fail("STORAGE_PORT_INVALID", `storage adapter is missing ${m}()`, { statusCode: 500 });
  return storage;
}
