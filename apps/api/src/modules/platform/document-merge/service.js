// ধাপ ৮৪৬–৮৫০ নথি মিলন মূল প্রবাহ। স্মৃতিভিত্তিক রেফারেন্স সেবা:
// উৎপাদনে Map-এর জায়গায় টেবিল বসবে, অবস্থা-যন্ত্র ও অনুমতির
// নিয়মই চুক্তি। মূল নীতি: ছাঁচে স্ক্রিপ্ট বা বাইরের লিংক নয়;
// মিলনে শুধু নিজের বা নিজ ভাড়াটের তথ্য, অন্যের তথ্য ঢোকে না;
// তথ্য/render/সংরক্ষণ পোর্ট অসংযুক্ত হলে সৎ pending/503 —
// ভুয়া নথি বা ভুয়া নামানোর লিংক কখনো নয়। নথি সফল মানে
// render ও সংরক্ষণ দুটোই প্রমাণিত এবং নামানোয় হ্যাশ মিলেছে।
import { createHash } from "node:crypto";
import { fail } from "./errors.js";

// ভূমিকা ভাড়াটে-সদস্যপদ থেকে (member/tenant_admin/
// readonly_member); কর্মী ভূমিকা (ops_observer/super_admin) শুধু
// staffGrant === true বাঁধা থাকলেই কার্যকর, নইলে denied।
// কর্মীরা ছাঁচ/নথি বানাতে বা নামাতে পারেন না — পর্যবেক্ষণ,
// অডিট ও (super_admin) প্রত্যাহারই তাঁদের কাজ।
export const MERGE_ROLES = Object.freeze([
  "member", "tenant_admin", "readonly_member",
  "ops_observer", "super_admin",
]);
export const STAFF_ROLES = Object.freeze(["ops_observer", "super_admin"]);
export const MERGE_STATES = Object.freeze([
  "pending", "processing", "ready", "failed",
  "expired", "revoked", "deletion_pending",
]);
export const MERGE_FORMATS = Object.freeze(["txt", "html", "pdf"]);
export const SUBJECT_TYPES = Object.freeze(["personal", "tenant"]);
export const TEMPLATE_STATES = Object.freeze(["active", "archived"]);

const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "role", "staffGrant", "isAdmin", "superAdmin", "status", "state",
  "subjectId", "ownerId", "requestedBy", "createdBy", "downloadUrl",
  "storageRef", "contentHash", "hash", "recordCount", "sizeBytes",
  "auditChain", "writesEnabled", "killSwitch", "dataBound",
  "renderBound", "storageBound", "excludedOtherRecordCount",
  "incompleteRecordCount", "sensitiveFieldCount", "onBehalfOf",
  "jobId", "fields", "records", "values"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/;
const FIELD_RE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const PLACEHOLDER_RE = /\{\{\s*([A-Za-z][A-Za-z0-9_]{0,63})\s*\}\}/g;
// ছাঁচে স্ক্রিপ্ট, ঘটনা-হ্যান্ডলার, বাইরের লিংক/সম্পদ, ফর্ম,
// iframe/object/embed/link/meta/base, javascript:/data: ঠিকানা,
// CSS আমদানি — কোনোটিই নয়।
const UNSAFE_TEMPLATE_RE = new RegExp([
  "<\\s*(script|iframe|object|embed|form|link|meta|base|title|",
  "frame|frameset|applet|audio|video|source|track|img|a)\\b",
  "|\\bon[a-z]+\\s*=", "|\\b(href|src|action|formaction|poster|",
  "background|cite|data)\\s*=", "|javascript\\s*:", "|vbscript\\s*:",
  "|data\\s*:\\s*text/html", "|https?\\s*:", "|//[A-Za-z0-9]",
  "|\\bwww\\.[A-Za-z0-9]", "|@import\\b", "|url\\s*\\(",
  "|expression\\s*\\(", "|<!--", "|<!DOCTYPE", "|<\\?",
].join(""), "i");
const SECRET_VALUE_RE =
  /(password\s*[:=]|passwd\s*[:=]|api[_-]?key\s*[:=]|bearer\s+[A-Za-z0-9]|private[_-]?key|-----BEGIN|token\s*[:=])/i;
const DROP_PARTS = ["password", "passwd", "token", "secret", "apikey",
  "privatekey", "otp", "session", "cookie", "authorization",
  "recoverycode", "cvv", "cardnumber", "bankaccount", "credential"];
