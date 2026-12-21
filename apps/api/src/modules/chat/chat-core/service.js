import { createHash, randomUUID } from "node:crypto";
import { fail } from "./errors.js";

/**
 * Steps 491-495 chat core: context-bound conversations (order, contract,
 * classroom, group, support). Not a stranger-chat surface: a conversation
 * opens only when the host contextChecker port verifies the context and
 * returns the participant set (roles, age bands, verified guardian/teacher
 * relations). Client-supplied participants, roles, delivery, read receipts
 * and unread counts are never trusted.
 *
 * Child safety: if any participant is a minor (unknown age counts as not
 * proven adult), every adult-minor pair needs a host-verified guardian or
 * teacher relation, in 1:1 and group alike; minors hold only student/member
 * roles; personal contact data is blocked where a minor is present.
 *
 * Honest delivery: a stored message is "stored"; "delivered" is claimed
 * only for recipients the host deliveryPort confirms. No port means
 * "not_connected", a failing port means "delivery_failed_retryable" with
 * retryDelivery. Read receipts exist only where a participant marked read
 * themselves. In-memory reference store; migration is the durable model
 * and is not applied to a live database. Ordering uses sequence numbers,
 * so no clock claim is made anywhere in this module.
 */
export const CONTEXT_TYPES = Object.freeze(["order", "contract", "classroom", "group", "support"]);
export const PARTICIPANT_ROLES = Object.freeze(["buyer", "seller", "client", "freelancer",
  "student", "teacher", "guardian", "member", "support_agent"]);
export const REPORT_REASONS = Object.freeze(["spam", "harassment", "personal_info",
  "child_safety", "fraud", "other"]);
const MINOR_ROLES = new Set(["student", "member"]);
const ATTACHMENT_MIME = new Set(["image/png", "image/jpeg", "image/webp", "application/pdf",
  "text/plain", "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document"]);
// Host fields (tenantId/actorId/isModerator/isPlatformModerator/ageBand)
// are not forbidden: routes override body copies with the host session.
const FORBIDDEN = ["senderId", "authorId", "participants", "participantIds",
  "delivered", "deliveredTo", "deliveryStatus", "readBy", "readAt", "unreadCount", "status",
  "state", "verified", "guardianVerified", "teacherVerified", "relations", "hidden", "deleted",
  "editHistory", "reportCount", "mediatorId", "price", "payment"];
