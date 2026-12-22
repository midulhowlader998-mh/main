// ধাপ ৮১২–৮১৫ প্রতিক্রিয়া সংগ্রহ মূল প্রবাহ। স্মৃতিভিত্তিক রেফারেন্স
// সেবা: উৎপাদনে Map-এর জায়গায় টেবিল বসবে, অবস্থা-যন্ত্র ও অনুমতির
// নিয়মই চুক্তি। অভিযোগ/প্রস্তাব/বিভ্রান্তি নির্দিষ্ট পর্দা ও কাজের
// সঙ্গে বাঁধা; সামাজিক ফিড, প্রকাশ্য মন্তব্যের দেয়াল ও জনপ্রিয়তা-ভোট
// এই মডিউলে নেই। গ্রাহক ০, পাইলট ০ — প্রতিক্রিয়া না এলে শূন্য গণনাই
// সৎ উত্তর; ভুয়া প্রতিক্রিয়া, রেটিং বা সাফল্যের দাবি বানানো হয় না।
// - ভূমিকা ভাড়াটে-সদস্যপদ (membership) থেকে আসে; কর্মী ভূমিকায়
//   আলাদা staff grant বাঁধা না থাকলে denied — দেহের role কখনো নয়।
// - প্রসঙ্গ-তথ্যে পাসওয়ার্ড/টোকেন কখনো নয়; লেখা plain-text মাত্র।
// - শিশুর প্রতিক্রিয়ায় ব্যক্তিগত তথ্য, যোগাযোগ-সম্মতি বা সংযুক্তি নয়।
// - ছোট দলে পরিচয় ফাঁস রোধে সমষ্টিগত গণনায় k=5 suppression:
//   ১–৪ জন স্বতন্ত্র পাঠকের গণনা দেখানো হয় না, ০ সৎভাবে ০।
// - অন্য ভাড়াটের (বা অন্যের) রেকর্ড NOT_FOUND; বিজ্ঞপ্তি পোর্ট
//   অসংযুক্ত/ব্যর্থ/সম্মতি-না-থাকলে not_sent, sent দাবি নয়।
// - লেখা বন্ধ (kill-switch) থাকলেও নিজের প্রত্যাহার চলে।
import { createHash, randomBytes } from "node:crypto";
import { fail } from "./errors.js";

export const FEEDBACK_ROLES = Object.freeze([
  "member", "tenant_admin", "triage_ops", "module_owner", "super_admin",
]);
export const STAFF_ROLES = Object.freeze(
  ["triage_ops", "module_owner", "super_admin"]);
export const FEEDBACK_CATEGORIES = Object.freeze(
  ["bug", "confusion", "suggestion", "complaint", "other"]);
export const FEEDBACK_STATUSES = Object.freeze([
  "submitted", "triaged", "in_progress", "answered",
  "reopened", "closed", "duplicate", "withdrawn",
]);
export const FEEDBACK_PRIORITIES = Object.freeze(
  ["low", "normal", "high", "urgent"]);
export const CLOSE_REASONS = Object.freeze(
  ["resolved", "not_reproducible", "wont_fix", "needs_info"]);
export const K_SUPPRESSION = 5;
const ACTIVE = ["submitted", "triaged", "in_progress", "answered", "reopened"];
const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "role", "membership", "staffGrant", "status", "state", "reporterId",
  "ownerId", "assigneeId", "priority", "occurrenceCount", "clusterCount",
  "duplicateOfId", "notificationSent", "sent", "delivered", "rating",
  "score", "votes", "likes", "public", "published", "password",
  "passwd", "token", "accessToken", "refreshToken", "apiKey", "secret",
  "authorization", "cookie", "sessionId", "email", "phone", "name",
  "childId", "childName", "minorId", "guardianId", "guardianConsent",
  "onBehalfOf", "isAdmin", "superAdmin", "auditChain", "writesEnabled",
  "killSwitch", "createdAt", "updatedAt", "backdate"];
