import { randomUUID } from "node:crypto";
import { fail } from "./errors.js";
import { KillSwitch } from "./kill-switch.js";
import { RateLimiter } from "./rate-limit.js";
import { MembershipDirectory, requireId } from "./directory.js";
import { MemoryStore } from "./store.js";

/**
 * Institution/community chat — deliberately NOT a public social feed.
 *
 * Boundaries enforced here (no stranger contact):
 *  - Every actor belongs to a tenant (institution/community). The actor
 *    object comes from the host's authenticated session, never from a
 *    request body; membership facts come from the injected directory,
 *    which the host populates server-side.
 *  - 1:1 direct chat only between two members of the same tenant who
 *    also share at least one community group (class/cohort/club), unless
 *    the host explicitly relaxes to tenant-only directory policy.
 *  - Group chat only with members of the same tenant. Cross-tenant
 *    participants are impossible through this API.
 *  - There is no public timeline, no follow/discover, no anonymous or
 *    guest messaging, and no way to message a non-member.
 *
 * Honesty rules:
 *  - A message is "visible" only after it is stored and passes (or is
 *    released from) moderation hold. Held messages are invisible to
 *    everyone except the author and moderators.
 *  - Read receipts exist only where a participant actually marked read.
 *    Nothing here claims device delivery or push notification — realtime
 *    transport/presence/typing are the host layer's job (see README).
 *  - Deleted/rejected bodies are tombstoned (body = null) for
 *    participants; edit history is retained for moderators only.
 */
export const MESSAGE_STATUSES = Object.freeze(["visible", "held", "rejected", "deleted"]);
export const REPORT_REASONS = Object.freeze([
  "spam", "harassment", "hate", "sexual", "violence", "misinformation", "other",
]);
export const DEFAULT_REACTIONS = Object.freeze(["👍", "❤️", "😂", "😮", "😢", "🙏"]);
const MODERATOR_ROLES = new Set(["moderator", "admin", "ops"]);

const clone = (v) => structuredClone(v);

export class ChatService {
  constructor({
    store = new MemoryStore(),
    directory = new MembershipDirectory(),
    killSwitch = new KillSwitch(),
    rateLimiter = null,
    rateLimits = {},
    clock = () => new Date(),
    idGen = randomUUID,
    maxBodyLength = 4000,
    editWindowMs = 15 * 60_000,
    maxGroupMembers = 500,
    directRequiresSharedGroup = true,
    heldTerms = [],
    reportAutoHoldThreshold = 3,
    allowedReactions = DEFAULT_REACTIONS,
  } = {}) {
    this.store = store;
    this.directory = directory;
    this.killSwitch = killSwitch;
    this.clock = clock;
    this.idGen = idGen;
    this.rateLimiter = rateLimiter ?? new RateLimiter({ limits: rateLimits, clock });
    this.maxBodyLength = maxBodyLength;
    this.editWindowMs = editWindowMs;
    this.maxGroupMembers = maxGroupMembers;
    this.directRequiresSharedGroup = directRequiresSharedGroup;
    this.heldTerms = heldTerms.map((t) => String(t).toLowerCase()).filter(Boolean);
    this.reportAutoHoldThreshold = reportAutoHoldThreshold;
    this.allowedReactions = [...allowedReactions];
  }

  // ---- actor / membership guards ----------------------------------------

