// ধাপ ৭৯২–৭৯৫ সাপোর্ট ডেস্ক মূল প্রবাহ। স্মৃতিভিত্তিক রেফারেন্স সেবা:
// উৎপাদনে Map-এর জায়গায় টেবিল বসবে, অবস্থা-যন্ত্র ও অনুমতির নিয়মই
// চুক্তি। বিদ্যমান ভাড়াটে-হেল্পডেস্ক (modules/support) ও ডেভেলপার
// ফোরাম থেকে আলাদা স্তর: ব্যবহারকারী প্ল্যাটফর্মের কাছে সমস্যা
// জানান, ব্যক্তিগত ও নথিভুক্তভাবে; প্রকাশ্য মন্তব্যে সাপোর্ট নয়।
// অবস্থা: open -> in_progress -> waiting_requester -> in_progress …
// -> resolved -> closed; প্রত্যাহার withdrawn; বন্ধ/সমাধান আবার
// খোলা যায়। বিজ্ঞপ্তি, মেইল ও সংযুক্তি-সংরক্ষণের port অসংযুক্ত
// থাকলে সৎ অবস্থা (not_sent / not_stored / unknown), ভুয়া সাফল্য নয়।
import { createHash } from "node:crypto";
import { fail } from "./errors.js";
import {
  CATEGORIES, CATEGORY_IDS, PRIORITIES, categoryById,
  effectivePriority, raisePriority, sensitiveKinds,
  SENSITIVE_WARNING, articleGate, hasMarkup,
  ATTACHMENT_MIME, MAX_ATTACHMENT_BYTES,
} from "./catalog.js";

export const SUPPORT_ROLES = Object.freeze([
  "super_admin", "support_lead", "support_agent",
  "tenant_admin", "member",
]);
export const TICKET_STATES = Object.freeze([
  "open", "in_progress", "waiting_requester",
  "resolved", "closed", "withdrawn",
]);
const OPEN_STATES = ["open", "in_progress", "waiting_requester"];
// কর্মীর অবস্থা-বদল; সমাধানে বিবরণ, অমীমাংসিত বন্ধে কারণ বাধ্যতামূলক।
const STAFF_MOVES = {
  start: { from: ["open", "waiting_requester"], to: "in_progress" },
  wait: { from: ["open", "in_progress"], to: "waiting_requester" },
  resolve: { from: OPEN_STATES, to: "resolved" },
  close: { from: [...OPEN_STATES, "resolved"], to: "closed" },
};
const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "role", "requesterId", "status", "state", "priority", "queue",
  "resolved", "duplicateOf",
  "notificationSent", "notificationStatus", "stored", "storageRef",
  "isStaff", "staffGrant", "supportAgent", "auditChain",
  "writesEnabled", "killSwitch", "rating", "helpfulCount",
  "responseTime", "sla", "deadline"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,80}$/;
const isText = (v, min, max) =>
  typeof v === "string" && v.trim().length >= min && v.length <= max
  && !/[\u0000-\u001f]/.test(v);
const digest = (v) => createHash("sha256")
  .update(JSON.stringify(v)).digest("hex");
const normSubject = (s) => s.trim().toLowerCase().replace(/\s+/g, " ");