const normKey = (k) => String(k).toLowerCase().replace(/[^a-z0-9]/g, "");
const isSensitiveField = (k) =>
  DROP_PARTS.some((p) => normKey(k).includes(p));
const isText = (v, min, max) =>
  typeof v === "string" && v.trim().length >= min && v.length <= max
  && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(v);
const digest = (v) => createHash("sha256")
  .update(typeof v === "string" ? v : JSON.stringify(v)).digest("hex");
export const escapeHtmlValue = (v) => String(v)
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;").replaceAll('"', "&quot;")
  .replaceAll("'", "&#39;");

// ছাঁচ যাচাই: অনিরাপদ অংশ বা ভাঙা স্থানধারক থাকলে প্রত্যাখ্যান।
// ফেরত দেয় ক্রম-রক্ষিত অনন্য ক্ষেত্রের তালিকা।
export function validateTemplateBody(body, maxFields = 50) {
  if (!isText(body, 1, 20000)) fail("VALIDATION");
  if (UNSAFE_TEMPLATE_RE.test(body)) fail("TEMPLATE_UNSAFE");
  const fields = [];
  for (const m of body.matchAll(PLACEHOLDER_RE))
    if (!fields.includes(m[1])) fields.push(m[1]);
  const rest = body.replace(PLACEHOLDER_RE, "");
  if (rest.includes("{{") || rest.includes("}}")) fail("VALIDATION");
  if (fields.length === 0 || fields.length > maxFields)
    fail("VALIDATION");
  if (fields.some((f) => !FIELD_RE.test(f))) fail("VALIDATION");
  if (fields.some(isSensitiveField)) fail("TEMPLATE_UNSAFE");
  return fields;
}