const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const KEY_RE = /^[a-z][a-z0-9]*(?:[-_][a-z0-9]+)*$/;
const SECRET_RES = [
  /\bsk-[A-Za-z0-9_-]{16,}/, /\bghp_[A-Za-z0-9]{20,}/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/, /\bAKIA[A-Z0-9]{16}\b/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bBearer\s+[A-Za-z0-9._-]{20,}/i,
  /(?:api[-_ ]?key|password|passwd|secret|token|পাসওয়ার্ড)\s*[:=]\s*\S{8,}/i,
];
const EMAIL_RE = /[^\s@]+@[^\s@]+\.[^\s@]+/;
const PHONE_RE = /(?:\+?880|0)1[3-9]\d{8}\b/;
const MARKUP_RE = /[<>]|https?:\/\/|www\.|javascript:|data:text|\]\s*\(/i;
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const digest = (v) => createHash("sha256")
  .update(JSON.stringify(v)).digest("hex");

export class FeedbackCollectionService {
  // notificationPort: async ({event, feedbackId, tenantId,
  //   recipientActorId}) -> {delivered:true}। অসংযুক্ত হলে not_sent।
  // পোর্টের কাছে বর্ণনা, যোগাযোগের তথ্য বা প্রসঙ্গ যায় না।
  constructor({ now = () => Date.now(), writesEnabled = true,
    killSwitch = null, notificationPort = null,
    rateLimit = { limit: 20, windowSec: 3600 },
    maxItems = 100000, maxAuditRows = 5000,
    maxIdempotencyEntries = 5000 } = {}) {
    this.now = now; this.writesEnabled = writesEnabled;
    this.killSwitch = killSwitch;
    this.notificationPort = notificationPort;
    this.rateLimit = rateLimit;
    this.maxItems = maxItems; this.maxAuditRows = maxAuditRows;
    this.maxIdempotencyEntries = maxIdempotencyEntries;
    this.items = new Map(); this.idempotency = new Map();
    this.hits = new Map(); this.audit = []; this.auditDropped = 0;
    this.seq = 0;
  }
  get notificationBound() {
    return typeof this.notificationPort === "function";
  }
  // ---- পরিচয়: সদস্যপদ / staff grant ----
  #actor(actor) {
    if (!isObj(actor) || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !FEEDBACK_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
    if (STAFF_ROLES.includes(actor.role)) {
      const g = actor.staffGrant;
      const scopes = Array.isArray(g?.scopes) ? g.scopes
        : g?.scope ? [g.scope] : [];
      if (!isObj(g) || g.bound !== true || g.status === "revoked"
        || g.actorId !== actor.actorId || g.tenantId !== actor.tenantId
        || g.role !== actor.role
        || !scopes.includes("feedback_collection"))
        fail("STAFF_GRANT_REQUIRED", 403);
    } else {
      const m = actor.membership;
      if (!isObj(m) || m.tenantId !== actor.tenantId
        || (m.actorId !== undefined && m.actorId !== actor.actorId)
        || m.role !== actor.role || m.status !== "active")
        fail("FORBIDDEN", 403);
    }
    return actor;
  }
  #isChild(actor) {
    const m = actor.membership ?? {};
    return m.childAccount === true
      || ["under_13", "13_17", "under_18"].includes(m.ageBand);
  }
  #staff(actor) { return STAFF_ROLES.includes(actor.role); }
  #body(body, allowed) {
    if (!isObj(body)) fail("VALIDATION");
    const walk = (v, depth = 0) => {
      if (depth > 6) fail("VALIDATION");
      if (Array.isArray(v)) return v.forEach((x) => walk(x, depth + 1));
      if (isObj(v)) for (const [k, x] of Object.entries(v)) {
        if (DANGEROUS_KEYS.has(k)) fail("FORBIDDEN_FIELD");
        walk(x, depth + 1);
      }
    };
    walk(body);
    for (const f of Object.keys(body))
      if ((FORBIDDEN_BODY.includes(f) && !allowed.includes(f))
        || !allowed.includes(f)) fail("FORBIDDEN_FIELD");
    return body;
  }
  #frozen() {
    if (!this.writesEnabled) return true;
    if (this.killSwitch) {
      try { return this.killSwitch.isEnabled("feedback_collection") === false; }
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
  // ---- plain-text যাচাই ----
  #text(value, min, max, { child = false } = {}) {
    if (typeof value !== "string") fail("VALIDATION");
    const t = value.trim();
    if (t.length < min || value.length > max
      || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value))
      fail("VALIDATION");
    if (MARKUP_RE.test(t)) fail("PLAIN_TEXT_ONLY", 422);
    if (SECRET_RES.some((re) => re.test(t))) fail("SENSITIVE_CONTEXT", 422);
    if (EMAIL_RE.test(t) || PHONE_RE.test(t))
      fail(child ? "CHILD_PERSONAL_INFO" : "CONTACT_IN_TEXT", 422);
    return t;
  }
  #attachments(body, child) {
    if (body.attachments === undefined) return [];
    if (!Array.isArray(body.attachments) || body.attachments.length > 3)
      fail("ATTACHMENT_REJECTED", 422);
    if (child && body.attachments.length)
      fail("CHILD_PERSONAL_INFO", 422);
    return body.attachments.map((a) => {
      if (!isObj(a)
        || Object.keys(a).some((k) =>
          !["attachmentId", "mime", "sizeBytes"].includes(k))
        || !ID_RE.test(a.attachmentId ?? "")
        || !["image/png", "image/jpeg", "image/webp"].includes(a.mime)
        || !Number.isInteger(a.sizeBytes)
        || a.sizeBytes < 1 || a.sizeBytes > 5 * 1024 * 1024)
        fail("ATTACHMENT_REJECTED", 422);
      // ফাইল নিজে এই মডিউলে আসে না; আপলোড/স্ক্যান পোর্ট অসংযুক্ত
      // থাকায় সংযুক্তি ব্যক্তিগত ও অদর্শনযোগ্য বলেই ঘোষিত।
      return { attachmentId: a.attachmentId, mime: a.mime,
        sizeBytes: a.sizeBytes, private: true,
        scanStatus: "unverified", viewable: false };
    });
  }
  #rateCheck(actor) {
    const key = `${actor.tenantId}\0${actor.actorId}`;
    const cutoff = this.now() - this.rateLimit.windowSec * 1000;
    const hits = (this.hits.get(key) ?? []).filter((t) => t > cutoff);
    if (hits.length >= this.rateLimit.limit) {
      this.hits.set(key, hits);
      this.#audit(actor, "feedback.submit", null, "rate_limited");
      fail("RATE_LIMITED", 429);
    }
    hits.push(this.now()); this.hits.set(key, hits);
  }
  #record(actor, id) {
    const rec = typeof id === "string" ? this.items.get(id) : undefined;
    // অন্য ভাড়াটের রেকর্ড নেই বলেই উত্তর — অস্তিত্বও ফাঁস নয়।
    if (!rec || rec.tenantId !== actor.tenantId) fail("NOT_FOUND", 404);
    return rec;
  }
  #visible(actor, id) {
    const rec = this.#record(actor, id);
    const own = rec.reporterId === actor.actorId;
    const triage = ["triage_ops", "super_admin"].includes(actor.role);
    const assigned = actor.role === "module_owner"
      && rec.assigneeId === actor.actorId;
    if (!own && !triage && !assigned) fail("NOT_FOUND", 404);
    return rec;
  }
  #checkRevision(rec, body) {
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
  }
  #view(actor, rec, extra = {}) {
    const staff = this.#staff(actor)
      && rec.reporterId !== actor.actorId;
    const cluster = [...this.items.values()].filter((i) =>
      i.duplicateOfId === rec.id && i.tenantId === rec.tenantId).length;
    return {
      id: rec.id, category: rec.category, status: rec.status,
      screenKey: rec.screenKey, actionKey: rec.actionKey,
      description: rec.description, locale: rec.locale,
      contactConsent: rec.contactConsent,
      occurrenceCount: rec.occurrenceCount,
      duplicateOfId: rec.duplicateOfId,
      linkedDuplicates: cluster,
      attachments: structuredClone(rec.attachments),
      responses: rec.responses.map((r) => ({
        seq: r.seq, authorKind: r.authorKind, text: r.text,
        notification: { ...r.notification } })),
      closeReason: rec.closeReason, revision: rec.revision,
      assigned: rec.assigneeId !== null,
      ...(staff ? { reporterId: rec.reporterId,
        assigneeId: rec.assigneeId, priority: rec.priority,
        triageNote: rec.triageNote, childAccount: rec.childAccount,
        context: { ...rec.context } } : {}),
      public: false, rating: null, auditChain: false, ...extra,
    };
  }

  // ---- জমা ----
  submit(actor, body = {}) {
    this.#actor(actor);
    this.#body(body, ["category", "screenKey", "actionKey", "description",
      "locale", "contactConsent", "attachments", "context",
      "idempotencyKey"]);
    this.#writable();
    const child = this.#isChild(actor);
    if (child && this.#staff(actor)) fail("FORBIDDEN", 403);
    if (!FEEDBACK_CATEGORIES.includes(body.category)) fail("VALIDATION");
    if (typeof body.screenKey !== "string" || body.screenKey.length > 80
      || !KEY_RE.test(body.screenKey)) fail("VALIDATION");
    if (body.actionKey !== undefined && body.actionKey !== null
      && (typeof body.actionKey !== "string" || body.actionKey.length > 80
        || !KEY_RE.test(body.actionKey))) fail("VALIDATION");
    if (!["bn", "en"].includes(body.locale ?? "bn")) fail("VALIDATION");
    if (body.contactConsent !== undefined
      && typeof body.contactConsent !== "boolean") fail("VALIDATION");
    if (child && body.contactConsent === true)
      fail("CHILD_PERSONAL_INFO", 422);
    const description = this.#text(body.description, 10, 2000, { child });
    const attachments = this.#attachments(body, child);
    const context = this.#context(body.context, child);
    if (body.idempotencyKey !== undefined
      && (typeof body.idempotencyKey !== "string"
        || !ID_RE.test(body.idempotencyKey))) fail("VALIDATION");
    const payload = { category: body.category, screenKey: body.screenKey,
      actionKey: body.actionKey ?? null, description,
      locale: body.locale ?? "bn",
      contactConsent: body.contactConsent === true,
      attachments: attachments.map((a) => a.attachmentId), context };
    const hash = digest(payload);
    const idemKey = body.idempotencyKey
      ? `${actor.tenantId}\0${actor.actorId}\0${body.idempotencyKey}` : null;
    if (idemKey && this.idempotency.has(idemKey)) {
      const prior = this.idempotency.get(idemKey);
      if (prior.hash !== hash) fail("IDEMPOTENCY_CONFLICT", 409);
      return this.#view(actor, this.#record(actor, prior.id),
        { duplicate: true, idempotentReplay: true });
    }
    this.#rateCheck(actor);
    // একই ব্যক্তির একই সমস্যা আবার এলে নতুন সারি নয়, গণনা বাড়ে।
    const fingerprint = digest({ tenantId: actor.tenantId,
      reporterId: actor.actorId, category: payload.category,
      screenKey: payload.screenKey, actionKey: payload.actionKey,
      normalized: description.toLowerCase().replace(/\s+/g, " ") });
    const existing = [...this.items.values()].find((i) =>
      i.fingerprint === fingerprint && ACTIVE.includes(i.status));
    if (existing) {
      existing.occurrenceCount++; existing.revision++;
      if (idemKey) this.#rememberIdem(idemKey, hash, existing.id);
      this.#audit(actor, "feedback.duplicate_occurrence", existing.id);
      return this.#view(actor, existing, { duplicate: true });
    }
    if (this.items.size >= this.maxItems) fail("LIMIT_REACHED", 409);
    const rec = { id: `fb_${randomBytes(9).toString("hex")}`,
      tenantId: actor.tenantId, reporterId: actor.actorId,
      childAccount: child, ...payload, attachments, fingerprint,
      status: "submitted", priority: null, assigneeId: null,
      triageNote: null, duplicateOfId: null, closeReason: null,
      occurrenceCount: 1, responses: [], revision: 1 };
    this.items.set(rec.id, rec);
    if (idemKey) this.#rememberIdem(idemKey, hash, rec.id);
    this.#audit(actor, "feedback.submitted", rec.id);
    return this.#view(actor, rec, { duplicate: false });
  }
  #rememberIdem(key, hash, id) {
    if (this.idempotency.size >= this.maxIdempotencyEntries)
      this.idempotency.delete(this.idempotency.keys().next().value);
    this.idempotency.set(key, { hash, id });
  }
  #context(context, child) {
    if (context === undefined) return {};
    if (!isObj(context)) fail("VALIDATION");
    const allowed = ["deviceClass", "appVersion", "locale"];
    for (const f of Object.keys(context))
      if (!allowed.includes(f)) fail("FORBIDDEN_FIELD");
    const out = {};
    if (context.deviceClass !== undefined) {
      if (!["mobile", "desktop", "tablet"].includes(context.deviceClass))
        fail("VALIDATION");
      out.deviceClass = context.deviceClass;
    }
    if (context.appVersion !== undefined) {
      if (typeof context.appVersion !== "string"
        || !/^[0-9A-Za-z][0-9A-Za-z._-]{0,31}$/.test(context.appVersion))
        fail("VALIDATION");
      out.appVersion = context.appVersion;
    }
    if (context.locale !== undefined) {
      if (!["bn", "en"].includes(context.locale)) fail("VALIDATION");
      out.locale = context.locale;
    }
    void child;
    return out;
  }

  // ---- পড়া ----
  myItems(actor) {
    this.#actor(actor);
    const items = [...this.items.values()].filter((i) =>
      i.tenantId === actor.tenantId && i.reporterId === actor.actorId);
    return { items: items.map((i) => this.#view(actor, i)),
      total: items.length };
  }
  getItem(actor, id) {
    this.#actor(actor);
    return this.#view(actor, this.#visible(actor, id));
  }
  queue(actor) {
    this.#actor(actor);
    if (!this.#staff(actor)) fail("FORBIDDEN", 403);
    const items = [...this.items.values()].filter((i) =>
      i.tenantId === actor.tenantId
      && (actor.role !== "module_owner"
        || i.assigneeId === actor.actorId));
    return { items: items.map((i) => this.#view(actor, i)),
      total: items.length };
  }

  // ---- বাছাই, উত্তর, বন্ধ, আবার খোলা ----
  triage(actor, id, body = {}) {
    this.#actor(actor);
    this.#body(body, ["priority", "assignTo", "category", "note",
      "expectedRevision"]);
    if (!["triage_ops", "super_admin"].includes(actor.role))
      fail("FORBIDDEN", 403);
    this.#writable();
    const rec = this.#record(actor, id);
    this.#checkRevision(rec, body);
    if (!["submitted", "reopened", "triaged", "in_progress"]
      .includes(rec.status)) fail("INVALID_STATE", 409);
    if (body.priority !== undefined
      && !FEEDBACK_PRIORITIES.includes(body.priority)) fail("VALIDATION");
    if (body.category !== undefined
      && !FEEDBACK_CATEGORIES.includes(body.category)) fail("VALIDATION");
    if (body.assignTo !== undefined && body.assignTo !== null
      && !ID_RE.test(body.assignTo)) fail("VALIDATION");
    const note = body.note === undefined ? undefined
      : this.#text(body.note, 3, 1000);
    if (body.priority === undefined && body.assignTo === undefined
      && body.category === undefined && note === undefined)
      fail("VALIDATION");
    if (body.priority !== undefined) rec.priority = body.priority;
    if (body.category !== undefined) rec.category = body.category;
    if (body.assignTo !== undefined) rec.assigneeId = body.assignTo;
    if (note !== undefined) rec.triageNote = note;
    rec.status = rec.assigneeId ? "in_progress" : "triaged";
    rec.revision++;
    this.#audit(actor, "feedback.triaged", rec.id);
    return this.#view(actor, rec);
  }
  async respond(actor, id, body = {}) {
    this.#actor(actor);
    this.#body(body, ["text", "expectedRevision"]);
    this.#writable();
    const rec = this.#visible(actor, id);
    this.#checkRevision(rec, body);
    const own = rec.reporterId === actor.actorId;
    const staffResponder = ["triage_ops", "super_admin"].includes(actor.role)
      || (actor.role === "module_owner" && rec.assigneeId === actor.actorId);
    if (!own && !staffResponder) fail("NOT_FOUND", 404);
    if (["closed", "duplicate", "withdrawn"].includes(rec.status))
      fail("INVALID_STATE", 409);
    const text = this.#text(body.text, 3, 2000,
      { child: own && rec.childAccount });
    let notification = { status: "not_sent", reason: "not_applicable" };
    if (!own) {
      notification = await this.#notify(rec);
      rec.status = "answered";
    } else if (rec.status === "answered") {
      rec.status = "reopened";
    }
    rec.responses.push({ seq: rec.responses.length + 1,
      authorKind: own ? "reporter" : "staff", text, notification });
    rec.revision++;
    this.#audit(actor, own ? "feedback.follow_up" : "feedback.responded",
      rec.id);
    return this.#view(actor, rec);
  }
  async #notify(rec) {
    if (rec.childAccount)
      return { status: "not_sent", reason: "child_account" };
    if (!rec.contactConsent)
      return { status: "not_sent", reason: "no_consent" };
    if (!this.notificationBound)
      return { status: "not_sent", reason: "port_unbound" };
    try {
      const r = await this.notificationPort({
        event: "feedback.answered", feedbackId: rec.id,
        tenantId: rec.tenantId, recipientActorId: rec.reporterId });
      return r?.delivered === true
        ? { status: "sent", reason: "delivered" }
        : { status: "not_sent", reason: "port_failed" };
    } catch {
      return { status: "not_sent", reason: "port_failed" };
    }
  }
  reopen(actor, id, body = {}) {
    this.#actor(actor);
    this.#body(body, ["reason", "expectedRevision"]);
    this.#writable();
    const rec = this.#visible(actor, id);
    this.#checkRevision(rec, body);
    const own = rec.reporterId === actor.actorId;
    if (rec.status === "duplicate"
      && ["triage_ops", "super_admin"].includes(actor.role)) {
      rec.duplicateOfId = null; rec.status = "reopened";
    } else if (own && ["answered", "closed"].includes(rec.status)) {
      rec.status = "reopened"; rec.closeReason = null;
    } else fail("INVALID_STATE", 409);
    rec.revision++;
    this.#audit(actor, "feedback.reopened", rec.id);
    return this.#view(actor, rec);
  }
  close(actor, id, body = {}) {
    this.#actor(actor);
    this.#body(body, ["closeReason", "expectedRevision"]);
    this.#writable();
    const rec = this.#visible(actor, id);
    this.#checkRevision(rec, body);
    const own = rec.reporterId === actor.actorId;
    const staffCloser = ["triage_ops", "super_admin"].includes(actor.role)
      || (actor.role === "module_owner" && rec.assigneeId === actor.actorId);
    if (!own && !staffCloser) fail("NOT_FOUND", 404);
    if (!CLOSE_REASONS.includes(body.closeReason))
      fail("REASON_REQUIRED");
    if (own && !staffCloser
      && (rec.status !== "answered" || body.closeReason !== "resolved"))
      fail("INVALID_STATE", 409);
    if (!["triaged", "in_progress", "answered", "reopened"]
      .includes(rec.status)) fail("INVALID_STATE", 409);
    rec.status = "closed"; rec.closeReason = body.closeReason;
    rec.revision++;
    this.#audit(actor, "feedback.closed", rec.id);
    return this.#view(actor, rec);
  }
  linkDuplicate(actor, id, body = {}) {
    this.#actor(actor);
    this.#body(body, ["duplicateOfId", "expectedRevision"]);
    if (!["triage_ops", "super_admin"].includes(actor.role))
      fail("FORBIDDEN", 403);
    this.#writable();
    const rec = this.#record(actor, id);
    this.#checkRevision(rec, body);
    const target = this.#record(actor, body.duplicateOfId);
    if (target.id === rec.id || target.status === "withdrawn"
      || target.status === "duplicate") fail("VALIDATION");
    if (!ACTIVE.includes(rec.status)) fail("INVALID_STATE", 409);
    rec.status = "duplicate"; rec.duplicateOfId = target.id;
    rec.revision++;
    this.#audit(actor, "feedback.linked_duplicate", rec.id);
    return this.#view(actor, rec);
  }
  withdraw(actor, id, body = {}) {
    this.#actor(actor);
    this.#body(body, ["expectedRevision"]);
    // প্রত্যাহার নিরাপত্তার পথ: লেখা বন্ধ থাকলেও চলে, শুধু নিজেরটা।
    const rec = this.#record(actor, id);
    if (rec.reporterId !== actor.actorId) fail("NOT_FOUND", 404);
    this.#checkRevision(rec, body);
    if (rec.status === "withdrawn")
      return this.#view(actor, rec, { alreadyWithdrawn: true });
    if (rec.status === "closed") fail("INVALID_STATE", 409);
    rec.status = "withdrawn";
    rec.description = ""; rec.attachments = [];
    rec.responses = []; rec.triageNote = null; rec.revision++;
    this.#audit(actor, "feedback.withdrawn", rec.id);
    return this.#view(actor, rec, { alreadyWithdrawn: false });
  }

  // ---- সমষ্টি: k=5 suppression, ভুয়া সাফল্য নয় ----
  #group(items, keyOf) {
    const groups = new Map();
    for (const i of items) {
      const k = keyOf(i);
      if (!groups.has(k)) groups.set(k, { items: 0, reporters: new Set() });
      const g = groups.get(k);
      g.items++; g.reporters.add(i.reporterId);
    }
    return Object.fromEntries([...groups.entries()].map(([k, g]) => [k,
      g.reporters.size >= K_SUPPRESSION
        ? { count: g.items, distinctReporters: g.reporters.size,
            suppressed: false }
        : { count: null, distinctReporters: null, suppressed: true }]));
  }
  stats(actor) {
    this.#actor(actor);
    if (!["tenant_admin", "triage_ops", "super_admin"].includes(actor.role))
      fail("FORBIDDEN", 403);
    const items = [...this.items.values()]
      .filter((i) => i.tenantId === actor.tenantId
        && i.status !== "withdrawn");
    const reporters = new Set(items.map((i) => i.reporterId));
    const empty = items.length === 0;
    const suppressed = !empty && reporters.size < K_SUPPRESSION;
    return {
      total: empty ? 0 : suppressed ? null : items.length,
      distinctReporters: empty ? 0
        : suppressed ? null : reporters.size,
      suppressed, kSuppression: K_SUPPRESSION,
      byCategory: this.#group(items, (i) => i.category),
      byStatus: this.#group(items, (i) => i.status),
      byScreen: this.#group(items, (i) => i.screenKey),
      customers: 0, pilot: 0, fakeFeedback: false, rating: null,
      successClaim: false, writesFrozen: this.#frozen(),
      notificationBound: this.notificationBound, auditChain: false,
    };
  }
  screenData(actor) {
    this.#actor(actor);
    let queueItems = null, stats = null;
    if (this.#staff(actor)) queueItems = this.queue(actor).items;
    if (["tenant_admin", "triage_ops", "super_admin"].includes(actor.role))
      stats = this.stats(actor);
    return { role: actor.role, actorId: actor.actorId,
      childAccount: this.#isChild(actor),
      mine: this.myItems(actor).items, queue: queueItems, stats,
      writesFrozen: this.#frozen(),
      notificationBound: this.notificationBound, auditChain: false };
  }
  auditTrail(actor) {
    this.#actor(actor);
    if (actor.role !== "super_admin") fail("FORBIDDEN", 403);
    const entries = this.audit
      .filter((e) => e.tenantId === actor.tenantId);
    return { entries: structuredClone(entries), total: entries.length,
      auditDropped: this.auditDropped, auditChain: false };
  }
}
