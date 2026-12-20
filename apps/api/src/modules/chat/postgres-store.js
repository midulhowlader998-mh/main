import { ChatError } from "./errors.js";
import { KillSwitch, KILL_SWITCH_FLAGS } from "./kill-switch.js";
import { MemoryStore } from "./store.js";

/**
 * PostgreSQL persistence for Chat over the packages/db adapter port.
 *
 * Host wiring (coordinator-owned):
 *   import { createPostgresAdapter } from ".../packages/db/src/index.js";
 *   const pg = new PostgresChatStore(createPostgresAdapter({ env }));
 *   const store = await pg.hydrate(tenantId);   // MemoryStore
 *   const service = new ChatService({ store, killSwitch: await pg.loadKillSwitch() });
 * Requires migrations 0001 + 0002 applied (FORCE RLS).
 *
 * Honest scope: ChatService is synchronous over the in-memory
 * MemoryStore, so this adapter is the durable layer beside it, NOT a
 * drop-in store: hydrate(tenantId) loads one tenant's conversations
 * and the write methods persist each record in the exact shapes the
 * service produces. Wiring every service mutation through to these
 * writes (or making the service async) is host/coordinator work;
 * nothing here claims the live service is already database-backed,
 * and no live PostgreSQL has been exercised by the tests (recording
 * fake pool). Realtime transport/presence stays the host's job.
 *
 * Race-prone transitions are conditional in SQL: a direct
 * conversation is created once per pair (duplicate returns the
 * existing row), a clientMessageId send is idempotent per
 * sender+conversation (duplicate returns the original message, as
 * the service does), message seq is unique per conversation, read
 * receipts upsert per (message, reader), one open report per
 * reporter+message returns the open row.
 *
 * Isolation: every chat_* tenant table is FORCE RLS on
 * app.tenant_id (0002), so tenant operations run through
 * db.withTenant(tenantId, ...) when the adapter provides it AND
 * filter tenant_id in SQL. chat_kill_switches is read-only for the
 * app role (0002): setKillSwitch only works on the BYPASSRLS
 * service connection. Held/deleted message bodies are stored whole
 * because that is server state; participant tombstoning stays in
 * ChatService views, never here.
 *
 * Shapes the tables cannot carry exactly: receipts in memory are
 * { messageId, userId, readAt } (tenantId is a column, supplied by
 * the caller / the message's tenant on hydrate), and senderHolds
 * in memory is a Set of `${tenantId}:${userId}` (reason/createdBy
 * are columns, supplied to setSenderHold). seq/lastSeq are BIGINT,
 * returned by pg as strings; converted with a safe-integer check.
 */

const CONV_COLS =
  "id, tenant_id, kind, name, shared_group_id, direct_key, created_by, " +
  "created_at, archived_at, archived_by, last_seq, last_message_at";
const PARTICIPANT_COLS =
  "conversation_id, tenant_id, user_id, role, joined_at, left_at, " +
  "joined_seq, last_read_seq, last_read_at, muted";
const MESSAGE_COLS =
  "id, conversation_id, tenant_id, seq, author_id, body, status, " +
  "hold_reason, client_message_id, reply_to_id, created_at, visible_at, " +
  "edited_at, edit_count, edit_history, deleted_at, deleted_by";
const REPORT_COLS =
  "id, tenant_id, conversation_id, message_id, reporter_id, " +
  "reported_user_id, reason, details, status, created_at, resolved_by, " +
  "resolved_at, resolution_note";

function iso(value) {
  if (value instanceof Date) return value.toISOString();
  return new Date(value).toISOString();
}
function isoOpt(value) {
  return value === null || value === undefined ? null : iso(value);
}
function json(value) {
  return typeof value === "string" ? JSON.parse(value) : value;
}
function bigint(value, field) {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(n)) {
    throw new Error(`chat ${field} is not a safe integer: ${String(value)}`);
  }
  return n;
}

