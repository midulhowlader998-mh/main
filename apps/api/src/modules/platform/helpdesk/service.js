// ধাপ ৯৪২–৯৪৫ হেল্পডেস্ক মূল প্রবাহ। স্মৃতিভিত্তিক রেফারেন্স সেবা:
// উৎপাদনে Map-এর জায়গায় টেবিল বসবে, অবস্থা-যন্ত্র ও অনুমতির
// নিয়মই চুক্তি। এটি ভাড়াটের নিজস্ব সারি-ভিত্তিক হেল্পডেস্ক:
// সারি প্রশাসক শ্রেণি অনুযায়ী সারি বানান, টিকিট শ্রেণি ধরে
// সারিতে যায়, কর্মী দায়িত্ব নিয়ে জবাব দেন, সমাধানের পর
// টিকিটদাতা সন্তুষ্টি জানান। প্ল্যাটফর্ম সাপোর্ট ডেস্ক
// (platform/support-desk) ও ভাড়াটে সাপোর্ট (modules/support)
// থেকে আলাদা স্তর; এখানে কোনো SLA বা সমাধান-সময়ের প্রতিশ্রুতি
// নেই, থাকবেও না — গুরুত্ব শুধু সারির ক্রম ঠিক করে, আর কোনো
// তারিখ/সময় সংরক্ষিত হয় না, ক্রম seq ধরে।
// বিজ্ঞপ্তি ও ফাইল-যাচাইয়ের port অসংযুক্ত থাকলে সৎ অবস্থা
// (not_sent / not_verified / unknown), ভুয়া সাফল্য কখনো নয়।
import { createHash } from "node:crypto";
import { fail } from "./errors.js";

// ভূমিকা শুধু ভাড়াটে-সদস্যপদ থেকে (হোস্ট অধিবেশন দেয়):
// member = টিকিটদাতা, agent = খণ্ডের support.agent,
// queue_admin = সারি প্রশাসক, observer = পর্যবেক্ষক (শুধু পড়া)।
// কর্মী (staff/super_admin ইত্যাদি) দাবি এই মডিউলে denied;
// দেহ থেকে ভূমিকা বসানোও যায় না।
export const HELPDESK_ROLES = Object.freeze([
  "member", "agent", "queue_admin", "observer",
]);
export const TICKET_STATES = Object.freeze([
  "open", "in_progress", "waiting_requester",
  "resolved", "closed", "withdrawn",
]);
export const PRIORITIES = Object.freeze(
  ["low", "normal", "high", "urgent"]);
export const QUEUE_STATES = Object.freeze(["active", "inactive"]);
export const PATCH_ACTIONS = Object.freeze([
  "assign", "priority", "status", "transfer", "escalate",
]);
export const ATTACHMENT_MIME = Object.freeze([
  "image/png", "image/jpeg", "image/webp",
  "application/pdf", "text/plain",
]);
export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
export const SENSITIVE_WARNING = Object.freeze({
  bn: "হেল্পডেস্কে পাসওয়ার্ড, একবারের কোড বা পেমেন্টের তথ্য কখনো লিখবেন না; কর্মীরা এগুলো চাইবেন না।",
  en: "Never write passwords, one-time codes or payment details in the helpdesk; staff will never ask for them.",
});
const OPEN_STATES = ["open", "in_progress", "waiting_requester"];
const STAFF_ROLES = ["agent", "queue_admin"];
// কর্মীর অবস্থা-বদল; সমাধানে বিবরণ, অমীমাংসিত বন্ধে কারণ বাধ্যতামূলক।
const STATUS_MOVES = {
  start: { from: ["open", "waiting_requester"], to: "in_progress" },
  wait: { from: ["open", "in_progress"], to: "waiting_requester" },
  resolve: { from: OPEN_STATES, to: "resolved" },
  close: { from: [...OPEN_STATES, "resolved"], to: "closed" },
};
// দেহে পরিচয়, অবস্থা, বিজ্ঞপ্তি/যাচাইয়ের দাবি, সময়ের প্রতিশ্রুতি
// বা ভুয়া সাফল্যের ক্ষেত্র এলেই প্রত্যাখ্যান।
const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "role", "requesterId", "assigneeGrant", "staffGrant", "isStaff",
  "status", "state", "resolved", "duplicateOf", "rating", "score",
  "notificationSent", "notificationStatus", "verified",
  "verificationStatus", "stored", "storageRef", "auditChain",
  "writesEnabled", "killSwitch", "sla", "deadline", "dueAt",
  "responseTime", "resolutionTime", "resolvedIn", "avgResolution"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const CATEGORY_RE = /^[a-z][a-z0-9-]{1,40}$/;
const isText = (v, min, max) =>
  typeof v === "string" && v.trim().length >= min && v.length <= max
  && !/[\u0000-\u001f]/.test(v);
const hasMarkup = (v) => typeof v === "string" && /[<>]/.test(v);
const digest = (v) => createHash("sha256")
  .update(JSON.stringify(v)).digest("hex");
