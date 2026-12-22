// ধাপ ৯৪৭–৯৫০ হালকা CRM মূল প্রবাহ। স্মৃতিভিত্তিক রেফারেন্স সেবা:
// উৎপাদনে Map-এর জায়গায় টেবিল বসবে, অনুমতি ও সততাই চুক্তি।
// যোগাযোগের কাঁচা ইমেইল/ফোন সংরক্ষণ হয় না — শুধু আড়াল করা রূপ
// ও দ্বৈত শনাক্তকরণের অভ্যন্তরীণ ছাপ, তাও শুধু সম্মতি থাকলে।
// অনুমতি ছাড়া বার্তা নয়, গণবার্তার পথ নেই, তথ্য বিক্রির পথ নেই।
// বার্তা/স্মরণ শুধু সংযুক্ত notificationPort দিয়ে; অসংযুক্ত বা
// ব্যর্থ হলে সৎ not_sent, ভুয়া sent কখনো নয়। মূল্য শুধু
// লেখা-চিহ্ন, বিক্রি/আয়ের সংখ্যা বানানো হয় না।
import { createHash } from "node:crypto";
import { fail } from "./errors.js";

// ভূমিকা ভাড়াটে-সদস্যপদ থেকে; কর্মী ভূমিকা (super_admin) শুধু
// staffGrant === true বাঁধা থাকলেই কার্যকর, নইলে denied। দেহ থেকে
// ভূমিকা/grant কখনো আসে না।
export const CRM_LIGHT_ROLES = Object.freeze([
  "team_lead", "sales_member", "observer", "data_admin",
  "super_admin",
]);
export const STAFF_ROLES = Object.freeze(["super_admin"]);
export const CONTACT_CATEGORIES = Object.freeze([
  "lead", "customer", "partner", "other",
]);
export const CONSENT_STATES = Object.freeze([
  "unknown", "granted", "declined", "withdrawn",
]);
export const CONTACT_STATES = Object.freeze(["active", "withdrawn"]);
export const DEAL_STAGES = Object.freeze([
  "new", "contacted", "qualified", "proposal", "negotiation",
  "won", "lost",
]);
export const TERMINAL_STAGES = Object.freeze(["won", "lost"]);
export const TASK_STATES = Object.freeze([
  "open", "done", "cancelled",
]);
export const NOTE_VISIBILITIES = Object.freeze(["team", "private"]);
export const MESSAGE_CHANNELS = Object.freeze([
  "in_app", "email", "sms",
]);
export const MESSAGE_STATES = Object.freeze(["sent", "not_sent"]);

// দেহে অনুমোদিত ঘরের বাইরে কিছুই নয়: ভূমিকা, grant, অবস্থা,
// ছাপ, আড়াল করা রূপ বা বিক্রির সংখ্যা ঢোকালে FORBIDDEN_FIELD।
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const REF_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{1,255}$/;
const MARKUP_RE = /<[^>]*>|javascript:|on\w+\s*=|https?:\/\/|www\./i;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/;
const EMAIL_IN_TEXT_RE = /[^@\s]+@[^@\s]+\.[^@\s]{2,}/;
const PHONE_IN_TEXT_RE = /(?:\+?880|0)1[3-9]\d{8}/;
const PHONE_RE = /^\+?[0-9][0-9 -]{6,19}$/;
const SECRET_RE = /(?:\d[ -]?){13,19}\d|(?:password|passwd|cvv|পাসওয়ার্ড)\s*[:=]/i;
const DIGIT_RE = /[0-9০-৯]/;
const CURRENCY_RE = /[৳$€£%]|\b(?:taka|tk|bdt|usd)\b|টাকা/i;
const DATE_RE = /\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[/.]\d{1,2}[/.]\d{2,4}/;
const isText = (v, min, max) =>
  typeof v === "string" && v.trim().length >= min && v.length <= max
  && !/[\u0000-\u001f]/.test(v);
const norm = (v) => v.trim().toLocaleLowerCase("en");
const fingerprint = (kind, value) => createHash("sha256")
  .update(`${kind}\0${norm(value).replace(/[\s-]/g, "")}`)
  .digest("hex");

