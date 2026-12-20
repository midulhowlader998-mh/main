/**
 * In-memory reference store. The PostgreSQL schema in migrations/ is
 * the production shape; a DB-backed store must keep the same
 * invariants (one enrollment per learner+language per tenant, one card
 * per learner+vocab, one attempt per clientAttemptId, published-only
 * visibility for learners). Data here does not survive a restart —
 * this store is for tests and local development, never a claim of
 * durable storage.
 */
export class MemoryStore {
  constructor() {
    this.enrollments = new Map(); // id -> enrollment
    this.vocab = new Map(); // id -> vocab entry (content)
    this.frames = new Map(); // id -> sentence frame (content)
    this.cards = new Map(); // id -> learner SRS card
    this.drills = new Map(); // id -> open drill session
    this.attempts = new Map(); // id -> review/drill attempt record
    this.events = []; // append-only audit/outbox events
  }
}