const normSubject = (s) => s.trim().toLowerCase().replace(/\s+/g, " ");

// সংবেদনশীল তথ্য: শুধু শব্দ থাকলেই আটকায় না ("পাসওয়ার্ড কাজ
// করছে না" বৈধ অভিযোগ); মানসহ লিখলে আটকায়। শনাক্ত মান কখনো
// ফেরত দেওয়া বা সংরক্ষণ করা হয় না, শুধু ধরন জানানো হয়।
const SECRET_VALUE =
  /(password|passwd|পাসওয়ার্ড|otp|ওটিপি|pin|পিন|secret|গোপন\s*কোড)\s*[:=ঃ]\s*\S+/i;
const ONE_TIME_CODE =
  /\b(otp|ওটিপি|verification code|যাচাই(য়ের)?\s*কোড)\b[^0-9]{0,12}[0-9]{4,8}\b/i;
const CARD_NUMBER = /\b(?:[0-9][ -]?){12,18}[0-9]\b/;
const WALLET_PIN =
  /(bkash|nagad|rocket|বিকাশ|নগদ|রকেট)[^0-9]{0,20}\b[0-9]{4,6}\b/i;
export function sensitiveKinds(text) {
  const kinds = [];
  const s = String(text ?? "");
  if (SECRET_VALUE.test(s)) kinds.push("secret_value");
  if (ONE_TIME_CODE.test(s)) kinds.push("one_time_code");
  if (CARD_NUMBER.test(s.replace(/[^\d -]/g, " ")))
    kinds.push("payment_card");
  if (WALLET_PIN.test(s)) kinds.push("wallet_pin");
  return kinds;
}