const AUDIT_TEXT = {
  conversation_opened: ["প্রসঙ্গসহ কথোপকথন খুলেছে।", "Context-bound conversation opened."],
  conversation_archived: ["প্রসঙ্গ বন্ধ হওয়ায় কথোপকথন শুধু-পড়ার হয়েছে।", "Context closed; conversation is read-only."],
  message_sent: ["বার্তা সংরক্ষিত হয়েছে।", "Message stored."],
  message_edited: ["বার্তা সম্পাদনা হয়েছে; আগের রূপ ইতিহাসে আছে।", "Message edited; the previous form is in history."],
  message_deleted: ["বার্তা সরানো হয়েছে; মূল রূপ প্রমাণ হিসেবে আছে।", "Message removed; the original is kept as evidence."],
  attachment_removed: ["সংযুক্ত ফাইল সরানো হয়েছে; চিহ্ন রয়ে গেছে।", "Attachment removed; its marker remains."],
  delivery_retried: ["পৌঁছানোর পুনঃচেষ্টা হয়েছে।", "Delivery retried."],
  user_blocked: ["একজন অংশগ্রহণকারীকে ব্লক করা হয়েছে।", "A participant was blocked."],
  user_unblocked: ["ব্লক তোলা হয়েছে।", "Block removed."],
  report_filed: ["অভিযোগ জমা হয়েছে; অভিযোগই প্রমাণ নয়।", "Report filed; a report alone is not proof."],
  report_dismissed: ["অভিযোগ পর্যালোচনা করে খারিজ হয়েছে।", "Report reviewed and dismissed."],
  message_hidden: ["বার্তা মডারেশনে লুকানো হয়েছে।", "Message hidden by moderation."],
  message_restored: ["লুকানো বার্তা ফিরিয়ে আনা হয়েছে।", "Hidden message restored."],
  mediator_granted: ["বিরোধে মধ্যস্থতাকারীকে শুধু-পড়ার প্রবেশ দেওয়া হয়েছে।", "Mediator granted read-only access for a dispute."],
  mediator_read: ["মধ্যস্থতাকারী কথোপকথন পড়েছেন।", "Mediator read the conversation."],
  mediator_revoked: ["মধ্যস্থতাকারীর প্রবেশ প্রত্যাহার হয়েছে।", "Mediator access revoked."],
  safety_flag: ["শিশু-নিরাপত্তা পর্যালোচনার চিহ্ন তৈরি হয়েছে।", "Child-safety review flag created."],
};
const isStr = (v, max) => typeof v === "string" && v.trim().length > 0 && v.length <= max;
const clean = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);
const hash = (s) => createHash("sha256").update(s).digest("hex");
const normalize = (s) => (s ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

export function createChatCoreService(options = {}) {
  const conversations = new Map(); const messages = new Map();
  const reports = new Map(); const blocks = new Set(); const mediatorGrants = new Map();
  const safetyFlags = []; const audit = []; const counters = new Map();
  const seenContent = new Set(); const notifiedUnread = new Set();
  let seq = 0; let enabled = options.enabled !== false;
  const limits = { conversationsPerActor: 500, messagesPerActor: 5000,
    messagesPerConversation: 20000, reportsPerActor: 200, attachmentMaxBytes: 10 * 1024 * 1024,
    ...(options.limits ?? {}) };
  const idFactory = options.idFactory ?? (() => randomUUID());
  const key = (t, id) => `${t}\0${id}`;

  function ctx(input = {}) {
    if (!isStr(input.tenantId, 128)) fail("VALIDATION", "tenant required");
    return { tenantId: input.tenantId, actorId: isStr(input.actorId, 128) ? input.actorId : null,
      isModerator: input.isModerator === true, isPlatformModerator: input.isPlatformModerator === true,
      ageBand: ["adult", "minor", "unknown"].includes(input.ageBand) ? input.ageBand : "unknown" };
  }
  function requireActor(c) { if (!c.actorId) fail("AUTH_REQUIRED", "guest", 401); }
  function requireModerator(c) {
    requireActor(c);
    if (c.ageBand !== "adult") fail("FORBIDDEN", "moderator must be a proven adult", 403);
    if (!c.isModerator && !c.isPlatformModerator) fail("FORBIDDEN", "moderator only", 403);
  }
  function rejectForbidden(input) {
    for (const f of FORBIDDEN) if (f in (input ?? {})) fail("FORBIDDEN_FIELD", f, 422);
  }
  function requireEnabled() { if (!enabled) fail("MODULE_DISABLED", "disabled", 503); }
  function bump(kind, c, cap) {
    const k = `${kind}\0${c.tenantId}\0${c.actorId}`; const n = (counters.get(k) ?? 0) + 1;
    if (n > cap) fail("RATE_LIMITED", kind, 429); counters.set(k, n);
  }
  function log(tenantId, action, actorId, ref = {}, reason = null) {
    const [bn, en] = AUDIT_TEXT[action];
    audit.push({ seq: ++seq, tenantId, action, actorId, conversationId: ref.conversationId ?? null,
      messageId: ref.messageId ?? null, reason, messageBn: bn, messageEn: en }); // never the body
  }
  function reasonOf(input) {
    const r = clean(input?.reason);
    if (!r || r.length > 1000) fail("REASON_REQUIRED", "reason", 422);
    if (hasContactInfo(r)) fail("PERSONAL_INFO", "contact data in reason", 422);
    return r;
  }
  const hasContactInfo = (t) => /[\w.+-]+@[\w-]+\.[\w.]+/.test(t)
    || /(?:\+?880|0)1[3-9]\d{8}/.test(t.replace(/[\s-]/g, ""))
    || /\b\d[\d\s-]{9,}\d\b/.test(t);
  // Screening returns warning flags; hard blocks: child-safety solicitation
  // anywhere, personal contact data where a minor is present, link flood,
  // identical repeat by the same sender in the same conversation.
  function screenMessage(c, conv, text, opts = {}) {
    const t = text ?? ""; const low = t.toLowerCase(); const warnings = [];
    const childRef = /(শিশু|কিশোর|কিশোরী|অপ্রাপ্তবয়স্ক|\bminor\b|\bunderage\b|\bchild\b)/.test(low);
    const solicit = /(ছবি পাঠা|দেখা কর|একা এসো|send (a )?(photo|pic)|meet (me )?alone|secret chat|গোপনে কথা)/.test(low);
    if (childRef && solicit) fail("CHILD_SAFETY", "solicitation", 422);
    if (hasContactInfo(t)) {
      if (conv.hasMinor) fail("PERSONAL_INFO", "contact data with minor present", 422);
      warnings.push("outside_contact");
    }
    if (/(বাইরে টাকা|সরাসরি টাকা পাঠা|বিকাশে পাঠা|নগদে পাঠা|pay outside|send money directly|pay me directly)/.test(low))
      warnings.push("outside_payment");
    const links = (t.match(/https?:\/\//gi) ?? []).length;
    if (links > 2 || /(javascript:|data:text\/html)/i.test(t)) fail("SPAM", "links", 422);
    const h = hash(`${c.tenantId}\0${conv.id}\0${c.actorId}\0${normalize(t)}`);
    if (!opts.skipRepeat && normalize(t) && seenContent.has(h)) fail("SPAM", "identical repeat", 422);
    return { warnings, contentHash: h };
  }
  function flagSafety(c, conversationId) {
    safetyFlags.push({ id: idFactory(), tenantId: c.tenantId, actorId: c.actorId,
      conversationId, kind: "child_safety_blocked", seq: ++seq }); // no content copy kept
    log(c.tenantId, "safety_flag", c.actorId, { conversationId });
  }
  const isMinor = (p) => p.ageBand !== "adult"; // unknown is not proven adult
  const participantOf = (conv, userId) => conv.participants.find((p) => p.userId === userId) ?? null;
  const blockKey = (tenantId, a, b) => `${tenantId}\0${a}\0${b}`;
  const eitherBlocked = (tenantId, a, b) => blocks.has(blockKey(tenantId, a, b))
    || blocks.has(blockKey(tenantId, b, a));

  function findConversation(tenantId, id) {
    const conv = conversations.get(key(tenantId, id));
    if (!conv) fail("NOT_FOUND", "conversation", 404);
    return conv;
  }
  function mediatorGrant(c, conv) {
    const g = mediatorGrants.get(key(c.tenantId, `${conv.id}\0${c.actorId}`));
    return g && g.active ? g : null;
  }
  // Participant, or a mediator with an active grant for this conversation
  // only. Everyone else (incl. other tenants) sees NOT_FOUND: existence
  // is not revealed. Moderators do not silently read; report review and
  // mediator grants are the audited paths.
  function readableConversation(c, conversationId, { auditMediator = false } = {}) {
    const conv = findConversation(c.tenantId, conversationId);
    if (participantOf(conv, c.actorId)) return { conv, asMediator: false };
    if (c.actorId && mediatorGrant(c, conv)) {
      if (auditMediator) log(c.tenantId, "mediator_read", c.actorId, { conversationId: conv.id });
      return { conv, asMediator: true };
    }
    fail("NOT_FOUND", "conversation", 404);
  }
  function convMessages(conv) {
    return [...messages.values()].filter((m) => m.tenantId === conv.tenantId && m.conversationId === conv.id)
      .sort((a, b) => a.seq - b.seq);
  }
  function unreadCount(conv, userId) {
    const readSeq = conv.lastReadSeq[userId] ?? 0;
    return convMessages(conv).filter((m) => m.seq > readSeq && m.senderId !== userId
      && !m.deleted && !m.hidden && !blocks.has(blockKey(conv.tenantId, userId, m.senderId))).length;
  }
  function messageView(m, c, conv, asMediator = false) {
    const privileged = asMediator || c.isModerator || c.isPlatformModerator;
    const blockedForViewer = c.actorId && c.actorId !== m.senderId
      && blocks.has(blockKey(conv.tenantId, c.actorId, m.senderId));
    const gone = m.deleted || m.hidden || blockedForViewer;
    return { id: m.id, conversationId: m.conversationId,
      senderId: gone && !privileged ? null : m.senderId,
      bodyBn: gone && !privileged ? null : m.bodyBn, bodyEn: gone && !privileged ? null : m.bodyEn,
      state: m.deleted ? "deleted" : m.hidden ? "hidden" : blockedForViewer ? "blocked" : "visible",
      warnings: gone && !privileged ? [] : [...m.warnings],
      attachment: m.attachment ? (m.attachment.removed
        ? { removed: true, name: null, mime: null, sizeBytes: null }
        : { removed: false, fileId: m.attachment.fileId, name: m.attachment.name,
            mime: m.attachment.mime, sizeBytes: m.attachment.sizeBytes }) : null,
      delivery: { status: m.deliveryStatus, deliveredTo: [...m.deliveredTo] },
      readBy: Object.entries(conv.lastReadSeq)
        .filter(([u, s]) => u !== m.senderId && s >= m.seq).map(([u]) => u),
      editCount: m.history.length, version: m.version, seq: m.seq };
  }
  function conversationView(conv, c, asMediator = false) {
    const msgs = convMessages(conv);
    const last = [...msgs].reverse().find((m) => !m.deleted && !m.hidden
      && !(c.actorId && blocks.has(blockKey(conv.tenantId, c.actorId, m.senderId))));
    return { id: conv.id, contextType: conv.contextType, contextId: conv.contextId,
      contextLabelBn: conv.contextLabelBn, contextLabelEn: conv.contextLabelEn,
      state: conv.state, hasMinor: conv.hasMinor,
      participants: conv.participants.map((p) => ({ userId: p.userId, role: p.role })),
      messageCount: msgs.filter((m) => !m.deleted && !m.hidden).length,
      unreadCount: c.actorId && participantOf(conv, c.actorId) ? unreadCount(conv, c.actorId) : 0,
      lastMessage: last ? { senderId: last.senderId,
        bodyBn: last.bodyBn, bodyEn: last.bodyEn, seq: last.seq } : null,
      asMediator, seq: conv.seq };
  }

  async function openConversation(input = {}) {
    const c = ctx(input); requireActor(c); rejectForbidden(input); requireEnabled();
    if (!CONTEXT_TYPES.includes(input.contextType)) fail("VALIDATION", "contextType");
    if (!isStr(input.contextId, 128)) fail("CONTEXT_REQUIRED", "contextId", 422);
    if (!options.contextChecker) fail("CONTEXT_REQUIRED", "context port not connected", 503);
    let res;
    try { res = await options.contextChecker({ tenantId: c.tenantId, contextType: input.contextType,
      contextId: input.contextId, actorId: c.actorId }); }
    catch { fail("CONTEXT_REQUIRED", "context port failed", 503); }
    if (!res || res.allowed !== true || (res.tenantId !== undefined && res.tenantId !== c.tenantId)
      || !Array.isArray(res.participants))
      fail("CONTEXT_REQUIRED", "context not verified for this actor", 403);
    const participants = res.participants.map((p) => ({ userId: p?.userId, role: p?.role,
      ageBand: ["adult", "minor", "unknown"].includes(p?.ageBand) ? p.ageBand : "unknown" }));
    if (participants.length < 2 || participants.some((p) => !isStr(p.userId, 128)
      || !PARTICIPANT_ROLES.includes(p.role))
      || new Set(participants.map((p) => p.userId)).size !== participants.length
      || !participants.some((p) => p.userId === c.actorId))
      fail("CONTEXT_REQUIRED", "participant set not verified", 403);
    // Child safety on the verified set, before anything is stored.
    const relations = Array.isArray(res.relations) ? res.relations : [];
    const verifiedPair = (adultId, minorId) => relations.some((r) => r?.verified === true
      && ["guardian", "teacher"].includes(r.kind) && r.adultId === adultId && r.minorId === minorId);
    for (const p of participants) {
      if (isMinor(p) && !MINOR_ROLES.has(p.role))
        fail("CHILD_SAFETY", "minor in an adult role", 403);
    }
    for (const adult of participants.filter((p) => !isMinor(p)))
      for (const minor of participants.filter(isMinor))
        if (!verifiedPair(adult.userId, minor.userId))
          fail("CHILD_SAFETY", "adult-minor pair without verified guardian/teacher scope", 403);
    const signature = participants.map((p) => p.userId).sort().join("\0");
    const existing = [...conversations.values()].find((x) => x.tenantId === c.tenantId
      && x.contextType === input.contextType && x.contextId === input.contextId
      && x.signature === signature);
    if (existing) {
      if (res.contextState === "closed" && existing.state === "open") {
        existing.state = "archived";
        log(c.tenantId, "conversation_archived", c.actorId, { conversationId: existing.id });
      }
      return { ...conversationView(existing, c), created: false };
    }
    // A blocked pair cannot open a NEW conversation; an existing one stays
    // readable above, with sending blocked.
    if (participants.length === 2
      && eitherBlocked(c.tenantId, participants[0].userId, participants[1].userId))
      fail("BLOCKED", "blocked pair", 403);
    bump("conversation", c, limits.conversationsPerActor);
    const conv = { tenantId: c.tenantId, id: idFactory(), contextType: input.contextType,
      contextId: input.contextId, signature,
      contextLabelBn: clean(res.contextLabelBn), contextLabelEn: clean(res.contextLabelEn),
      participants, hasMinor: participants.some(isMinor),
      state: res.contextState === "closed" ? "archived" : "open",
      lastReadSeq: {}, seq: ++seq };
    conversations.set(key(c.tenantId, conv.id), conv);
    log(c.tenantId, "conversation_opened", c.actorId, { conversationId: conv.id });
    return { ...conversationView(conv, c), created: true };
  }

  async function listConversations(input = {}) {
    const c = ctx(input); requireActor(c);
    const mine = [...conversations.values()]
      .filter((x) => x.tenantId === c.tenantId && participantOf(x, c.actorId))
      .sort((a, b) => b.seq - a.seq);
    return { conversations: mine.map((x) => conversationView(x, c)), total: mine.length,
      emptyState: mine.length ? null : "no_conversations" }; // honest empty, no sample chat
  }
  async function getConversation(input = {}) {
    const c = ctx(input); requireActor(c);
    const { conv, asMediator } = readableConversation(c, input.conversationId, { auditMediator: true });
    const limit = Math.min(Math.max(Number(input.limit ?? 50) || 50, 1), 100);
    const all = convMessages(conv);
    const page = input.beforeSeq ? all.filter((m) => m.seq < input.beforeSeq).slice(-limit)
      : all.slice(-limit);
    return { conversation: conversationView(conv, c, asMediator),
      messages: page.map((m) => messageView(m, c, conv, asMediator)),
      total: all.length, emptyState: all.length ? null : "no_messages" };
  }
  async function searchMessages(input = {}) {
    const c = ctx(input); requireActor(c);
    const q = normalize(input.query ?? "");
    if (!q) fail("VALIDATION", "query");
    const out = [];
    for (const conv of conversations.values()) {
      if (conv.tenantId !== c.tenantId || !participantOf(conv, c.actorId)) continue;
      for (const m of convMessages(conv)) {
        if (m.deleted || m.hidden) continue;
        if (blocks.has(blockKey(c.tenantId, c.actorId, m.senderId))) continue;
        if (normalize(`${m.bodyBn ?? ""} ${m.bodyEn ?? ""}`).includes(q))
          out.push(messageView(m, c, conv));
      }
    }
    return { results: out.slice(0, 50), total: out.length,
      emptyState: out.length ? null : "no_results" };
  }

  async function attemptDelivery(conv, m) {
    if (!options.deliveryPort) { m.deliveryStatus = "not_connected"; return m.deliveryStatus; }
    try {
      const res = await options.deliveryPort({ tenantId: conv.tenantId, conversationId: conv.id,
        messageId: m.id, senderId: m.senderId,
        recipientIds: conv.participants.map((p) => p.userId).filter((u) => u !== m.senderId) });
      const confirmed = Array.isArray(res?.deliveredTo) ? res.deliveredTo : [];
      for (const u of confirmed)
        if (participantOf(conv, u) && u !== m.senderId && !m.deliveredTo.includes(u))
          m.deliveredTo.push(u);
      const recipients = conv.participants.filter((p) => p.userId !== m.senderId).length;
      m.deliveryStatus = m.deliveredTo.length >= recipients ? "delivered"
        : m.deliveredTo.length ? "partially_delivered" : "stored";
    } catch { m.deliveryStatus = "delivery_failed_retryable"; }
    return m.deliveryStatus;
  }
  async function notifyRecipients(conv, m) {
    if (!options.notificationPort) return "not_connected";
    let sent = 0;
    for (const p of conv.participants) {
      if (p.userId === m.senderId) continue;
      const nk = `${conv.tenantId}\0${conv.id}\0${p.userId}`;
      if (notifiedUnread.has(nk)) continue; // coalesce until they read
      notifiedUnread.add(nk); sent += 1;
      try { await options.notificationPort({ tenantId: conv.tenantId, conversationId: conv.id,
        messageId: m.id, recipientId: p.userId, contextType: conv.contextType }); }
      catch { notifiedUnread.delete(nk); return "notification_failed_retryable"; }
    }
    return sent ? "sent_to_port" : "coalesced_unread";
  }

  async function sendMessage(input = {}) {
    const c = ctx(input); requireActor(c); rejectForbidden(input); requireEnabled();
    const { conv, asMediator } = readableConversation(c, input.conversationId);
    if (asMediator) fail("FORBIDDEN", "mediator is read-only", 403);
    if (conv.state !== "open") fail("INVALID_STATE", conv.state, 409);
    if (conv.participants.length === 2) {
      const other = conv.participants.find((p) => p.userId !== c.actorId);
      if (eitherBlocked(c.tenantId, c.actorId, other.userId)) fail("BLOCKED", "blocked pair", 403);
    }
    const bodyBn = clean(input.bodyBn); const bodyEn = clean(input.bodyEn);
    if (!bodyBn && !bodyEn && !input.attachment) fail("VALIDATION", "body");
    if ((bodyBn?.length ?? 0) > 4000 || (bodyEn?.length ?? 0) > 4000) fail("VALIDATION", "body too long");
    if (input.clientMessageId !== undefined && !isStr(input.clientMessageId, 128))
      fail("VALIDATION", "clientMessageId");
    if (input.clientMessageId) {
      const dup = convMessages(conv).find((m) => m.senderId === c.actorId
        && m.clientMessageId === input.clientMessageId);
      if (dup) {
        if (dup.bodyBn !== bodyBn || dup.bodyEn !== bodyEn)
          fail("IDEMPOTENCY_CONFLICT", "same key, different body", 409);
        return { ...messageView(dup, c, conv), deduplicated: true };
      }
    }
    let attachment = null;
    if (input.attachment !== undefined && input.attachment !== null) {
      const a = input.attachment;
      if (!isStr(a?.fileId, 128) || !isStr(a?.name, 255) || !ATTACHMENT_MIME.has(a?.mime)
        || !Number.isInteger(a?.sizeBytes) || a.sizeBytes <= 0
        || a.sizeBytes > limits.attachmentMaxBytes)
        fail("ATTACHMENT_REJECTED", "type or size", 422);
      if (conv.hasMinor) {
        const me = participantOf(conv, c.actorId);
        if (!["teacher", "guardian"].includes(me.role))
          fail("CHILD_SAFETY", "only verified teacher/guardian sends files where a minor is present", 403);
      }
      if (!options.fileChecker) fail("ATTACHMENT_NOT_CONNECTED", "file port", 503);
      let checked;
      try { checked = await options.fileChecker({ tenantId: c.tenantId, actorId: c.actorId,
        fileId: a.fileId, mime: a.mime, sizeBytes: a.sizeBytes }); }
      catch { fail("ATTACHMENT_REJECTED", "file verification failed", 503); }
      if (!(checked === true || (checked?.ok === true && checked.scannedClean === true
        && (checked.tenantId === undefined || checked.tenantId === c.tenantId))))
        fail("ATTACHMENT_REJECTED", "file not verified clean", 422);
      attachment = { fileId: a.fileId, name: a.name, mime: a.mime, sizeBytes: a.sizeBytes, removed: false };
    }
    let screened;
    try { screened = screenMessage(c, conv, `${bodyBn ?? ""} ${bodyEn ?? ""}`); }
    catch (e) { if (e.code === "CHILD_SAFETY") flagSafety(c, conv.id); throw e; }
    bump("message", c, limits.messagesPerActor);
    if (convMessages(conv).length >= limits.messagesPerConversation)
      fail("RATE_LIMITED", "conversation cap", 429);
    const m = { tenantId: c.tenantId, id: idFactory(), conversationId: conv.id, senderId: c.actorId,
      bodyBn, bodyEn, clientMessageId: input.clientMessageId ?? null, attachment,
      warnings: screened.warnings, hidden: false, hiddenReason: null, deleted: false,
      history: [], deliveryStatus: "stored", deliveredTo: [], version: 1, seq: ++seq };
    messages.set(key(c.tenantId, m.id), m);
    if (normalize(`${bodyBn ?? ""} ${bodyEn ?? ""}`)) seenContent.add(screened.contentHash);
    conv.lastReadSeq[c.actorId] = m.seq;
    log(c.tenantId, "message_sent", c.actorId, { conversationId: conv.id, messageId: m.id });
    await attemptDelivery(conv, m);
    const notificationStatus = await notifyRecipients(conv, m);
    return { ...messageView(m, c, conv), notificationStatus };
  }
  async function retryDelivery(input = {}) {
    const c = ctx(input); requireActor(c);
    const m = messages.get(key(c.tenantId, input.messageId));
    if (!m) fail("NOT_FOUND", "message", 404);
    const { conv } = readableConversation(c, m.conversationId);
    if (m.senderId !== c.actorId) fail("FORBIDDEN", "sender only", 403);
    if (m.deliveryStatus === "delivered") return messageView(m, c, conv);
    await attemptDelivery(conv, m);
    log(c.tenantId, "delivery_retried", c.actorId, { conversationId: conv.id, messageId: m.id });
    return messageView(m, c, conv);
  }
  async function markRead(input = {}) {
    const c = ctx(input); requireActor(c);
    const { conv, asMediator } = readableConversation(c, input.conversationId);
    if (asMediator) fail("FORBIDDEN", "mediator has no read receipt", 403);
    const msgs = convMessages(conv);
    const target = input.upToSeq === undefined ? (msgs.at(-1)?.seq ?? 0)
      : Math.min(Number(input.upToSeq) || 0, msgs.at(-1)?.seq ?? 0);
    const before = conv.lastReadSeq[c.actorId] ?? 0;
    conv.lastReadSeq[c.actorId] = Math.max(before, target); // never moves backwards
    if (unreadCount(conv, c.actorId) === 0)
      notifiedUnread.delete(`${conv.tenantId}\0${conv.id}\0${c.actorId}`);
    return { conversationId: conv.id, lastReadSeq: conv.lastReadSeq[c.actorId],
      unreadCount: unreadCount(conv, c.actorId) };
  }
  function findOwnMessage(c, messageId) {
    const m = messages.get(key(c.tenantId, messageId));
    if (!m) fail("NOT_FOUND", "message", 404);
    const { conv } = readableConversation(c, m.conversationId);
    return { m, conv };
  }
  async function editMessage(input = {}) {
    const c = ctx(input); requireActor(c); rejectForbidden(input); requireEnabled();
    const { m, conv } = findOwnMessage(c, input.messageId);
    if (m.senderId !== c.actorId) fail("FORBIDDEN", "author only", 403);
    if (m.deleted || m.hidden || conv.state !== "open") fail("INVALID_STATE", conv.state, 409);
    if (input.expectedVersion !== undefined && input.expectedVersion !== m.version)
      fail("VERSION_CONFLICT", "version", 409);
    const bodyBn = input.bodyBn !== undefined ? clean(input.bodyBn) : m.bodyBn;
    const bodyEn = input.bodyEn !== undefined ? clean(input.bodyEn) : m.bodyEn;
    if (!bodyBn && !bodyEn) fail("VALIDATION", "body");
    if ((bodyBn?.length ?? 0) > 4000 || (bodyEn?.length ?? 0) > 4000) fail("VALIDATION", "body too long");
    let screened;
    try { screened = screenMessage(c, conv, `${bodyBn ?? ""} ${bodyEn ?? ""}`); }
    catch (e) { if (e.code === "CHILD_SAFETY") flagSafety(c, conv.id); throw e; }
    m.history.push({ seq: ++seq, editorId: c.actorId, bodyBn: m.bodyBn, bodyEn: m.bodyEn });
    m.bodyBn = bodyBn; m.bodyEn = bodyEn; m.warnings = screened.warnings; m.version += 1;
    log(c.tenantId, "message_edited", c.actorId, { conversationId: conv.id, messageId: m.id });
    return messageView(m, c, conv);
  }
  async function deleteMessage(input = {}) {
    const c = ctx(input); requireActor(c);
    const { m, conv } = findOwnMessage(c, input.messageId);
    if (m.senderId !== c.actorId) fail("FORBIDDEN", "author only; moderator hides via report", 403);
    if (m.deleted) fail("INVALID_STATE", "deleted", 409);
    m.deleted = true; m.version += 1; // tombstone; original kept as evidence
    log(c.tenantId, "message_deleted", c.actorId, { conversationId: conv.id, messageId: m.id });
    return { deleted: true, messageId: m.id, evidenceRetained: true };
  }
  async function removeAttachment(input = {}) {
    const c = ctx(input); requireActor(c);
    const { m, conv } = findOwnMessage(c, input.messageId);
    if (m.senderId !== c.actorId) fail("FORBIDDEN", "author only", 403);
    if (!m.attachment || m.attachment.removed) fail("INVALID_STATE", "no attachment", 409);
    m.attachment.removed = true; m.version += 1;
    log(c.tenantId, "attachment_removed", c.actorId, { conversationId: conv.id, messageId: m.id });
    return messageView(m, c, conv);
  }
  async function editHistory(input = {}) {
    const c = ctx(input); requireActor(c);
    const m = messages.get(key(c.tenantId, input.messageId));
    if (!m) fail("NOT_FOUND", "message", 404);
    const { conv, asMediator } = readableConversation(c, m.conversationId);
    const privileged = asMediator || c.isModerator || c.isPlatformModerator;
    return { messageId: m.id, editCount: m.history.length,
      history: privileged ? m.history.map((h) => ({ ...h })) : [],
      originalBodyBn: privileged && m.deleted ? m.bodyBn : null,
      originalBodyEn: privileged && m.deleted ? m.bodyEn : null, conversationId: conv.id };
  }

  async function blockUser(input = {}) {
    const c = ctx(input); requireActor(c);
    if (!isStr(input.userId, 128)) fail("VALIDATION", "userId");
    if (input.userId === c.actorId) fail("SELF_ACTION", "self block", 422);
    const k = blockKey(c.tenantId, c.actorId, input.userId);
    if (!blocks.has(k)) {
      blocks.add(k);
      log(c.tenantId, "user_blocked", c.actorId, {});
    }
    return { blocked: true, userId: input.userId };
  }
  async function unblockUser(input = {}) {
    const c = ctx(input); requireActor(c);
    if (!isStr(input.userId, 128)) fail("VALIDATION", "userId");
    if (blocks.delete(blockKey(c.tenantId, c.actorId, input.userId)))
      log(c.tenantId, "user_unblocked", c.actorId, {});
    return { blocked: false, userId: input.userId };
  }

  async function reportMessage(input = {}) {
    const c = ctx(input); requireActor(c); rejectForbidden(input);
    // Reporting stays open even when sending is disabled (safety path).
    if (!REPORT_REASONS.includes(input.reason)) fail("VALIDATION", "reason");
    const { m, conv } = findOwnMessage(c, input.messageId);
    if (m.senderId === c.actorId) fail("SELF_ACTION", "own message", 422);
    const detail = clean(input.detail);
    if (detail && detail.length > 2000) fail("VALIDATION", "detail");
    if (detail && hasContactInfo(detail)) fail("PERSONAL_INFO", "contact data in detail", 422);
    const existing = [...reports.values()].find((x) => x.tenantId === c.tenantId
      && x.reporterId === c.actorId && x.messageId === m.id && x.status === "open");
    if (existing) return { ...existing };
    bump("report", c, limits.reportsPerActor);
    const report = { id: idFactory(), tenantId: c.tenantId, reporterId: c.actorId,
      conversationId: conv.id, messageId: m.id, reason: input.reason, detail,
      status: "open", decidedBy: null, decision: null, seq: ++seq };
    reports.set(key(c.tenantId, report.id), report);
    log(c.tenantId, "report_filed", c.actorId, { conversationId: conv.id, messageId: m.id });
    return { ...report };
  }
  async function listReports(input = {}) {
    const c = ctx(input); requireModerator(c);
    const out = [...reports.values()].filter((r) => r.tenantId === c.tenantId && r.status === "open")
      .sort((a, b) => a.seq - b.seq).map((r) => ({ ...r }));
    return { reports: out, total: out.length, emptyState: out.length ? null : "no_open_reports" };
  }
  async function decideReport(input = {}) {
    const c = ctx(input); requireModerator(c);
    const report = reports.get(key(c.tenantId, input.reportId));
    if (!report) fail("NOT_FOUND", "report", 404);
    if (report.status !== "open") fail("INVALID_STATE", report.status, 409);
    const reason = reasonOf(input);
    const m = messages.get(key(c.tenantId, report.messageId));
    if (m.senderId === c.actorId || report.reporterId === c.actorId)
      fail("CONFLICT_OF_INTEREST", "own message or own report", 403);
    if (!["dismiss", "hide", "restore"].includes(input.decision)) fail("VALIDATION", "decision");
    if (input.decision === "hide") {
      if (m.deleted || m.hidden) fail("INVALID_STATE", "gone", 409);
      m.hidden = true; m.hiddenReason = reason; m.version += 1;
      log(c.tenantId, "message_hidden", c.actorId,
        { conversationId: report.conversationId, messageId: m.id }, reason);
    } else if (input.decision === "restore") {
      if (!m.hidden) fail("INVALID_STATE", "not hidden", 409);
      m.hidden = false; m.hiddenReason = null; m.version += 1;
      log(c.tenantId, "message_restored", c.actorId,
        { conversationId: report.conversationId, messageId: m.id }, reason);
    } else {
      log(c.tenantId, "report_dismissed", c.actorId,
        { conversationId: report.conversationId, messageId: m.id }, reason);
    }
    report.status = "decided"; report.decision = input.decision; report.decidedBy = c.actorId;
    return { ...report };
  }

  async function grantMediatorAccess(input = {}) {
    const c = ctx(input); requireModerator(c);
    const conv = findConversation(c.tenantId, input.conversationId);
    if (!isStr(input.mediatorId, 128) || !isStr(input.disputeId, 128))
      fail("VALIDATION", "mediatorId/disputeId");
    if (participantOf(conv, input.mediatorId)) fail("VALIDATION", "mediator must not be a participant");
    const reason = reasonOf(input);
    const grant = { tenantId: c.tenantId, conversationId: conv.id, mediatorId: input.mediatorId,
      disputeId: input.disputeId, grantedBy: c.actorId, active: true, seq: ++seq };
    mediatorGrants.set(key(c.tenantId, `${conv.id}\0${input.mediatorId}`), grant);
    log(c.tenantId, "mediator_granted", c.actorId, { conversationId: conv.id }, reason);
    return { ...grant };
  }
  async function revokeMediatorAccess(input = {}) {
    const c = ctx(input); requireModerator(c);
    const conv = findConversation(c.tenantId, input.conversationId);
    const grant = mediatorGrants.get(key(c.tenantId, `${conv.id}\0${input.mediatorId}`));
    if (!grant || !grant.active) fail("NOT_FOUND", "grant", 404);
    grant.active = false;
    log(c.tenantId, "mediator_revoked", c.actorId, { conversationId: conv.id }, reasonOf(input));
    return { ...grant };
  }
  function listSafetyFlags(input = {}) {
    const c = ctx(input);
    if (!c.isPlatformModerator || c.ageBand !== "adult") fail("FORBIDDEN", "platform moderator only", 403);
    const out = safetyFlags.filter((f) => f.tenantId === c.tenantId).map((f) => ({ ...f }));
    return { flags: out, total: out.length, emptyState: out.length ? null : "no_safety_flags" };
  }
  function listAudit(input = {}) {
    const c = ctx(input); requireModerator(c);
    return audit.filter((a) => a.tenantId === c.tenantId)
      .map(({ seq: s, action, actorId, conversationId, messageId, reason, messageBn, messageEn }) =>
        ({ seq: s, action, actorId, conversationId, messageId, reason, messageBn, messageEn }));
  }

  return { openConversation, listConversations, getConversation, searchMessages,
    sendMessage, retryDelivery, markRead, editMessage, deleteMessage, removeAttachment,
    editHistory, blockUser, unblockUser, reportMessage, listReports, decideReport,
    grantMediatorAccess, revokeMediatorAccess, listSafetyFlags, listAudit,
    setEnabled(v) { enabled = v !== false; }, isEnabled: () => enabled };
}
