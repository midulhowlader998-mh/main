// In-memory reference store. Swap Maps for migrations/0001_automation.sql
// tables keeping the same uniqueness rules: (tenant, workflow, idempotency
// key) for runs, (author, slug) for templates, tenant scoping on every read.
export class Store {
  constructor() {
    this.workflows = new Map();   // id -> workflow
    this.runs = new Map();        // id -> run
    this.runByIdempotency = new Map(); // tenant|workflow|key -> runId
    this.templates = new Map();   // id -> template
    this.installs = new Map();    // id -> install
    this.audit = [];              // {at, actor, action, entityId, detail}
  }
  auditLog(entry) { this.audit.push({ ...entry }); }
}