export class CrmLightService {
  // notificationPort: async ({tenantId, kind, contactId, taskId,
  //   assigneeId, channel, templateRef}) => {sent:true, tenantId,
  //   contactId|taskId, messageRef}
  // কাঁচা ঠিকানা পোর্টকে দেওয়া হয় না; হোস্ট নিজের ভান্ডার থেকে
  // মেলাবে। অসংযুক্ত (null) হলে ফল সৎ not_sent।
  constructor({ writesEnabled = true, killSwitch = null,
    notificationPort = null, maxContactsPerTenant = 5000,
    maxDealsPerTenant = 5000, maxNotesPerContact = 200,
    maxTasksPerTenant = 5000, maxMessagesPerActor = 100,
    maxExportsPerActor = 20, maxImportRows = 100,
    maxAuditRows = 5000 } = {}) {
    this.writesEnabled = writesEnabled;
    this.killSwitch = killSwitch;
    this.notificationPort = notificationPort;
    this.maxContactsPerTenant = maxContactsPerTenant;
    this.maxDealsPerTenant = maxDealsPerTenant;
    this.maxNotesPerContact = maxNotesPerContact;
    this.maxTasksPerTenant = maxTasksPerTenant;
    this.maxMessagesPerActor = maxMessagesPerActor;
    this.maxExportsPerActor = maxExportsPerActor;
    this.maxImportRows = maxImportRows;
    this.maxAuditRows = maxAuditRows;
    this.contacts = new Map(); // `${tenantId}\0${id}` -> record
    this.deals = new Map();
    this.notes = new Map();
    this.tasks = new Map();
    this.messages = [];
    this.exports = [];
    this.audit = []; this.auditDropped = 0; this.seq = 0;
    this.messageSeq = 0; this.exportSeq = 0;
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !CRM_LIGHT_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
    return actor;
  }
  #isStaff(actor) {
    return STAFF_ROLES.includes(actor.role)
      && actor.staffGrant === true;
  }
  #role(actor, ...roles) {
    this.#actor(actor);
    const ok = roles.some((r) => STAFF_ROLES.includes(r)
      ? actor.role === r && this.#isStaff(actor)
      : actor.role === r);
    if (!ok) fail("FORBIDDEN", 403);
  }
  #body(body, allowed) {
    if (!body || typeof body !== "object" || Array.isArray(body))
      fail("VALIDATION");
    for (const f of Object.keys(body))
      if (!allowed.includes(f)) fail("FORBIDDEN_FIELD");
    return body;
  }
  #frozen() {
    if (!this.writesEnabled) return true;
    if (this.killSwitch) {
      try { return this.killSwitch.isEnabled("crm-light") === false; }
      catch { return true; }
    }
    return false;
  }
  #writable() { if (this.#frozen()) fail("MODULE_DISABLED", 503); }
  isFrozen() { return this.#frozen(); }
  notificationPortBound() {
    return typeof this.notificationPort === "function";
  }
  #audit(actor, action, targetId, outcome = "ok") {
    // অডিটে নাম, যোগাযোগের তথ্য, নোট বা বার্তার বিষয় থাকে না।
    this.audit.push({ seq: ++this.seq, tenantId: actor.tenantId,
      actorId: actor.actorId, role: actor.role, action, targetId,
      outcome });
    if (this.audit.length > this.maxAuditRows) {
      const removed = this.audit.length - this.maxAuditRows;
      this.audit.splice(0, removed); this.auditDropped += removed;
    }
  }
  #plain(value, min, max) {
    if (!isText(value, min, max)) fail("VALIDATION");
    if (MARKUP_RE.test(value)) fail("PLAIN_TEXT_ONLY", 422);
    if (EMAIL_IN_TEXT_RE.test(value) || PHONE_IN_TEXT_RE.test(value))
      fail("PERSONAL_DATA", 422);
    return value.trim();
  }
  #id(value) {
    if (typeof value !== "string" || !ID_RE.test(value))
      fail("VALIDATION");
    return value;
  }
  #memberId(value) { return this.#id(value); }
  #expectedRevision(body, rec) {
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
  }
  #reason(body) {
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED", 422);
    return this.#plain(body.reason, 3, 500);
  }
  #mine(map, actor) {
    return [...map.values()]
      .filter((r) => r.tenantId === actor.tenantId);
  }
  #rec(map, actor, id) {
    // অন্য ভাড়াটের রেকর্ড এই ভাড়াটের কাছে নেই বলেই উত্তর।
    const rec = typeof id === "string"
      ? map.get(`${actor.tenantId}\0${id}`) : undefined;
    if (!rec) fail("NOT_FOUND", 404);
    return rec;
  }
  #limit(value) {
    if (value === undefined) return 50;
    if (!Number.isInteger(value) || value < 1 || value > 100)
      fail("VALIDATION");
    return value;
  }

  // ---- যোগাযোগ ----
  #contactInput(body, current = null) {
    const nameBn = body.nameBn === undefined
      ? current?.nameBn : this.#plain(body.nameBn, 2, 120);
    const nameEn = body.nameEn === undefined
      ? current?.nameEn : this.#plain(body.nameEn, 2, 120);
    if (!nameBn || !nameEn) fail("VALIDATION");
    const category = body.category === undefined
      ? (current?.category ?? "lead") : body.category;
    if (!CONTACT_CATEGORIES.includes(category)) fail("VALIDATION");
    let sourceLabel;
    if (body.sourceLabel === undefined) {
      sourceLabel = current?.sourceLabel;
      if (!sourceLabel) fail("SOURCE_REQUIRED", 422);
    } else if (!isText(body.sourceLabel, 2, 200)) {
      fail("SOURCE_REQUIRED", 422);
    } else sourceLabel = this.#plain(body.sourceLabel, 2, 200);
    const consentStatus = body.consentStatus === undefined
      ? (current?.consentStatus ?? "unknown") : body.consentStatus;
    if (!CONSENT_STATES.includes(consentStatus)) fail("VALIDATION");
    const hasEmail = body.email !== undefined && body.email !== null;
    const hasPhone = body.phone !== undefined && body.phone !== null;
    if (consentStatus !== "granted" && (hasEmail || hasPhone))
      fail("CONSENT_REQUIRED", 422);
    let emailMasked = null, phoneMasked = null;
    let emailFingerprint = null, phoneFingerprint = null;
    if (consentStatus === "granted") {
      if (hasEmail) {
        if (typeof body.email !== "string"
          || !EMAIL_RE.test(body.email.trim())) fail("VALIDATION");
        const email = norm(body.email);
        const [local, domain] = email.split("@");
        emailMasked = `${local.slice(0, 1)}***@${domain}`;
        emailFingerprint = fingerprint("email", email);
      } else if (current && body.email === undefined
        && current.consentStatus === "granted") {
        emailMasked = current.emailMasked;
        emailFingerprint = current.emailFingerprint;
      }
      if (hasPhone) {
        if (typeof body.phone !== "string"
          || !PHONE_RE.test(body.phone.trim())) fail("VALIDATION");
        const digits = body.phone.replace(/[^0-9]/g, "");
        phoneMasked = `***${digits.slice(-3)}`;
        phoneFingerprint = fingerprint("phone", body.phone);
      } else if (current && body.phone === undefined
        && current.consentStatus === "granted") {
        phoneMasked = current.phoneMasked;
        phoneFingerprint = current.phoneFingerprint;
      }
    }
    // সম্মতি granted না হলে আড়াল করা রূপ ও ছাপ দুটোই মুছে যায়।
    return { nameBn, nameEn, category, sourceLabel, consentStatus,
      emailMasked, phoneMasked, emailFingerprint, phoneFingerprint };
  }
  #contactView(rec) {
    return { id: rec.id, nameBn: rec.nameBn, nameEn: rec.nameEn,
      category: rec.category, sourceLabel: rec.sourceLabel,
      consentStatus: rec.consentStatus,
      emailMasked: rec.emailMasked, phoneMasked: rec.phoneMasked,
      status: rec.status, revision: rec.revision };
  }
  #contactVisible(actor, rec) {
    if (rec.status !== "active"
      && !["team_lead", "data_admin"].includes(actor.role))
      fail("NOT_FOUND", 404);
    return rec;
  }
  #duplicateContact(actor, input, exceptId) {
    for (const rec of this.#mine(this.contacts, actor)) {
      if (rec.id === exceptId) continue;
      if (input.emailFingerprint
        && rec.emailFingerprint === input.emailFingerprint)
        fail("DUPLICATE_CONTACT", 409);
      if (input.phoneFingerprint
        && rec.phoneFingerprint === input.phoneFingerprint)
        fail("DUPLICATE_CONTACT", 409);
      if (rec.category === input.category
        && (norm(rec.nameEn) === norm(input.nameEn)
          || norm(rec.nameBn) === norm(input.nameBn)))
        fail("DUPLICATE_CONTACT", 409);
    }
  }
  createContact(actor, body) {
    this.#role(actor, "team_lead", "sales_member", "data_admin");
    this.#writable();
    this.#body(body, ["id", "nameBn", "nameEn", "category",
      "sourceLabel", "consentStatus", "email", "phone"]);
    const id = this.#id(body.id);
    const input = this.#contactInput(body);
    const existing = this.contacts.get(`${actor.tenantId}\0${id}`);
    if (existing) {
      const same = ["nameBn", "nameEn", "category", "sourceLabel",
        "consentStatus", "emailMasked", "phoneMasked",
        "emailFingerprint", "phoneFingerprint"]
        .every((k) => existing[k] === input[k]);
      if (same) return this.#contactView(existing);
      fail("CONTACT_EXISTS", 409);
    }
    this.#duplicateContact(actor, input, id);
    if (this.#mine(this.contacts, actor).length
      >= this.maxContactsPerTenant) fail("LIMIT_REACHED", 429);
    const rec = { tenantId: actor.tenantId, id, ...input,
      status: "active", createdBy: actor.actorId, revision: 1 };
    this.contacts.set(`${actor.tenantId}\0${id}`, rec);
    this.#audit(actor, "contact_create", id);
    return this.#contactView(rec);
  }
  getContact(actor, id) {
    this.#role(actor, "team_lead", "sales_member", "observer",
      "data_admin");
    return this.#contactView(this.#contactVisible(actor,
      this.#rec(this.contacts, actor, id)));
  }
  listContacts(actor, query = {}) {
    this.#role(actor, "team_lead", "sales_member", "observer",
      "data_admin");
    const limit = this.#limit(query.limit);
    const privileged = ["team_lead", "data_admin"].includes(actor.role);
    if (query.category !== undefined
      && !CONTACT_CATEGORIES.includes(query.category))
      fail("VALIDATION");
    if (query.consentStatus !== undefined
      && !CONSENT_STATES.includes(query.consentStatus))
      fail("VALIDATION");
    if (query.status !== undefined
      && !CONTACT_STATES.includes(query.status)) fail("VALIDATION");
    const needle = query.q === undefined ? null
      : norm(String(query.q));
    const rows = this.#mine(this.contacts, actor)
      .filter((r) => privileged || r.status === "active")
      .filter((r) => !query.category || r.category === query.category)
      .filter((r) => !query.consentStatus
        || r.consentStatus === query.consentStatus)
      .filter((r) => !query.status || r.status === query.status)
      .filter((r) => !needle || [r.nameBn, r.nameEn, r.sourceLabel]
        .some((v) => norm(v).includes(needle)))
      .sort((a, b) => a.nameEn.localeCompare(b.nameEn)
        || a.id.localeCompare(b.id));
    return { contacts: rows.slice(0, limit)
        .map((r) => this.#contactView(r)),
      contactCount: rows.length, auditChain: false };
  }
  updateContact(actor, id, body) {
    this.#role(actor, "team_lead", "sales_member", "data_admin");
    this.#writable();
    this.#body(body, ["nameBn", "nameEn", "category", "sourceLabel",
      "consentStatus", "email", "phone", "expectedRevision"]);
    const rec = this.#contactVisible(actor,
      this.#rec(this.contacts, actor, id));
    if (actor.role === "sales_member"
      && rec.createdBy !== actor.actorId) fail("FORBIDDEN", 403);
    this.#expectedRevision(body, rec);
    const input = this.#contactInput(body, rec);
    this.#duplicateContact(actor, input, rec.id);
    Object.assign(rec, input);
    rec.revision += 1;
    this.#audit(actor, "contact_update", rec.id);
    return this.#contactView(rec);
  }
  withdrawConsent(actor, id, body = {}) {
    // অধিকার-রক্ষা: কিল-সুইচ বন্ধ থাকলেও সম্মতি প্রত্যাহার চলে।
    this.#role(actor, "team_lead", "sales_member", "data_admin");
    this.#body(body, ["reason", "expectedRevision"]);
    const rec = this.#rec(this.contacts, actor, id);
    if (actor.role === "sales_member"
      && rec.createdBy !== actor.actorId) fail("FORBIDDEN", 403);
    this.#expectedRevision(body, rec);
    if (rec.consentStatus === "withdrawn"
      && !rec.emailMasked && !rec.phoneMasked)
      return this.#contactView(rec);
    rec.consentStatus = "withdrawn";
    rec.emailMasked = null; rec.phoneMasked = null;
    rec.emailFingerprint = null; rec.phoneFingerprint = null;
    rec.revision += 1;
    this.#audit(actor, "consent_withdraw", rec.id);
    return this.#contactView(rec);
  }
  withdrawContact(actor, id, body = {}) {
    this.#role(actor, "team_lead", "data_admin", "super_admin");
    this.#body(body, ["reason", "expectedRevision"]);
    const rec = this.#rec(this.contacts, actor, id);
    this.#expectedRevision(body, rec);
    if (rec.status === "withdrawn") return this.#contactView(rec);
    this.#reason(body);
    rec.status = "withdrawn"; rec.revision += 1;
    this.#audit(actor, "contact_withdraw", rec.id);
    return this.#contactView(rec);
  }
  deleteContact(actor, id, body = {}) {
    // মুছে ফেলাও অধিকার-রক্ষা: কিল-সুইচে আটকায় না। নোট ও কাজ
    // মুছে যায়, আলোচনা যোগাযোগ-বিচ্ছিন্ন থাকে, বার্তা-খাতা থেকে
    // এই যোগাযোগের সারি সরে যায়।
    this.#role(actor, "team_lead", "data_admin");
    this.#body(body, ["reason"]);
    const rec = this.#rec(this.contacts, actor, id);
    this.#reason(body);
    let deletedNotes = 0, deletedTasks = 0, detachedDeals = 0;
    for (const [key, note] of this.notes)
      if (note.tenantId === actor.tenantId
        && note.contactId === rec.id) {
        this.notes.delete(key); deletedNotes += 1;
      }
    for (const [key, task] of this.tasks)
      if (task.tenantId === actor.tenantId
        && task.contactId === rec.id) {
        this.tasks.delete(key); deletedTasks += 1;
      }
    for (const deal of this.#mine(this.deals, actor))
      if (deal.contactId === rec.id) {
        deal.contactId = null; deal.revision += 1;
        detachedDeals += 1;
      }
    this.messages = this.messages.filter((m) =>
      !(m.tenantId === actor.tenantId && m.contactId === rec.id));
    this.contacts.delete(`${actor.tenantId}\0${rec.id}`);
    this.#audit(actor, "contact_delete", rec.id);
    return { id: rec.id, deleted: true, deletedNotes, deletedTasks,
      detachedDeals, auditChain: false };
  }
  importContacts(actor, body) {
    this.#role(actor, "team_lead", "data_admin");
    this.#writable();
    this.#body(body, ["rows"]);
    if (!Array.isArray(body.rows) || body.rows.length === 0
      || body.rows.length > this.maxImportRows) fail("VALIDATION");
    let imported = 0, alreadyExists = 0;
    const rejected = [];
    body.rows.forEach((row, index) => {
      try {
        const before = this.#mine(this.contacts, actor).length;
        this.createContact(actor, row);
        if (this.#mine(this.contacts, actor).length > before)
          imported += 1;
        else alreadyExists += 1;
      } catch (e) {
        rejected.push({ index, code: e.code ?? "VALIDATION" });
      }
    });
    this.#audit(actor, "contact_import", "import",
      rejected.length ? "partial" : "ok");
    return { imported, alreadyExists, rejected,
      rejectedCount: rejected.length, auditChain: false };
  }
  exportContacts(actor, body = {}) {
    this.#role(actor, "team_lead", "data_admin");
    this.#writable();
    this.#body(body, ["reason"]);
    const reason = this.#reason(body);
    const mine = this.exports.filter((x) =>
      x.tenantId === actor.tenantId && x.actorId === actor.actorId);
    if (mine.length >= this.maxExportsPerActor)
      fail("LIMIT_REACHED", 429);
    const all = this.#mine(this.contacts, actor);
    const rows = all.filter((r) => r.status === "active"
      && r.consentStatus === "granted")
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((r) => this.#contactView(r));
    const excludedByConsent = all.filter((r) =>
      r.status === "active" && r.consentStatus !== "granted").length;
    const excludedWithdrawn = all.filter((r) =>
      r.status !== "active").length;
    const record = { id: `exp-${++this.exportSeq}`,
      tenantId: actor.tenantId, actorId: actor.actorId,
      role: actor.role, reason, rowCount: rows.length,
      excludedByConsent, excludedWithdrawn };
    this.exports.push(record);
    this.#audit(actor, "contact_export", record.id);
    return { exportId: record.id, rows, rowCount: rows.length,
      excludedByConsent, excludedWithdrawn, auditChain: false };
  }
  listExports(actor) {
    this.#role(actor, "team_lead", "data_admin");
    return { exports: this.exports
        .filter((x) => x.tenantId === actor.tenantId)
        .map(({ tenantId: _t, ...rest }) => rest),
      auditChain: false };
  }

  // ---- আলোচনা / সুযোগ ----
  #valueLabel(value, current = null) {
    if (value === undefined) return current;
    if (value === null) return null;
    const label = this.#plain(value, 2, 80);
    if (DIGIT_RE.test(label) || CURRENCY_RE.test(label))
      fail("VALUE_LABEL_ONLY", 422);
    return label;
  }
  #dealView(rec, withHistory = false) {
    const view = { id: rec.id, contactId: rec.contactId,
      titleBn: rec.titleBn, titleEn: rec.titleEn,
      stage: rec.stage, valueLabel: rec.valueLabel,
      ownerId: rec.ownerId, outcomeNote: rec.outcomeNote,
      revision: rec.revision };
    if (withHistory) view.stageHistory =
      rec.history.map((h) => ({ ...h }));
    return view;
  }
  createDeal(actor, body) {
    this.#role(actor, "team_lead", "sales_member");
    this.#writable();
    this.#body(body, ["id", "contactId", "titleBn", "titleEn",
      "valueLabel", "ownerId", "stage"]);
    const id = this.#id(body.id);
    const contactId = this.#id(body.contactId);
    const titleBn = this.#plain(body.titleBn, 2, 160);
    const titleEn = this.#plain(body.titleEn, 2, 160);
    const valueLabel = this.#valueLabel(body.valueLabel);
    if (body.stage !== undefined && body.stage !== "new")
      fail("VALIDATION");
    const ownerId = body.ownerId === undefined
      ? actor.actorId : this.#memberId(body.ownerId);
    if (actor.role === "sales_member" && ownerId !== actor.actorId)
      fail("FORBIDDEN", 403);
    const contact = this.#contactVisible(actor,
      this.#rec(this.contacts, actor, contactId));
    if (contact.status !== "active") fail("NOT_FOUND", 404);
    const existing = this.deals.get(`${actor.tenantId}\0${id}`);
    if (existing) {
      const same = existing.contactId === contactId
        && existing.titleBn === titleBn
        && existing.titleEn === titleEn
        && existing.valueLabel === valueLabel
        && existing.ownerId === ownerId;
      if (same) return this.#dealView(existing, true);
      fail("DEAL_EXISTS", 409);
    }
    if (this.#mine(this.deals, actor).length
      >= this.maxDealsPerTenant) fail("LIMIT_REACHED", 429);
    const rec = { tenantId: actor.tenantId, id, contactId, titleBn,
      titleEn, valueLabel, ownerId, stage: "new", outcomeNote: null,
      history: [{ seq: 1, fromStage: null, toStage: "new",
        actorId: actor.actorId, reason: null }],
      revision: 1 };
    this.deals.set(`${actor.tenantId}\0${id}`, rec);
    this.#audit(actor, "deal_create", id);
    return this.#dealView(rec, true);
  }
  getDeal(actor, id) {
    this.#role(actor, "team_lead", "sales_member", "observer",
      "data_admin");
    return this.#dealView(this.#rec(this.deals, actor, id), true);
  }
  listDeals(actor, query = {}) {
    this.#role(actor, "team_lead", "sales_member", "observer",
      "data_admin");
    const limit = this.#limit(query.limit);
    if (query.stage !== undefined
      && !DEAL_STAGES.includes(query.stage)) fail("VALIDATION");
    const rows = this.#mine(this.deals, actor)
      .filter((r) => !query.stage || r.stage === query.stage)
      .filter((r) => !query.ownerId || r.ownerId === query.ownerId)
      .filter((r) => !query.contactId
        || r.contactId === query.contactId)
      .sort((a, b) => DEAL_STAGES.indexOf(a.stage)
          - DEAL_STAGES.indexOf(b.stage)
        || a.titleEn.localeCompare(b.titleEn)
        || a.id.localeCompare(b.id));
    const byStage = Object.fromEntries(DEAL_STAGES.map((s) =>
      [s, rows.filter((r) => r.stage === s).length]));
    return { deals: rows.slice(0, limit)
        .map((r) => this.#dealView(r)),
      dealCount: rows.length, byStage, auditChain: false };
  }
  updateDeal(actor, id, body) {
    this.#role(actor, "team_lead", "sales_member");
    this.#writable();
    this.#body(body, ["stage", "outcomeNote", "reason", "ownerId",
      "titleBn", "titleEn", "valueLabel", "expectedRevision"]);
    const rec = this.#rec(this.deals, actor, id);
    if (actor.role === "sales_member"
      && rec.ownerId !== actor.actorId) fail("FORBIDDEN", 403);
    this.#expectedRevision(body, rec);
    const titleBn = body.titleBn === undefined
      ? rec.titleBn : this.#plain(body.titleBn, 2, 160);
    const titleEn = body.titleEn === undefined
      ? rec.titleEn : this.#plain(body.titleEn, 2, 160);
    const valueLabel = this.#valueLabel(body.valueLabel,
      rec.valueLabel);
    let ownerId = rec.ownerId;
    if (body.ownerId !== undefined) {
      if (actor.role !== "team_lead") fail("FORBIDDEN", 403);
      ownerId = this.#memberId(body.ownerId);
    }
    const stage = body.stage === undefined ? rec.stage : body.stage;
    if (!DEAL_STAGES.includes(stage)) fail("VALIDATION");
    let outcomeNote = rec.outcomeNote;
    let historyReason = null;
    if (stage !== rec.stage) {
      const from = DEAL_STAGES.indexOf(rec.stage);
      const to = DEAL_STAGES.indexOf(stage);
      if (TERMINAL_STAGES.includes(rec.stage)
        && !TERMINAL_STAGES.includes(stage)) {
        // শেষ ধাপ আবার খোলা শুধু দলনেতা, কারণসহ।
        if (actor.role !== "team_lead") fail("FORBIDDEN", 403);
        historyReason = this.#reason(body);
        outcomeNote = null;
      } else if (TERMINAL_STAGES.includes(stage)) {
        if (!isText(body.outcomeNote, 3, 500))
          fail("OUTCOME_REQUIRED", 422);
        outcomeNote = this.#plain(body.outcomeNote, 3, 500);
        historyReason = body.reason === undefined
          ? null : this.#reason(body);
      } else if (to < from) {
        // ধাপ পেছনে নেওয়ার হিসাব কারণসহ ইতিহাসে থাকে।
        historyReason = this.#reason(body);
      } else if (body.reason !== undefined) {
        historyReason = this.#reason(body);
      }
    }
    const changed = stage !== rec.stage || titleBn !== rec.titleBn
      || titleEn !== rec.titleEn || valueLabel !== rec.valueLabel
      || ownerId !== rec.ownerId;
    if (!changed) return this.#dealView(rec, true);
    if (stage !== rec.stage) {
      rec.history.push({ seq: rec.history.length + 1,
        fromStage: rec.stage, toStage: stage,
        actorId: actor.actorId, reason: historyReason });
      rec.stage = stage;
    }
    rec.titleBn = titleBn; rec.titleEn = titleEn;
    rec.valueLabel = valueLabel; rec.ownerId = ownerId;
    rec.outcomeNote = outcomeNote;
    rec.revision += 1;
    this.#audit(actor, "deal_update", rec.id);
    return this.#dealView(rec, true);
  }

  // ---- নোট ----
  #noteView(rec) {
    return { id: rec.id, contactId: rec.contactId,
      authorId: rec.authorId, text: rec.text,
      visibility: rec.visibility, revision: rec.revision };
  }
  createNote(actor, contactId, body) {
    this.#role(actor, "team_lead", "sales_member");
    this.#writable();
    this.#body(body, ["id", "text", "visibility"]);
    const contact = this.#contactVisible(actor,
      this.#rec(this.contacts, actor, contactId));
    if (contact.status !== "active") fail("NOT_FOUND", 404);
    const id = this.#id(body.id);
    if (!isText(body.text, 2, 2000)) fail("VALIDATION");
    if (MARKUP_RE.test(body.text)) fail("PLAIN_TEXT_ONLY", 422);
    if (EMAIL_IN_TEXT_RE.test(body.text)
      || PHONE_IN_TEXT_RE.test(body.text)
      || SECRET_RE.test(body.text)) fail("PERSONAL_DATA", 422);
    const text = body.text.trim();
    const visibility = body.visibility === undefined
      ? "team" : body.visibility;
    if (!NOTE_VISIBILITIES.includes(visibility)) fail("VALIDATION");
    const existing = this.notes.get(`${actor.tenantId}\0${id}`);
    if (existing) {
      const same = existing.contactId === contact.id
        && existing.authorId === actor.actorId
        && existing.text === text
        && existing.visibility === visibility;
      if (same) return this.#noteView(existing);
      fail("NOTE_EXISTS", 409);
    }
    const mine = this.#mine(this.notes, actor)
      .filter((n) => n.contactId === contact.id);
    if (mine.length >= this.maxNotesPerContact)
      fail("LIMIT_REACHED", 429);
    const rec = { tenantId: actor.tenantId, id,
      contactId: contact.id, authorId: actor.actorId, text,
      visibility, revision: 1 };
    this.notes.set(`${actor.tenantId}\0${id}`, rec);
    this.#audit(actor, "note_create", id);
    return this.#noteView(rec);
  }
  listNotes(actor, contactId) {
    this.#role(actor, "team_lead", "sales_member", "observer",
      "data_admin");
    const contact = this.#contactVisible(actor,
      this.#rec(this.contacts, actor, contactId));
    const rows = this.#mine(this.notes, actor)
      .filter((n) => n.contactId === contact.id)
      .filter((n) => n.visibility === "team"
        || n.authorId === actor.actorId)
      .sort((a, b) => a.id.localeCompare(b.id));
    return { notes: rows.map((n) => this.#noteView(n)),
      noteCount: rows.length, auditChain: false };
  }
  deleteNote(actor, id, body = {}) {
    // নিজের নোট মোছা প্রত্যাহারের মতো: কিল-সুইচে আটকায় না।
    this.#role(actor, "team_lead", "sales_member");
    this.#body(body, ["reason"]);
    const rec = this.#rec(this.notes, actor, id);
    if (rec.authorId !== actor.actorId
      && actor.role !== "team_lead") fail("NOT_FOUND", 404);
    this.notes.delete(`${actor.tenantId}\0${rec.id}`);
    this.#audit(actor, "note_delete", rec.id);
    return { id: rec.id, deleted: true, auditChain: false };
  }

  // ---- অনুসরণের কাজ ----
  #taskView(rec) {
    return { id: rec.id, contactId: rec.contactId,
      titleBn: rec.titleBn, titleEn: rec.titleEn,
      assigneeId: rec.assigneeId, dueLabel: rec.dueLabel,
      status: rec.status, revision: rec.revision };
  }
  createTask(actor, body) {
    this.#role(actor, "team_lead", "sales_member");
    this.#writable();
    this.#body(body, ["id", "contactId", "titleBn", "titleEn",
      "assigneeId", "dueLabel"]);
    const id = this.#id(body.id);
    const contactId = this.#id(body.contactId);
    const titleBn = this.#plain(body.titleBn, 2, 160);
    const titleEn = this.#plain(body.titleEn, 2, 160);
    const assigneeId = body.assigneeId === undefined
      ? actor.actorId : this.#memberId(body.assigneeId);
    if (actor.role === "sales_member"
      && assigneeId !== actor.actorId) fail("FORBIDDEN", 403);
    let dueLabel = null;
    if (body.dueLabel !== undefined && body.dueLabel !== null) {
      dueLabel = this.#plain(body.dueLabel, 2, 80);
      if (DATE_RE.test(dueLabel)) fail("VALIDATION");
    }
    const contact = this.#contactVisible(actor,
      this.#rec(this.contacts, actor, contactId));
    if (contact.status !== "active") fail("NOT_FOUND", 404);
    const existing = this.tasks.get(`${actor.tenantId}\0${id}`);
    if (existing) {
      const same = existing.contactId === contactId
        && existing.titleBn === titleBn
        && existing.titleEn === titleEn
        && existing.assigneeId === assigneeId
        && existing.dueLabel === dueLabel;
      if (same) return this.#taskView(existing);
      fail("TASK_EXISTS", 409);
    }
    if (this.#mine(this.tasks, actor).length
      >= this.maxTasksPerTenant) fail("LIMIT_REACHED", 429);
    const rec = { tenantId: actor.tenantId, id, contactId, titleBn,
      titleEn, assigneeId, dueLabel, status: "open", revision: 1 };
    this.tasks.set(`${actor.tenantId}\0${id}`, rec);
    this.#audit(actor, "task_create", id);
    return this.#taskView(rec);
  }
  listTasks(actor, query = {}) {
    this.#role(actor, "team_lead", "sales_member", "observer",
      "data_admin");
    const limit = this.#limit(query.limit);
    if (query.status !== undefined
      && !TASK_STATES.includes(query.status)) fail("VALIDATION");
    const rows = this.#mine(this.tasks, actor)
      .filter((r) => !query.status || r.status === query.status)
      .filter((r) => !query.assigneeId
        || r.assigneeId === query.assigneeId)
      .filter((r) => !query.contactId
        || r.contactId === query.contactId)
      .sort((a, b) => TASK_STATES.indexOf(a.status)
          - TASK_STATES.indexOf(b.status)
        || a.id.localeCompare(b.id));
    return { tasks: rows.slice(0, limit)
        .map((r) => this.#taskView(r)),
      taskCount: rows.length, auditChain: false };
  }
  updateTask(actor, id, body) {
    this.#role(actor, "team_lead", "sales_member");
    this.#body(body, ["status", "assigneeId", "reason",
      "expectedRevision"]);
    const rec = this.#rec(this.tasks, actor, id);
    const own = rec.assigneeId === actor.actorId;
    if (!own && actor.role !== "team_lead") fail("FORBIDDEN", 403);
    this.#expectedRevision(body, rec);
    const status = body.status === undefined
      ? rec.status : body.status;
    if (!TASK_STATES.includes(status)) fail("VALIDATION");
    let assigneeId = rec.assigneeId;
    if (body.assigneeId !== undefined) {
      if (actor.role !== "team_lead") fail("FORBIDDEN", 403);
      assigneeId = this.#memberId(body.assigneeId);
    }
    const cancelling = status === "cancelled"
      && rec.status !== "cancelled" && assigneeId === rec.assigneeId;
    // কাজ বাতিল প্রত্যাহারের মতো চলে; বাকি বদল কিল-সুইচে আটকায়।
    if (!cancelling) this.#writable();
    if (rec.status !== "open" && status === "open"
      && actor.role !== "team_lead" && !own) fail("FORBIDDEN", 403);
    if (status === rec.status && assigneeId === rec.assigneeId)
      return this.#taskView(rec);
    rec.status = status; rec.assigneeId = assigneeId;
    rec.revision += 1;
    this.#audit(actor, assigneeId !== undefined
      && body.assigneeId !== undefined
      ? "task_reassign" : "task_update", rec.id);
    return this.#taskView(rec);
  }
  orphanTasks(actor, body = {}) {
    // দায়িত্বপ্রাপ্ত চলে গেলে: হোস্টের সক্রিয় সদস্য-তালিকার বাইরে
    // থাকা খোলা কাজের তালিকা, যাতে দলনেতা পুনঃবণ্টন করতে পারে।
    this.#role(actor, "team_lead", "data_admin");
    this.#body(body, ["activeMemberIds"]);
    if (!Array.isArray(body.activeMemberIds)
      || body.activeMemberIds.length > 1000
      || body.activeMemberIds.some((v) =>
        typeof v !== "string" || !ID_RE.test(v))) fail("VALIDATION");
    const active = new Set(body.activeMemberIds);
    const rows = this.#mine(this.tasks, actor)
      .filter((t) => t.status === "open"
        && !active.has(t.assigneeId))
      .sort((a, b) => a.id.localeCompare(b.id));
    return { tasks: rows.map((t) => this.#taskView(t)),
      taskCount: rows.length, auditChain: false };
  }

  // ---- বার্তা ও স্মরণ ----
  #messageView(rec) {
    return { id: rec.id, kind: rec.kind, contactId: rec.contactId,
      taskId: rec.taskId, actorId: rec.actorId,
      channel: rec.channel, templateRef: rec.templateRef,
      status: rec.status, reasonCode: rec.reasonCode,
      messageRef: rec.messageRef };
  }
  async #dispatch(actor, { kind, contactId = null, taskId = null,
    assigneeId = null, channel, templateRef }) {
    const attempts = this.messages.filter((m) =>
      m.tenantId === actor.tenantId
      && m.actorId === actor.actorId).length;
    if (attempts >= this.maxMessagesPerActor)
      fail("LIMIT_REACHED", 429);
    const rec = { id: `msg-${++this.messageSeq}`,
      tenantId: actor.tenantId, kind, contactId, taskId,
      actorId: actor.actorId, channel, templateRef,
      status: "not_sent", reasonCode: "port_unbound",
      messageRef: null };
    if (this.notificationPortBound()) {
      try {
        const res = await this.notificationPort({
          tenantId: actor.tenantId, kind, contactId, taskId,
          assigneeId, channel, templateRef });
        const targetOk = contactId
          ? res?.contactId === contactId
          : res?.taskId === taskId;
        if (res?.sent === true && res.tenantId === actor.tenantId
          && targetOk && typeof res.messageRef === "string"
          && REF_RE.test(res.messageRef)) {
          rec.status = "sent"; rec.reasonCode = null;
          rec.messageRef = res.messageRef;
        } else rec.reasonCode = "port_mismatch";
      } catch { rec.reasonCode = "port_failed"; }
    }
    this.messages.push(rec);
    this.#audit(actor, kind === "task_reminder"
      ? "task_remind" : "contact_message",
      contactId ?? taskId, rec.status);
    return { ...this.#messageView(rec), auditChain: false };
  }
  async sendMessage(actor, contactId, body = {}) {
    this.#role(actor, "team_lead", "sales_member");
    this.#writable();
    this.#body(body, ["templateRef", "channel"]);
    const contact = this.#contactVisible(actor,
      this.#rec(this.contacts, actor, contactId));
    if (contact.status !== "active") fail("NOT_FOUND", 404);
    if (typeof body.templateRef !== "string"
      || !REF_RE.test(body.templateRef)) fail("VALIDATION");
    const channel = body.channel === undefined
      ? "in_app" : body.channel;
    if (!MESSAGE_CHANNELS.includes(channel)) fail("VALIDATION");
    if (contact.consentStatus !== "granted") {
      // সম্মতি ছাড়া বার্তা পোর্ট পর্যন্ত যায় না; চেষ্টা খাতায় ওঠে।
      this.messages.push({ id: `msg-${++this.messageSeq}`,
        tenantId: actor.tenantId, kind: "contact_message",
        contactId: contact.id, taskId: null,
        actorId: actor.actorId, channel,
        templateRef: body.templateRef, status: "not_sent",
        reasonCode: "consent_required", messageRef: null });
      this.#audit(actor, "contact_message", contact.id, "not_sent");
      fail("CONSENT_REQUIRED", 422);
    }
    return this.#dispatch(actor, { kind: "contact_message",
      contactId: contact.id, channel,
      templateRef: body.templateRef });
  }
  async remindTask(actor, taskId, body = {}) {
    this.#role(actor, "team_lead", "sales_member");
    this.#writable();
    this.#body(body, ["templateRef"]);
    const task = this.#rec(this.tasks, actor, taskId);
    if (task.assigneeId !== actor.actorId
      && actor.role !== "team_lead") fail("FORBIDDEN", 403);
    if (task.status !== "open") fail("INVALID_STATE", 409);
    const templateRef = body.templateRef === undefined
      ? "crm:task-reminder" : body.templateRef;
    if (typeof templateRef !== "string" || !REF_RE.test(templateRef))
      fail("VALIDATION");
    return this.#dispatch(actor, { kind: "task_reminder",
      taskId: task.id, assigneeId: task.assigneeId,
      channel: "in_app", templateRef });
  }
  listMessages(actor, query = {}) {
    this.#role(actor, "team_lead", "sales_member", "data_admin");
    const rows = this.messages
      .filter((m) => m.tenantId === actor.tenantId)
      .filter((m) => actor.role !== "sales_member"
        || m.actorId === actor.actorId)
      .filter((m) => !query.contactId
        || m.contactId === query.contactId);
    return { messages: rows.map((m) => this.#messageView(m)),
      messageCount: rows.length, auditChain: false };
  }

  screenData(actor) {
    const contacts = this.listContacts(actor, { limit: 100 });
    const deals = this.listDeals(actor, { limit: 100 });
    const tasks = this.listTasks(actor, { limit: 100 });
    const all = this.#mine(this.contacts, actor)
      .filter((r) => r.status === "active"
        || ["team_lead", "data_admin"].includes(actor.role));
    const byConsent = Object.fromEntries(CONSENT_STATES.map((s) =>
      [s, all.filter((r) => r.consentStatus === s).length]));
    return { role: actor.role, contacts: contacts.contacts,
      contactCount: contacts.contactCount, byConsent,
      deals: deals.deals, dealCount: deals.dealCount,
      byStage: deals.byStage, tasks: tasks.tasks,
      taskCount: tasks.taskCount,
      notificationPortBound: this.notificationPortBound(),
      writesFrozen: this.isFrozen(), auditChain: false };
  }
  auditTrail(actor) {
    this.#role(actor, "super_admin");
    return { auditChain: false, auditDropped: this.auditDropped,
      rows: this.audit.filter((r) => r.tenantId === actor.tenantId)
        .map((r) => ({ ...r })) };
  }
  stats(actor) {
    this.#role(actor, "super_admin");
    const contacts = this.#mine(this.contacts, actor);
    const deals = this.#mine(this.deals, actor);
    const tasks = this.#mine(this.tasks, actor);
    const by = (rows, key, states) => Object.fromEntries(
      states.map((s) => [s,
        rows.filter((r) => r[key] === s).length]));
    const messages = this.messages
      .filter((m) => m.tenantId === actor.tenantId);
    return { customers: 0, revenue: 0, pilot: 0, auditChain: false,
      contacts: contacts.length,
      contactsByCategory: by(contacts, "category",
        CONTACT_CATEGORIES),
      contactsByConsent: by(contacts, "consentStatus",
        CONSENT_STATES),
      contactsByStatus: by(contacts, "status", CONTACT_STATES),
      deals: deals.length,
      dealsByStage: by(deals, "stage", DEAL_STAGES),
      tasks: tasks.length,
      tasksByStatus: by(tasks, "status", TASK_STATES),
      notes: this.#mine(this.notes, actor).length,
      messagesSent: messages.filter((m) =>
        m.status === "sent").length,
      messagesNotSent: messages.filter((m) =>
        m.status === "not_sent").length,
      exports: this.exports.filter((x) =>
        x.tenantId === actor.tenantId).length,
      notificationPortBound: this.notificationPortBound(),
      writesFrozen: this.isFrozen() };
  }
}