export class HelpdeskService {
  constructor({ writesEnabled = true, killSwitch = null,
    notificationPort = null, fileVerifier = null, filePort = null,
    membershipChecker = null, maxQueuesPerTenant = 50,
    maxOpenTicketsPerRequester = 50, maxRepliesPerTicket = 500,
    maxAttachmentsPerTicket = 20, maxAuditRows = 5000 } = {}) {
    this.writesEnabled = writesEnabled;
    this.killSwitch = killSwitch;
    // অসংযুক্ত port সৎভাবে অসংযুক্তই থাকে; কোনো বিকল্প বানানো হয় না।
    this.notificationPort = notificationPort;
    this.fileVerifier = fileVerifier;
    this.filePort = filePort;
    this.membershipChecker = membershipChecker;
    this.maxQueuesPerTenant = maxQueuesPerTenant;
    this.maxOpenTicketsPerRequester = maxOpenTicketsPerRequester;
    this.maxRepliesPerTicket = maxRepliesPerTicket;
    this.maxAttachmentsPerTicket = maxAttachmentsPerTicket;
    this.maxAuditRows = maxAuditRows;
    this.queues = new Map();   // id -> record (ভাড়াটে রেকর্ডেই বাঁধা)
    this.tickets = new Map();  // id -> record (ভাড়াটে রেকর্ডেই বাঁধা)
    this.idempotency = new Map();
    this.audit = []; this.auditDropped = 0; this.seq = 0;
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !HELPDESK_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
    return actor;
  }
  #role(actor, ...roles) {
    this.#actor(actor);
    if (!roles.includes(actor.role)) fail("FORBIDDEN", 403);
  }
  #isStaff(actor) { return STAFF_ROLES.includes(actor.role); }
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
      try { return this.killSwitch.isEnabled("helpdesk") === false; }
      catch { return true; }
    }
    return false;
  }
  #writable() { if (this.#frozen()) fail("MODULE_DISABLED", 503); }
  isFrozen() { return this.#frozen(); }
  #audit(actor, action, targetId, outcome = "ok") {
    // অডিটে কাজের নাম ও লক্ষ্য থাকে, লেখার মান কখনো নয়।
    this.audit.push({ seq: ++this.seq, tenantId: actor.tenantId,
      actorId: actor.actorId, role: actor.role, action, targetId,
      outcome });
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
    // ব্যতিক্রম বা অনিশ্চয়তায় unknown — ভুয়া "পাঠানো হয়েছে" নয়।
    if (!this.notificationPort) {
      ticket.notification = { event, status: "not_sent",
        reason: "port_not_connected" };
      return ticket.notification;
    }
    try {
      const r = this.notificationPort.notify(
        { ticketId: ticket.id, event, tenantId: ticket.tenantId,
          requesterId: ticket.requesterId,
          assigneeId: ticket.assigneeId });
      ticket.notification = { event,
        status: r?.accepted === true ? "sent" : "unknown",
        reason: r?.accepted === true ? null : "not_confirmed" };
    } catch {
      ticket.notification = { event, status: "unknown",
        reason: "port_error" };
    }
    return ticket.notification;
  }
  #queue(actor, id) {
    const q = this.queues.get(id);
    // অন্য ভাড়াটের বা অনুমান-করা সারি একই QUEUE_NOT_FOUND।
    if (!q || q.tenantId !== actor.tenantId)
      fail("QUEUE_NOT_FOUND", 404);
    return q;
  }
  #ticket(actor, id) {
    const t = this.tickets.get(id);
    // অন্য ভাড়াটের, অন্যের (কর্মী/পর্যবেক্ষক ছাড়া) বা অনুমান-করা
    // আইডি — সবই একই NOT_FOUND; অস্তিত্ব ফাঁস হয় না।
    if (!t || t.tenantId !== actor.tenantId) fail("NOT_FOUND", 404);
    if (this.#isStaff(actor) || actor.role === "observer") return t;
    if (t.requesterId !== actor.actorId) fail("NOT_FOUND", 404);
    return t;
  }
  #queueView(q) {
    return { id: q.id, tenantId: q.tenantId, category: q.category,
      nameBn: q.nameBn, nameEn: q.nameEn,
      defaultPriority: q.defaultPriority, status: q.status,
      revision: q.revision };
  }
  #view(actor, t, withReplies = true) {
    const staff = this.#isStaff(actor);
    const q = this.queues.get(t.queueId);
    return {
      id: t.id, tenantId: t.tenantId, queueId: t.queueId,
      category: q?.category ?? null,
      queueNameBn: q?.nameBn ?? null, queueNameEn: q?.nameEn ?? null,
      requesterId: t.requesterId, subject: t.subject,
      priority: t.priority, status: t.status,
      assigneeId: t.assigneeId, escalated: t.escalated,
      duplicateOf: t.duplicateOf, resolution: t.resolution,
      closeReason: t.closeReason, revision: t.revision,
      notification: { ...t.notification },
      sensitiveWarning: { ...SENSITIVE_WARNING },
      rating: t.rating ? { ...t.rating } : null,
      // পর্যবেক্ষক সংযুক্তির বিবরণ দেখেন না, শুধু গণনা।
      attachmentCount: t.attachments.length,
      attachments: actor.role === "observer" ? []
        : t.attachments.map((a) => ({ ...a })),
      ...(withReplies ? { replies: t.replies
        .filter((r) => staff || !r.isInternalNote)
        .map((r) => ({ ...r })) } : {}),
      ...(staff ? { internalNoteCount:
        t.replies.filter((r) => r.isInternalNote).length } : {}),
    };
  }
  #revision(record, body) {
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== record.revision)
      fail("REVISION_CONFLICT", 409);
  }

  // ---- সারি: শ্রেণি অনুযায়ী টিকিট যাওয়ার জায়গা ----
  createQueue(actor, body = {}) {
    this.#role(actor, "queue_admin");
    this.#body(body, ["category", "nameBn", "nameEn",
      "defaultPriority"]);
    this.#writable();
    if (!CATEGORY_RE.test(body.category ?? "")) fail("VALIDATION");
    if (body.defaultPriority !== undefined
      && !PRIORITIES.includes(body.defaultPriority)) fail("VALIDATION");
    const nameBn = this.#cleanText(body.nameBn, 2, 120);
    const nameEn = this.#cleanText(body.nameEn, 2, 120);
    const own = [...this.queues.values()]
      .filter((q) => q.tenantId === actor.tenantId);
    if (own.length >= this.maxQueuesPerTenant)
      fail("LIMIT_REACHED", 409);
    // এক শ্রেণিতে এক সক্রিয় সারি, যাতে শ্রেণি ধরে টিকিট
    // দ্বিধাহীনভাবে ঠিক সারিতে যায়।
    if (own.some((q) => q.category === body.category
      && q.status === "active")) fail("QUEUE_EXISTS", 409);
    const q = { id: `hq-${++this.seq}`, tenantId: actor.tenantId,
      category: body.category, nameBn, nameEn,
      defaultPriority: body.defaultPriority ?? "normal",
      status: "active", revision: 1 };
    this.queues.set(q.id, q);
    this.#audit(actor, "helpdesk.queue_created", q.id);
    return this.#queueView(q);
  }
  listQueues(actor) {
    this.#actor(actor);
    const rows = [...this.queues.values()]
      .filter((q) => q.tenantId === actor.tenantId
        && (actor.role !== "member" || q.status === "active"))
      .map((q) => this.#queueView(q));
    return { queues: rows, total: rows.length };
  }
  getQueue(actor, id) {
    this.#actor(actor);
    const q = this.#queue(actor, id);
    if (actor.role === "member" && q.status !== "active")
      fail("QUEUE_NOT_FOUND", 404);
    return this.#queueView(q);
  }
  updateQueue(actor, id, body = {}) {
    this.#role(actor, "queue_admin");
    this.#body(body, ["nameBn", "nameEn", "category",
      "defaultPriority", "expectedRevision"]);
    this.#writable();
    const q = this.#queue(actor, id);
    this.#revision(q, body);
    if (body.category !== undefined) {
      if (!CATEGORY_RE.test(body.category)) fail("VALIDATION");
      const clash = [...this.queues.values()].some((o) =>
        o.id !== q.id && o.tenantId === actor.tenantId
        && o.category === body.category && o.status === "active");
      if (clash && q.status === "active") fail("QUEUE_EXISTS", 409);
      q.category = body.category;
    }
    if (body.defaultPriority !== undefined) {
      if (!PRIORITIES.includes(body.defaultPriority))
        fail("VALIDATION");
      q.defaultPriority = body.defaultPriority;
    }
    if (body.nameBn !== undefined)
      q.nameBn = this.#cleanText(body.nameBn, 2, 120);
    if (body.nameEn !== undefined)
      q.nameEn = this.#cleanText(body.nameEn, 2, 120);
    q.revision++;
    this.#audit(actor, "helpdesk.queue_updated", q.id);
    return this.#queueView(q);
  }
  deactivateQueue(actor, id, body = {}) {
    this.#role(actor, "queue_admin");
    this.#body(body, ["reason"]);
    // সারি বন্ধ করা প্রত্যাহার-শ্রেণির নিরাপত্তা পথ: কিল-সুইচেও চলে।
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const q = this.#queue(actor, id);
    if (q.status !== "active") fail("INVALID_STATE", 409);
    q.status = "inactive"; q.revision++;
    this.#audit(actor, "helpdesk.queue_deactivated", q.id);
    return this.#queueView(q);
  }
  reactivateQueue(actor, id, body = {}) {
    this.#role(actor, "queue_admin");
    this.#body(body, []);
    this.#writable();
    const q = this.#queue(actor, id);
    if (q.status !== "inactive") fail("INVALID_STATE", 409);
    const clash = [...this.queues.values()].some((o) =>
      o.id !== q.id && o.tenantId === actor.tenantId
      && o.category === q.category && o.status === "active");
    if (clash) fail("QUEUE_EXISTS", 409);
    q.status = "active"; q.revision++;
    this.#audit(actor, "helpdesk.queue_reactivated", q.id);
    return this.#queueView(q);
  }

  // ---- টিকিট তৈরি ও পড়া ----
  createTicket(actor, body = {}) {
    this.#role(actor, "member", "agent", "queue_admin");
    this.#body(body, ["queueId", "category", "subject", "body",
      "requestedPriority", "locale", "idempotencyKey"]);
    this.#writable();
    if (body.requestedPriority !== undefined
      && !PRIORITIES.includes(body.requestedPriority))
      fail("VALIDATION");
    if (body.locale !== undefined
      && !["bn", "en"].includes(body.locale)) fail("VALIDATION");
    if (body.idempotencyKey !== undefined
      && !isText(body.idempotencyKey, 1, 120)) fail("VALIDATION");
    // টিকিট শ্রেণি অনুযায়ী সারিতে যায়; সারি না থাকলে সৎ ত্রুটি,
    // বানানো সারিতে টিকিট ফেলা হয় না।
    let queue = null;
    if (body.queueId !== undefined) queue = this.#queue(actor, body.queueId);
    else if (body.category !== undefined) {
      queue = [...this.queues.values()].find((q) =>
        q.tenantId === actor.tenantId && q.category === body.category
        && q.status === "active") ?? null;
      if (!queue) fail("QUEUE_NOT_FOUND", 404);
    } else fail("VALIDATION");
    if (queue.status !== "active") fail("QUEUE_INACTIVE", 409);
    const subject = this.#cleanText(body.subject, 3, 200);
    const text = this.#cleanText(body.body, 10, 5000);
    const hash = digest({ q: queue.id, subject, text,
      p: body.requestedPriority ?? null });
    const idemKey = body.idempotencyKey
      ? `${actor.tenantId}\0${actor.actorId}\0${body.idempotencyKey}`
      : null;
    if (idemKey && this.idempotency.has(idemKey)) {
      const prior = this.idempotency.get(idemKey);
      if (prior.hash !== hash) fail("IDEMPOTENCY_CONFLICT", 409);
      return { ...this.#view(actor, this.tickets.get(prior.ticketId)),
        alreadyCreated: true, duplicateCandidates: [] };
    }
    const own = [...this.tickets.values()].filter((t) =>
      t.tenantId === actor.tenantId && t.requesterId === actor.actorId
      && OPEN_STATES.includes(t.status));
    if (own.length >= this.maxOpenTicketsPerRequester)
      fail("LIMIT_REACHED", 409);
    // একই সমস্যায় বারবার টিকিট: একত্র করার পরামর্শ মাত্র,
    // স্বয়ংক্রিয় একত্রীকরণ বা নতুন টিকিট আটকানো নয়।
    const duplicateCandidates = own
      .filter((t) => t.queueId === queue.id
        && (normSubject(t.subject) === normSubject(subject)
          || normSubject(t.subject).includes(normSubject(subject))
          || normSubject(subject).includes(normSubject(t.subject))))
      .map((t) => t.id);
    // গুরুত্ব: সারির মূল স্তর বা চাওয়া স্তর; সদস্যের "জরুরি"
    // দাবি সারির মূল স্তর জরুরি না হলে "উচ্চ"-এ নামে ও তা
    // সৎভাবে জানানো হয়। কোনো সময়ের প্রতিশ্রুতি এতে নেই।
    let priority = body.requestedPriority ?? queue.defaultPriority;
    let priorityCapped = false;
    if (priority === "urgent" && actor.role === "member"
      && queue.defaultPriority !== "urgent") {
      priority = "high"; priorityCapped = true;
    }
    const t = { id: `ht-${++this.seq}`, tenantId: actor.tenantId,
      queueId: queue.id, requesterId: actor.actorId,
      subject, priority, status: "open", assigneeId: null,
      escalated: false, duplicateOf: null, resolution: null,
      closeReason: null, revision: 1, rating: null,
      notification: { event: null, status: "not_sent",
        reason: "port_not_connected" },
      replies: [{ seq: 1, authorId: actor.actorId,
        authorRole: actor.role, body: text, isInternalNote: false }],
      attachments: [] };
    this.tickets.set(t.id, t);
    if (idemKey) this.idempotency.set(idemKey, { hash, ticketId: t.id });
    this.#notify(t, "ticket_created");
    this.#audit(actor, "helpdesk.ticket_created", t.id);
    return { ...this.#view(actor, t), alreadyCreated: false,
      priorityCapped, duplicateCandidates,
      duplicateSuggestion: duplicateCandidates.length
        ? "consider_existing_ticket" : null };
  }
  listTickets(actor, query = {}) {
    this.#actor(actor);
    const scope = query.scope
      ?? (actor.role === "member" ? "mine" : "queue");
    if (!["mine", "queue"].includes(scope)) fail("VALIDATION");
    if (query.status !== undefined
      && !TICKET_STATES.includes(query.status)) fail("VALIDATION");
    if (query.priority !== undefined
      && !PRIORITIES.includes(query.priority)) fail("VALIDATION");
    let rows = [...this.tickets.values()]
      .filter((t) => t.tenantId === actor.tenantId);
    if (scope === "queue") {
      if (actor.role === "member") fail("FORBIDDEN", 403);
    } else {
      rows = rows.filter((t) => t.requesterId === actor.actorId);
    }
    if (query.status) rows = rows.filter((t) => t.status === query.status);
    if (query.priority)
      rows = rows.filter((t) => t.priority === query.priority);
    if (query.queueId)
      rows = rows.filter((t) => t.queueId === query.queueId);
    if (query.assigneeId)
      rows = rows.filter((t) => t.assigneeId === query.assigneeId);
    if (query.unassigned === "true" || query.unassigned === true)
      rows = rows.filter((t) => t.assigneeId === null
        && OPEN_STATES.includes(t.status));
    const order = { urgent: 0, high: 1, normal: 2, low: 3 };
    rows.sort((a, b) => order[a.priority] - order[b.priority]
      || a.id.localeCompare(b.id, undefined, { numeric: true }));
    return { scope, tickets: rows.map((t) => this.#view(actor, t, false)),
      total: rows.length };
  }
  getTicket(actor, id) {
    this.#actor(actor);
    const t = this.#ticket(actor, id);
    if (this.#isStaff(actor) || actor.role === "observer")
      this.#audit(actor, "helpdesk.ticket_read", id);
    return this.#view(actor, t);
  }

  // ---- জবাব ও ভেতরের নোট ----
  reply(actor, id, body = {}) {
    this.#role(actor, "member", "agent", "queue_admin");
    this.#body(body, ["body", "idempotencyKey"]);
    this.#writable();
    const t = this.#ticket(actor, id);
    if (!OPEN_STATES.includes(t.status)) fail("INVALID_STATE", 409);
    const text = this.#cleanText(body.body, 1, 5000);
    if (body.idempotencyKey !== undefined
      && !isText(body.idempotencyKey, 1, 120)) fail("VALIDATION");
    const hash = digest({ id, text });
    const idemKey = body.idempotencyKey
      ? `${actor.tenantId}\0${actor.actorId}\0reply\0${body.idempotencyKey}`
      : null;
    if (idemKey && this.idempotency.has(idemKey)) {
      const prior = this.idempotency.get(idemKey);
      if (prior.hash !== hash) fail("IDEMPOTENCY_CONFLICT", 409);
      return { ...this.#view(actor, t), alreadyReplied: true };
    }
    if (t.replies.length >= this.maxRepliesPerTicket)
      fail("LIMIT_REACHED", 409);
    t.replies.push({ seq: t.replies.length + 1,
      authorId: actor.actorId, authorRole: actor.role, body: text,
      isInternalNote: false });
    // টিকিটদাতার জবাব অপেক্ষমাণ টিকিট আবার কর্মীর সারিতে তোলে;
    // কর্মীর জবাব অপেক্ষমাণ করে — দুটোই অবস্থায় সৎভাবে দেখা যায়।
    if (t.requesterId === actor.actorId
      && t.status === "waiting_requester") t.status = "in_progress";
    else if (this.#isStaff(actor) && t.status !== "waiting_requester")
      t.status = "waiting_requester";
    t.revision++;
    if (idemKey) this.idempotency.set(idemKey, { hash, ticketId: id });
    this.#notify(t, "ticket_reply");
    this.#audit(actor, "helpdesk.ticket_replied", id);
    return { ...this.#view(actor, t), alreadyReplied: false };
  }
  addInternalNote(actor, id, body = {}) {
    this.#role(actor, "agent", "queue_admin");
    this.#body(body, ["body"]);
    this.#writable();
    const t = this.#ticket(actor, id);
    const text = this.#cleanText(body.body, 1, 5000);
    if (t.replies.length >= this.maxRepliesPerTicket)
      fail("LIMIT_REACHED", 409);
    t.replies.push({ seq: t.replies.length + 1,
      authorId: actor.actorId, authorRole: actor.role, body: text,
      isInternalNote: true });
    t.revision++;
    this.#audit(actor, "helpdesk.internal_note_added", id);
    return this.#view(actor, t);
  }

  // ---- PATCH: বণ্টন, গুরুত্ব, অবস্থা, সারি-বদল, উত্তরণ ----
  patchTicket(actor, id, body = {}) {
    this.#role(actor, "agent", "queue_admin");
    this.#body(body, ["action", "assigneeId", "priority", "move",
      "queueId", "resolution", "reason", "expectedRevision"]);
    const t = this.#ticket(actor, id);
    this.#revision(t, body);
    if (!PATCH_ACTIONS.includes(body.action)) fail("VALIDATION");
    // বন্ধ করা প্রত্যাহার-শ্রেণির নিরাপত্তা পথ: কিল-সুইচেও চলে।
    const isClose = body.action === "status" && body.move === "close";
    if (!isClose) this.#writable();
    let assigneeMembershipProven;
    if (body.action === "assign") {
      if (!ID_RE.test(body.assigneeId ?? "")) fail("VALIDATION");
      if (!OPEN_STATES.includes(t.status)) fail("INVALID_STATE", 409);
      // সদস্যপদ যাচাইয়ের port বাঁধা থাকলে তার ফলই সত্য; বাঁধা
      // না থাকলে প্রমাণের দাবি করা হয় না, শুধু নাম বসে।
      if (this.membershipChecker) {
        let ok = false;
        try {
          ok = this.membershipChecker(
            { tenantId: t.tenantId, actorId: body.assigneeId }) === true;
        } catch { ok = false; }
        if (!ok) fail("ASSIGNEE_NOT_MEMBER", 422);
        assigneeMembershipProven = true;
      } else assigneeMembershipProven = false;
      t.assigneeId = body.assigneeId;
    } else if (body.action === "priority") {
      if (!PRIORITIES.includes(body.priority)) fail("VALIDATION");
      if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
      if (!OPEN_STATES.includes(t.status)) fail("INVALID_STATE", 409);
      this.#cleanText(body.reason, 3, 500);
      t.priority = body.priority;
    } else if (body.action === "transfer") {
      if (!OPEN_STATES.includes(t.status)) fail("INVALID_STATE", 409);
      const target = this.#queue(actor, body.queueId ?? "");
      if (target.status !== "active") fail("QUEUE_INACTIVE", 409);
      t.queueId = target.id;
    } else if (body.action === "escalate") {
      if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
      if (!OPEN_STATES.includes(t.status)) fail("INVALID_STATE", 409);
      this.#cleanText(body.reason, 3, 500);
      t.escalated = true;
      const rank = PRIORITIES.indexOf(t.priority);
      t.priority = PRIORITIES[Math.min(rank + 1, PRIORITIES.length - 1)];
    } else {
      const move = STATUS_MOVES[body.move];
      if (!move) fail("VALIDATION");
      if (!move.from.includes(t.status)) fail("INVALID_STATE", 409);
      if (body.move === "resolve") {
        if (!isText(body.resolution, 3, 2000))
          fail("RESOLUTION_REQUIRED");
        t.resolution = this.#cleanText(body.resolution, 3, 2000);
      }
      if (body.move === "close" && t.status !== "resolved") {
        if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
        t.closeReason = this.#cleanText(body.reason, 3, 500);
      }
      t.status = move.to;
    }
    t.revision++;
    this.#notify(t, `ticket_${body.action === "status"
      ? body.move : body.action}`);
    this.#audit(actor, `helpdesk.ticket_${body.action}`, id);
    return { ...this.#view(actor, t),
      ...(assigneeMembershipProven === undefined ? {}
        : { assigneeMembershipProven }) };
  }
  linkDuplicate(actor, id, body = {}) {
    this.#role(actor, "agent", "queue_admin");
    this.#body(body, ["duplicateOfId", "reason", "expectedRevision"]);
    this.#writable();
    const t = this.#ticket(actor, id);
    this.#revision(t, body);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    if (body.duplicateOfId === id) fail("VALIDATION");
    const target = this.tickets.get(body.duplicateOfId);
    // অন্য ভাড়াটের বা অন্য টিকিটদাতার টিকিটে একত্র করা যায় না;
    // অস্তিত্বও জানানো হয় না। লেখা সংরক্ষিত থাকে।
    if (!target || target.tenantId !== t.tenantId
      || target.requesterId !== t.requesterId)
      fail("NOT_FOUND", 404);
    if (!OPEN_STATES.includes(t.status)) fail("INVALID_STATE", 409);
    t.duplicateOf = target.id;
    t.closeReason = this.#cleanText(body.reason, 3, 500);
    t.status = "closed"; t.revision++;
    this.#notify(t, "ticket_duplicate_linked");
    this.#audit(actor, "helpdesk.ticket_linked_duplicate", id);
    return this.#view(actor, t);
  }

  // ---- টিকিটদাতার পথ: প্রত্যাহার, পুনরায় খোলা, সন্তুষ্টি ----
  withdraw(actor, id, body = {}) {
    this.#actor(actor);
    this.#body(body, ["reason"]);
    const t = this.#ticket(actor, id);
    if (t.requesterId !== actor.actorId) fail("NOT_FOUND", 404);
    // প্রত্যাহার নিরাপত্তার পথ: লেখা বন্ধ থাকলেও চলে।
    if (!OPEN_STATES.includes(t.status)) fail("INVALID_STATE", 409);
    t.status = "withdrawn";
    t.closeReason = body.reason !== undefined
      ? this.#cleanText(body.reason, 3, 500) : null;
    t.revision++;
    this.#notify(t, "ticket_withdrawn");
    this.#audit(actor, "helpdesk.ticket_withdrawn", id);
    return this.#view(actor, t);
  }
  reopen(actor, id, body = {}) {
    this.#role(actor, "member", "agent", "queue_admin");
    this.#body(body, ["body"]);
    this.#writable();
    const t = this.#ticket(actor, id);
    if (t.requesterId !== actor.actorId && !this.#isStaff(actor))
      fail("NOT_FOUND", 404);
    if (!["resolved", "closed"].includes(t.status))
      fail("INVALID_STATE", 409);
    if (t.duplicateOf) fail("INVALID_STATE", 409);
    const text = this.#cleanText(body.body, 3, 5000);
    if (t.replies.length >= this.maxRepliesPerTicket)
      fail("LIMIT_REACHED", 409);
    t.replies.push({ seq: t.replies.length + 1,
      authorId: actor.actorId, authorRole: actor.role, body: text,
      isInternalNote: false });
    // আবার খুললে আগের সমাধান/মূল্যায়ন বর্তমান বলে থাকে না।
    t.status = "open"; t.resolution = null; t.closeReason = null;
    t.rating = null; t.revision++;
    this.#notify(t, "ticket_reopened");
    this.#audit(actor, "helpdesk.ticket_reopened", id);
    return this.#view(actor, t);
  }
  rate(actor, id, body = {}) {
    this.#actor(actor);
    // score এখানে বৈধ ক্ষেত্র; নিষিদ্ধ-তালিকার score শুধু অন্য
    // পথে প্রযোজ্য বলে এই পথে আলাদা করে যাচাই হয়।
    if (!body || typeof body !== "object" || Array.isArray(body))
      fail("VALIDATION");
    for (const f of Object.keys(body))
      if (!["score", "comment"].includes(f)) fail("FORBIDDEN_FIELD");
    this.#writable();
    const t = this.#ticket(actor, id);
    if (t.requesterId !== actor.actorId) fail("NOT_FOUND", 404);
    if (!["resolved", "closed"].includes(t.status) || t.duplicateOf)
      fail("INVALID_STATE", 409);
    if (!Number.isInteger(body.score) || body.score < 1
      || body.score > 5) fail("VALIDATION");
    if (t.rating) {
      if (t.rating.score === body.score)
        return { ...this.#view(actor, t), alreadyRated: true };
      fail("INVALID_STATE", 409);
    }
    t.rating = { score: body.score,
      comment: body.comment !== undefined
        ? this.#cleanText(body.comment, 1, 500) : null };
    t.revision++;
    this.#audit(actor, "helpdesk.ticket_rated", id);
    return { ...this.#view(actor, t), alreadyRated: false };
  }

  // ---- সংযুক্তি: বিবরণ যাচাই হয়, যাচাই port ছাড়া হয় না ----
  addAttachment(actor, id, body = {}) {
    this.#role(actor, "member", "agent", "queue_admin");
    this.#body(body, ["fileId", "fileName", "mimeType", "sizeBytes",
      "contentHash"]);
    this.#writable();
    const t = this.#ticket(actor, id);
    if (!OPEN_STATES.includes(t.status)) fail("INVALID_STATE", 409);
    const nameOk = isText(body.fileName, 1, 120)
      && !/[\\/]/.test(body.fileName) && !body.fileName.includes("..");
    if (!ID_RE.test(body.fileId ?? "") || !nameOk
      || !ATTACHMENT_MIME.includes(body.mimeType)
      || !Number.isInteger(body.sizeBytes) || body.sizeBytes < 1
      || body.sizeBytes > MAX_ATTACHMENT_BYTES
      || (body.contentHash !== undefined
        && !/^[0-9a-f]{64}$/.test(body.contentHash)))
      fail("ATTACHMENT_REJECTED", 422);
    if (t.attachments.length >= this.maxAttachmentsPerTicket)
      fail("LIMIT_REACHED", 409);
    const att = { id: `hat-${t.attachments.length + 1}`,
      fileId: body.fileId, fileName: body.fileName.trim(),
      mimeType: body.mimeType, sizeBytes: body.sizeBytes,
      contentHash: body.contentHash ?? null,
      uploadedBy: actor.actorId, verification: "not_verified" };
    if (this.fileVerifier) {
      try {
        const r = this.fileVerifier.verify({ ticketId: id, ...att });
        if (r === true) att.verification = "verified";
        else if (r === false) fail("ATTACHMENT_REJECTED", 422);
        else att.verification = "unknown";
      } catch (e) {
        if (e?.code === "ATTACHMENT_REJECTED") throw e;
        att.verification = "unknown";
      }
    }
    t.attachments.push(att); t.revision++;
    this.#audit(actor, "helpdesk.attachment_added", id);
    return { ticketId: id, attachment: { ...att },
      fileVerifierConnected: Boolean(this.fileVerifier) };
  }
  attachmentDownload(actor, id, attachmentId) {
    this.#role(actor, "member", "agent", "queue_admin");
    const t = this.#ticket(actor, id);
    const att = t.attachments.find((a) => a.id === attachmentId);
    if (!att) fail("NOT_FOUND", 404);
    // যাচাই না হওয়া বা ফাইল-ব্যবস্থা অসংযুক্ত ফাইল নামানো যায় না;
    // ভুয়া ডাউনলোড-সাফল্য দেওয়া হয় না।
    if (att.verification !== "verified" || !this.filePort)
      fail("ATTACHMENT_NOT_AVAILABLE", 503,
        { verification: att.verification });
    let ref = null;
    try { ref = this.filePort.ref({ ticketId: id, fileId: att.fileId }); }
    catch { ref = null; }
    if (typeof ref !== "string" || !ref.length)
      fail("ATTACHMENT_NOT_AVAILABLE", 503,
        { verification: att.verification });
    this.#audit(actor, "helpdesk.attachment_downloaded", id);
    return { ticketId: id, attachmentId, fileId: att.fileId,
      verification: "verified", download: "via_file_port",
      fileRef: ref };
  }

  screenData(actor) {
    this.#actor(actor);
    const mine = this.listTickets(actor, { scope: "mine" }).tickets;
    const queue = actor.role === "member" ? []
      : this.listTickets(actor, { scope: "queue" }).tickets;
    return { role: actor.role, actorId: actor.actorId,
      queues: this.listQueues(actor).queues,
      myTickets: mine, queueTickets: queue,
      writesFrozen: this.#frozen(), auditChain: false,
      notificationConnected: Boolean(this.notificationPort),
      fileVerifierConnected: Boolean(this.fileVerifier) };
  }
  auditTrail(actor) {
    this.#role(actor, "queue_admin");
    return { entries: structuredClone(
        this.audit.filter((e) => e.tenantId === actor.tenantId)),
      total: this.audit.filter(
        (e) => e.tenantId === actor.tenantId).length,
      auditDropped: this.auditDropped, auditChain: false };
  }
  stats(actor) {
    this.#role(actor, "agent", "queue_admin");
    const byStatus = {}; const byPriority = {};
    for (const s of TICKET_STATES) byStatus[s] = 0;
    for (const p of PRIORITIES) byPriority[p] = 0;
    let ratingSum = 0; let ratingCount = 0; let unassigned = 0;
    const notification = { not_sent: 0, sent: 0, unknown: 0 };
    const verification = { not_verified: 0, verified: 0, unknown: 0 };
    const tickets = [...this.tickets.values()]
      .filter((t) => t.tenantId === actor.tenantId);
    for (const t of tickets) {
      byStatus[t.status]++; byPriority[t.priority]++;
      if (t.assigneeId === null && OPEN_STATES.includes(t.status))
        unassigned++;
      if (t.rating) { ratingSum += t.rating.score; ratingCount++; }
      notification[t.notification.status]++;
      for (const a of t.attachments) verification[a.verification]++;
    }
    const queues = [...this.queues.values()]
      .filter((q) => q.tenantId === actor.tenantId);
    return { queues: queues.length,
      activeQueues: queues.filter((q) => q.status === "active").length,
      tickets: tickets.length, byStatus, byPriority, unassigned,
      ratingCount,
      averageRating: ratingCount ? ratingSum / ratingCount : null,
      notification, verification,
      notificationConnected: Boolean(this.notificationPort),
      fileVerifierConnected: Boolean(this.fileVerifier),
      membershipCheckerConnected: Boolean(this.membershipChecker),
      writesFrozen: this.#frozen(), auditChain: false,
      slaClaim: false, customers: 0, revenue: 0, pilot: 0 };
  }
}