export class DocumentMergeService {
  // পোর্ট চুক্তি (হোস্ট বাঁধবে; অসংযুক্ত = সৎ pending/503):
  // dataPort: async ({tenantId, subjectType, subjectId, templateId,
  //   fields}) => {records: [{tenantId, ownerId, fields}]} — প্রতিটি
  //   রেকর্ডে ভাড়াটে/মালিকের চিহ্ন থাকতেই হবে; অন্যের, চিহ্নহীন
  //   বা অসম্পূর্ণ রেকর্ড সেবা নিজেই বাদ দিয়ে গোনে।
  // renderPort: async ({tenantId, jobId, format, mergedContent,
  //   recordCount}) => {content, sizeBytes} — আকার অমিলে ব্যর্থ।
  // storagePort: {put, get, delete} — get-এর বিষয়বস্তুর হ্যাশ
  //   সংরক্ষিত হ্যাশের সঙ্গে মিললেই নামানো; লিংক কখনো বানানো নয়।
  // clock: হোস্টের যৌক্তিক টিক; মেয়াদের সময়-প্রতিশ্রুতি নেই।
  constructor({ writesEnabled = true, killSwitch = null,
    dataPort = null, renderPort = null, storagePort = null,
    clock = () => Date.now(), expiryWindowTicks = 86400000,
    portTimeoutMs = 30000, maxTemplatesPerTenant = 200,
    maxJobsPerTenant = 1000, maxActivePerRequester = 3,
    maxRecords = 1000, maxContentBytes = 5000000,
    maxAttempts = 3, maxAuditRows = 5000 } = {}) {
    this.writesEnabled = writesEnabled;
    this.killSwitch = killSwitch;
    this.dataPort = dataPort;
    this.renderPort = renderPort;
    this.storagePort = storagePort;
    this.clock = clock;
    this.expiryWindowTicks = expiryWindowTicks;
    this.portTimeoutMs = portTimeoutMs;
    this.maxTemplatesPerTenant = maxTemplatesPerTenant;
    this.maxJobsPerTenant = maxJobsPerTenant;
    this.maxActivePerRequester = maxActivePerRequester;
    this.maxRecords = maxRecords;
    this.maxContentBytes = maxContentBytes;
    this.maxAttempts = maxAttempts;
    this.maxAuditRows = maxAuditRows;
    this.templates = new Map();
    this.jobs = new Map();
    this.byRequestKey = new Map();
    this.audit = []; this.auditDropped = 0; this.seq = 0;
    this.templateSeq = 0; this.jobSeq = 0;
  }
  dataBound() { return typeof this.dataPort === "function"; }
  renderBound() { return typeof this.renderPort === "function"; }
  storageBound() {
    return !!this.storagePort
      && typeof this.storagePort.put === "function"
      && typeof this.storagePort.get === "function"
      && typeof this.storagePort.delete === "function";
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !MERGE_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
    return actor;
  }
  #isStaff(actor) {
    return STAFF_ROLES.includes(actor.role)
      && actor.staffGrant === true;
  }
  #staff(actor, ...roles) {
    this.#actor(actor);
    if (!this.#isStaff(actor) || !roles.includes(actor.role))
      fail("FORBIDDEN", 403);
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
      try { return this.killSwitch.isEnabled("document_merge") === false; }
      catch { return true; }
    }
    return false;
  }
  #writable() { if (this.#frozen()) fail("MODULE_DISABLED", 503); }
  isFrozen() { return this.#frozen(); }
  #audit(actor, action, targetId, outcome = "ok") {
    // অডিটে ছাঁচের দেহ, মান, বিষয়বস্তু বা সংরক্ষণ-সূত্র থাকে না।
    this.audit.push({ seq: ++this.seq, tenantId: actor.tenantId,
      actorId: actor.actorId, role: actor.role, action, targetId,
      outcome });
    if (this.audit.length > this.maxAuditRows) {
      const removed = this.audit.length - this.maxAuditRows;
      this.audit.splice(0, removed); this.auditDropped += removed;
    }
  }

  // ---- ছাঁচ: অপরিবর্তনীয়; বদল মানে নতুন ছাঁচ, পুরোনো সংরক্ষণ ----
  #templateVisible(actor, rec) {
    if (!rec || rec.tenantId !== actor.tenantId) return false;
    if (rec.createdBy === actor.actorId) return true;
    if (rec.subjectType === "tenant") return true;
    if (this.#isStaff(actor)) return true;
    return false;
  }
  #template(actor, templateId) {
    const rec = typeof templateId === "string"
      ? this.templates.get(`${actor.tenantId}\0${templateId}`)
      : undefined;
    if (!this.#templateVisible(actor, rec)) fail("NOT_FOUND", 404);
    return rec;
  }
  #templateView(actor, rec) {
    return {
      templateId: rec.templateId, name: rec.name,
      subjectType: rec.subjectType, status: rec.status,
      fields: [...rec.fields], createdBy: rec.createdBy,
      // কর্মীরা মেটাডেটা দেখেন, ছাঁচের দেহ নয়।
      body: this.#isStaff(actor) ? null : rec.body,
      revision: rec.revision, auditChain: false,
    };
  }
  createTemplate(actor, body = {}) {
    this.#actor(actor);
    this.#body(body, ["name", "subjectType", "body"]);
    this.#writable();
    if (STAFF_ROLES.includes(actor.role)
      || actor.role === "readonly_member") fail("FORBIDDEN", 403);
    if (!SUBJECT_TYPES.includes(body.subjectType)) fail("VALIDATION");
    if (body.subjectType === "tenant"
      && actor.role !== "tenant_admin") fail("FORBIDDEN", 403);
    if (!isText(body.name, 1, 200)) fail("VALIDATION");
    const fields = validateTemplateBody(body.body);
    const own = [...this.templates.values()]
      .filter((t) => t.tenantId === actor.tenantId);
    if (own.length >= this.maxTemplatesPerTenant)
      fail("LIMIT_REACHED", 409);
    const rec = {
      tenantId: actor.tenantId,
      templateId: `tpl-${++this.templateSeq}`,
      name: body.name.trim(), subjectType: body.subjectType,
      body: body.body, fields, createdBy: actor.actorId,
      status: "active", revision: 1,
    };
    this.templates.set(`${actor.tenantId}\0${rec.templateId}`, rec);
    this.#audit(actor, "document_merge.template_created",
      rec.templateId);
    return this.#templateView(actor, rec);
  }
  listTemplates(actor) {
    this.#actor(actor);
    const list = [...this.templates.values()]
      .filter((t) => this.#templateVisible(actor, t))
      .sort((a, b) => a.templateId.localeCompare(b.templateId,
        undefined, { numeric: true }))
      .map((t) => this.#templateView(actor, t));
    return { templates: list, total: list.length, auditChain: false };
  }
  getTemplate(actor, templateId) {
    this.#actor(actor);
    return this.#templateView(actor, this.#template(actor, templateId));
  }
  archiveTemplate(actor, templateId, body = {}) {
    this.#actor(actor);
    this.#body(body, ["reason", "expectedRevision"]);
    if (STAFF_ROLES.includes(actor.role) && !this.#isStaff(actor))
      fail("FORBIDDEN", 403);
    const rec = this.#template(actor, templateId);
    const ownArchive = rec.createdBy === actor.actorId;
    const adminArchive = actor.role === "tenant_admin"
      && rec.subjectType === "tenant";
    const staffArchive = actor.role === "super_admin"
      && this.#isStaff(actor);
    if (!ownArchive && !adminArchive && !staffArchive)
      fail("FORBIDDEN", 403);
    if (!ownArchive && !isText(body.reason, 3, 500))
      fail("REASON_REQUIRED");
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    if (rec.status === "archived")
      return { ...this.#templateView(actor, rec), alreadyArchived: true };
    // কিল-সুইচে নতুন কাজ বন্ধ, সংরক্ষণ (প্রত্যাহার) বন্ধ নয়।
    rec.status = "archived"; rec.revision++;
    this.#audit(actor, "document_merge.template_archived",
      rec.templateId);
    return { ...this.#templateView(actor, rec), alreadyArchived: false };
  }

  // ---- নথির কাজ: ছাঁচের স্ন্যাপশট বাঁধা, বিষয় দেহ থেকে নয় ----
  #jobVisible(actor, rec) {
    if (!rec || rec.tenantId !== actor.tenantId) return false;
    if (rec.requestedBy === actor.actorId) return true;
    if (actor.role === "tenant_admin"
      && rec.subjectType === "tenant") return true;
    if (this.#isStaff(actor)) return true;
    return false;
  }
  #job(actor, jobId) {
    const rec = typeof jobId === "string"
      ? this.jobs.get(`${actor.tenantId}\0${jobId}`) : undefined;
    if (!this.#jobVisible(actor, rec)) fail("NOT_FOUND", 404);
    this.#expireIfDue(rec);
    return rec;
  }
  #expireIfDue(rec) {
    if (rec.status === "ready" && rec.expiryTick !== null
      && this.clock() > rec.expiryTick) {
      rec.status = "expired";
      rec.deletionState = rec.storageRef ? "pending" : "not_needed";
      rec.revision++;
    }
  }
  #pendingReason() {
    const missing = [];
    if (!this.dataBound()) missing.push("data");
    if (!this.renderBound()) missing.push("render");
    if (!this.storageBound()) missing.push("storage");
    return missing.length ? `${missing.join("_and_")}_unbound` : null;
  }
  #jobView(actor, rec) {
    return {
      jobId: rec.jobId, templateId: rec.templateId,
      templateName: rec.templateName,
      subjectType: rec.subjectType, format: rec.format,
      status: rec.status, requestedBy: rec.requestedBy,
      fields: [...rec.fields],
      pendingReason: rec.status === "pending"
        ? this.#pendingReason() : null,
      failureReason: rec.failureReason,
      recordCount: rec.recordCount,
      excludedOtherRecordCount: rec.excludedOtherRecordCount,
      incompleteRecordCount: rec.incompleteRecordCount,
      sensitiveFieldCount: rec.sensitiveFieldCount,
      sizeBytes: rec.sizeBytes, contentHash: rec.contentHash,
      deletionState: rec.deletionState, attempts: rec.attempts,
      downloadCount: rec.downloadCount,
      // নামানো শুধু অনুরোধকারীর, নথি প্রস্তুত ও সংরক্ষণ বাঁধা হলে।
      downloadAvailable: rec.status === "ready"
        && rec.requestedBy === actor.actorId
        && this.storageBound() && !this.#frozen(),
      dataBound: this.dataBound(), renderBound: this.renderBound(),
      storageBound: this.storageBound(),
      revision: rec.revision, auditChain: false,
    };
  }
  requestMerge(actor, body = {}) {
    this.#actor(actor);
    this.#body(body, ["templateId", "subjectType", "format",
      "clientRequestKey"]);
    this.#writable();
    if (STAFF_ROLES.includes(actor.role)
      || actor.role === "readonly_member") fail("FORBIDDEN", 403);
    if (!SUBJECT_TYPES.includes(body.subjectType)) fail("VALIDATION");
    if (body.subjectType === "tenant"
      && actor.role !== "tenant_admin") fail("FORBIDDEN", 403);
    if (!MERGE_FORMATS.includes(body.format)) fail("VALIDATION");
    if (!KEY_RE.test(body.clientRequestKey ?? "")) fail("VALIDATION");
    const tpl = this.#template(actor, body.templateId);
    // ব্যক্তিগত ছাঁচে ভাড়াটের তথ্য বা উল্টোটা মেশানো যাবে না;
    // ভাড়াটে ছাঁচ সদস্য নিজের ব্যক্তিগত তথ্যে ব্যবহার করতে পারে।
    if (tpl.subjectType === "personal"
      && body.subjectType === "tenant") fail("FORBIDDEN", 403);
    if (tpl.status === "archived") fail("TEMPLATE_ARCHIVED", 409);
    const payloadHash = digest({ templateId: tpl.templateId,
      templateRevision: tpl.revision,
      subjectType: body.subjectType, format: body.format });
    const keyId = `${actor.tenantId}\0${actor.actorId}\0`
      + body.clientRequestKey;
    const priorId = this.byRequestKey.get(keyId);
    if (priorId) {
      const prior = this.jobs.get(`${actor.tenantId}\0${priorId}`);
      if (prior.payloadHash !== payloadHash)
        fail("MERGE_CONFLICT", 409);
      this.#expireIfDue(prior);
      return { ...this.#jobView(actor, prior), alreadyRequested: true };
    }
    const own = [...this.jobs.values()]
      .filter((j) => j.tenantId === actor.tenantId);
    if (own.length >= this.maxJobsPerTenant) fail("LIMIT_REACHED", 409);
    const active = own.filter((j) => j.requestedBy === actor.actorId
      && ["pending", "processing", "ready"].includes(j.status)).length;
    if (active >= this.maxActivePerRequester)
      fail("LIMIT_REACHED", 409);
    const rec = {
      tenantId: actor.tenantId, jobId: `doc-${++this.jobSeq}`,
      templateId: tpl.templateId, templateName: tpl.name,
      // স্ন্যাপশট: পরে ছাঁচ সংরক্ষিত হলেও এই কাজের রূপ বদলায় না।
      templateBody: tpl.body, fields: [...tpl.fields],
      subjectType: body.subjectType,
      subjectId: body.subjectType === "personal"
        ? actor.actorId : actor.tenantId,
      format: body.format,
      clientRequestKey: body.clientRequestKey, payloadHash,
      requestedBy: actor.actorId, status: "pending",
      failureReason: null, recordCount: null,
      excludedOtherRecordCount: 0, incompleteRecordCount: 0,
      sensitiveFieldCount: 0, sizeBytes: null, contentHash: null,
      storageRef: null, expiryTick: null,
      deletionState: "not_needed", attempts: 0, downloadCount: 0,
      revision: 1,
    };
    this.jobs.set(`${actor.tenantId}\0${rec.jobId}`, rec);
    this.byRequestKey.set(keyId, rec.jobId);
    this.#audit(actor, "document_merge.requested", rec.jobId);
    return { ...this.#jobView(actor, rec), alreadyRequested: false };
  }
  listMerges(actor) {
    this.#actor(actor);
    const jobs = [...this.jobs.values()]
      .filter((j) => this.#jobVisible(actor, j))
      .sort((a, b) => a.jobId.localeCompare(b.jobId,
        undefined, { numeric: true }))
      .map((j) => { this.#expireIfDue(j); return this.#jobView(actor, j); });
    return { jobs, total: jobs.length,
      ready: jobs.filter((j) => j.status === "ready").length,
      pending: jobs.filter((j) => j.status === "pending").length,
      auditChain: false };
  }
  getMerge(actor, jobId) {
    this.#actor(actor);
    return this.#jobView(actor, this.#job(actor, jobId));
  }

  // ---- পেছনের কাজ: তথ্য ছাঁকনি, মিলন, render, সংরক্ষণ ----
  async #callPort(fn, arg) {
    let timer;
    try {
      return await Promise.race([
        Promise.resolve().then(() => fn(arg)),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("timeout")),
            this.portTimeoutMs);
        }),
      ]);
    } finally { clearTimeout(timer); }
  }
  // এক রেকর্ড মেলানো: সংবেদনশীল ক্ষেত্র বাদ ও গোনা; দরকারি
  // ক্ষেত্র অনুপস্থিত/অ-স্কেলার/গোপন-আকারের হলে রেকর্ড অসম্পূর্ণ।
  #mergeRecord(rec, fields, counter) {
    const values = {};
    for (const [k, v] of Object.entries(fields))
      if (isSensitiveField(k)) counter.count++;
    for (const f of rec.fields) {
      const v = fields[f];
      if (v === null || v === undefined
        || !["string", "number", "boolean"].includes(typeof v)
        || (typeof v === "string"
          && (v.length > 10000 || SECRET_VALUE_RE.test(v)
            || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(v))))
        return null;
      values[f] = rec.format === "html"
        ? escapeHtmlValue(v) : String(v);
    }
    return rec.templateBody.replace(PLACEHOLDER_RE,
      (_, f) => values[f]);
  }
  async processMerge(actor, jobId, body = {}) {
    this.#actor(actor);
    this.#body(body, ["expectedRevision"]);
    const rec = this.#job(actor, jobId);
    // প্রক্রিয়া শুধু অনুরোধকারীর; কর্মী অন্যের নথি বানান না।
    if (rec.requestedBy !== actor.actorId) fail("FORBIDDEN", 403);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    if (rec.status === "ready")
      return { ...this.#jobView(actor, rec), alreadyProcessed: true };
    if (rec.status === "processing")
      return { ...this.#jobView(actor, rec), alreadyProcessing: true };
    if (!["pending", "failed"].includes(rec.status))
      fail("INVALID_STATE", 409);
    this.#writable();
    if (!this.dataBound() || !this.renderBound()
      || !this.storageBound()) {
      // সৎ pending: পোর্ট বাঁধা না হলে নথি বানানোর ভান নয়।
      rec.status = "pending"; rec.revision++;
      this.#audit(actor, "document_merge.pending_port_unbound",
        rec.jobId, "pending");
      return { ...this.#jobView(actor, rec), alreadyProcessed: false };
    }
    if (rec.attempts >= this.maxAttempts) fail("LIMIT_REACHED", 409);
    rec.status = "processing"; rec.attempts++; rec.revision++;
    try {
      const collected = await this.#callPort(this.dataPort, {
        tenantId: rec.tenantId, subjectType: rec.subjectType,
        subjectId: rec.subjectId, templateId: rec.templateId,
        fields: [...rec.fields] });
      const raw = collected?.records;
      if (!Array.isArray(raw)) throw new Error("data_shape");
      if (raw.length > this.maxRecords) {
        rec.status = "failed"; rec.failureReason = "too_many_records";
        rec.revision++;
        this.#audit(actor, "document_merge.failed", rec.jobId, "failed");
        return { ...this.#jobView(actor, rec), alreadyProcessed: false };
      }
      const counter = { count: 0 };
      let excludedOther = 0, incomplete = 0;
      const sections = [];
      for (const r of raw) {
        // অন্যের/চিহ্নহীন রেকর্ড কখনো মিলনে ঢোকে না।
        const ownRecord = r && r.tenantId === rec.tenantId
          && (rec.subjectType === "tenant"
            || r.ownerId === rec.subjectId)
          && r.fields && typeof r.fields === "object"
          && !Array.isArray(r.fields);
        if (!ownRecord) { excludedOther++; continue; }
        const merged = this.#mergeRecord(rec, r.fields, counter);
        if (merged === null) { incomplete++; continue; }
        sections.push(merged);
      }
      rec.excludedOtherRecordCount = excludedOther;
      rec.incompleteRecordCount = incomplete;
      rec.sensitiveFieldCount = counter.count;
      if (sections.length === 0) {
        // নিজের সম্পূর্ণ তথ্য নেই — ভুয়া নথি নয়, সৎ ব্যর্থতা।
        rec.status = "failed"; rec.failureReason = "no_own_records";
        rec.revision++;
        this.#audit(actor, "document_merge.failed", rec.jobId, "failed");
        return { ...this.#jobView(actor, rec), alreadyProcessed: false };
      }
      const separator = rec.format === "html"
        ? "\n<hr>\n" : "\n\n---\n\n";
      const mergedContent = sections.join(separator);
      if (Buffer.byteLength(mergedContent, "utf8")
        > this.maxContentBytes) {
        rec.status = "failed"; rec.failureReason = "document_too_large";
        rec.revision++;
        this.#audit(actor, "document_merge.failed", rec.jobId, "failed");
        return { ...this.#jobView(actor, rec), alreadyProcessed: false };
      }
      const rendered = await this.#callPort(this.renderPort, {
        tenantId: rec.tenantId, jobId: rec.jobId,
        format: rec.format, mergedContent,
        recordCount: sections.length });
      if (!rendered || typeof rendered.content !== "string"
        || rendered.content.length === 0
        || rendered.sizeBytes
          !== Buffer.byteLength(rendered.content, "utf8")
        || rendered.sizeBytes > this.maxContentBytes)
        throw new Error("render_mismatch");
      const contentHash = digest(rendered.content);
      const stored = await this.#callPort(
        (arg) => this.storagePort.put(arg), {
          tenantId: rec.tenantId, jobId: rec.jobId,
          format: rec.format, content: rendered.content,
          contentHash, recordCount: sections.length });
      if (!stored || !isText(stored.storageRef, 3, 512)
        || stored.sizeBytes !== rendered.sizeBytes) {
        // অর্ধেক/অমিল সংরক্ষণ সফল নয়; মোছার চেষ্টা করে ব্যর্থ।
        if (stored?.storageRef) {
          try {
            await this.#callPort((arg) => this.storagePort.delete(arg),
              { tenantId: rec.tenantId, jobId: rec.jobId,
                storageRef: stored.storageRef });
          } catch { /* ব্যর্থ অবস্থাই সৎ উত্তর */ }
        }
        throw new Error("storage_mismatch");
      }
      rec.storageRef = stored.storageRef;
      rec.recordCount = sections.length;
      rec.sizeBytes = rendered.sizeBytes;
      rec.contentHash = contentHash;
      rec.failureReason = null; rec.status = "ready";
      rec.expiryTick = this.clock() + this.expiryWindowTicks;
      rec.deletionState = "none"; rec.revision++;
      this.#audit(actor, "document_merge.ready", rec.jobId);
      return { ...this.#jobView(actor, rec), alreadyProcessed: false };
    } catch {
      // মাঝপথে ব্যর্থতা: অর্ধেক নথি প্রস্তুত বলে দেখানো হয় না।
      if (rec.status === "processing") {
        rec.status = "failed";
        rec.failureReason = "processing_failed";
        rec.storageRef = null; rec.revision++;
      }
      this.#audit(actor, "document_merge.failed", rec.jobId, "failed");
      return { ...this.#jobView(actor, rec), alreadyProcessed: false };
    }
  }

  // ---- নামানো: লিংক নয়, হ্যাশ-যাচাই করা বিষয়বস্তু নিজে ----
  async downloadMerge(actor, jobId) {
    this.#actor(actor);
    const rec = this.#job(actor, jobId);
    if (rec.requestedBy !== actor.actorId) fail("NOT_FOUND", 404);
    this.#writable();
    if (rec.status === "expired") fail("DOCUMENT_EXPIRED", 410);
    if (rec.status !== "ready") fail("DOCUMENT_NOT_READY", 503);
    if (!this.storageBound()) fail("STORAGE_UNBOUND", 503);
    let got;
    try {
      got = await this.#callPort((arg) => this.storagePort.get(arg), {
        tenantId: rec.tenantId, jobId: rec.jobId,
        storageRef: rec.storageRef, requesterId: rec.requestedBy });
    } catch {
      this.#audit(actor, "document_merge.download_failed",
        rec.jobId, "failed");
      fail("DOWNLOAD_FAILED", 503);
    }
    if (!got || typeof got.content !== "string"
      || got.sizeBytes !== rec.sizeBytes
      || Buffer.byteLength(got.content, "utf8") !== rec.sizeBytes
      || digest(got.content) !== rec.contentHash) {
      this.#audit(actor, "document_merge.download_failed",
        rec.jobId, "failed");
      fail("DOWNLOAD_FAILED", 503);
    }
    rec.downloadCount++; rec.revision++;
    this.#audit(actor, "document_merge.downloaded", rec.jobId);
    return { jobId: rec.jobId, status: rec.status,
      format: rec.format, content: got.content,
      recordCount: rec.recordCount, sizeBytes: rec.sizeBytes,
      contentHash: rec.contentHash, auditChain: false };
  }

  // ---- প্রত্যাহার: কিল-সুইচেও চলবে; নামানো সঙ্গে সঙ্গে বন্ধ ----
  async #deleteStored(rec) {
    if (!rec.storageRef) return "not_needed";
    if (!this.storageBound()) return "pending";
    try {
      const result = await this.#callPort(
        (arg) => this.storagePort.delete(arg), {
          tenantId: rec.tenantId, jobId: rec.jobId,
          storageRef: rec.storageRef });
      if (result?.deleted === true) {
        rec.storageRef = null;
        return "confirmed";
      }
      return "pending";
    } catch { return "pending"; }
  }
  async revokeMerge(actor, jobId, body = {}) {
    this.#actor(actor);
    this.#body(body, ["reason", "expectedRevision"]);
    if (STAFF_ROLES.includes(actor.role) && !this.#isStaff(actor))
      fail("FORBIDDEN", 403);
    const rec = this.#job(actor, jobId);
    const ownRevoke = rec.requestedBy === actor.actorId;
    const adminRevoke = actor.role === "tenant_admin"
      && rec.subjectType === "tenant";
    const staffRevoke = actor.role === "super_admin"
      && this.#isStaff(actor);
    if (!ownRevoke && !adminRevoke && !staffRevoke)
      fail("FORBIDDEN", 403);
    if (!ownRevoke && !isText(body.reason, 3, 500))
      fail("REASON_REQUIRED");
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    if (rec.status === "revoked")
      return { ...this.#jobView(actor, rec), alreadyRevoked: true };
    if (rec.status === "processing") fail("INVALID_STATE", 409);
    rec.deletionState = await this.#deleteStored(rec);
    rec.status = rec.deletionState === "pending"
      ? "deletion_pending" : "revoked";
    rec.revision++;
    this.#audit(actor, "document_merge.revoked", rec.jobId,
      rec.deletionState === "pending" ? "deletion_pending" : "ok");
    return { ...this.#jobView(actor, rec), alreadyRevoked: false };
  }
  // হোস্ট কর্মীর কাজ: মেয়াদোত্তীর্ণ নথি মোছা; পথে প্রকাশিত নয়।
  async expireDue() {
    let expired = 0, deletionPending = 0;
    for (const rec of this.jobs.values()) {
      const before = rec.status;
      this.#expireIfDue(rec);
      if (rec.status === "expired"
        && rec.deletionState === "pending") {
        rec.deletionState = await this.#deleteStored(rec);
        if (rec.deletionState === "pending") deletionPending++;
        rec.revision++;
      }
      if (before !== "expired" && rec.status === "expired") expired++;
    }
    return { expired, deletionPending, auditChain: false };
  }

  screenData(actor, jobId = null) {
    this.#actor(actor);
    const templates = this.listTemplates(actor).templates;
    const list = this.listMerges(actor);
    const selected = jobId ? this.getMerge(actor, jobId)
      : (list.jobs[0] ?? null);
    return { role: actor.role, actorId: actor.actorId,
      isStaff: this.#isStaff(actor), templates,
      jobs: list.jobs, selected, formats: [...MERGE_FORMATS],
      writesFrozen: this.#frozen(), dataBound: this.dataBound(),
      renderBound: this.renderBound(),
      storageBound: this.storageBound(), auditChain: false };
  }
  auditTrail(actor) {
    this.#staff(actor, "super_admin");
    const entries = this.audit
      .filter((e) => e.tenantId === actor.tenantId);
    return { entries: structuredClone(entries),
      total: entries.length, auditDropped: this.auditDropped,
      auditChain: false };
  }
  stats(actor) {
    this.#staff(actor, "ops_observer", "super_admin");
    const ownJobs = [...this.jobs.values()]
      .filter((j) => j.tenantId === actor.tenantId);
    for (const j of ownJobs) this.#expireIfDue(j);
    const byStatus = {};
    for (const s of MERGE_STATES) byStatus[s] = 0;
    for (const j of ownJobs) byStatus[j.status]++;
    return {
      templates: [...this.templates.values()]
        .filter((t) => t.tenantId === actor.tenantId).length,
      jobs: ownJobs.length, byStatus,
      recordsMerged: ownJobs.reduce(
        (n, j) => n + (j.recordCount ?? 0), 0),
      excludedOtherRecords: ownJobs.reduce(
        (n, j) => n + j.excludedOtherRecordCount, 0),
      incompleteRecords: ownJobs.reduce(
        (n, j) => n + j.incompleteRecordCount, 0),
      dataBound: this.dataBound(), renderBound: this.renderBound(),
      storageBound: this.storageBound(),
      writesFrozen: this.#frozen(), auditChain: false,
      customers: 0, revenue: 0, pilot: 0 };
  }
}
