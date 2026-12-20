// In-memory reference store. The SQL migration mirrors this shape; a DB-backed
// host implements the same surface. Records are cloned in/out so callers can
// never mutate stored state (or another tenant's record) by reference.
export class Store {
  constructor() {
    this.files = new Map();        // fileId -> record (incl. tombstones)
    this.idempotency = new Map();  // SEC-17 scope JSON [tenant, account:owner, op, key] -> fileId
    this.audit = [];               // {at, actor, action, tenantId, fileId, detail}
  }
  put(file) { this.files.set(file.id, structuredClone(file)); return structuredClone(file); }
  get(fileId) {
    const f = this.files.get(fileId);
    return f ? structuredClone(f) : null;
  }
  all() { return [...this.files.values()].map((f) => structuredClone(f)); }
  log(entry) { this.audit.push(structuredClone(entry)); return entry; }
}