function toConversation(r) {
  return {
    id: r.id, tenantId: r.tenant_id, kind: r.kind, name: r.name ?? null,
    sharedGroupId: r.shared_group_id ?? null, directKey: r.direct_key ?? null,
    createdBy: r.created_by, createdAt: iso(r.created_at),
    archivedAt: isoOpt(r.archived_at), archivedBy: r.archived_by ?? null,
    lastSeq: bigint(r.last_seq, "last_seq"),
    lastMessageAt: isoOpt(r.last_message_at),
  };
}
function conversationParams(conv) {
  return [conv.id, conv.tenantId, conv.kind, conv.name ?? null,
    conv.sharedGroupId ?? null, conv.directKey ?? null, conv.createdBy,
    conv.createdAt, conv.archivedAt ?? null, conv.archivedBy ?? null,
    conv.lastSeq, conv.lastMessageAt ?? null];
}
function toParticipant(r) {
  return {
    conversationId: r.conversation_id, tenantId: r.tenant_id,
    userId: r.user_id, role: r.role, joinedAt: iso(r.joined_at),
    leftAt: isoOpt(r.left_at), joinedSeq: bigint(r.joined_seq, "joined_seq"),
    lastReadSeq: bigint(r.last_read_seq, "last_read_seq"),
    lastReadAt: isoOpt(r.last_read_at), muted: r.muted,
  };
}
function participantParams(p) {
  return [p.conversationId, p.tenantId, p.userId, p.role, p.joinedAt,
    p.leftAt ?? null, p.joinedSeq, p.lastReadSeq, p.lastReadAt ?? null,
    Boolean(p.muted)];
}
function toMessage(r) {
  return {
    id: r.id, conversationId: r.conversation_id, tenantId: r.tenant_id,
    seq: bigint(r.seq, "seq"), authorId: r.author_id, body: r.body,
    status: r.status, holdReason: r.hold_reason ?? null,
    clientMessageId: r.client_message_id ?? null,
    replyToId: r.reply_to_id ?? null, createdAt: iso(r.created_at),
    visibleAt: isoOpt(r.visible_at), editedAt: isoOpt(r.edited_at),
    editCount: r.edit_count, editHistory: json(r.edit_history) ?? [],
    deletedAt: isoOpt(r.deleted_at), deletedBy: r.deleted_by ?? null,
  };
}
function messageParams(m) {
  return [m.id, m.conversationId, m.tenantId, m.seq, m.authorId, m.body,
    m.status, m.holdReason ?? null, m.clientMessageId ?? null,
    m.replyToId ?? null, m.createdAt, m.visibleAt ?? null,
    m.editedAt ?? null, m.editCount, JSON.stringify(m.editHistory ?? []),
    m.deletedAt ?? null, m.deletedBy ?? null];
}
function toReport(r) {
  return {
    id: r.id, tenantId: r.tenant_id, conversationId: r.conversation_id,
    messageId: r.message_id, reporterId: r.reporter_id,
    reportedUserId: r.reported_user_id, reason: r.reason,
    details: r.details ?? null, status: r.status,
    createdAt: iso(r.created_at), resolvedBy: r.resolved_by ?? null,
    resolvedAt: isoOpt(r.resolved_at),
    resolutionNote: r.resolution_note ?? null,
  };
}
function reportParams(r) {
  return [r.id, r.tenantId, r.conversationId, r.messageId, r.reporterId,
    r.reportedUserId, r.reason, r.details ?? null, r.status, r.createdAt,
    r.resolvedBy ?? null, r.resolvedAt ?? null, r.resolutionNote ?? null];
}

function pgCause(err) { return err?.cause ?? err; }
function mapDbError(err) {
  if (err instanceof ChatError) return err;
  const cause = pgCause(err);
  if (cause?.code !== "23505") return null;
  const constraint = String(cause.constraint ?? "");
  if (constraint.includes("seq") || constraint.includes("messages_conversation")) {
    return new ChatError("SEQ_CONFLICT",
      "message seq already used in this conversation; reload and retry",
      { statusCode: 409 });
  }
  return new ChatError("CONFLICT",
    `duplicate record (${constraint || "unique constraint"})`, { statusCode: 409 });
}

const placeholders = (n) => Array.from({ length: n }, (_, i) => `$${i + 1}`).join(",");

export class PostgresChatStore {
  constructor(db) {
    if (!db || typeof db.query !== "function" || typeof db.transaction !== "function") {
      throw new TypeError(
        "PostgresChatStore needs a packages/db adapter ({ query, transaction, withTenant })");
    }
    this.db = db;
  }

