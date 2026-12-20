/**
 * In-memory reference store. The PostgreSQL schema in migrations/ is the
 * production shape; a DB-backed store must keep the same invariants
 * (unique direct pair per tenant, unique seq per conversation, unique
 * clientMessageId per sender+conversation, soft-delete tombstones).
 * Data here does not survive a restart — this store is for tests and
 * local development, never a claim of durable storage.
 */
export class MemoryStore {
  constructor() {
    this.conversations = new Map(); // id -> conversation
    this.participants = new Map(); // `${conversationId}:${userId}` -> participant
    this.messages = new Map(); // id -> message
    this.reactions = new Map(); // `${messageId}:${userId}:${emoji}` -> reaction
    this.receipts = new Map(); // `${messageId}:${userId}` -> { messageId, userId, readAt }
    this.blocks = new Map(); // `${tenantId}:${blockerId}:${blockedId}` -> block
    this.reports = new Map(); // id -> report
    this.senderHolds = new Set(); // `${tenantId}:${userId}`
    this.audit = []; // append-only moderation/ops audit events
  }
}