export class SupportDeskService {
  constructor({ writesEnabled = true, killSwitch = null,
    staffGrantChecker = null, notificationPort = null,
    attachmentStorage = null, maxTicketsPerRequester = 50,
    maxMessagesPerTicket = 500, maxAttachmentsPerTicket = 20,
    maxAuditRows = 5000 } = {}) {
    this.writesEnabled = writesEnabled;
    this.killSwitch = killSwitch;
    // staff grant বাঁধা না থাকলে support_agent/lead সৎভাবে denied;
    // ভূমিকার দাবি নিজে অনুমতি নয়।
    this.staffGrantChecker = staffGrantChecker;
    this.notificationPort = notificationPort;
    this.attachmentStorage = attachmentStorage;
    this.maxTicketsPerRequester = maxTicketsPerRequester;
    this.maxMessagesPerTicket = maxMessagesPerTicket;
    this.maxAttachmentsPerTicket = maxAttachmentsPerTicket;
    this.maxAuditRows = maxAuditRows;
    this.tickets = new Map();   // id -> record (ভাড়াটে রেকর্ডেই বাঁধা)
    this.articles = new Map();  // slug -> record
    this.idempotency = new Map();
    this.audit = []; this.auditDropped = 0; this.seq = 0;
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !SUPPORT_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
    return actor;
  }
  #isStaff(actor) {
    if (actor.role === "super_admin") return true;
    if (actor.role !== "support_agent" && actor.role !== "support_lead")
      return false;
    if (!this.staffGrantChecker) return false;
    try { return this.staffGrantChecker(actor) === true; }
    catch { return false; }
  }
  #staff(actor, leadOnly = false) {
    this.#actor(actor);
    if (actor.role === "support_agent" || actor.role === "support_lead") {
      if (!this.staffGrantChecker)
        fail("STAFF_GRANT_NOT_BOUND", 403, { grantBound: false });
      if (!this.#isStaff(actor)) fail("FORBIDDEN", 403);
    } else if (actor.role !== "super_admin") fail("FORBIDDEN", 403);
    if (leadOnly && actor.role === "support_agent") fail("FORBIDDEN", 403);
  }
  #body(body, allowed) {
    if (!body || typeof body !== "object" || Array.isArray(body))
      fail("VALIDATION");
    for (const f of Object.keys(body))
      if (FORBIDDEN_BODY.includes(f) || !allowed.includes(f))
        fail("FORBIDDEN_FIELD");
    return body;
  }
  #frozen() {
    if (!this.writesEnabled) return true;
    if (this.killSwitch) {
      try { return this.killSwitch.isEnabled("support_desk") === false; }
      catch { return true; }
    }
    return false;
  }
  #writable() { if (this.#frozen()) fail("MODULE_DISABLED", 503); }
  isFrozen() { return this.#frozen(); }
  #audit(actor, action, targetId, outcome = "ok") {
    this.audit.push({ seq: ++this.seq, tenantId: actor.tenantId,
      actorId: actor.actorId, role: actor.role, action, targetId, outcome });
    if (this.audit.length > this.maxAuditRows) {
      const removed = this.audit.length - this.maxAuditRows;
      this.audit.splice(0, removed); this.auditDropped += removed;
    }
  }
  #cleanText(value, min, max) {
    if (!isText(value, min, max)) fail("VALIDATION");
    if (hasMarkup(value)) fail("PLAIN_TEXT_ONLY", 422);
    const kinds = sensitiveKinds(value);
    if (kinds.length) fail("SENSITIVE_INFO", 422, { kinds });
    return value.trim();
  }
  #notify(ticket, event) {
    // অসংযুক্ত port: not_sent। যুক্ত port গ্রহণ নিশ্চিত করলেই sent;
    // ব্যতিক্রমে unknown — কোনোটিই ভুয়া "পাঠানো হয়েছে" নয়।
    if (!this.notificationPort) {
      ticket.notification = { event, status: "not_sent",
        reason: "port_not_connected" };
      return ticket.notification;
    }
    try {
      const r = this.notificationPort.notify(
        { ticketId: ticket.id, event, tenantId: ticket.tenantId,
          requesterId: ticket.requesterId });
      ticket.notification = { event,
        status: r?.accepted === true ? "sent" : "unknown",
        reason: r?.accepted === true ? null : "not_confirmed" };
    } catch {
      ticket.notification = { event, status: "unknown",
        reason: "port_error" };
    }
    return ticket.notification;
  }
  #ticket(actor, id) {
    const t = this.tickets.get(id);
    // অন্য ভাড়াটের, অন্যের (কর্মী/প্রতিষ্ঠান-অ্যাডমিন ছাড়া) বা
    // অনুমান-করা আইডি — সবই একই NOT_FOUND; অস্তিত্ব ফাঁস হয় না।
    if (!t) fail("NOT_FOUND", 404);
    if (this.#isStaff(actor)) return t;
    if (t.tenantId !== actor.tenantId) fail("NOT_FOUND", 404);
    if (actor.role === "tenant_admin") return t;
    if (t.requesterId !== actor.actorId) fail("NOT_FOUND", 404);
    return t;
  }
  #view(actor, t, withMessages = true) {
    const staff = this.#isStaff(actor);
    const cat = categoryById(t.category);
    return {
      id: t.id, tenantId: t.tenantId, requesterId: t.requesterId,
      category: t.category, categoryBn: cat.nameBn, categoryEn: cat.nameEn,
      queue: t.queue, priority: t.priority, status: t.status,
      subject: t.subject, assigneeId: t.assigneeId,
      escalated: t.escalated, duplicateOf: t.duplicateOf,
      resolution: t.resolution, closeReason: t.closeReason,
      anonymized: t.anonymized, revision: t.revision,
      notification: { ...t.notification },
      sensitiveWarning: { ...SENSITIVE_WARNING },
      rating: t.rating ? { ...t.rating } : null,
      attachments: t.attachments.map((a) => ({ ...a })),
      ...(withMessages ? { messages: t.messages
        .filter((m) => staff || m.kind === "public")
        .map((m) => ({ ...m })) } : {}),
      ...(staff ? { internalNoteCount:
        t.messages.filter((m) => m.kind === "internal").length } : {}),
    };
  }
  #revision(t, body) {
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== t.revision)
      fail("REVISION_CONFLICT", 409);
  }

  // ---- টিকিট তৈরি ও পড়া ----
  createTicket(actor, body = {}) {
    this.#actor(actor);
    this.#body(body, ["category", "subject", "message",
      "requestedPriority", "locale", "idempotencyKey"]);
    this.#writable();
    if (!CATEGORY_IDS.includes(body.category)) fail("VALIDATION");
    if (body.requestedPriority !== undefined
      && !PRIORITIES.includes(body.requestedPriority)) fail("VALIDATION");
    if (body.locale !== undefined
      && !["bn", "en"].includes(body.locale)) fail("VALIDATION");
    if (body.idempotencyKey !== undefined
      && !isText(body.idempotencyKey, 1, 120)) fail("VALIDATION");
    const subject = this.#cleanText(body.subject, 3, 200);
    const message = this.#cleanText(body.message, 10, 5000);
    const hash = digest({ c: body.category, subject, message,
      p: body.requestedPriority ?? null });
    const idemKey = body.idempotencyKey
      ? `${actor.tenantId}\0${actor.actorId}\0${body.idempotencyKey}` : null;
    if (idemKey && this.idempotency.has(idemKey)) {
      const prior = this.idempotency.get(idemKey);
      if (prior.hash !== hash) fail("IDEMPOTENCY_CONFLICT", 409);
      return { ...this.#view(actor, this.tickets.get(prior.ticketId)),
        alreadyCreated: true, duplicateCandidates: [] };
    }
    const own = [...this.tickets.values()].filter((t) =>
      t.tenantId === actor.tenantId && t.requesterId === actor.actorId
      && OPEN_STATES.includes(t.status));
    if (own.length >= this.maxTicketsPerRequester)
      fail("LIMIT_REACHED", 409);
    // একই সমস্যায় বারবার টিকিট: একত্র করার পরামর্শ মাত্র, স্বয়ংক্রিয়
    // একত্রীকরণ বা নতুন টিকিট আটকানো নয়।
    const duplicateCandidates = own
      .filter((t) => t.category === body.category
        && (normSubject(t.subject) === normSubject(subject)
          || normSubject(t.subject).includes(normSubject(subject))
          || normSubject(subject).includes(normSubject(t.subject))))
      .map((t) => t.id);
    const id = `sd-${++this.seq}`;
    const t = { id, tenantId: actor.tenantId, requesterId: actor.actorId,
      category: body.category, queue: categoryById(body.category).queue,
      priority: effectivePriority(body.category, body.requestedPriority),
      status: "open", subject, assigneeId: null, escalated: false,
      duplicateOf: null, resolution: null, closeReason: null,
      anonymized: false, revision: 1, rating: null,
      notification: { event: null, status: "not_sent",
        reason: "port_not_connected" },
      messages: [{ seq: 1, kind: "public", authorId: actor.actorId,
        authorRole: actor.role, body: message }],
      attachments: [] };
    this.tickets.set(id, t);
    if (idemKey) this.idempotency.set(idemKey, { hash, ticketId: id });
    this.#notify(t, "ticket_created");
    this.#audit(actor, "support_desk.ticket_created", id);
    return { ...this.#view(actor, t), alreadyCreated: false,
      duplicateCandidates,
      duplicateSuggestion: duplicateCandidates.length
        ? "consider_existing_ticket" : null };
  }
  listTickets(actor, query = {}) {
    this.#actor(actor);
    const scope = query.scope ?? (this.#isStaff(actor) ? "queue" : "mine");
    if (!["mine", "tenant", "queue"].includes(scope)) fail("VALIDATION");
    if (query.status !== undefined
      && !TICKET_STATES.includes(query.status)) fail("VALIDATION");
    if (query.category !== undefined
      && !CATEGORY_IDS.includes(query.category)) fail("VALIDATION");
    let rows = [...this.tickets.values()];
    if (scope === "queue") {
      this.#staff(actor);
    } else if (scope === "tenant") {
      if (actor.role !== "tenant_admin" && !this.#isStaff(actor))
        fail("FORBIDDEN", 403);
      rows = rows.filter((t) => t.tenantId === actor.tenantId);
    } else {
      rows = rows.filter((t) => t.tenantId === actor.tenantId
        && t.requesterId === actor.actorId);
    }
    if (query.status) rows = rows.filter((t) => t.status === query.status);
    if (query.category)
      rows = rows.filter((t) => t.category === query.category);
    if (query.queue) rows = rows.filter((t) => t.queue === query.queue);
    const order = { urgent: 0, high: 1, normal: 2, low: 3 };
    rows.sort((a, b) => order[a.priority] - order[b.priority]
      || a.id.localeCompare(b.id, undefined, { numeric: true }));
    return { scope, tickets: rows.map((t) => this.#view(actor, t, false)),
      total: rows.length };
  }
  getTicket(actor, id) {
    this.#actor(actor);
    const t = this.#ticket(actor, id);
    if (this.#isStaff(actor))
      this.#audit(actor, "support_desk.ticket_read_by_staff", id);
    return this.#view(actor, t);
  }

  // ---- উত্তর ও অভ্যন্তরীণ নোট ----
  reply(actor, id, body = {}) {
    this.#actor(actor);
    this.#body(body, ["message", "idempotencyKey"]);
    this.#writable();
    const t = this.#ticket(actor, id);
    if (!OPEN_STATES.includes(t.status)) fail("INVALID_STATE", 409);
    const message = this.#cleanText(body.message, 1, 5000);
    if (body.idempotencyKey !== undefined
      && !isText(body.idempotencyKey, 1, 120)) fail("VALIDATION");
    const hash = digest({ id, message });
    const idemKey = body.idempotencyKey
      ? `${actor.tenantId}\0${actor.actorId}\0reply\0${body.idempotencyKey}`
      : null;
    if (idemKey && this.idempotency.has(idemKey)) {
      const prior = this.idempotency.get(idemKey);
      if (prior.hash !== hash) fail("IDEMPOTENCY_CONFLICT", 409);
      return { ...this.#view(actor, t), alreadyReplied: true };
    }
    if (t.messages.length >= this.maxMessagesPerTicket)
      fail("LIMIT_REACHED", 409);
    t.messages.push({ seq: t.messages.length + 1, kind: "public",
      authorId: actor.actorId, authorRole: actor.role, body: message });
    // অনুরোধকারীর উত্তর অপেক্ষমাণ টিকিট আবার কর্মীর সারিতে তোলে;
    // কর্মীর উত্তর অপেক্ষমাণ করে — দুটোই অবস্থায় সৎভাবে দেখা যায়।
    if (t.requesterId === actor.actorId
      && t.tenantId === actor.tenantId
      && t.status === "waiting_requester") t.status = "in_progress";
    else if (this.#isStaff(actor) && t.status !== "waiting_requester")
      t.status = "waiting_requester";
    t.revision++;
    if (idemKey) this.idempotency.set(idemKey, { hash, ticketId: id });
    this.#notify(t, "ticket_reply");
    this.#audit(actor, "support_desk.ticket_replied", id);
    return { ...this.#view(actor, t), alreadyReplied: false };
  }
  addInternalNote(actor, id, body = {}) {
    this.#staff(actor);
    this.#body(body, ["message"]);
    this.#writable();
    const t = this.#ticket(actor, id);
    const message = this.#cleanText(body.message, 1, 5000);
    if (t.messages.length >= this.maxMessagesPerTicket)
      fail("LIMIT_REACHED", 409);
    t.messages.push({ seq: t.messages.length + 1, kind: "internal",
      authorId: actor.actorId, authorRole: actor.role, body: message });
    t.revision++;
    this.#audit(actor, "support_desk.internal_note_added", id);
    return this.#view(actor, t);
  }

  // ---- বণ্টন, অবস্থা, উত্তরণ, দ্বৈত ----
  assign(actor, id, body = {}) {
    this.#staff(actor);
    this.#body(body, ["assigneeId", "expectedRevision"]);
    this.#writable();
    const t = this.#ticket(actor, id);
    this.#revision(t, body);
    if (!ID_RE.test(body.assigneeId ?? "")) fail("VALIDATION");
    if (!OPEN_STATES.includes(t.status)) fail("INVALID_STATE", 409);
    // বণ্টন মানে নাম বসানো; ওই কর্মীর grant আছে কিনা এই মডিউল
    // যাচাই করতে পারে না বলে দাবিও করে না।
    t.assigneeId = body.assigneeId; t.revision++;
    this.#notify(t, "ticket_assigned");
    this.#audit(actor, "support_desk.ticket_assigned", id);
    return { ...this.#view(actor, t), assigneeGrantProven: false };
  }
  changeStatus(actor, id, body = {}) {
    this.#staff(actor);
    this.#body(body, ["action", "resolution", "reason",
      "expectedRevision"]);
    const t = this.#ticket(actor, id);
    this.#revision(t, body);
    const move = STAFF_MOVES[body.action];
    if (!move) fail("VALIDATION");
    // বন্ধ করা প্রত্যাহার-শ্রেণির নিরাপত্তা পথ: কিল-সুইচেও চলে।
    if (body.action !== "close") this.#writable();
    if (!move.from.includes(t.status)) fail("INVALID_STATE", 409);
    if (body.action === "resolve") {
      if (!isText(body.resolution, 3, 2000)) fail("RESOLUTION_REQUIRED");
      t.resolution = this.#cleanText(body.resolution, 3, 2000);
    }
    if (body.action === "close" && t.status !== "resolved") {
      if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
      t.closeReason = this.#cleanText(body.reason, 3, 500);
    }
    t.status = move.to; t.revision++;
    this.#notify(t, `ticket_${body.action}`);
    this.#audit(actor, `support_desk.ticket_${body.action}`, id);
    return this.#view(actor, t);
  }
  escalate(actor, id, body = {}) {
    this.#staff(actor);
    this.#body(body, ["reason", "expectedRevision"]);
    this.#writable();
    const t = this.#ticket(actor, id);
    this.#revision(t, body);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    if (!OPEN_STATES.includes(t.status)) fail("INVALID_STATE", 409);
    t.escalated = true;
    t.priority = raisePriority(t.priority); t.revision++;
    this.#audit(actor, "support_desk.ticket_escalated", id);
    return this.#view(actor, t);
  }
  linkDuplicate(actor, id, body = {}) {
    this.#staff(actor);
    this.#body(body, ["duplicateOfId", "reason", "expectedRevision"]);
    this.#writable();
    const t = this.#ticket(actor, id);
    this.#revision(t, body);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    if (body.duplicateOfId === id) fail("VALIDATION");
    const target = this.tickets.get(body.duplicateOfId);
    // অন্য ভাড়াটের টিকিটে একত্র করা যায় না; অস্তিত্বও জানানো হয় না।
    if (!target || target.tenantId !== t.tenantId) fail("NOT_FOUND", 404);
    if (!OPEN_STATES.includes(t.status)) fail("INVALID_STATE", 409);
    t.duplicateOf = target.id;
    t.closeReason = this.#cleanText(body.reason, 3, 500);
    t.status = "closed"; t.revision++;
    this.#audit(actor, "support_desk.ticket_linked_duplicate", id);
    return this.#view(actor, t);
  }

  // ---- অনুরোধকারীর পথ: প্রত্যাহার, পুনরায় খোলা, মান যাচাই ----
  withdraw(actor, id, body = {}) {
    this.#actor(actor);
    this.#body(body, ["reason"]);
    const t = this.#ticket(actor, id);
    if (t.tenantId !== actor.tenantId
      || t.requesterId !== actor.actorId) fail("NOT_FOUND", 404);
    // প্রত্যাহার নিরাপত্তার পথ: লেখা বন্ধ থাকলেও চলে।
    if (!OPEN_STATES.includes(t.status)) fail("INVALID_STATE", 409);
    t.status = "withdrawn";
    t.closeReason = body.reason !== undefined
      ? this.#cleanText(body.reason, 3, 500) : null;
    t.revision++;
    this.#notify(t, "ticket_withdrawn");
    this.#audit(actor, "support_desk.ticket_withdrawn", id);
    return this.#view(actor, t);
  }
  reopen(actor, id, body = {}) {
    this.#actor(actor);
    this.#body(body, ["message"]);
    this.#writable();
    const t = this.#ticket(actor, id);
    const own = t.tenantId === actor.tenantId
      && t.requesterId === actor.actorId;
    if (!own && !this.#isStaff(actor)) fail("NOT_FOUND", 404);
    if (!["resolved", "closed"].includes(t.status))
      fail("INVALID_STATE", 409);
    if (t.duplicateOf) fail("INVALID_STATE", 409);
    const message = this.#cleanText(body.message, 3, 5000);
    if (t.messages.length >= this.maxMessagesPerTicket)
      fail("LIMIT_REACHED", 409);
    t.messages.push({ seq: t.messages.length + 1, kind: "public",
      authorId: actor.actorId, authorRole: actor.role, body: message });
    t.status = "open"; t.resolution = null; t.closeReason = null;
    t.rating = null; t.revision++;
    this.#notify(t, "ticket_reopened");
    this.#audit(actor, "support_desk.ticket_reopened", id);
    return this.#view(actor, t);
  }
  rate(actor, id, body = {}) {
    this.#actor(actor);
    this.#body(body, ["score", "comment"]);
    this.#writable();
    const t = this.#ticket(actor, id);
    if (t.tenantId !== actor.tenantId
      || t.requesterId !== actor.actorId) fail("NOT_FOUND", 404);
    if (!["resolved", "closed"].includes(t.status) || t.duplicateOf)
      fail("INVALID_STATE", 409);
    if (!Number.isInteger(body.score) || body.score < 1 || body.score > 5)
      fail("VALIDATION");
    if (t.rating) {
      if (t.rating.score === body.score)
        return { ...this.#view(actor, t), alreadyRated: true };
      fail("INVALID_STATE", 409);
    }
    t.rating = { score: body.score,
      comment: body.comment !== undefined
        ? this.#cleanText(body.comment, 1, 500) : null };
    t.revision++;
    this.#audit(actor, "support_desk.ticket_rated", id);
    return { ...this.#view(actor, t), alreadyRated: false };
  }

  // ---- সংযুক্তি: বিবরণ যাচাই হয়, সংরক্ষণ port ছাড়া হয় না ----
  addAttachment(actor, id, body = {}) {
    this.#actor(actor);
    this.#body(body, ["fileName", "mimeType", "sizeBytes", "contentHash"]);
    this.#writable();
    const t = this.#ticket(actor, id);
    if (!OPEN_STATES.includes(t.status)) fail("INVALID_STATE", 409);
    const nameOk = isText(body.fileName, 1, 120)
      && !/[\\/]/.test(body.fileName) && !body.fileName.includes("..");
    if (!nameOk || !ATTACHMENT_MIME.includes(body.mimeType)
      || !Number.isInteger(body.sizeBytes) || body.sizeBytes < 1
      || body.sizeBytes > MAX_ATTACHMENT_BYTES
      || (body.contentHash !== undefined
        && !/^[0-9a-f]{64}$/.test(body.contentHash)))
      fail("ATTACHMENT_REJECTED", 422);
    if (t.attachments.length >= this.maxAttachmentsPerTicket)
      fail("LIMIT_REACHED", 409);
    const att = { id: `att-${t.attachments.length + 1}`,
      fileName: body.fileName.trim(), mimeType: body.mimeType,
      sizeBytes: body.sizeBytes, contentHash: body.contentHash ?? null,
      uploadedBy: actor.actorId, status: "not_stored", storageRef: null };
    if (this.attachmentStorage) {
      try {
        const ref = this.attachmentStorage.store(
          { ticketId: id, ...att });
        if (typeof ref === "string" && ref.length) {
          att.status = "stored"; att.storageRef = ref;
        } else att.status = "unknown";
      } catch { att.status = "unknown"; }
    }
    t.attachments.push(att); t.revision++;
    this.#audit(actor, "support_desk.attachment_added", id);
    return { ticketId: id, attachment: { ...att },
      storageConnected: Boolean(this.attachmentStorage) };
  }
  attachmentDownload(actor, id, attachmentId) {
    this.#actor(actor);
    const t = this.#ticket(actor, id);
    const att = t.attachments.find((a) => a.id === attachmentId);
    if (!att) fail("NOT_FOUND", 404);
    if (att.status !== "stored") fail("ATTACHMENT_NOT_STORED", 503,
      { attachmentStatus: att.status });
    return { ticketId: id, attachmentId, status: "stored",
      download: "via_storage_port", storageRef: att.storageRef };
  }

  // ---- নির্দেশিকা: নিজে-সমাধান, দ্বিভাষিক গেট ----
  createArticle(actor, body = {}) {
    this.#staff(actor, true);
    this.#body(body, ["slug", "category", "titleBn", "titleEn",
      "bodyBn", "bodyEn"]);
    this.#writable();
    if (!SLUG_RE.test(body.slug ?? "")) fail("VALIDATION");
    if (!CATEGORY_IDS.includes(body.category)) fail("VALIDATION");
    if (this.articles.has(body.slug)) fail("ARTICLE_EXISTS", 409);
    const article = { slug: body.slug, category: body.category,
      status: "draft", revision: 1, helpful: 0, notHelpful: 0,
      feedbackBy: new Set() };
    for (const f of ["titleBn", "titleEn", "bodyBn", "bodyEn"]) {
      const v = body[f] ?? "";
      if (typeof v !== "string" || v.length > 20000) fail("VALIDATION");
      if (hasMarkup(v)) fail("PLAIN_TEXT_ONLY", 422);
      article[f] = v.trim();
    }
    this.articles.set(article.slug, article);
    this.#audit(actor, "support_desk.article_created", article.slug);
    return this.#articleView(actor, article);
  }
  #articleView(actor, a) {
    const staff = this.#isStaff(actor);
    return { slug: a.slug, category: a.category, status: a.status,
      titleBn: a.titleBn, titleEn: a.titleEn,
      bodyBn: a.bodyBn, bodyEn: a.bodyEn, revision: a.revision,
      gate: articleGate(a),
      ...(staff ? { helpful: a.helpful, notHelpful: a.notHelpful } : {}) };
  }
  publishArticle(actor, slug, body = {}) {
    this.#staff(actor, true);
    this.#body(body, []);
    this.#writable();
    const a = this.articles.get(slug);
    if (!a) fail("ARTICLE_NOT_FOUND", 404);
    if (a.status === "published")
      return { ...this.#articleView(actor, a), alreadyPublished: true };
    const gate = articleGate(a);
    if (!gate.ok) fail("GATE_FAILED", 422, { failures: gate.failures });
    a.status = "published"; a.revision++;
    this.#audit(actor, "support_desk.article_published", slug);
    return { ...this.#articleView(actor, a), alreadyPublished: false };
  }
  withdrawArticle(actor, slug, body = {}) {
    this.#staff(actor, true);
    this.#body(body, ["reason"]);
    // নির্দেশিকা প্রত্যাহার নিরাপত্তার পথ: কিল-সুইচেও চলে।
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const a = this.articles.get(slug);
    if (!a) fail("ARTICLE_NOT_FOUND", 404);
    if (a.status !== "published") fail("INVALID_STATE", 409);
    a.status = "withdrawn"; a.revision++;
    this.#audit(actor, "support_desk.article_withdrawn", slug);
    return this.#articleView(actor, a);
  }
  listArticles(actor) {
    this.#actor(actor);
    const staff = this.#isStaff(actor);
    const rows = [...this.articles.values()]
      .filter((a) => staff || a.status === "published")
      .map((a) => this.#articleView(actor, a));
    return { articles: rows, total: rows.length,
      categories: CATEGORIES.map((c) => ({ ...c })) };
  }
  getArticle(actor, slug) {
    this.#actor(actor);
    const a = this.articles.get(slug);
    if (!a || (!this.#isStaff(actor) && a.status !== "published"))
      fail("ARTICLE_NOT_FOUND", 404);
    return this.#articleView(actor, a);
  }
  articleFeedback(actor, slug, body = {}) {
    this.#actor(actor);
    this.#body(body, ["helpful"]);
    this.#writable();
    const a = this.articles.get(slug);
    if (!a || a.status !== "published") fail("ARTICLE_NOT_FOUND", 404);
    if (typeof body.helpful !== "boolean") fail("VALIDATION");
    const key = `${actor.tenantId}\0${actor.actorId}`;
    if (a.feedbackBy.has(key))
      return { slug, alreadyRecorded: true };
    a.feedbackBy.add(key);
    if (body.helpful) a.helpful++; else a.notHelpful++;
    this.#audit(actor, "support_desk.article_feedback", slug);
    return { slug, alreadyRecorded: false };
  }

  // ---- হিসাব মোছা: টিকিটের পরিণতি ----
  anonymizeRequester(actor, body = {}) {
    this.#actor(actor);
    if (actor.role !== "super_admin") fail("FORBIDDEN", 403);
    this.#body(body, ["targetTenantId", "targetActorId", "reason"]);
    // গোপনীয়তার পথ: কিল-সুইচেও চলে। লেখা মুছে যায়, গণনা থাকে।
    if (!ID_RE.test(body.targetTenantId ?? "")
      || !ID_RE.test(body.targetActorId ?? "")) fail("VALIDATION");
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    let count = 0;
    for (const t of this.tickets.values()) {
      if (t.tenantId !== body.targetTenantId
        || t.requesterId !== body.targetActorId) continue;
      t.subject = "[মুছে ফেলা]";
      for (const m of t.messages)
        if (m.authorId === body.targetActorId) {
          m.body = "[মুছে ফেলা]"; m.authorId = "deleted-user";
        }
      t.requesterId = "deleted-user"; t.anonymized = true; t.revision++;
      count++;
    }
    this.#audit(actor, "support_desk.requester_anonymized",
      body.targetTenantId);
    return { anonymizedTickets: count };
  }

  screenData(actor) {
    this.#actor(actor);
    const staff = this.#isStaff(actor);
    const mine = this.listTickets(actor, { scope: "mine" }).tickets;
    const queue = staff
      ? this.listTickets(actor, { scope: "queue" }).tickets : [];
    return { role: actor.role, actorId: actor.actorId, staff,
      staffGrantBound: Boolean(this.staffGrantChecker),
      categories: CATEGORIES.map((c) => ({ ...c })),
      myTickets: mine, queue,
      articles: this.listArticles(actor).articles,
      writesFrozen: this.#frozen(), auditChain: false,
      notificationConnected: Boolean(this.notificationPort),
      storageConnected: Boolean(this.attachmentStorage) };
  }
  auditTrail(actor) {
    this.#actor(actor);
    if (actor.role !== "super_admin") fail("FORBIDDEN", 403);
    return { entries: structuredClone(this.audit),
      total: this.audit.length, auditDropped: this.auditDropped,
      auditChain: false };
  }
  stats(actor) {
    this.#staff(actor, true);
    const byStatus = {}; const byCategory = {};
    for (const s of TICKET_STATES) byStatus[s] = 0;
    for (const c of CATEGORY_IDS) byCategory[c] = 0;
    let ratingSum = 0; let ratingCount = 0;
    for (const t of this.tickets.values()) {
      byStatus[t.status]++; byCategory[t.category]++;
      if (t.rating) { ratingSum += t.rating.score; ratingCount++; }
    }
    return { tickets: this.tickets.size, byStatus, byCategory,
      articles: this.articles.size,
      publishedArticles: [...this.articles.values()]
        .filter((a) => a.status === "published").length,
      ratingCount,
      averageRating: ratingCount ? ratingSum / ratingCount : null,
      staffGrantBound: Boolean(this.staffGrantChecker),
      notificationConnected: Boolean(this.notificationPort),
      storageConnected: Boolean(this.attachmentStorage),
      writesFrozen: this.#frozen(), auditChain: false,
      customers: 0, revenue: 0, pilot: 0 };
  }
}