  async #scoped(tenantId, fn) {
    try {
      if (typeof this.db.withTenant === "function") {
        return await this.db.withTenant(tenantId, fn);
      }
      return await this.db.transaction(fn);
    } catch (err) {
      throw mapDbError(err) ?? err;
    }
  }
  async #guard(fn) {
    try { return await fn(); }
    catch (err) { throw mapDbError(err) ?? err; }
  }

  // ---- conversations + participants ----

  /**
   * Insert a conversation with its participants atomically. A direct
   * conversation that already exists for the pair returns the
   * existing row with created=false (openDirect dedupe); participants
   * are not re-inserted in that case.
   */
  async insertConversation(conversation, participants = []) {
    return this.#scoped(conversation.tenantId, async (tx) => {
      const inserted = await tx.query(
        `INSERT INTO chat_conversations (${CONV_COLS}) VALUES (${placeholders(12)}) ` +
          "ON CONFLICT (tenant_id, direct_key) WHERE kind = 'direct' DO NOTHING " +
          `RETURNING ${CONV_COLS}`,
        conversationParams(conversation));
      if (!inserted.rows.length) {
        const existing = await tx.query(
          `SELECT ${CONV_COLS} FROM chat_conversations ` +
            "WHERE tenant_id = $1 AND kind = 'direct' AND direct_key = $2",
          [conversation.tenantId, conversation.directKey]);
        return { conversation: toConversation(existing.rows[0]), created: false };
      }
      for (const p of participants) await this.#upsertParticipant(tx, p);
      return { conversation: toConversation(inserted.rows[0]), created: true };
    });
  }

  /** Persist conversation mutations (archive, lastSeq/lastMessageAt). */
  async saveConversation(conversation) {
    const sets = CONV_COLS.split(", ").slice(2)
      .map((col, i) => `${col} = $${i + 3}`).join(", ");
    const { rows } = await this.#scoped(conversation.tenantId, (q) => q.query(
      `UPDATE chat_conversations SET ${sets} WHERE tenant_id = $2 AND id = $1 ` +
        "RETURNING id",
      conversationParams(conversation)));
    if (!rows.length) {
      throw new ChatError("CONVERSATION_NOT_FOUND", "conversation not found",
        { statusCode: 404 });
    }
    return structuredClone(conversation);
  }

  async #upsertParticipant(q, p) {
    const updates = PARTICIPANT_COLS.split(", ").slice(2)
      .map((col) => `${col} = EXCLUDED.${col}`).join(", ");
    const { rows } = await q.query(
      `INSERT INTO chat_participants (${PARTICIPANT_COLS}) VALUES (${placeholders(10)}) ` +
        `ON CONFLICT (conversation_id, user_id) DO UPDATE SET ${updates} ` +
        `RETURNING ${PARTICIPANT_COLS}`,
      participantParams(p));
    return toParticipant(rows[0]);
  }

  /** Add / rejoin / mute / leave / mark-read cursor for one participant. */
  async saveParticipant(participant) {
    return this.#scoped(participant.tenantId,
      (tx) => this.#upsertParticipant(tx, participant));
  }

  // ---- messages ----

  /**
   * Insert one message and advance the conversation counters in the
   * same transaction. Idempotent on clientMessageId: a retry returns
   * the original message with created=false and does not advance
   * last_seq again. A seq collision with a different message is
   * SEQ_CONFLICT (the caller reloads lastSeq and retries).
   */
  async insertMessage(message) {
    return this.#scoped(message.tenantId, async (tx) => {
      const inserted = await tx.query(
        `INSERT INTO chat_messages (${MESSAGE_COLS}) VALUES (${placeholders(17)}) ` +
          "ON CONFLICT (conversation_id, author_id, client_message_id) " +
          "WHERE client_message_id IS NOT NULL DO NOTHING " +
          `RETURNING ${MESSAGE_COLS}`,
        messageParams(message));
      if (!inserted.rows.length) {
        const existing = await tx.query(
          `SELECT ${MESSAGE_COLS} FROM chat_messages WHERE tenant_id = $1 ` +
            "AND conversation_id = $2 AND author_id = $3 AND client_message_id = $4",
          [message.tenantId, message.conversationId, message.authorId,
            message.clientMessageId]);
        return { message: toMessage(existing.rows[0]), created: false };
      }
      await tx.query(
        "UPDATE chat_conversations SET last_seq = GREATEST(last_seq, $3), " +
          "last_message_at = GREATEST(last_message_at, $4::timestamptz) " +
          "WHERE tenant_id = $1 AND id = $2",
        [message.tenantId, message.conversationId, message.seq, message.createdAt]);
      return { message: toMessage(inserted.rows[0]), created: true };
    });
  }

  /** Persist message mutations (edit, delete tombstone, hold/release). */
  async saveMessage(message) {
    const sets = MESSAGE_COLS.split(", ").slice(3)
      .map((col, i) => `${col} = $${i + 4}`).join(", ");
    const { rows } = await this.#scoped(message.tenantId, (q) => q.query(
      `UPDATE chat_messages SET ${sets} WHERE tenant_id = $3 AND id = $1 ` +
        "AND conversation_id = $2 RETURNING id",
      messageParams(message)));
    if (!rows.length) {
      throw new ChatError("MESSAGE_NOT_FOUND", "message not found", { statusCode: 404 });
    }
    return structuredClone(message);
  }

  async setReaction(reaction) {
    const { rows } = await this.#scoped(reaction.tenantId, (q) => q.query(
      "INSERT INTO chat_reactions (message_id, conversation_id, tenant_id, " +
        "user_id, emoji, created_at) VALUES ($1,$2,$3,$4,$5,$6) " +
        "ON CONFLICT (message_id, user_id, emoji) DO NOTHING " +
        "RETURNING message_id, conversation_id, tenant_id, user_id, emoji, created_at",
      [reaction.messageId, reaction.conversationId, reaction.tenantId,
        reaction.userId, reaction.emoji, reaction.createdAt]));
    if (!rows.length) return { reaction: structuredClone(reaction), created: false };
    const r = rows[0];
    return {
      reaction: {
        messageId: r.message_id, conversationId: r.conversation_id,
        tenantId: r.tenant_id, userId: r.user_id, emoji: r.emoji,
        createdAt: iso(r.created_at),
      },
      created: true,
    };
  }

  async deleteReaction(tenantId, messageId, userId, emoji) {
    const { rows } = await this.#scoped(tenantId, (q) => q.query(
      "DELETE FROM chat_reactions WHERE tenant_id = $1 AND message_id = $2 " +
        "AND user_id = $3 AND emoji = $4 RETURNING message_id",
      [tenantId, messageId, userId, emoji]));
    return rows.length > 0;
  }

  /** Read receipts for a mark-read sweep; re-marking keeps the first readAt. */
  async insertReceipts(tenantId, receipts) {
    if (!receipts.length) return 0;
    return this.#scoped(tenantId, async (tx) => {
      let inserted = 0;
      for (const r of receipts) {
        const { rows } = await tx.query(
          "INSERT INTO chat_read_receipts (message_id, tenant_id, user_id, read_at) " +
            "VALUES ($1,$2,$3,$4) ON CONFLICT (message_id, user_id) DO NOTHING " +
            "RETURNING message_id",
          [r.messageId, tenantId, r.userId, r.readAt]);
        inserted += rows.length;
      }
      return inserted;
    });
  }

  // ---- blocks / reports / sender holds / audit ----

  async setBlock(tenantId, blockerId, blockedId, blocked, at = null) {
    if (blocked) {
      await this.#scoped(tenantId, (q) => q.query(
        "INSERT INTO chat_blocks (tenant_id, blocker_id, blocked_id, created_at) " +
          "VALUES ($1,$2,$3,COALESCE($4::timestamptz, now())) " +
          "ON CONFLICT (tenant_id, blocker_id, blocked_id) DO NOTHING",
        [tenantId, blockerId, blockedId, at]));
    } else {
      await this.#scoped(tenantId, (q) => q.query(
        "DELETE FROM chat_blocks WHERE tenant_id = $1 AND blocker_id = $2 AND blocked_id = $3",
        [tenantId, blockerId, blockedId]));
    }
  }

  /** Duplicate open report returns the open row (service dedupe). */
  async insertReport(report) {
    return this.#scoped(report.tenantId, async (tx) => {
      const inserted = await tx.query(
        `INSERT INTO chat_reports (${REPORT_COLS}) VALUES (${placeholders(13)}) ` +
          "ON CONFLICT (message_id, reporter_id) WHERE status = 'open' DO NOTHING " +
          `RETURNING ${REPORT_COLS}`,
        reportParams(report));
      if (inserted.rows.length) {
        return { report: toReport(inserted.rows[0]), created: true };
      }
      const existing = await tx.query(
        `SELECT ${REPORT_COLS} FROM chat_reports WHERE tenant_id = $1 ` +
          "AND message_id = $2 AND reporter_id = $3 AND status = 'open'",
        [report.tenantId, report.messageId, report.reporterId]);
      return { report: toReport(existing.rows[0]), created: false };
    });
  }

  async saveReport(report) {
    const sets = REPORT_COLS.split(", ").slice(2)
      .map((col, i) => `${col} = $${i + 3}`).join(", ");
    const { rows } = await this.#scoped(report.tenantId, (q) => q.query(
      `UPDATE chat_reports SET ${sets} WHERE tenant_id = $2 AND id = $1 RETURNING id`,
      reportParams(report)));
    if (!rows.length) {
      throw new ChatError("REPORT_NOT_FOUND", "report not found", { statusCode: 404 });
    }
    return structuredClone(report);
  }

  /**
   * Sender moderation hold. The in-memory Set carries no reason or
   * actor, so both are explicit here (created_by is NOT NULL).
   */
  async setSenderHold(tenantId, userId, { on, reason = null, createdBy, at = null } = {}) {
    if (on) {
      await this.#scoped(tenantId, (q) => q.query(
        "INSERT INTO chat_sender_holds (tenant_id, user_id, reason, created_by, created_at) " +
          "VALUES ($1,$2,$3,$4,COALESCE($5::timestamptz, now())) " +
          "ON CONFLICT (tenant_id, user_id) DO UPDATE SET reason = EXCLUDED.reason, " +
          "created_by = EXCLUDED.created_by, created_at = EXCLUDED.created_at",
        [tenantId, userId, reason, createdBy, at]));
    } else {
      await this.#scoped(tenantId, (q) => q.query(
        "DELETE FROM chat_sender_holds WHERE tenant_id = $1 AND user_id = $2",
        [tenantId, userId]));
    }
  }

  async appendAudit(event) {
    await this.#scoped(event.tenantId, (q) => q.query(
      "INSERT INTO chat_audit_events (id, tenant_id, actor_id, action, " +
        "target_type, target_id, reason, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
      [event.id, event.tenantId, event.actorId, event.action,
        event.targetType, event.targetId, event.reason ?? null, event.at]));
  }

  // ---- kill switches (service connection for writes; see header) ----

  async loadKillSwitch() {
    const { rows } = await this.#guard(() => this.db.query(
      "SELECT scope, enabled FROM chat_kill_switches"));
    const flags = {};
    for (const r of rows) {
      if (KILL_SWITCH_FLAGS.includes(r.scope)) flags[r.scope] = r.enabled;
    }
    return new KillSwitch({ flags });
  }

  async setKillSwitch(flag, value, { by, reason = null, at = null } = {}) {
    if (!KILL_SWITCH_FLAGS.includes(flag)) {
      throw new ChatError("UNKNOWN_FLAG", `unknown kill-switch flag: ${flag}`);
    }
    if (!by) throw new ChatError("ACTOR_REQUIRED", "kill-switch change requires an actor (by)");
    if (!value && !reason) {
      throw new ChatError("REASON_REQUIRED", "disabling requires a reason");
    }
    await this.#guard(() => this.db.query(
      "INSERT INTO chat_kill_switches (scope, enabled, updated_by, reason, updated_at) " +
        "VALUES ($1,$2,$3,$4,COALESCE($5::timestamptz, now())) " +
        "ON CONFLICT (scope) DO UPDATE SET enabled = EXCLUDED.enabled, " +
        "updated_by = EXCLUDED.updated_by, reason = EXCLUDED.reason, " +
        "updated_at = EXCLUDED.updated_at",
      [flag, Boolean(value), by, reason, at]));
    return { flag, value: Boolean(value), by, reason, at };
  }

  // ---- snapshot / hydrate (one tenant) ----

  async loadSnapshot(tenantId) {
    return this.#scoped(tenantId, async (q) => {
      const conversations = await q.query(
        `SELECT ${CONV_COLS} FROM chat_conversations WHERE tenant_id = $1 ` +
          "ORDER BY created_at, id", [tenantId]);
      const participants = await q.query(
        `SELECT ${PARTICIPANT_COLS} FROM chat_participants WHERE tenant_id = $1 ` +
          "ORDER BY conversation_id, joined_at, user_id", [tenantId]);
      const messages = await q.query(
        `SELECT ${MESSAGE_COLS} FROM chat_messages WHERE tenant_id = $1 ` +
          "ORDER BY conversation_id, seq", [tenantId]);
      const reactions = await q.query(
        "SELECT message_id, conversation_id, tenant_id, user_id, emoji, created_at " +
          "FROM chat_reactions WHERE tenant_id = $1 ORDER BY created_at, message_id",
        [tenantId]);
      const receipts = await q.query(
        "SELECT message_id, user_id, read_at FROM chat_read_receipts " +
          "WHERE tenant_id = $1 ORDER BY read_at, message_id", [tenantId]);
      const blocks = await q.query(
        "SELECT tenant_id, blocker_id, blocked_id, created_at FROM chat_blocks " +
          "WHERE tenant_id = $1 ORDER BY blocker_id, blocked_id", [tenantId]);
      const reports = await q.query(
        `SELECT ${REPORT_COLS} FROM chat_reports WHERE tenant_id = $1 ` +
          "ORDER BY created_at, id", [tenantId]);
      const holds = await q.query(
        "SELECT user_id FROM chat_sender_holds WHERE tenant_id = $1 ORDER BY user_id",
        [tenantId]);
      const audit = await q.query(
        "SELECT id, tenant_id, actor_id, action, target_type, target_id, reason, " +
          "created_at FROM chat_audit_events WHERE tenant_id = $1 " +
          "ORDER BY created_at, id", [tenantId]);
      return {
        conversations: conversations.rows.map(toConversation),
        participants: participants.rows.map(toParticipant),
        messages: messages.rows.map(toMessage),
        reactions: reactions.rows.map((r) => ({
          messageId: r.message_id, conversationId: r.conversation_id,
          tenantId: r.tenant_id, userId: r.user_id, emoji: r.emoji,
          createdAt: iso(r.created_at),
        })),
        receipts: receipts.rows.map((r) => ({
          messageId: r.message_id, userId: r.user_id, readAt: iso(r.read_at),
        })),
        blocks: blocks.rows.map((r) => ({
          tenantId: r.tenant_id, blockerId: r.blocker_id,
          blockedId: r.blocked_id, createdAt: iso(r.created_at),
        })),
        reports: reports.rows.map(toReport),
        senderHolds: holds.rows.map((r) => r.user_id),
        audit: audit.rows.map((r) => ({
          id: r.id, tenantId: r.tenant_id, actorId: r.actor_id,
          action: r.action, targetType: r.target_type, targetId: r.target_id,
          reason: r.reason ?? null, at: iso(r.created_at),
        })),
      };
    });
  }

  /** Load one tenant into a MemoryStore ready for ChatService. */
  async hydrate(tenantId, store = new MemoryStore()) {
    const s = await this.loadSnapshot(tenantId);
    for (const conv of s.conversations) store.conversations.set(conv.id, conv);
    for (const p of s.participants) {
      store.participants.set(`${p.conversationId}:${p.userId}`, p);
    }
    for (const m of s.messages) store.messages.set(m.id, m);
    for (const r of s.reactions) {
      store.reactions.set(`${r.messageId}:${r.userId}:${r.emoji}`, r);
    }
    for (const r of s.receipts) store.receipts.set(`${r.messageId}:${r.userId}`, r);
    for (const b of s.blocks) {
      store.blocks.set(`${b.tenantId}:${b.blockerId}:${b.blockedId}`, b);
    }
    for (const r of s.reports) store.reports.set(r.id, r);
    for (const userId of s.senderHolds) store.senderHolds.add(`${tenantId}:${userId}`);
    store.audit.push(...s.audit);
    return store;
  }
}

export function createPostgresChatStore(db) {
  return new PostgresChatStore(db);
}
