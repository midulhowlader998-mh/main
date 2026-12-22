// ধাপ ৮৭২–৮৭৫ ফর্ম নির্মাতা মূল প্রবাহ। স্মৃতিভিত্তিক রেফারেন্স সেবা:
// উৎপাদনে Map-এর জায়গায় টেবিল বসবে, অবস্থা-যন্ত্র ও অনুমতির নিয়মই
// চুক্তি। মূল নীতি: কোড না লিখে ফর্ম বানানো, প্রকাশ ও জমা নেওয়া যাবে,
// কিন্তু পেমেন্ট-কার্ড, পাসওয়ার্ড/টোকেন জাতীয় গোপন তথ্য বা শিশুর
// ব্যক্তিগত তথ্য সংগ্রহের ফর্ম বানানোই যাবে না। জমা সংরক্ষণের পোর্ট
// অসংযুক্ত/অস্বীকার হলে জমা pending-ই থাকে, সংরক্ষিত বলে দাবি নয়;
// বিজ্ঞপ্তি পোর্ট অসংযুক্ত হলে not_sent, ব্যর্থ হলে failed — জমা সফল
// বলে বিজ্ঞপ্তিও সফল দাবি কখনো নয়। সার্ভারই যাচাইয়ের শেষ কথা।
import { createHash } from "node:crypto";
import { fail, VALUE_ERROR_TEXT } from "./errors.js";

// ভূমিকা ভাড়াটে-সদস্যপদ থেকে: ভাড়াটে-অ্যাডমিন ও ফর্ম-সম্পাদক
// বানান/বদলান/প্রকাশ করেন, পূরণকারী প্রকাশিত ফর্মে জমা দেন,
// জমা-দর্শক জমা দেখেন/রপ্তানি করেন (সম্পাদক জমা দেখেন না —
// দায়িত্ব আলাদা), সদস্য শুধু প্রকাশিত ফর্ম পড়েন। কর্মী super_admin
// শুধু staffGrant বাঁধা থাকলে অডিট/পরিসংখ্যান/প্রত্যাহার, নইলে denied।
export const FORM_ROLES = Object.freeze([
  "tenant_admin", "form_editor", "form_filler",
  "submission_viewer", "member", "super_admin",
]);
export const STAFF_ROLES = Object.freeze(["super_admin"]);
export const FORM_TYPES = Object.freeze([
  "text", "long_text", "number", "date", "boolean",
  "choice", "multi_choice", "file",
]);
export const FORM_STATES = Object.freeze(
  ["draft", "published", "archived"]);
export const SUBMISSION_STATES = Object.freeze(["pending", "stored"]);
export const NOTIFICATION_STATES = Object.freeze(
  ["not_configured", "not_sent", "sent", "failed"]);
export const FORM_PATTERNS = Object.freeze(
  ["none", "slug", "email", "phone"]);
export const FORM_CLASSIFICATIONS = Object.freeze(
  ["standard", "personal"]);
export const VISIBILITY_OPERATORS = Object.freeze(
  ["equals", "not_equals", "in", "is_empty", "is_not_empty"]);
// ফাইলের অনুমোদিত ধরন বদ্ধ তালিকা: স্ক্রিপ্ট চালাতে পারে এমন
// svg/html/executable এখানে নেই, ফর্ম বানিয়ে যোগও করা যাবে না।
export const FILE_MIME_TYPES = Object.freeze([
  "application/pdf", "image/png", "image/jpeg", "image/webp",
  "text/plain",
]);

const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "role", "staffGrant", "isAdmin", "superAdmin", "status", "state",
  "revision", "createdBy", "storeRef", "notificationRef",
  "verificationRef", "auditChain", "writesEnabled", "killSwitch",
  "submissionPortBound", "notificationPortBound", "filePortBound",
  "script", "formula", "regex", "externalUrl", "webhookUrl",
  "defaultValue", "onBehalfOf", "submissionCount", "reviewStatus"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SLUG_RE = /^[a-z][a-z0-9-]{1,63}$/;
const KEY_RE = /^[a-z][a-z0-9_-]{1,63}$/;
const OPTION_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const FILE_REF_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{2,255}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MARKUP_RE = /<[^>]*>|javascript:|on\w+\s*=|https?:\/\/|www\./i;
const SECRET_VALUE_RE = /(password\s*[:=]|passwd\s*[:=]|api[_-]?key\s*[:=]|bearer\s+[A-Za-z0-9]|private[_-]?key|-----BEGIN|token\s*[:=])/i;
const isText = (v, min, max) =>
  typeof v === "string" && v.trim().length >= min && v.length <= max
  && !/[\u0000-\u001f]/.test(v);
const digest = (v) => createHash("sha256")
  .update(JSON.stringify(v)).digest("hex");
const isRealDate = (v) => {
  // ক্যালেন্ডারের হিসাব মাত্র; ঘড়ির সময় এখানে কোথাও নেই।
  if (typeof v !== "string" || !DATE_RE.test(v)) return false;
  const [y, m, d] = v.split("-").map(Number);
  if (m < 1 || m > 12 || d < 1) return false;
  const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30,
    31, 31, 30, 31, 30, 31];
  return d <= days[m - 1];
};
const segments = (v) => String(v ?? "").toLowerCase()
  .split(/[^a-z0-9]+/).filter(Boolean);
const joined = (v) => segments(v).join("");
// সংবেদনশীল সংগ্রহের বদ্ধ তালিকা (ফিল্ড নির্মাতার সীমাই): চাবি, ঠিকানা
// বা নামে এগুলো থাকলেই ফর্ম/ক্ষেত্র বানানো আটকায়; ধরন বদলে বা নাম
// ঘুরিয়ে এড়ানো যাবে না। কার্ড-তথ্যও এখানেই আটকায়।
const SENSITIVE_JOINED = ["password", "passwd", "token", "secret",
  "apikey", "privatekey", "credential", "nationalid", "passport",
  "biometric", "fingerprint", "bankaccount", "cardnumber",
  "creditcard", "debitcard", "sessionid", "cookie"];