  #actor(actor) {
    if (!actor || typeof actor !== "object") fail("ACTOR_REQUIRED", "actor is required");
    requireId(actor.tenantId, "actor.tenantId");
    requireId(actor.userId, "actor.userId");
    return actor;
  }

  #assertTenantMember(tenantId, userId) {
    if (!this.directory.isTenantMember(tenantId, userId)) {
      fail("NOT_TENANT_MEMBER", "user is not a member of this tenant", { statusCode: 403 });
    }
  }

  #isModerator(actor, tenantId) {
    if (!MODERATOR_ROLES.has(actor.role)) return false;
    if (actor.role === "ops") return true; // platform ops, cross-tenant, audited
    return actor.tenantId === tenantId && this.directory.isTenantMember(tenantId, actor.userId);
  }

  #assertModerator(actor, tenantId) {
    if (!this.#isModerator(actor, tenantId)) {
      fail("MODERATOR_REQUIRED", "moderator role required", { statusCode: 403 });
    }
  }

  #now() { return this.clock().toISOString(); }

  #audit(tenantId, actorId, action, targetType, targetId, reason = null) {
    this.store.audit.push({
      id: this.idGen(), tenantId, actorId, action, targetType, targetId,
      reason, at: this.#now(),
    });
  }

  #conversation(conversationId) {
    requireId(conversationId, "conversationId");
    const conv = this.store.conversations.get(conversationId);
    if (!conv) fail("CONVERSATION_NOT_FOUND", "conversation not found", { statusCode: 404 });
    return conv;
  }

  #participant(conversationId, userId) {
    return this.store.participants.get(`${conversationId}:${userId}`) ?? null;
  }

  #activeParticipants(conversationId) {
    return [...this.store.participants.values()]
      .filter((p) => p.conversationId === conversationId && !p.leftAt);
  }

  /** Participant-or-moderator access; cross-tenant actors get NOT_FOUND. */
  #access(actor, conversationId, { moderatorOk = true } = {}) {
    const conv = this.#conversation(conversationId);
    const participant = this.#participant(conv.id, actor.userId);
    const isParticipant = Boolean(participant && !participant.leftAt &&
      actor.tenantId === conv.tenantId);
    const isModerator = moderatorOk && this.#isModerator(actor, conv.tenantId);
    if (!isParticipant && !isModerator) {
      // Do not leak existence across the tenant/participation boundary.
      fail("CONVERSATION_NOT_FOUND", "conversation not found", { statusCode: 404 });
    }
    return { conv, participant: isParticipant ? participant : null, isModerator };
  }

  #requireParticipant(actor, conversationId) {
    const { conv, participant } = this.#access(actor, conversationId, { moderatorOk: false });
    return { conv, participant };
  }

  #isBlocked(tenantId, blockerId, blockedId) {
    return this.store.blocks.has(`${tenantId}:${blockerId}:${blockedId}`);
  }

  #blockedEitherWay(tenantId, a, b) {
    return this.#isBlocked(tenantId, a, b) || this.#isBlocked(tenantId, b, a);
  }

  // ---- views --------------------------------------------------------------

  #conversationView(conv, viewerId) {
    const participants = this.#activeParticipants(conv.id);
    return {
      id: conv.id, tenantId: conv.tenantId, kind: conv.kind, name: conv.name,
      sharedGroupId: conv.sharedGroupId, createdBy: conv.createdBy,
      createdAt: conv.createdAt, archivedAt: conv.archivedAt,
      lastSeq: conv.lastSeq, lastMessageAt: conv.lastMessageAt,
      participantIds: participants.map((p) => p.userId).sort(),
      participants: participants.map((p) => ({
        userId: p.userId, role: p.role, joinedAt: p.joinedAt, muted: p.muted,
      })),
      ...(viewerId ? {
        unreadCount: this.#unreadCount(conv, viewerId),
        muted: this.#participant(conv.id, viewerId)?.muted ?? false,
      } : {}),
    };
  }

  #messageView(msg, viewerId, { moderator = false } = {}) {
    const reactions = [...this.store.reactions.values()]
      .filter((r) => r.messageId === msg.id);
    const summary = {};
    for (const r of reactions) summary[r.emoji] = (summary[r.emoji] ?? 0) + 1;
    const view = {
      id: msg.id, conversationId: msg.conversationId, tenantId: msg.tenantId,
      seq: msg.seq, authorId: msg.authorId, status: msg.status,
      // Tombstone for participants; moderators retain the original for
      // report investigation (retention policy is the host's to set).
      body: (msg.status === "deleted" || msg.status === "rejected") && !moderator
        ? null : msg.body,
      replyToId: msg.replyToId, clientMessageId: msg.clientMessageId,
      createdAt: msg.createdAt, visibleAt: msg.visibleAt,
      editedAt: msg.editedAt, editCount: msg.editCount,
      deletedAt: msg.deletedAt, deletedBy: msg.deletedBy,
      reactions: summary,
      myReactions: reactions.filter((r) => r.userId === viewerId).map((r) => r.emoji),
      readBy: [...this.store.receipts.values()]
        .filter((r) => r.messageId === msg.id)
        .map((r) => ({ userId: r.userId, readAt: r.readAt })),
    };
    if (msg.status === "held") {
      // Author learns it is under review, not the exact trigger.
      view.holdReason = moderator ? msg.holdReason : "under_review";
    }
    if (moderator) view.editHistory = clone(msg.editHistory);
    return view;
  }

  #unreadCount(conv, userId) {
    const p = this.#participant(conv.id, userId);
    if (!p || p.leftAt) return 0;
    let n = 0;
    for (const m of this.store.messages.values()) {
      if (m.conversationId !== conv.id || m.status !== "visible") continue;
      if (m.seq <= p.lastReadSeq || m.seq <= p.joinedSeq) continue;
      if (m.authorId === userId) continue;
      if (this.#isBlocked(conv.tenantId, userId, m.authorId)) continue;
      n++;
    }
    return n;
  }

  #validateBody(body) {
    if (typeof body !== "string") fail("INVALID_BODY", "body must be a string");
    const trimmed = body.trim();
    if (!trimmed) fail("INVALID_BODY", "body must not be empty");
    if (trimmed.length > this.maxBodyLength) {
      fail("BODY_TOO_LONG", `body exceeds ${this.maxBodyLength} characters`);
    }
    return trimmed;
  }

  #screen(tenantId, authorId, body) {
    if (this.store.senderHolds.has(`${tenantId}:${authorId}`)) return "sender_hold";
    const lower = body.toLowerCase();
    if (this.heldTerms.some((t) => lower.includes(t))) return "term_match";
    return null;
  }

  #addParticipant(conv, userId, role, joinedSeq = 0) {
    const p = {
      conversationId: conv.id, tenantId: conv.tenantId, userId, role,
      joinedAt: this.#now(), leftAt: null, joinedSeq,
      lastReadSeq: joinedSeq, lastReadAt: null, muted: false,
    };
    this.store.participants.set(`${conv.id}:${userId}`, p);
    return p;
  }

  // ---- conversations ------------------------------------------------------

  /**
   * Open (or return the existing) 1:1 conversation. Both users must be
   * members of the actor's tenant and — by default — share a community
   * group. Blocked pairs cannot open a direct chat.
   */
  openDirect(actor, otherUserId) {
    this.#actor(actor);
    this.killSwitch.assertEnabled("directMessages");
    requireId(otherUserId, "otherUserId");
    if (otherUserId === actor.userId) fail("INVALID_PEER", "cannot open a direct chat with yourself");
    this.#assertTenantMember(actor.tenantId, actor.userId);
    this.#assertTenantMember(actor.tenantId, otherUserId);
    if (this.#blockedEitherWay(actor.tenantId, actor.userId, otherUserId)) {
      fail("BLOCKED", "direct chat is blocked between these users", { statusCode: 403 });
    }
    const shared = this.directory.sharedGroups(actor.tenantId, actor.userId, otherUserId);
    if (this.directRequiresSharedGroup && shared.length === 0) {
      fail("NO_SHARED_GROUP",
        "direct chat requires a shared community group (no stranger contact)",
        { statusCode: 403 });
    }
    const directKey = [actor.userId, otherUserId].sort().join(":");
    for (const conv of this.store.conversations.values()) {
      if (conv.tenantId === actor.tenantId && conv.kind === "direct" &&
          conv.directKey === directKey) {
        return { conversation: this.#conversationView(conv, actor.userId), created: false };
      }
    }
    this.rateLimiter.check(actor.tenantId, actor.userId, "createConversation");
    const conv = {
      id: this.idGen(), tenantId: actor.tenantId, kind: "direct", name: null,
      sharedGroupId: shared[0] ?? null, directKey, createdBy: actor.userId,
      createdAt: this.#now(), archivedAt: null, archivedBy: null,
      lastSeq: 0, lastMessageAt: null,
    };
    this.store.conversations.set(conv.id, conv);
    this.#addParticipant(conv, actor.userId, "member");
    this.#addParticipant(conv, otherUserId, "member");
    return { conversation: this.#conversationView(conv, actor.userId), created: true };
  }

  /** Create a group conversation from tenant members only. */
  createGroup(actor, { name, memberIds = [] } = {}) {
    this.#actor(actor);
    this.killSwitch.assertEnabled("groups");
    if (typeof name !== "string" || !name.trim() || name.trim().length > 120) {
      fail("INVALID_NAME", "group name must be 1-120 characters");
    }
    if (!Array.isArray(memberIds)) fail("INVALID_MEMBERS", "memberIds must be an array");
    this.#assertTenantMember(actor.tenantId, actor.userId);
    const members = [...new Set(memberIds)].filter((id) => id !== actor.userId);
    for (const id of members) {
      requireId(id, "memberId");
      this.#assertTenantMember(actor.tenantId, id);
    }
    if (members.length + 1 > this.maxGroupMembers) {
      fail("GROUP_TOO_LARGE", `group exceeds ${this.maxGroupMembers} members`);
    }
    this.rateLimiter.check(actor.tenantId, actor.userId, "createConversation");
    const conv = {
      id: this.idGen(), tenantId: actor.tenantId, kind: "group",
      name: name.trim(), sharedGroupId: null, directKey: null,
      createdBy: actor.userId, createdAt: this.#now(),
      archivedAt: null, archivedBy: null, lastSeq: 0, lastMessageAt: null,
    };
    this.store.conversations.set(conv.id, conv);
    this.#addParticipant(conv, actor.userId, "owner");
    for (const id of members) this.#addParticipant(conv, id, "member");
    return { conversation: this.#conversationView(conv, actor.userId), created: true };
  }

  getConversation(actor, conversationId) {
    this.#actor(actor);
    const { conv, isModerator, participant } = this.#access(actor, conversationId);
    if (isModerator && !participant) {
      this.#audit(conv.tenantId, actor.userId, "moderator_read", "conversation", conv.id);
    }
    return this.#conversationView(conv, actor.userId);
  }

  listConversations(actor) {
    this.#actor(actor);
    this.#assertTenantMember(actor.tenantId, actor.userId);
    const mine = [...this.store.participants.values()]
      .filter((p) => p.userId === actor.userId && p.tenantId === actor.tenantId && !p.leftAt)
      .map((p) => this.store.conversations.get(p.conversationId))
      .filter(Boolean);
    mine.sort((a, b) =>
      String(b.lastMessageAt ?? b.createdAt).localeCompare(String(a.lastMessageAt ?? a.createdAt)));
    return mine.map((conv) => {
      const view = this.#conversationView(conv, actor.userId);
      // Preview: latest visible message the viewer may see; never held,
      // deleted, or blocked-author content.
      const p = this.#participant(conv.id, actor.userId);
      const visible = [...this.store.messages.values()]
        .filter((m) => m.conversationId === conv.id && m.status === "visible" &&
          m.seq > p.joinedSeq && !this.#isBlocked(conv.tenantId, actor.userId, m.authorId))
        .sort((a, b) => b.seq - a.seq)[0];
      view.lastMessage = visible
        ? { id: visible.id, authorId: visible.authorId, body: visible.body, at: visible.visibleAt ?? visible.createdAt }
        : null;
      return view;
    });
  }

  #groupAdmin(actor, conversationId) {
    const { conv, participant } = this.#requireParticipant(actor, conversationId);
    if (conv.kind !== "group") fail("NOT_A_GROUP", "operation requires a group conversation");
    if (!["owner", "admin"].includes(participant.role)) {
      fail("GROUP_ADMIN_REQUIRED", "group owner/admin required", { statusCode: 403 });
    }
    return { conv, participant };
  }

  addMember(actor, conversationId, userId) {
    this.#actor(actor);
    this.killSwitch.assertEnabled("groups");
    requireId(userId, "userId");
    const { conv } = this.#groupAdmin(actor, conversationId);
    if (conv.archivedAt) fail("CONVERSATION_ARCHIVED", "conversation is archived (read-only)");
    this.#assertTenantMember(conv.tenantId, userId);
    const existing = this.#participant(conv.id, userId);
    if (existing && !existing.leftAt) fail("ALREADY_MEMBER", "user is already a member");
    if (this.#activeParticipants(conv.id).length + 1 > this.maxGroupMembers) {
      fail("GROUP_TOO_LARGE", `group exceeds ${this.maxGroupMembers} members`);
    }
    this.rateLimiter.check(actor.tenantId, actor.userId, "addMember");
    // (Re)joining members do not see history from before they joined.
    this.#addParticipant(conv, userId, "member", conv.lastSeq);
    return this.#conversationView(conv, actor.userId);
  }

  removeMember(actor, conversationId, userId) {
    this.#actor(actor);
    this.killSwitch.assertEnabled("groups");
    const { conv, participant: me } = this.#groupAdmin(actor, conversationId);
    const target = this.#participant(conv.id, userId);
    if (!target || target.leftAt) fail("NOT_A_MEMBER", "user is not an active member");
    if (target.role === "owner") fail("CANNOT_REMOVE_OWNER", "the group owner cannot be removed");
    if (me.role === "admin" && target.role === "admin") {
      fail("GROUP_ADMIN_REQUIRED", "only the owner can remove an admin", { statusCode: 403 });
    }
    target.leftAt = this.#now();
    return this.#conversationView(conv, actor.userId);
  }

  leaveGroup(actor, conversationId) {
    this.#actor(actor);
    this.killSwitch.assertEnabled("groups");
    const { conv, participant: me } = this.#requireParticipant(actor, conversationId);
    if (conv.kind !== "group") fail("NOT_A_GROUP", "direct conversations cannot be left; block instead");
    const others = this.#activeParticipants(conv.id).filter((p) => p.userId !== actor.userId);
    if (me.role === "owner" && others.length > 0) {
      fail("TRANSFER_OWNERSHIP_FIRST", "transfer ownership before leaving");
    }
    me.leftAt = this.#now();
    if (others.length === 0 && !conv.archivedAt) {
      conv.archivedAt = this.#now(); conv.archivedBy = actor.userId;
    }
    return { left: true, conversationId: conv.id };
  }

  transferOwnership(actor, conversationId, userId) {
    this.#actor(actor);
    this.killSwitch.assertEnabled("groups");
    const { conv, participant: me } = this.#requireParticipant(actor, conversationId);
    if (conv.kind !== "group" || me.role !== "owner") {
      fail("GROUP_OWNER_REQUIRED", "only the group owner can transfer ownership", { statusCode: 403 });
    }
    const target = this.#participant(conv.id, userId);
    if (!target || target.leftAt) fail("NOT_A_MEMBER", "new owner must be an active member");
    me.role = "admin";
    target.role = "owner";
    return this.#conversationView(conv, actor.userId);
  }

  setMemberRole(actor, conversationId, userId, role) {
    this.#actor(actor);
    this.killSwitch.assertEnabled("groups");
    if (!["admin", "member"].includes(role)) fail("INVALID_ROLE", "role must be admin or member");
    const { conv, participant: me } = this.#requireParticipant(actor, conversationId);
    if (conv.kind !== "group" || me.role !== "owner") {
      fail("GROUP_OWNER_REQUIRED", "only the group owner can change roles", { statusCode: 403 });
    }
    const target = this.#participant(conv.id, userId);
    if (!target || target.leftAt || target.role === "owner") {
      fail("NOT_A_MEMBER", "target must be an active non-owner member");
    }
    target.role = role;
    return this.#conversationView(conv, actor.userId);
  }

  renameGroup(actor, conversationId, name) {
    this.#actor(actor);
    this.killSwitch.assertEnabled("groups");
    if (typeof name !== "string" || !name.trim() || name.trim().length > 120) {
      fail("INVALID_NAME", "group name must be 1-120 characters");
    }
    const { conv } = this.#groupAdmin(actor, conversationId);
    conv.name = name.trim();
    return this.#conversationView(conv, actor.userId);
  }

  setArchived(actor, conversationId, archived) {
    this.#actor(actor);
    this.killSwitch.assertEnabled("groups");
    const { conv } = this.#groupAdmin(actor, conversationId);
    conv.archivedAt = archived ? this.#now() : null;
    conv.archivedBy = archived ? actor.userId : null;
    return this.#conversationView(conv, actor.userId);
  }

  setMuted(actor, conversationId, muted) {
    this.#actor(actor);
    this.killSwitch.assertEnabled("module");
    const { conv, participant } = this.#requireParticipant(actor, conversationId);
    participant.muted = Boolean(muted);
    return this.#conversationView(conv, actor.userId);
  }

  // ---- messages -----------------------------------------------------------

  #message(messageId) {
    requireId(messageId, "messageId");
    const msg = this.store.messages.get(messageId);
    if (!msg) fail("MESSAGE_NOT_FOUND", "message not found", { statusCode: 404 });
    return msg;
  }

  /**
   * Send a text message. Idempotent on clientMessageId (per sender +
   * conversation): a retry returns the original message; reusing the id
   * with a different body is a conflict, never a silent second send.
   * Screened messages are stored as "held" — visible to author and
   * moderators only — and the response says so honestly.
   */
  sendMessage(actor, conversationId, { body, clientMessageId = null, replyToId = null } = {}) {
    this.#actor(actor);
    this.killSwitch.assertEnabled("sending");
    const { conv } = this.#requireParticipant(actor, conversationId);
    if (conv.archivedAt) fail("CONVERSATION_ARCHIVED", "conversation is archived (read-only)");
    const text = this.#validateBody(body);
    if (clientMessageId !== null) requireId(clientMessageId, "clientMessageId");
    if (conv.kind === "direct") {
      const other = this.#activeParticipants(conv.id).find((p) => p.userId !== actor.userId);
      if (other && this.#blockedEitherWay(conv.tenantId, actor.userId, other.userId)) {
        fail("BLOCKED", "direct chat is blocked between these users", { statusCode: 403 });
      }
    }
    if (clientMessageId) {
      const existing = [...this.store.messages.values()].find((m) =>
        m.conversationId === conv.id && m.authorId === actor.userId &&
        m.clientMessageId === clientMessageId);
      if (existing) {
        if (existing.body !== text && existing.status !== "deleted") {
          fail("IDEMPOTENCY_CONFLICT", "clientMessageId already used with a different body",
            { statusCode: 409 });
        }
        return { message: this.#messageView(existing, actor.userId), created: false };
      }
    }
    if (replyToId !== null) {
      const target = this.store.messages.get(replyToId);
      if (!target || target.conversationId !== conv.id || target.status !== "visible") {
        fail("INVALID_REPLY_TARGET", "reply target must be a visible message in this conversation");
      }
    }
    this.rateLimiter.check(actor.tenantId, actor.userId, "send");
    const holdReason = this.#screen(conv.tenantId, actor.userId, text);
    const msg = {
      id: this.idGen(), conversationId: conv.id, tenantId: conv.tenantId,
      seq: ++conv.lastSeq, authorId: actor.userId, body: text,
      status: holdReason ? "held" : "visible", holdReason,
      clientMessageId, replyToId, createdAt: this.#now(),
      visibleAt: holdReason ? null : this.#now(),
      editedAt: null, editCount: 0, editHistory: [],
      deletedAt: null, deletedBy: null,
    };
    this.store.messages.set(msg.id, msg);
    if (msg.status === "visible") conv.lastMessageAt = msg.visibleAt;
    // Author has trivially "read" up to their own message.
    const me = this.#participant(conv.id, actor.userId);
    if (me.lastReadSeq < msg.seq) { me.lastReadSeq = msg.seq; me.lastReadAt = this.#now(); }
    return { message: this.#messageView(msg, actor.userId), created: true };
  }

  listMessages(actor, conversationId, { beforeSeq = null, limit = 50 } = {}) {
    this.#actor(actor);
    const { conv, participant, isModerator } = this.#access(actor, conversationId);
    if (isModerator && !participant) {
      this.#audit(conv.tenantId, actor.userId, "moderator_read", "conversation", conv.id);
    }
    const pageSize = Math.min(Math.max(1, Math.floor(limit) || 50), 100);
    const joinedSeq = participant?.joinedSeq ?? 0;
    const visibleToViewer = [...this.store.messages.values()]
      .filter((m) => m.conversationId === conv.id)
      .filter((m) => beforeSeq === null || m.seq < beforeSeq)
      .filter((m) => {
        if (isModerator && !participant) return true;
        if (m.seq <= joinedSeq && m.authorId !== actor.userId) return false;
        if (m.status === "held" || m.status === "rejected") {
          return m.authorId === actor.userId || isModerator;
        }
        // Blocker does not see the blocked author's group messages.
        if (m.authorId !== actor.userId &&
            this.#isBlocked(conv.tenantId, actor.userId, m.authorId)) return false;
        return true;
      })
      .sort((a, b) => a.seq - b.seq);
    const page = visibleToViewer.slice(-pageSize);
    return {
      messages: page.map((m) => this.#messageView(m, actor.userId, { moderator: isModerator })),
      hasMore: visibleToViewer.length > page.length,
      nextBeforeSeq: page.length ? page[0].seq : null,
    };
  }

  editMessage(actor, messageId, body) {
    this.#actor(actor);
    this.killSwitch.assertEnabled("sending");
    const msg = this.#message(messageId);
    this.#requireParticipant(actor, msg.conversationId);
    if (msg.authorId !== actor.userId) {
      fail("NOT_AUTHOR", "only the author can edit a message", { statusCode: 403 });
    }
    if (msg.status === "deleted" || msg.status === "rejected") {
      fail("MESSAGE_NOT_EDITABLE", `a ${msg.status} message cannot be edited`);
    }
    const conv = this.#conversation(msg.conversationId);
    if (conv.archivedAt) fail("CONVERSATION_ARCHIVED", "conversation is archived (read-only)");
    if (this.clock().getTime() - Date.parse(msg.createdAt) > this.editWindowMs) {
      fail("EDIT_WINDOW_CLOSED", "the edit window for this message has closed");
    }
    const text = this.#validateBody(body);
    this.rateLimiter.check(actor.tenantId, actor.userId, "edit");
    msg.editHistory.push({ body: msg.body, at: this.#now() });
    msg.body = text;
    msg.editedAt = this.#now();
    msg.editCount++;
    // Re-screen: an edit can move a visible message into hold.
    const holdReason = this.#screen(msg.tenantId, actor.userId, text);
    if (holdReason && msg.status === "visible") {
      msg.status = "held"; msg.holdReason = holdReason; msg.visibleAt = null;
    } else if (msg.status === "held") {
      msg.holdReason = holdReason ?? msg.holdReason;
    }
    return this.#messageView(msg, actor.userId);
  }

  /** Soft delete: tombstone stays, body is gone for participants. */
  deleteMessage(actor, messageId) {
    this.#actor(actor);
    this.killSwitch.assertEnabled("sending");
    const msg = this.#message(messageId);
    const isAuthor = msg.authorId === actor.userId && actor.tenantId === msg.tenantId;
    const isModerator = this.#isModerator(actor, msg.tenantId);
    if (!isAuthor && !isModerator) {
      // Non-participants/non-authors learn nothing.
      fail("MESSAGE_NOT_FOUND", "message not found", { statusCode: 404 });
    }
    if (msg.status === "deleted") return this.#messageView(msg, actor.userId, { moderator: isModerator });
    msg.status = "deleted";
    msg.deletedAt = this.#now();
    msg.deletedBy = actor.userId;
    // body retained server-side for moderation/audit; views tombstone it.
    for (const [key, r] of this.store.reactions) {
      if (r.messageId === msg.id) this.store.reactions.delete(key);
    }
    if (isModerator && !isAuthor) {
      this.#audit(msg.tenantId, actor.userId, "moderator_delete", "message", msg.id);
    }
    return this.#messageView(msg, actor.userId, { moderator: isModerator });
  }

  // ---- reactions & read receipts -------------------------------------------

  /** Toggle a reaction. Returns the updated message view. */
  toggleReaction(actor, messageId, emoji) {
    this.#actor(actor);
    this.killSwitch.assertEnabled("reactions");
    if (!this.allowedReactions.includes(emoji)) {
      fail("REACTION_NOT_ALLOWED", `reaction must be one of: ${this.allowedReactions.join(" ")}`);
    }
    const msg = this.#message(messageId);
    this.#requireParticipant(actor, msg.conversationId);
    if (msg.status !== "visible") fail("MESSAGE_NOT_VISIBLE", "can only react to a visible message");
    const conv = this.#conversation(msg.conversationId);
    if (conv.archivedAt) fail("CONVERSATION_ARCHIVED", "conversation is archived (read-only)");
    this.rateLimiter.check(actor.tenantId, actor.userId, "reaction");
    const key = `${msg.id}:${actor.userId}:${emoji}`;
    if (this.store.reactions.has(key)) this.store.reactions.delete(key);
    else {
      this.store.reactions.set(key, {
        messageId: msg.id, conversationId: conv.id, tenantId: conv.tenantId,
        userId: actor.userId, emoji, createdAt: this.#now(),
      });
    }
    return this.#messageView(msg, actor.userId);
  }

  /**
   * Mark read up to a seq (default: everything). Monotonic — marking an
   * older seq never un-reads. Receipts are recorded per message actually
   * crossed, so readBy reflects a real mark-read action, nothing inferred.
   */
  markRead(actor, conversationId, upToSeq = null) {
    this.#actor(actor);
    this.killSwitch.assertEnabled("module");
    const { conv, participant } = this.#requireParticipant(actor, conversationId);
    const target = Math.min(
      upToSeq === null ? conv.lastSeq : Math.max(0, Math.floor(upToSeq) || 0),
      conv.lastSeq);
    if (target > participant.lastReadSeq) {
      const at = this.#now();
      for (const m of this.store.messages.values()) {
        if (m.conversationId !== conv.id || m.status !== "visible") continue;
        if (m.seq <= participant.lastReadSeq || m.seq > target) continue;
        if (m.authorId === actor.userId) continue;
        this.store.receipts.set(`${m.id}:${actor.userId}`,
          { messageId: m.id, userId: actor.userId, readAt: at });
      }
      participant.lastReadSeq = target;
      participant.lastReadAt = at;
    }
    return {
      conversationId: conv.id, lastReadSeq: participant.lastReadSeq,
      unreadCount: this.#unreadCount(conv, actor.userId),
    };
  }

  // ---- block & report --------------------------------------------------------

  blockUser(actor, userId) {
    this.#actor(actor);
    this.killSwitch.assertEnabled("module");
    requireId(userId, "userId");
    if (userId === actor.userId) fail("INVALID_PEER", "cannot block yourself");
    this.#assertTenantMember(actor.tenantId, actor.userId);
    this.#assertTenantMember(actor.tenantId, userId);
    const key = `${actor.tenantId}:${actor.userId}:${userId}`;
    if (!this.store.blocks.has(key)) {
      this.rateLimiter.check(actor.tenantId, actor.userId, "block");
      this.store.blocks.set(key, {
        tenantId: actor.tenantId, blockerId: actor.userId, blockedId: userId,
        createdAt: this.#now(),
      });
    }
    return { blocked: true, userId };
  }

  unblockUser(actor, userId) {
    this.#actor(actor);
    this.killSwitch.assertEnabled("module");
    requireId(userId, "userId");
    this.store.blocks.delete(`${actor.tenantId}:${actor.userId}:${userId}`);
    return { blocked: false, userId };
  }

  listBlocks(actor) {
    this.#actor(actor);
    return [...this.store.blocks.values()]
      .filter((b) => b.tenantId === actor.tenantId && b.blockerId === actor.userId)
      .map((b) => ({ userId: b.blockedId, createdAt: b.createdAt }));
  }

  /**
   * Report a visible message you can see. Duplicate open reports from the
   * same reporter return the existing report. At the configured number of
   * distinct open reporters the message is auto-held for review.
   */
  reportMessage(actor, messageId, { reason, details = null } = {}) {
    this.#actor(actor);
    this.killSwitch.assertEnabled("reports");
    if (!REPORT_REASONS.includes(reason)) {
      fail("INVALID_REASON", `reason must be one of: ${REPORT_REASONS.join(", ")}`);
    }
    if (details !== null && (typeof details !== "string" || details.length > 1000)) {
      fail("INVALID_DETAILS", "details must be a string of at most 1000 characters");
    }
    const msg = this.#message(messageId);
    this.#requireParticipant(actor, msg.conversationId);
    if (msg.authorId === actor.userId) fail("CANNOT_REPORT_OWN", "cannot report your own message");
    if (msg.status !== "visible") fail("MESSAGE_NOT_VISIBLE", "can only report a visible message");
    const existing = [...this.store.reports.values()].find((r) =>
      r.messageId === msg.id && r.reporterId === actor.userId && r.status === "open");
    if (existing) return { report: clone(existing), created: false };
    this.rateLimiter.check(actor.tenantId, actor.userId, "report");
    const report = {
      id: this.idGen(), tenantId: msg.tenantId, conversationId: msg.conversationId,
      messageId: msg.id, reporterId: actor.userId, reportedUserId: msg.authorId,
      reason, details, status: "open", createdAt: this.#now(),
      resolvedBy: null, resolvedAt: null, resolutionNote: null,
    };
    this.store.reports.set(report.id, report);
    const distinct = new Set([...this.store.reports.values()]
      .filter((r) => r.messageId === msg.id && r.status === "open")
      .map((r) => r.reporterId));
    if (distinct.size >= this.reportAutoHoldThreshold && msg.status === "visible") {
      msg.status = "held";
      msg.holdReason = "report_threshold";
      msg.visibleAt = null;
      this.#audit(msg.tenantId, "system", "auto_hold", "message", msg.id,
        `${distinct.size} distinct reporters`);
    }
    return { report: clone(report), created: true };
  }

  // ---- moderation -------------------------------------------------------------

  listHeld(actor, tenantId = actor?.tenantId) {
    this.#actor(actor);
    requireId(tenantId, "tenantId");
    this.#assertModerator(actor, tenantId);
    return [...this.store.messages.values()]
      .filter((m) => m.tenantId === tenantId && m.status === "held")
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((m) => this.#messageView(m, actor.userId, { moderator: true }));
  }

  listReports(actor, { tenantId = actor?.tenantId, status = "open" } = {}) {
    this.#actor(actor);
    requireId(tenantId, "tenantId");
    this.#assertModerator(actor, tenantId);
    if (!["open", "resolved", "dismissed", "all"].includes(status)) {
      fail("INVALID_STATUS", "status must be open, resolved, dismissed or all");
    }
    return [...this.store.reports.values()]
      .filter((r) => r.tenantId === tenantId && (status === "all" || r.status === status))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((r) => clone(r));
  }

  /** Release a held message to participants. */
  approveMessage(actor, messageId, { reason = null } = {}) {
    this.#actor(actor);
    this.killSwitch.assertEnabled("module");
    const msg = this.#message(messageId);
    this.#assertModerator(actor, msg.tenantId);
    if (msg.status !== "held") fail("MESSAGE_NOT_HELD", "only a held message can be approved");
    msg.status = "visible";
    msg.holdReason = null;
    msg.visibleAt = this.#now();
    const conv = this.#conversation(msg.conversationId);
    conv.lastMessageAt = msg.visibleAt;
    this.#audit(msg.tenantId, actor.userId, "approve", "message", msg.id, reason);
    return this.#messageView(msg, actor.userId, { moderator: true });
  }

  /** Reject a held message: tombstoned for everyone except moderators' audit. */
  rejectMessage(actor, messageId, { reason = null } = {}) {
    this.#actor(actor);
    this.killSwitch.assertEnabled("module");
    const msg = this.#message(messageId);
    this.#assertModerator(actor, msg.tenantId);
    if (msg.status !== "held") fail("MESSAGE_NOT_HELD", "only a held message can be rejected");
    msg.status = "rejected";
    msg.holdReason = null;
    this.#audit(msg.tenantId, actor.userId, "reject", "message", msg.id, reason);
    return this.#messageView(msg, actor.userId, { moderator: true });
  }

  /** Manually hold a visible message pending review. */
  holdMessage(actor, messageId, { reason = null } = {}) {
    this.#actor(actor);
    this.killSwitch.assertEnabled("module");
    const msg = this.#message(messageId);
    this.#assertModerator(actor, msg.tenantId);
    if (msg.status !== "visible") fail("MESSAGE_NOT_VISIBLE", "only a visible message can be held");
    msg.status = "held";
    msg.holdReason = "moderator_hold";
    msg.visibleAt = null;
    this.#audit(msg.tenantId, actor.userId, "hold", "message", msg.id, reason);
    return this.#messageView(msg, actor.userId, { moderator: true });
  }

  resolveReport(actor, reportId, { status, note = null } = {}) {
    this.#actor(actor);
    this.killSwitch.assertEnabled("module");
    requireId(reportId, "reportId");
    if (!["resolved", "dismissed"].includes(status)) {
      fail("INVALID_STATUS", "status must be resolved or dismissed");
    }
    const report = this.store.reports.get(reportId);
    if (!report) fail("REPORT_NOT_FOUND", "report not found", { statusCode: 404 });
    this.#assertModerator(actor, report.tenantId);
    if (report.status !== "open") fail("REPORT_ALREADY_CLOSED", "report is already closed");
    report.status = status;
    report.resolvedBy = actor.userId;
    report.resolvedAt = this.#now();
    report.resolutionNote = note;
    this.#audit(report.tenantId, actor.userId, `report_${status}`, "report", report.id, note);
    return clone(report);
  }

  /** Put a sender under moderation hold: all their new messages are held. */
  setSenderHold(actor, tenantId, userId, on, { reason = null } = {}) {
    this.#actor(actor);
    this.killSwitch.assertEnabled("module");
    requireId(tenantId, "tenantId"); requireId(userId, "userId");
    this.#assertModerator(actor, tenantId);
    this.#assertTenantMember(tenantId, userId);
    const key = `${tenantId}:${userId}`;
    if (on) this.store.senderHolds.add(key); else this.store.senderHolds.delete(key);
    this.#audit(tenantId, actor.userId, on ? "sender_hold_on" : "sender_hold_off",
      "user", userId, reason);
    return { tenantId, userId, senderHold: Boolean(on) };
  }

  listAudit(actor, tenantId = actor?.tenantId) {
    this.#actor(actor);
    requireId(tenantId, "tenantId");
    this.#assertModerator(actor, tenantId);
    return this.store.audit.filter((e) => e.tenantId === tenantId).map((e) => clone(e));
  }
}
