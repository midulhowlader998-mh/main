/** In-memory store with the same shape as migrations/0001_ai_teacher.sql.
 * Tenant + owner are part of every lookup; cross-tenant / other-learner
 * access returns null (handler maps to 404, existence is not leaked). */
export class AiTeacherStore {
  constructor() {
    this.conversations = new Map(); this.messages = []; this.flags = [];
    this.usage = []; this.seq = 0; this.idempotency = new Map();
  }
  createConversation({ tenantId, learnerId, lessonId }) {
    const c = { id: `aitc_${++this.seq}`, tenantId, learnerId, lessonId, hintLevels: {}, createdAt: new Date().toISOString() };
    this.conversations.set(c.id, c); return c;
  }
  ownConversation({ tenantId, learnerId, conversationId }) {
    const c = this.conversations.get(conversationId);
    return c && c.tenantId === tenantId && c.learnerId === learnerId ? c : null;
  }
  listConversations({ tenantId, learnerId }) {
    return [...this.conversations.values()]
      .filter((c) => c.tenantId === tenantId && c.learnerId === learnerId)
      .map(({ hintLevels, ...rest }) => rest);
  }
  addMessage(m) { const row = { id: `aitm_${++this.seq}`, at: new Date().toISOString(), ...m }; this.messages.push(row); return row; }
  messagesOf(conversationId) { return this.messages.filter((m) => m.conversationId === conversationId); }
  addFlag(f) { const row = { id: `aitf_${++this.seq}`, status: "open", at: new Date().toISOString(), ...f }; this.flags.push(row); return row; }
  flagsForTenant(tenantId) { return this.flags.filter((f) => f.tenantId === tenantId); }
  recordUsage(u) { this.usage.push({ at: new Date().toISOString(), ...u }); }
  usageFor({ tenantId, learnerId = null, day = null }) {
    return this.usage.filter((u) => u.tenantId === tenantId
      && (learnerId === null || u.learnerId === learnerId)
      && (day === null || u.at.slice(0, 10) === day));
  }
}