const SENSITIVE_SEGMENTS = new Set(["otp", "pin", "cvv", "cvc", "nid"]);
const SENSITIVE_BN = ["পাসওয়ার্ড", "টোকেন", "গোপন চাবি", "ওটিপি",
  "কার্ড নম্বর"];
const CHILD_SEGMENTS = new Set(
  ["child", "children", "minor", "kid", "kids", "infant", "baby"]);
const CHILD_BN = ["শিশু", "অপ্রাপ্তবয়স্ক", "বাচ্চা"];
const CHILD_ATTRS = new Set(["name", "photo", "picture", "dob",
  "birth", "birthdate", "age", "school", "address", "phone",
  "email", "health", "gender", "location", "guardian"]);
const PERSONAL_SEGMENTS = new Set(["email", "phone", "mobile",
  "address", "dob", "birthdate"]);

export class FormBuilderService {
  // submissionStorePort: async ({tenantId, slug, submissionId,
  //   valuesDigest}) => {stored:true, submissionId, storeRef} —
  //   টেকসই সংরক্ষণের একমাত্র প্রমাণ। অসংযুক্ত/অস্বীকার/ব্যর্থ হলে
  //   জমা pending থাকে, stored দাবি হয় না। মান পোর্টে যায় না,
  //   শুধু সারসংক্ষেপ (digest) যায়।
  // notificationPort: async ({tenantId, slug, submissionId,
  //   notifyEmail}) => {sent:true, submissionId, notificationRef} —
  //   অসংযুক্ত হলে not_sent, ব্যর্থ/অস্বীকার হলে failed।
  // fileValidationPort: ফিল্ড নির্মাতার মতোই; অসংযুক্ত হলে ফাইলসহ
  //   জমা গ্রহণ হয় না।
  constructor({ writesEnabled = true, killSwitch = null,
    submissionStorePort = null, notificationPort = null,
    fileValidationPort = null, portTimeoutMs = 5000,
    maxFormsPerTenant = 200, maxFieldsPerForm = 100,
    maxOptions = 100, maxSubmissionsPerFiller = 20,
    maxAuditRows = 5000 } = {}) {
    this.writesEnabled = writesEnabled;
    this.killSwitch = killSwitch;
    this.submissionStorePort = submissionStorePort;
    this.notificationPort = notificationPort;
    this.fileValidationPort = fileValidationPort;
    this.portTimeoutMs = portTimeoutMs;
    this.maxFormsPerTenant = maxFormsPerTenant;
    this.maxFieldsPerForm = maxFieldsPerForm;
    this.maxOptions = maxOptions;
    this.maxSubmissionsPerFiller = maxSubmissionsPerFiller;
    this.maxAuditRows = maxAuditRows;
    this.forms = new Map(); // `${tenantId}\0${slug}`
    this.submissions = new Map(); // `${tenantId}\0${submissionId}`
    this.audit = []; this.auditDropped = 0;
    this.seq = 0; this.submissionSeq = 0;
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !FORM_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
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
      if (FORBIDDEN_BODY.includes(f) || !allowed.includes(f))
        fail("FORBIDDEN_FIELD");
    return body;
  }
  #frozen() {
    if (!this.writesEnabled) return true;
    if (this.killSwitch) {
      try { return this.killSwitch.isEnabled("form_builder") === false; }
      catch { return true; }
    }
    return false;
  }
  #writable() { if (this.#frozen()) fail("MODULE_DISABLED", 503); }
  isFrozen() { return this.#frozen(); }
  submissionPortBound() {
    return typeof this.submissionStorePort === "function";
  }
  notificationPortBound() {
    return typeof this.notificationPort === "function";
  }
  filePortBound() {
    return typeof this.fileValidationPort === "function";
  }
  #audit(actor, action, targetId, outcome = "ok") {
    // অডিটে ফর্মের ঠিকানা ও কাজ থাকে; জমা দেওয়া মান কখনো নয়।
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
    return value.trim();
  }
  #plainOrNull(value, max) {
    if (value === undefined || value === null) return null;
    return this.#plain(value, 1, max);
  }
  #key(tenantId, slug) { return `${tenantId}\0${slug}`; }
  #ownForms(actor) {
    return [...this.forms.values()]
      .filter((f) => f.tenantId === actor.tenantId)
      .sort((a, b) => a.slug.localeCompare(b.slug));
  }
  #canSeeDrafts(actor) {
    return ["tenant_admin", "form_editor"].includes(actor.role)
      || this.#isStaff(actor);
  }
  #form(actor, slug) {
    // অন্য ভাড়াটের ফর্ম এই ভাড়াটের কাছে নেই বলেই উত্তর; খসড়া
    // পূরণকারী/দর্শক/সদস্যের কাছে নেই, প্রত্যাহার করা পূরণকারী ও
    // সদস্যের কাছে নেই (দর্শক পুরোনো জমা দেখতে ফর্মটি পান)।
    const rec = typeof slug === "string"
      ? this.forms.get(this.#key(actor.tenantId, slug)) : undefined;
    if (!rec) fail("NOT_FOUND", 404);
    if (rec.status === "draft" && !this.#canSeeDrafts(actor))
      fail("NOT_FOUND", 404);
    if (rec.status === "archived"
      && !this.#canSeeDrafts(actor)
      && actor.role !== "submission_viewer")
      fail("NOT_FOUND", 404);
    return rec;
  }
  #counts(actor, slug) {
    const subs = [...this.submissions.values()]
      .filter((s) => s.tenantId === actor.tenantId && s.slug === slug);
    return {
      submissions: subs.length,
      pending: subs.filter((s) => s.status === "pending").length,
      stored: subs.filter((s) => s.status === "stored").length,
      notificationsNotSent: subs.filter(
        (s) => s.notificationStatus === "not_sent").length,
      notificationsSent: subs.filter(
        (s) => s.notificationStatus === "sent").length,
      notificationsFailed: subs.filter(
        (s) => s.notificationStatus === "failed").length,
    };
  }
  #view(actor, rec) {
    const editor = ["tenant_admin", "form_editor"].includes(actor.role);
    const counts = this.#counts(actor, rec.slug);
    return {
      slug: rec.slug, status: rec.status,
      submissionsOpen: rec.submissionsOpen,
      titleBn: rec.titleBn, titleEn: rec.titleEn,
      descriptionBn: rec.descriptionBn,
      descriptionEn: rec.descriptionEn,
      successMessageBn: rec.successMessageBn,
      successMessageEn: rec.successMessageEn,
      // বিজ্ঞপ্তির ঠিকানা শুধু পরিচালকদের; পূরণকারী পান না।
      notifyEmail: editor || actor.role === "submission_viewer"
        ? rec.notifyEmail : null,
      fields: structuredClone(rec.fields),
      fieldCount: rec.fields.length,
      personalFieldCount: rec.fields.filter(
        (f) => f.classification === "personal").length,
      sensitiveFieldCount: rec.fields.filter(
        (f) => f.sensitive).length,
      // জমার গণনা শুধু যাঁদের জমা দেখার অধিকার আছে তাঁদের; বানানো
      // সংখ্যা কোথাও নেই, গণনা আসল জমা থেকে।
      submissionCounts: editor
        || actor.role === "submission_viewer" ? counts : null,
      archiveReason: rec.archiveReason,
      revision: rec.revision,
      canEdit: editor && rec.status !== "archived"
        && !this.#frozen(),
      canPublish: editor && rec.status === "draft" && !this.#frozen(),
      canArchive: (editor || this.#isStaff(actor))
        && rec.status !== "archived",
      canSubmit: rec.status === "published" && rec.submissionsOpen
        && !this.#frozen()
        && ["tenant_admin", "form_editor", "form_filler"]
          .includes(actor.role),
      canViewSubmissions: ["tenant_admin", "submission_viewer"]
        .includes(actor.role),
      submissionPortBound: this.submissionPortBound(),
      notificationPortBound: this.notificationPortBound(),
      filePortBound: this.filePortBound(),
      writesFrozen: this.#frozen(),
      auditChain: false,
    };
  }

  // ---- সংজ্ঞা যাচাই: সংবেদনশীল সীমা, ধরনভিত্তিক নিয়ম ----
  #screenSensitive(keys, labelBn, labelEn) {
    const texts = [...keys, labelEn];
    const segs = new Set(texts.flatMap(segments));
    const joins = texts.map(joined);
    if (joins.some((j) => SENSITIVE_JOINED.some((s) => j.includes(s)))
      || [...segs].some((s) => SENSITIVE_SEGMENTS.has(s))
      || SENSITIVE_BN.some((s) => labelBn.includes(s)))
      fail("SENSITIVE_COLLECTION_FORBIDDEN", 422);
    return segs;
  }
  #screenChild(segs, labelBn, personalish) {
    const child = [...segs].some((s) => CHILD_SEGMENTS.has(s))
      || CHILD_BN.some((s) => labelBn.includes(s));
    if (child && (personalish
      || [...segs].some((s) => CHILD_ATTRS.has(s))
      || /নাম|ছবি|জন্ম|বয়স|ঠিকানা|স্কুল/.test(labelBn)))
      fail("CHILD_DATA_FORBIDDEN", 422);
    return child;
  }
  #options(type, value) {
    if (!["choice", "multi_choice"].includes(type)) {
      if (value !== undefined && value !== null
        && (!Array.isArray(value) || value.length > 0))
        fail("VALIDATION");
      return [];
    }
    if (!Array.isArray(value) || value.length < 2
      || value.length > this.maxOptions) fail("VALIDATION");
    const seen = new Set();
    return value.map((o) => {
      if (!o || typeof o !== "object" || Array.isArray(o))
        fail("VALIDATION");
      for (const f of Object.keys(o))
        if (!["value", "labelBn", "labelEn"].includes(f))
          fail("FORBIDDEN_FIELD");
      if (!OPTION_RE.test(o.value ?? "") || seen.has(o.value))
        fail("VALIDATION");
      seen.add(o.value);
      return { value: o.value,
        labelBn: this.#plain(o.labelBn, 1, 200),
        labelEn: this.#plain(o.labelEn, 1, 200) };
    });
  }
  #validation(type, value, options) {
    const v = value ?? {};
    if (typeof v !== "object" || Array.isArray(v)) fail("VALIDATION");
    const allowed = {
      text: ["minLength", "maxLength", "pattern"],
      long_text: ["minLength", "maxLength", "pattern"],
      number: ["minValue", "maxValue"],
      date: ["minDate", "maxDate"],
      boolean: [], choice: [],
      multi_choice: ["maxSelections"],
      file: ["allowedMimeTypes", "maxSizeBytes"],
    }[type];
    for (const f of Object.keys(v))
      if (!allowed.includes(f)) fail("FORBIDDEN_FIELD");
    const intIn = (x, min, max) => Number.isInteger(x)
      && x >= min && x <= max;
    if (type === "text" || type === "long_text") {
      const cap = type === "text" ? 2000 : 20000;
      const minLength = v.minLength ?? 0;
      const maxLength = v.maxLength ?? (type === "text" ? 500 : 5000);
      if (!intIn(minLength, 0, cap) || !intIn(maxLength, 1, cap)
        || minLength > maxLength) fail("VALIDATION");
      const pattern = type === "text" ? (v.pattern ?? "none") : "none";
      if (!FORM_PATTERNS.includes(pattern)
        || (type === "long_text" && v.pattern !== undefined
          && v.pattern !== "none")) fail("VALIDATION");
      return { minLength, maxLength, pattern };
    }
    if (type === "number") {
      const minValue = v.minValue ?? null;
      const maxValue = v.maxValue ?? null;
      for (const x of [minValue, maxValue])
        if (x !== null && (typeof x !== "number"
          || !Number.isFinite(x))) fail("VALIDATION");
      if (minValue !== null && maxValue !== null
        && minValue > maxValue) fail("VALIDATION");
      return { minValue, maxValue };
    }
    if (type === "date") {
      const minDate = v.minDate ?? null;
      const maxDate = v.maxDate ?? null;
      for (const x of [minDate, maxDate])
        if (x !== null && !isRealDate(x)) fail("VALIDATION");
      if (minDate && maxDate && minDate > maxDate) fail("VALIDATION");
      return { minDate, maxDate };
    }
    if (type === "multi_choice") {
      const maxSelections = v.maxSelections ?? options.length;
      if (!intIn(maxSelections, 1, options.length))
        fail("VALIDATION");
      return { maxSelections };
    }
    if (type === "file") {
      const mimes = v.allowedMimeTypes;
      if (!Array.isArray(mimes) || mimes.length === 0
        || mimes.length > FILE_MIME_TYPES.length
        || new Set(mimes).size !== mimes.length
        || mimes.some((m) => !FILE_MIME_TYPES.includes(m)))
        fail("VALIDATION");
      if (!intIn(v.maxSizeBytes, 1, 25 * 1024 * 1024))
        fail("VALIDATION");
      return { allowedMimeTypes: [...mimes],
        maxSizeBytes: v.maxSizeBytes };
    }
    return {};
  }
  #fieldDef(input, earlier) {
    if (!input || typeof input !== "object" || Array.isArray(input))
      fail("VALIDATION");
    for (const f of Object.keys(input))
      if (FORBIDDEN_BODY.includes(f)
        || !["fieldKey", "type", "labelBn", "labelEn", "helpBn",
          "helpEn", "required", "options", "validation",
          "visibility", "classification", "sensitive",
          "purposeBn", "purposeEn"].includes(f))
        fail("FORBIDDEN_FIELD");
    if (!KEY_RE.test(input.fieldKey ?? "")
      || !FORM_TYPES.includes(input.type)) fail("VALIDATION");
    const labelBn = this.#plain(input.labelBn, 1, 200);
    const labelEn = this.#plain(input.labelEn, 1, 200);
    const classification = input.classification ?? "standard";
    if (!FORM_CLASSIFICATIONS.includes(classification))
      fail("VALIDATION");
    if (input.sensitive !== undefined
      && typeof input.sensitive !== "boolean") fail("VALIDATION");
    const sensitive = input.sensitive ?? false;
    const segs = this.#screenSensitive(
      [input.fieldKey], labelBn, labelEn);
    const options = this.#options(input.type, input.options);
    const validation = this.#validation(
      input.type, input.validation, options);
    const personalish = classification === "personal" || sensitive
      || ["email", "phone"].includes(validation.pattern)
      || [...segs].some((s) => PERSONAL_SEGMENTS.has(s));
    this.#screenChild(segs, labelBn, personalish);
    let purposeBn = null; let purposeEn = null;
    if (personalish) {
      if (classification !== "personal"
        || !isText(input.purposeBn, 3, 500)
        || !isText(input.purposeEn, 3, 500))
        fail("PERSONAL_PURPOSE_REQUIRED", 422);
      purposeBn = this.#plain(input.purposeBn, 3, 500);
      purposeEn = this.#plain(input.purposeEn, 3, 500);
    } else if (input.purposeBn != null || input.purposeEn != null) {
      fail("VALIDATION");
    }
    if (input.required !== undefined
      && typeof input.required !== "boolean") fail("VALIDATION");
    const def = {
      fieldKey: input.fieldKey, type: input.type, labelBn, labelEn,
      helpBn: this.#plainOrNull(input.helpBn, 500),
      helpEn: this.#plainOrNull(input.helpEn, 500),
      required: input.required ?? false,
      options, validation, visibility: null,
      classification, sensitive, purposeBn, purposeEn,
    };
    def.visibility = this.#visibility(input.visibility, def, earlier);
    return def;
  }
  #visibility(value, def, earlier) {
    if (value === undefined || value === null) return null;
    if (typeof value !== "object" || Array.isArray(value))
      fail("VALIDATION");
    for (const f of Object.keys(value))
      if (!["dependsOnFieldKey", "operator", "value"].includes(f))
        fail("FORBIDDEN_FIELD");
    // শর্ত শুধু আগের ক্ষেত্রের ওপর: বৃত্ত গঠনেই অসম্ভব।
    const dep = earlier.find(
      (f) => f.fieldKey === value.dependsOnFieldKey);
    if (!dep || !VISIBILITY_OPERATORS.includes(value.operator))
      fail("VALIDATION");
    if (!["text", "number", "date", "boolean", "choice"]
      .includes(dep.type)) fail("VALIDATION");
    const needsValue = !["is_empty", "is_not_empty"]
      .includes(value.operator);
    if (!needsValue) {
      if (value.value !== undefined) fail("VALIDATION");
      return { dependsOnFieldKey: dep.fieldKey,
        operator: value.operator };
    }
    const values = value.operator === "in" ? value.value : [value.value];
    if (!Array.isArray(values) || values.length === 0
      || values.length > 50) fail("VALIDATION");
    for (const item of values)
      if (this.#valueErrorSync(dep, item) !== null)
        fail("VALIDATION");
    return { dependsOnFieldKey: dep.fieldKey,
      operator: value.operator,
      value: structuredClone(value.value) };
  }
  #definition(body) {
    const titleBn = this.#plain(body.titleBn, 1, 200);
    const titleEn = this.#plain(body.titleEn, 1, 200);
    const segs = this.#screenSensitive([body.slug], titleBn, titleEn);
    if (!Array.isArray(body.fields) || body.fields.length === 0
      || body.fields.length > this.maxFieldsPerForm)
      fail("VALIDATION");
    const fields = [];
    const keys = new Set(); const labels = new Set();
    for (const input of body.fields) {
      const def = this.#fieldDef(input, fields);
      if (keys.has(def.fieldKey)
        || labels.has(def.labelBn.toLowerCase())
        || labels.has(def.labelEn.toLowerCase()))
        fail("DUPLICATE_FIELD", 409);
      keys.add(def.fieldKey);
      labels.add(def.labelBn.toLowerCase());
      labels.add(def.labelEn.toLowerCase());
      fields.push(def);
    }
    // ফর্মের নামে শিশু থাকলে ব্যক্তিগত ক্ষেত্র থাকলেই আটকায়।
    this.#screenChild(segs, titleBn,
      fields.some((f) => f.classification === "personal"));
    let notifyEmail = null;
    if (body.notifyEmail !== undefined && body.notifyEmail !== null) {
      if (!isText(body.notifyEmail, 3, 254)
        || !EMAIL_RE.test(body.notifyEmail.trim()))
        fail("VALIDATION");
      notifyEmail = body.notifyEmail.trim();
    }
    if (body.submissionsOpen !== undefined
      && typeof body.submissionsOpen !== "boolean")
      fail("VALIDATION");
    return {
      titleBn, titleEn,
      descriptionBn: this.#plainOrNull(body.descriptionBn, 1000),
      descriptionEn: this.#plainOrNull(body.descriptionEn, 1000),
      successMessageBn: this.#plain(body.successMessageBn, 1, 500),
      successMessageEn: this.#plain(body.successMessageEn, 1, 500),
      notifyEmail,
      submissionsOpen: body.submissionsOpen ?? true,
      fields,
    };
  }

  // ---- তৈরি, তালিকা, বদল ----
  createForm(actor, body = {}) {
    this.#role(actor, "tenant_admin", "form_editor");
    this.#body(body, ["slug", "titleBn", "titleEn", "descriptionBn",
      "descriptionEn", "successMessageBn", "successMessageEn",
      "notifyEmail", "submissionsOpen", "fields"]);
    this.#writable();
    if (!SLUG_RE.test(body.slug ?? "")) fail("VALIDATION");
    const def = this.#definition(body);
    const key = this.#key(actor.tenantId, body.slug);
    const existing = this.forms.get(key);
    if (existing) {
      const same = digest(def) === digest({
        titleBn: existing.titleBn, titleEn: existing.titleEn,
        descriptionBn: existing.descriptionBn,
        descriptionEn: existing.descriptionEn,
        successMessageBn: existing.successMessageBn,
        successMessageEn: existing.successMessageEn,
        notifyEmail: existing.notifyEmail,
        submissionsOpen: existing.submissionsOpen,
        fields: existing.fields });
      if (!same || existing.status === "archived")
        fail("FORM_EXISTS", 409);
      return { ...this.#view(actor, existing), alreadyExists: true };
    }
    if (this.#ownForms(actor)
      .filter((f) => f.status !== "archived").length
      >= this.maxFormsPerTenant) fail("LIMIT_REACHED", 409);
    const rec = { tenantId: actor.tenantId, slug: body.slug, ...def,
      status: "draft", revision: 1, createdBy: actor.actorId,
      archiveReason: null };
    this.forms.set(key, rec);
    this.#audit(actor, "form_builder.created", rec.slug);
    return { ...this.#view(actor, rec), alreadyExists: false };
  }
  listForms(actor) {
    this.#actor(actor);
    const forms = this.#ownForms(actor)
      .filter((f) => this.#canSeeDrafts(actor)
        || f.status === "published"
        || (f.status === "archived"
          && actor.role === "submission_viewer"))
      .map((f) => this.#view(actor, f));
    return { forms, total: forms.length,
      published: forms.filter((f) => f.status === "published").length,
      submissionPortBound: this.submissionPortBound(),
      notificationPortBound: this.notificationPortBound(),
      filePortBound: this.filePortBound(),
      writesFrozen: this.#frozen(), auditChain: false };
  }
  getForm(actor, slug) {
    this.#actor(actor);
    return this.#view(actor, this.#form(actor, slug));
  }
  updateForm(actor, slug, body = {}) {
    this.#role(actor, "tenant_admin", "form_editor");
    this.#body(body, ["titleBn", "titleEn", "descriptionBn",
      "descriptionEn", "successMessageBn", "successMessageEn",
      "notifyEmail", "submissionsOpen", "fields",
      "expectedRevision"]);
    this.#writable();
    const rec = this.#form(actor, slug);
    if (rec.status === "archived") fail("INVALID_STATE", 409);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    const merged = { slug: rec.slug, titleBn: rec.titleBn,
      titleEn: rec.titleEn, descriptionBn: rec.descriptionBn,
      descriptionEn: rec.descriptionEn,
      successMessageBn: rec.successMessageBn,
      successMessageEn: rec.successMessageEn,
      notifyEmail: rec.notifyEmail,
      submissionsOpen: rec.submissionsOpen,
      fields: structuredClone(rec.fields) };
    for (const f of Object.keys(body))
      if (f !== "expectedRevision") merged[f] = body[f];
    const def = this.#definition(merged);
    if (rec.status === "published"
      && digest(def.fields) !== digest(rec.fields))
      fail("FORM_IMMUTABLE", 409);
    Object.assign(rec, def);
    rec.revision++;
    this.#audit(actor, "form_builder.updated", slug);
    return this.#view(actor, rec);
  }
  publishForm(actor, slug, body = {}) {
    this.#role(actor, "tenant_admin", "form_editor");
    this.#body(body, ["expectedRevision"]);
    this.#writable();
    const rec = this.#form(actor, slug);
    if (rec.status === "published")
      return { ...this.#view(actor, rec), alreadyPublished: true };
    if (rec.status === "archived") fail("INVALID_STATE", 409);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    rec.status = "published";
    rec.revision++;
    this.#audit(actor, "form_builder.published", slug);
    return { ...this.#view(actor, rec), alreadyPublished: false };
  }
  setSubmissionsOpen(actor, slug, body = {}) {
    this.#role(actor, "tenant_admin", "form_editor");
    this.#body(body, ["open", "expectedRevision"]);
    this.#writable();
    if (typeof body.open !== "boolean") fail("VALIDATION");
    const rec = this.#form(actor, slug);
    if (rec.status !== "published") fail("INVALID_STATE", 409);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    if (rec.submissionsOpen !== body.open) {
      rec.submissionsOpen = body.open;
      rec.revision++;
      this.#audit(actor, body.open
        ? "form_builder.submissions_opened"
        : "form_builder.submissions_closed", slug);
    }
    return this.#view(actor, rec);
  }
  // প্রত্যাহার বন্ধ অবস্থাতেও চলে; জমা মুছে যায় না, দর্শক পুরোনো
  // জমা দেখতে থাকেন, নতুন জমা আর আসে না।
  archiveForm(actor, slug, body = {}) {
    this.#role(actor, "tenant_admin", "form_editor", "super_admin");
    this.#body(body, ["reason", "expectedRevision"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.#form(actor, slug);
    if (rec.status === "archived")
      return { form: this.#view(actor, rec), alreadyArchived: true };
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    rec.status = "archived";
    rec.submissionsOpen = false;
    rec.archiveReason = body.reason.trim();
    rec.revision++;
    this.#audit(actor, "form_builder.archived", slug);
    return { form: this.#view(actor, rec), alreadyArchived: false };
  }

  // ---- মান যাচাই: সার্ভারই শেষ কথা ----
  #isEmpty(value) {
    return value === undefined || value === null
      || (typeof value === "string" && value.trim() === "")
      || (Array.isArray(value) && value.length === 0);
  }
  #valueErrorSync(def, value) {
    const v = def.validation ?? {};
    switch (def.type) {
      case "text": case "long_text": {
        if (typeof value !== "string") return "PATTERN_MISMATCH";
        if (SECRET_VALUE_RE.test(value))
          return "SECRET_VALUE_REJECTED";
        if (MARKUP_RE.test(value)) return "PLAIN_TEXT_ONLY";
        if (value.length > (v.maxLength ?? 500)) return "TOO_LONG";
        if (value.trim().length < (v.minLength ?? 0))
          return "TOO_SHORT";
        const patterns = {
          slug: /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
          email: EMAIL_RE,
          phone: /^\+?[0-9][0-9 -]{5,18}$/,
        };
        if (v.pattern && v.pattern !== "none"
          && !patterns[v.pattern].test(value.trim()))
          return "PATTERN_MISMATCH";
        if (v.pattern === "phone") {
          const digits = value.replace(/\D/g, "").length;
          if (digits < 7 || digits > 15) return "PATTERN_MISMATCH";
        }
        return null;
      }
      case "number": {
        if (typeof value !== "number" || !Number.isFinite(value))
          return "NOT_A_NUMBER";
        if ((v.minValue !== null && v.minValue !== undefined
            && value < v.minValue)
          || (v.maxValue !== null && v.maxValue !== undefined
            && value > v.maxValue)) return "OUT_OF_RANGE";
        return null;
      }
      case "date": {
        if (!isRealDate(value)) return "INVALID_DATE";
        if ((v.minDate && value < v.minDate)
          || (v.maxDate && value > v.maxDate))
          return "DATE_OUT_OF_RANGE";
        return null;
      }
      case "boolean":
        return typeof value === "boolean" ? null : "INVALID_BOOLEAN";
      case "choice":
        return def.options.some((o) => o.value === value)
          ? null : "INVALID_CHOICE";
      case "multi_choice": {
        if (!Array.isArray(value)) return "INVALID_CHOICE";
        if (new Set(value).size !== value.length)
          return "DUPLICATE_SELECTION";
        if (value.length > (v.maxSelections ?? def.options.length))
          return "TOO_MANY_SELECTIONS";
        return value.every((x) =>
          def.options.some((o) => o.value === x))
          ? null : "INVALID_CHOICE";
      }
      default:
        return "INVALID_FILE";
    }
  }
  async #callPort(port, payload) {
    let timer;
    try {
      return await Promise.race([
        Promise.resolve().then(() => port(payload)),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("timeout")),
            this.portTimeoutMs);
        }),
      ]);
    } catch { return null; } finally { clearTimeout(timer); }
  }
  async #valueError(actor, slug, def, value) {
    if (this.#isEmpty(value))
      return def.required ? "REQUIRED" : null;
    if (def.type !== "file")
      return this.#valueErrorSync(def, value);
    if (typeof value !== "object" || Array.isArray(value))
      return "INVALID_FILE";
    for (const f of Object.keys(value))
      if (!["fileRef", "mimeType", "sizeBytes"].includes(f))
        return "INVALID_FILE";
    if (!FILE_REF_RE.test(value.fileRef ?? "")
      || MARKUP_RE.test(value.fileRef)
      || !Number.isInteger(value.sizeBytes)
      || value.sizeBytes < 1) return "INVALID_FILE";
    if (!def.validation.allowedMimeTypes.includes(value.mimeType))
      return "FILE_TYPE_NOT_ALLOWED";
    if (value.sizeBytes > def.validation.maxSizeBytes)
      return "FILE_TOO_LARGE";
    if (!this.filePortBound())
      return "FILE_VALIDATION_UNAVAILABLE";
    const result = await this.#callPort(this.fileValidationPort,
      { tenantId: actor.tenantId, slug, fieldKey: def.fieldKey,
        fileRef: value.fileRef, mimeType: value.mimeType,
        sizeBytes: value.sizeBytes });
    if (!result || result.verified !== true
      || (result.fileRef !== undefined
        && result.fileRef !== value.fileRef)
      || typeof result.verificationRef !== "string"
      || result.verificationRef.trim().length < 3)
      return "FILE_VALIDATION_UNAVAILABLE";
    return null;
  }
  #isVisible(def, byKey, values, seen = new Set()) {
    if (!def.visibility) return true;
    if (seen.has(def.fieldKey)) return false;
    seen.add(def.fieldKey);
    const dep = byKey.get(def.visibility.dependsOnFieldKey);
    if (!dep) return false;
    if (!this.#isVisible(dep, byKey, values, seen)) return false;
    const depValue = values[dep.fieldKey];
    const { operator, value } = def.visibility;
    switch (operator) {
      case "is_empty": return this.#isEmpty(depValue);
      case "is_not_empty": return !this.#isEmpty(depValue);
      case "equals": return depValue === value;
      case "not_equals": return depValue !== value
        && !this.#isEmpty(depValue);
      case "in": return value.includes(depValue);
      default: return false;
    }
  }

  // ---- জমা: পুনরাবৃত্তি-রোধ, স্প্যাম-রোধ, সৎ অবস্থা ----
  async submitForm(actor, slug, body = {}) {
    this.#role(actor, "tenant_admin", "form_editor", "form_filler");
    this.#body(body, ["values", "idempotencyKey", "website"]);
    this.#writable();
    const rec = this.#form(actor, slug);
    if (rec.status !== "published") fail("NOT_FOUND", 404);
    if (!rec.submissionsOpen) fail("SUBMISSIONS_CLOSED", 409);
    // মধু-ফাঁদ: মানুষের চোখে অদৃশ্য ক্ষেত্রে মান থাকলে স্প্যাম।
    if (body.website !== undefined && body.website !== null
      && body.website !== "") {
      this.#audit(actor, "form_builder.spam_blocked", slug, "blocked");
      fail("SPAM_REJECTED", 422);
    }
    if (!isText(body.idempotencyKey, 8, 128)) fail("VALIDATION");
    const values = body.values;
    if (!values || typeof values !== "object"
      || Array.isArray(values)
      || Object.keys(values).length > this.maxFieldsPerForm)
      fail("VALIDATION");
    const valuesDigest = digest(values);
    const prior = [...this.submissions.values()].find((s) =>
      s.tenantId === actor.tenantId && s.slug === slug
      && s.submitterId === actor.actorId
      && s.idempotencyKey === body.idempotencyKey);
    if (prior) {
      if (prior.valuesDigest !== valuesDigest)
        fail("IDEMPOTENCY_CONFLICT", 409);
      return { ...this.#receipt(rec, prior), alreadySubmitted: true };
    }
    const mine = [...this.submissions.values()].filter((s) =>
      s.tenantId === actor.tenantId && s.slug === slug
      && s.submitterId === actor.actorId).length;
    if (mine >= this.maxSubmissionsPerFiller)
      fail("LIMIT_REACHED", 409);
    const byKey = new Map(rec.fields.map((f) => [f.fieldKey, f]));
    const visible = rec.fields.filter(
      (f) => this.#isVisible(f, byKey, values));
    const hidden = rec.fields.filter(
      (f) => !this.#isVisible(f, byKey, values));
    const errors = [];
    const entry = (fieldKey, code) => ({ fieldKey, code,
      messages: VALUE_ERROR_TEXT[code] });
    for (const k of Object.keys(values))
      if (!byKey.has(k)) errors.push(entry(k, "UNKNOWN_FIELD"));
    for (const f of hidden)
      if (!this.#isEmpty(values[f.fieldKey]))
        errors.push(entry(f.fieldKey, "HIDDEN_FIELD_VALUE"));
    for (const f of visible) {
      const code = await this.#valueError(
        actor, slug, f, values[f.fieldKey]);
      if (code) errors.push(entry(f.fieldKey, code));
    }
    if (errors.length > 0) {
      // ভুল মানে জমা তৈরি হয় না; মান উত্তরে ফেরতও যায় না।
      this.#audit(actor, "form_builder.submission_rejected",
        slug, "rejected");
      fail("VALIDATION", 422, { errors });
    }
    const clean = {};
    for (const f of visible)
      if (!this.#isEmpty(values[f.fieldKey]))
        clean[f.fieldKey] = structuredClone(values[f.fieldKey]);
    const sub = {
      tenantId: actor.tenantId, slug,
      submissionId: `sub-${++this.submissionSeq}`,
      submitterId: actor.actorId,
      idempotencyKey: body.idempotencyKey,
      valuesDigest, values: clean,
      status: "pending", storeRef: null,
      notificationStatus: rec.notifyEmail ? "not_sent"
        : "not_configured",
      notificationRef: null, reviewStatus: "unreviewed",
    };
    this.submissions.set(
      `${actor.tenantId}\0${sub.submissionId}`, sub);
    // সংরক্ষণ পোর্ট যাচাই করলেই stored; নইলে pending-ই সত্য।
    if (this.submissionPortBound()) {
      const result = await this.#callPort(this.submissionStorePort,
        { tenantId: actor.tenantId, slug,
          submissionId: sub.submissionId, valuesDigest });
      if (result && result.stored === true
        && (result.submissionId === undefined
          || result.submissionId === sub.submissionId)
        && typeof result.storeRef === "string"
        && result.storeRef.trim().length >= 3) {
        sub.status = "stored";
        sub.storeRef = result.storeRef.slice(0, 255);
      }
    }
    // বিজ্ঞপ্তি শুধু সংরক্ষিত জমার; pending জমার বিজ্ঞপ্তি not_sent।
    if (sub.status === "stored" && rec.notifyEmail) {
      if (!this.notificationPortBound()) {
        sub.notificationStatus = "not_sent";
      } else {
        const result = await this.#callPort(this.notificationPort,
          { tenantId: actor.tenantId, slug,
            submissionId: sub.submissionId,
            notifyEmail: rec.notifyEmail });
        if (result && result.sent === true
          && (result.submissionId === undefined
            || result.submissionId === sub.submissionId)
          && typeof result.notificationRef === "string"
          && result.notificationRef.trim().length >= 3) {
          sub.notificationStatus = "sent";
          sub.notificationRef = result.notificationRef.slice(0, 255);
        } else {
          sub.notificationStatus = "failed";
        }
      }
    }
    this.#audit(actor, "form_builder.submitted", slug,
      sub.status);
    return { ...this.#receipt(rec, sub), alreadySubmitted: false };
  }
  #receipt(rec, sub) {
    // রসিদে মান ফেরত যায় না; অবস্থা সৎভাবে pending/stored ও
    // বিজ্ঞপ্তির অবস্থা আলাদা করে লেখা থাকে।
    return {
      slug: rec.slug, submissionId: sub.submissionId,
      status: sub.status,
      notificationStatus: sub.notificationStatus,
      successMessageBn: rec.successMessageBn,
      successMessageEn: rec.successMessageEn,
      submissionPortBound: this.submissionPortBound(),
      notificationPortBound: this.notificationPortBound(),
      auditChain: false,
    };
  }

  // ---- জমা পরিচালনা: দেখা, রপ্তানি, পর্যালোচনা ----
  #submissionView(actor, rec, sub) {
    const values = {};
    for (const f of rec.fields) {
      if (!(f.fieldKey in sub.values)) continue;
      // সংবেদনশীল মান শুধু ভাড়াটে-অ্যাডমিন দেখেন; জমা-দর্শকের
      // কাছে ঢাকা থাকে।
      values[f.fieldKey] = f.sensitive
        && actor.role !== "tenant_admin"
        ? "•••" : structuredClone(sub.values[f.fieldKey]);
    }
    return {
      submissionId: sub.submissionId, slug: sub.slug,
      submitterId: sub.submitterId, status: sub.status,
      notificationStatus: sub.notificationStatus,
      reviewStatus: sub.reviewStatus, values,
      sensitiveMasked: actor.role !== "tenant_admin"
        && rec.fields.some((f) => f.sensitive
          && f.fieldKey in sub.values),
      auditChain: false,
    };
  }
  listSubmissions(actor, slug) {
    this.#role(actor, "tenant_admin", "submission_viewer");
    const rec = this.#form(actor, slug);
    const subs = [...this.submissions.values()]
      .filter((s) => s.tenantId === actor.tenantId
        && s.slug === slug)
      .sort((a, b) => a.submissionId.localeCompare(
        b.submissionId, undefined, { numeric: true }))
      .map((s) => this.#submissionView(actor, rec, s));
    return { slug, submissions: subs, total: subs.length,
      counts: this.#counts(actor, slug), auditChain: false };
  }
  exportSubmissions(actor, slug) {
    this.#role(actor, "tenant_admin", "submission_viewer");
    const rec = this.#form(actor, slug);
    const listed = this.listSubmissions(actor, slug);
    const cell = (v) => {
      let text = v === undefined || v === null ? ""
        : typeof v === "object" ? JSON.stringify(v) : String(v);
      // সূত্র-ইনজেকশন রোধ: স্প্রেডশিটে সূত্র হয়ে ওঠা শুরু আটকানো।
      if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
      return `"${text.replaceAll('"', '""')}"`;
    };
    const header = ["submissionId", "status", "notificationStatus",
      "reviewStatus", ...rec.fields.map((f) => f.fieldKey)];
    const rows = listed.submissions.map((s) => [
      s.submissionId, s.status, s.notificationStatus,
      s.reviewStatus,
      ...rec.fields.map((f) => s.values[f.fieldKey]),
    ].map(cell).join(","));
    this.#audit(actor, "form_builder.exported", slug);
    return { slug, format: "csv", total: listed.total,
      csv: [header.map(cell).join(","), ...rows].join("\n"),
      auditChain: false };
  }
  reviewSubmission(actor, slug, submissionId, body = {}) {
    this.#role(actor, "tenant_admin", "submission_viewer");
    this.#body(body, ["reviewed"]);
    this.#writable();
    if (typeof body.reviewed !== "boolean") fail("VALIDATION");
    const rec = this.#form(actor, slug);
    const sub = this.submissions.get(
      `${actor.tenantId}\0${submissionId}`);
    if (!sub || sub.slug !== slug) fail("NOT_FOUND", 404);
    sub.reviewStatus = body.reviewed ? "reviewed" : "unreviewed";
    this.#audit(actor, "form_builder.submission_reviewed", slug);
    return this.#submissionView(actor, rec, sub);
  }

  screenData(actor, slug = null) {
    this.#actor(actor);
    const list = this.listForms(actor);
    const form = slug ? this.getForm(actor, slug)
      : (list.forms[0] ?? null);
    return { role: actor.role, actorId: actor.actorId,
      isStaff: this.#isStaff(actor), forms: list.forms, form,
      writesFrozen: this.#frozen(),
      submissionPortBound: this.submissionPortBound(),
      notificationPortBound: this.notificationPortBound(),
      filePortBound: this.filePortBound(),
      auditChain: false };
  }
  auditTrail(actor) {
    this.#role(actor, "super_admin");
    return { entries: structuredClone(this.audit),
      total: this.audit.length, auditDropped: this.auditDropped,
      auditChain: false };
  }
  stats(actor) {
    this.#role(actor, "super_admin");
    const own = this.#ownForms(actor);
    const byStatus = {};
    for (const s of FORM_STATES) byStatus[s] = 0;
    for (const f of own) byStatus[f.status]++;
    const subs = [...this.submissions.values()]
      .filter((s) => s.tenantId === actor.tenantId);
    return { forms: own.length, byStatus,
      submissions: subs.length,
      pendingSubmissions: subs.filter(
        (s) => s.status === "pending").length,
      storedSubmissions: subs.filter(
        (s) => s.status === "stored").length,
      notificationsNotSent: subs.filter(
        (s) => s.notificationStatus === "not_sent").length,
      notificationsSent: subs.filter(
        (s) => s.notificationStatus === "sent").length,
      notificationsFailed: subs.filter(
        (s) => s.notificationStatus === "failed").length,
      submissionPortBound: this.submissionPortBound(),
      notificationPortBound: this.notificationPortBound(),
      filePortBound: this.filePortBound(),
      writesFrozen: this.#frozen(), auditChain: false,
      customers: 0, revenue: 0, pilot: 0 };
  }
}
