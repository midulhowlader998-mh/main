// ধাপ ৮৫৭–৮৬০ ফিল্ড নির্মাতা মূল প্রবাহ। স্মৃতিভিত্তিক রেফারেন্স সেবা:
// উৎপাদনে Map-এর জায়গায় টেবিল বসবে, অবস্থা-যন্ত্র ও অনুমতির নিয়মই
// চুক্তি। মূল নীতি: কোড না লিখে ক্ষেত্র বানানো যাবে, কিন্তু যথেচ্ছ
// কোড, স্ক্রিপ্ট, সূত্র, যথেচ্ছ regex বা বাইরের উৎসের ক্ষেত্র নয়;
// পাসওয়ার্ড/টোকেন জাতীয় সংবেদনশীল তথ্য সংগ্রহের ক্ষেত্র বানানোই
// যাবে না, শিশু/অপ্রাপ্তবয়স্কের ব্যক্তিগত তথ্যের ক্ষেত্রও নয়।
// সার্ভারই যাচাইয়ের শেষ কথা; ভুল মান চুপচাপ ঠিক করা হয় না, মান
// সংরক্ষণ বা লগও হয় না — যাচাই শুধু ফল ফেরত দেয়।
import { createHash } from "node:crypto";
import { fail, VALUE_ERROR_TEXT } from "./errors.js";

// ভূমিকা ভাড়াটে-সদস্যপদ থেকে (tenant_admin/editor/form_filler/
// member); কর্মী ভূমিকা super_admin শুধু staffGrant === true বাঁধা
// থাকলেই কার্যকর (অডিট, পরিসংখ্যান, প্রত্যাহার), নইলে denied।
// দেহ থেকে ভূমিকা/grant কখনো আসে না।
export const FIELD_ROLES = Object.freeze([
  "tenant_admin", "editor", "form_filler", "member", "super_admin",
]);
export const STAFF_ROLES = Object.freeze(["super_admin"]);
export const FIELD_TYPES = Object.freeze([
  "text", "long_text", "number", "date", "boolean",
  "choice", "multi_choice", "file",
]);
export const FIELD_STATES = Object.freeze(
  ["draft", "published", "archived"]);
export const FIELD_PATTERNS = Object.freeze(
  ["none", "slug", "email", "phone"]);
export const FIELD_CLASSIFICATIONS = Object.freeze(
  ["standard", "personal"]);
export const VISIBILITY_OPERATORS = Object.freeze(
  ["equals", "not_equals", "in", "is_empty", "is_not_empty"]);
// ফাইলের অনুমোদিত ধরন বদ্ধ তালিকা: স্ক্রিপ্ট চালাতে পারে এমন
// svg/html/executable এখানে নেই, ক্ষেত্র বানিয়ে যোগও করা যাবে না।
export const FILE_MIME_TYPES = Object.freeze([
  "application/pdf", "image/png", "image/jpeg", "image/webp",
  "text/plain",
]);

const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "role", "staffGrant", "isAdmin", "superAdmin", "status", "state",
  "revision", "createdBy", "ownerVerified", "verificationRef",
  "auditChain", "writesEnabled", "killSwitch", "ownerPortBound",
  "filePortBound", "script", "formula", "regex", "externalUrl",
  "lookupUrl", "defaultValue", "onBehalfOf"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const KEY_RE = /^[a-z][a-z0-9_-]{1,63}$/;
const OPTION_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const FILE_REF_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{2,255}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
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
// সংবেদনশীল সংগ্রহের বদ্ধ তালিকা: চাবি বা নামে এগুলো থাকলেই
// ক্ষেত্র বানানো আটকায়; ধরন বদলে বা নাম ঘুরিয়ে এড়ানো যাবে না।
const SENSITIVE_JOINED = ["password", "passwd", "token", "secret",
  "apikey", "privatekey", "credential", "nationalid", "passport",
  "biometric", "fingerprint", "bankaccount", "cardnumber",
  "sessionid", "cookie"];
const SENSITIVE_SEGMENTS = new Set(["otp", "pin", "cvv", "cvc", "nid"]);
const SENSITIVE_BN = ["পাসওয়ার্ড", "টোকেন", "গোপন চাবি", "ওটিপি"];
const CHILD_SEGMENTS = new Set(
  ["child", "children", "minor", "kid", "kids", "infant", "baby"]);
const CHILD_BN = ["শিশু", "অপ্রাপ্তবয়স্ক", "বাচ্চা"];
const CHILD_ATTRS = new Set(["name", "photo", "picture", "dob",
  "birth", "birthdate", "age", "school", "address", "phone",
  "email", "health", "gender", "location", "guardian"]);
const PERSONAL_SEGMENTS = new Set(["email", "phone", "mobile",
  "address", "dob", "birthdate"]);

export class FieldBuilderService {
  // ownerRegistryPort: async ({tenantId, ownerKey}) =>
  //   {exists:true, ownerKey, verificationRef} — কনটেন্ট টাইপ/ফর্ম
  //   মালিকের অস্তিত্বের একমাত্র প্রমাণ। অসংযুক্ত হলে ক্ষেত্র খসড়া
  //   থাকে, প্রকাশ হয় না (ভুয়া প্রকাশ নয়)।
  // fileValidationPort: async ({tenantId, ownerKey, fieldKey,
  //   fileRef, mimeType, sizeBytes}) =>
  //   {verified:true, fileRef, verificationRef} — আসল ফাইল যাচাই।
  //   অসংযুক্ত/অস্বীকার/ব্যর্থ হলে ফাইলের মান গ্রহণ হয় না।
  constructor({ writesEnabled = true, killSwitch = null,
    ownerRegistryPort = null, fileValidationPort = null,
    portTimeoutMs = 5000, maxFieldsPerOwner = 200,
    maxOptions = 100, maxAuditRows = 5000 } = {}) {
    this.writesEnabled = writesEnabled;
    this.killSwitch = killSwitch;
    this.ownerRegistryPort = ownerRegistryPort;
    this.fileValidationPort = fileValidationPort;
    this.portTimeoutMs = portTimeoutMs;
    this.maxFieldsPerOwner = maxFieldsPerOwner;
    this.maxOptions = maxOptions;
    this.maxAuditRows = maxAuditRows;
    this.fields = new Map(); // `${tenantId}\0${ownerKey}\0${fieldKey}`
    this.audit = []; this.auditDropped = 0; this.seq = 0;
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !FIELD_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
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
      try { return this.killSwitch.isEnabled("field_builder") === false; }
      catch { return true; }
    }
    return false;
  }
  #writable() { if (this.#frozen()) fail("MODULE_DISABLED", 503); }
  isFrozen() { return this.#frozen(); }
  ownerPortBound() {
    return typeof this.ownerRegistryPort === "function";
  }
  filePortBound() {
    return typeof this.fileValidationPort === "function";
  }
  #audit(actor, action, targetId, outcome = "ok") {
    // অডিটে ক্ষেত্রের চাবি ও কাজ থাকে; জমা দেওয়া মান কখনো নয়।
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
  #key(tenantId, ownerKey, fieldKey) {
    return `${tenantId}\0${ownerKey}\0${fieldKey}`;
  }
  #ownFields(actor, ownerKey = null) {
    return [...this.fields.values()]
      .filter((f) => f.tenantId === actor.tenantId
        && (ownerKey === null || f.ownerKey === ownerKey))
      .sort((a, b) => a.ownerKey.localeCompare(b.ownerKey)
        || a.position - b.position
        || a.fieldKey.localeCompare(b.fieldKey));
  }
  #canSeeDrafts(actor) {
    return ["tenant_admin", "editor"].includes(actor.role)
      || this.#isStaff(actor);
  }
  #field(actor, ownerKey, fieldKey) {
    // অন্য ভাড়াটের রেকর্ড এই ভাড়াটের কাছে নেই বলেই উত্তর;
    // খসড়া/প্রত্যাহার করা ক্ষেত্র পূরণকারী ও সদস্যের কাছেও নেই।
    const rec = typeof ownerKey === "string"
      && typeof fieldKey === "string"
      ? this.fields.get(this.#key(actor.tenantId, ownerKey, fieldKey))
      : undefined;
    if (!rec) fail("NOT_FOUND", 404);
    if (!this.#canSeeDrafts(actor) && rec.status !== "published")
      fail("NOT_FOUND", 404);
    return rec;
  }
  #view(actor, rec) {
    const editor = ["tenant_admin", "editor"].includes(actor.role);
    return {
      ownerKey: rec.ownerKey, fieldKey: rec.fieldKey,
      type: rec.type, status: rec.status,
      labelBn: rec.labelBn, labelEn: rec.labelEn,
      helpBn: rec.helpBn, helpEn: rec.helpEn,
      required: rec.required, position: rec.position,
      options: structuredClone(rec.options),
      validation: structuredClone(rec.validation),
      visibility: rec.visibility
        ? structuredClone(rec.visibility) : null,
      classification: rec.classification,
      purposeBn: rec.purposeBn, purposeEn: rec.purposeEn,
      ownerVerified: rec.status === "published",
      archiveReason: rec.archiveReason,
      revision: rec.revision,
      canEdit: editor && rec.status !== "archived"
        && !this.#frozen(),
      canPublish: editor && rec.status === "draft"
        && !this.#frozen() && this.ownerPortBound(),
      canArchive: (editor || this.#isStaff(actor))
        && rec.status !== "archived",
      ownerPortBound: this.ownerPortBound(),
      filePortBound: this.filePortBound(),
      writesFrozen: this.#frozen(),
      auditChain: false,
    };
  }

  // ---- সংজ্ঞা যাচাই: ধরনভিত্তিক নিয়ম, সংবেদনশীল সীমা ----
  #screenSensitive(fieldKey, labelBn, labelEn, classification) {
    const texts = [fieldKey, labelEn];
    const segs = new Set(texts.flatMap(segments));
    const joins = texts.map(joined);
    if (joins.some((j) => SENSITIVE_JOINED.some((s) => j.includes(s)))
      || [...segs].some((s) => SENSITIVE_SEGMENTS.has(s))
      || SENSITIVE_BN.some((s) => labelBn.includes(s)))
      fail("SENSITIVE_COLLECTION_FORBIDDEN", 422);
    const child = [...segs].some((s) => CHILD_SEGMENTS.has(s))
      || CHILD_BN.some((s) => labelBn.includes(s));
    if (child && (classification === "personal"
      || [...segs].some((s) => CHILD_ATTRS.has(s))
      || /নাম|ছবি|জন্ম|বয়স|ঠিকানা|স্কুল/.test(labelBn)))
      fail("CHILD_DATA_FORBIDDEN", 422);
    return segs;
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
      long_text: ["minLength", "maxLength"],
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
      if (!FIELD_PATTERNS.includes(pattern)) fail("VALIDATION");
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
  #visibility(actor, ownerKey, fieldKey, value, candidate) {
    if (value === undefined || value === null) return null;
    if (typeof value !== "object" || Array.isArray(value))
      fail("VALIDATION");
    for (const f of Object.keys(value))
      if (!["dependsOnFieldKey", "operator", "value"].includes(f))
        fail("FORBIDDEN_FIELD");
    const depKey = value.dependsOnFieldKey;
    if (!KEY_RE.test(depKey ?? "")
      || !VISIBILITY_OPERATORS.includes(value.operator))
      fail("VALIDATION");
    if (depKey === fieldKey) fail("VISIBILITY_CYCLE", 422);
    // প্রার্থীসহ মালিকের চলতি ক্ষেত্র-মানচিত্রে নির্ভরতা খোঁজা হয়,
    // যাতে বদলের সময় বৃত্ত আগেই ধরা পড়ে।
    const map = new Map(this.#ownFields(actor, ownerKey)
      .filter((f) => f.status !== "archived")
      .map((f) => [f.fieldKey, f]));
    map.set(fieldKey, candidate);
    const dep = map.get(depKey);
    if (!dep || depKey === fieldKey)
      fail("DEPENDENCY_NOT_FOUND", 422);
    if (!["text", "number", "date", "boolean", "choice"]
      .includes(dep.type)) fail("VALIDATION");
    // বৃত্ত যাচাই: নির্ভরতার শৃঙ্খল ধরে হাঁটা।
    const seen = new Set([fieldKey]);
    let cur = dep;
    while (cur?.visibility) {
      const next = cur.visibility.dependsOnFieldKey;
      if (seen.has(next)) fail("VISIBILITY_CYCLE", 422);
      seen.add(next);
      cur = map.get(next);
      if (!cur) fail("DEPENDENCY_NOT_FOUND", 422);
    }
    const needsValue = !["is_empty", "is_not_empty"]
      .includes(value.operator);
    if (!needsValue) {
      if (value.value !== undefined) fail("VALIDATION");
      return { dependsOnFieldKey: depKey, operator: value.operator };
    }
    const values = value.operator === "in" ? value.value : [value.value];
    if (!Array.isArray(values) || values.length === 0
      || values.length > 50) fail("VALIDATION");
    for (const item of values)
      if (this.#valueErrorSync(dep, item) !== null)
        fail("VALIDATION");
    return { dependsOnFieldKey: depKey, operator: value.operator,
      value: structuredClone(value.value) };
  }
  #definition(actor, ownerKey, fieldKey, input) {
    if (!FIELD_TYPES.includes(input.type)) fail("VALIDATION");
    const labelBn = this.#plain(input.labelBn, 1, 200);
    const labelEn = this.#plain(input.labelEn, 1, 200);
    const classification = input.classification ?? "standard";
    if (!FIELD_CLASSIFICATIONS.includes(classification))
      fail("VALIDATION");
    const segs = this.#screenSensitive(
      fieldKey, labelBn, labelEn, classification);
    const options = this.#options(input.type, input.options);
    const validation = this.#validation(
      input.type, input.validation, options);
    const personalish = classification === "personal"
      || ["email", "phone"].includes(validation.pattern)
      || [...segs].some((s) => PERSONAL_SEGMENTS.has(s));
    let purposeBn = null; let purposeEn = null;
    if (personalish) {
      if (classification !== "personal"
        || !isText(input.purposeBn, 3, 500)
        || !isText(input.purposeEn, 3, 500))
        fail("PERSONAL_PURPOSE_REQUIRED", 422);
      purposeBn = this.#plain(input.purposeBn, 3, 500);
      purposeEn = this.#plain(input.purposeEn, 3, 500);
    } else if (input.purposeBn !== undefined
      && input.purposeBn !== null
      || input.purposeEn !== undefined && input.purposeEn !== null) {
      fail("VALIDATION");
    }
    if (input.required !== undefined
      && typeof input.required !== "boolean") fail("VALIDATION");
    if (input.position !== undefined && input.position !== null
      && !(Number.isInteger(input.position)
        && input.position >= 1 && input.position <= 100000))
      fail("VALIDATION");
    const def = {
      type: input.type, labelBn, labelEn,
      helpBn: this.#plainOrNull(input.helpBn, 500),
      helpEn: this.#plainOrNull(input.helpEn, 500),
      required: input.required ?? false,
      position: input.position ?? null,
      options, validation, visibility: null,
      classification, purposeBn, purposeEn,
    };
    def.visibility = this.#visibility(
      actor, ownerKey, fieldKey, input.visibility, def);
    // যেসব ক্ষেত্র এই ক্ষেত্রের ওপর নির্ভর করে, বদলের পর তাদের
    // শর্তের মান এখনো খাটে কিনা — না খাটলে বদল আটকায়।
    for (const other of this.#ownFields(actor, ownerKey)) {
      if (other.fieldKey === fieldKey
        || other.status === "archived"
        || other.visibility?.dependsOnFieldKey !== fieldKey) continue;
      if (!["text", "number", "date", "boolean", "choice"]
        .includes(def.type)) fail("VALIDATION");
      const cond = other.visibility;
      if (["is_empty", "is_not_empty"].includes(cond.operator))
        continue;
      const values = cond.operator === "in"
        ? cond.value : [cond.value];
      if (values.some((item) =>
        this.#valueErrorSync(def, item) !== null)) fail("VALIDATION");
    }
    return def;
  }
  #duplicateLabel(actor, ownerKey, fieldKey, def) {
    const bn = def.labelBn.toLowerCase();
    const en = def.labelEn.toLowerCase();
    const dup = this.#ownFields(actor, ownerKey).some((f) =>
      f.fieldKey !== fieldKey && f.status !== "archived"
      && (f.labelBn.toLowerCase() === bn
        || f.labelEn.toLowerCase() === en));
    if (dup) fail("DUPLICATE_FIELD_NAME", 409);
  }

  // ---- তৈরি, তালিকা, বদল ----
  createField(actor, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["ownerKey", "fieldKey", "type", "labelBn",
      "labelEn", "helpBn", "helpEn", "required", "position",
      "options", "validation", "visibility", "classification",
      "purposeBn", "purposeEn"]);
    this.#writable();
    if (!KEY_RE.test(body.ownerKey ?? "")
      || !KEY_RE.test(body.fieldKey ?? "")) fail("VALIDATION");
    const def = this.#definition(
      actor, body.ownerKey, body.fieldKey, body);
    const key = this.#key(actor.tenantId, body.ownerKey, body.fieldKey);
    const existing = this.fields.get(key);
    if (existing) {
      const same = digest({ ...def,
        position: def.position ?? existing.position })
        === digest({ type: existing.type, labelBn: existing.labelBn,
          labelEn: existing.labelEn, helpBn: existing.helpBn,
          helpEn: existing.helpEn, required: existing.required,
          position: existing.position, options: existing.options,
          validation: existing.validation,
          visibility: existing.visibility,
          classification: existing.classification,
          purposeBn: existing.purposeBn,
          purposeEn: existing.purposeEn });
      if (!same || existing.status === "archived")
        fail("FIELD_EXISTS", 409);
      return { ...this.#view(actor, existing), alreadyExists: true };
    }
    this.#duplicateLabel(actor, body.ownerKey, body.fieldKey, def);
    const siblings = this.#ownFields(actor, body.ownerKey)
      .filter((f) => f.status !== "archived");
    if (siblings.length >= this.maxFieldsPerOwner)
      fail("LIMIT_REACHED", 409);
    const position = def.position
      ?? (siblings.reduce((m, f) => Math.max(m, f.position), 0) + 1);
    const rec = { tenantId: actor.tenantId, ownerKey: body.ownerKey,
      fieldKey: body.fieldKey, ...def, position, status: "draft",
      revision: 1, createdBy: actor.actorId, archiveReason: null,
      ownerVerificationRef: null };
    this.fields.set(key, rec);
    this.#audit(actor, "field_builder.created",
      `${rec.ownerKey}/${rec.fieldKey}`);
    return { ...this.#view(actor, rec), alreadyExists: false };
  }
  listFields(actor, ownerKey = null) {
    this.#actor(actor);
    if (ownerKey !== null && !KEY_RE.test(ownerKey ?? ""))
      fail("VALIDATION");
    const fields = this.#ownFields(actor, ownerKey)
      .filter((f) => this.#canSeeDrafts(actor)
        || f.status === "published")
      .map((f) => this.#view(actor, f));
    return { fields, total: fields.length,
      published: fields.filter((f) => f.status === "published").length,
      ownerPortBound: this.ownerPortBound(),
      filePortBound: this.filePortBound(),
      writesFrozen: this.#frozen(), auditChain: false };
  }
  getField(actor, ownerKey, fieldKey) {
    this.#actor(actor);
    return this.#view(actor, this.#field(actor, ownerKey, fieldKey));
  }
  updateField(actor, ownerKey, fieldKey, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["type", "labelBn", "labelEn", "helpBn",
      "helpEn", "required", "position", "options", "validation",
      "visibility", "classification", "purposeBn", "purposeEn",
      "expectedRevision"]);
    this.#writable();
    const rec = this.#field(actor, ownerKey, fieldKey);
    if (rec.status === "archived") fail("INVALID_STATE", 409);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    const merged = { type: rec.type, labelBn: rec.labelBn,
      labelEn: rec.labelEn, helpBn: rec.helpBn, helpEn: rec.helpEn,
      required: rec.required, position: rec.position,
      options: structuredClone(rec.options),
      validation: structuredClone(rec.validation),
      visibility: rec.visibility
        ? structuredClone(rec.visibility) : null,
      classification: rec.classification,
      purposeBn: rec.purposeBn, purposeEn: rec.purposeEn };
    for (const f of Object.keys(body))
      if (f !== "expectedRevision") merged[f] = body[f];
    if (rec.status === "published"
      && ((body.type !== undefined && body.type !== rec.type)
        || (body.required !== undefined
          && body.required !== rec.required)
        || (body.classification !== undefined
          && body.classification !== rec.classification)))
      fail("FIELD_IMMUTABLE", 409);
    if (body.type !== undefined && body.type !== rec.type) {
      // খসড়ার ধরন বদলালে পুরনো ধরনের নিয়ম/পছন্দ টেনে আনা হয় না।
      if (!("validation" in body)) merged.validation = {};
      if (!("options" in body)) merged.options = undefined;
    }
    const def = this.#definition(actor, ownerKey, fieldKey, merged);
    if (rec.status === "published") {
      // ব্যবহৃত ক্ষেত্রের ধরন/নিয়ম বদল নয় — নতুন ক্ষেত্র বানাতে হবে।
      const immutable = ["type", "required", "options", "validation",
        "visibility", "classification"];
      for (const f of immutable)
        if (digest(def[f]) !== digest(rec[f]))
          fail("FIELD_IMMUTABLE", 409);
    }
    this.#duplicateLabel(actor, ownerKey, fieldKey, def);
    Object.assign(rec, def, { position: def.position ?? rec.position });
    rec.revision++;
    this.#audit(actor, "field_builder.updated",
      `${ownerKey}/${fieldKey}`);
    return this.#view(actor, rec);
  }
  reorderFields(actor, ownerKey, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["fieldKeys"]);
    this.#writable();
    if (!KEY_RE.test(ownerKey ?? "")) fail("VALIDATION");
    const siblings = this.#ownFields(actor, ownerKey)
      .filter((f) => f.status !== "archived");
    if (siblings.length === 0) fail("NOT_FOUND", 404);
    const keys = body.fieldKeys;
    if (!Array.isArray(keys)
      || keys.length !== siblings.length
      || new Set(keys).size !== keys.length
      || keys.some((k) => !siblings.some((f) => f.fieldKey === k)))
      fail("VALIDATION");
    keys.forEach((k, i) => {
      const rec = siblings.find((f) => f.fieldKey === k);
      if (rec.position !== i + 1) {
        rec.position = i + 1; rec.revision++;
      }
    });
    this.#audit(actor, "field_builder.reordered", ownerKey);
    return this.listFields(actor, ownerKey);
  }

  // ---- প্রকাশ ও প্রত্যাহার ----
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
  async publishField(actor, ownerKey, fieldKey, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["expectedRevision"]);
    this.#writable();
    const rec = this.#field(actor, ownerKey, fieldKey);
    if (rec.status === "published")
      return { ...this.#view(actor, rec), alreadyPublished: true };
    if (rec.status === "archived") fail("INVALID_STATE", 409);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    if (rec.visibility) {
      const dep = this.fields.get(this.#key(actor.tenantId, ownerKey,
        rec.visibility.dependsOnFieldKey));
      if (!dep || dep.status !== "published")
        fail("DEPENDENCY_NOT_PUBLISHED", 422);
    }
    if (!this.ownerPortBound()) fail("OWNER_PORT_UNBOUND", 503);
    const result = await this.#callPort(this.ownerRegistryPort,
      { tenantId: actor.tenantId, ownerKey });
    if (!result || result.exists !== true
      || (result.ownerKey !== undefined
        && result.ownerKey !== ownerKey)
      || typeof result.verificationRef !== "string"
      || result.verificationRef.trim().length < 3)
      fail("OWNER_UNVERIFIED", 422);
    rec.status = "published";
    rec.ownerVerificationRef = result.verificationRef.slice(0, 255);
    rec.revision++;
    this.#audit(actor, "field_builder.published",
      `${ownerKey}/${fieldKey}`);
    return { ...this.#view(actor, rec), alreadyPublished: false };
  }
  // প্রত্যাহার বন্ধ অবস্থাতেও চলে; নির্ভরশীল ক্ষেত্রও সঙ্গে
  // প্রত্যাহার হয়, যাতে ভাঙা শর্ত ঝুলে না থাকে।
  archiveField(actor, ownerKey, fieldKey, body = {}) {
    this.#role(actor, "tenant_admin", "editor", "super_admin");
    this.#body(body, ["reason", "expectedRevision"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.#field(actor, ownerKey, fieldKey);
    if (rec.status === "archived")
      return { field: this.#view(actor, rec),
        archivedDependents: [], alreadyArchived: true };
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    const dependents = [];
    const queue = [fieldKey];
    while (queue.length > 0) {
      const cur = queue.shift();
      for (const other of this.#ownFields(actor, ownerKey)) {
        if (other.status === "archived"
          || other.visibility?.dependsOnFieldKey !== cur
          || dependents.includes(other.fieldKey)) continue;
        dependents.push(other.fieldKey);
        queue.push(other.fieldKey);
      }
    }
    for (const k of dependents) {
      const dep = this.fields.get(
        this.#key(actor.tenantId, ownerKey, k));
      dep.status = "archived";
      dep.archiveReason = body.reason.trim();
      dep.revision++;
    }
    rec.status = "archived";
    rec.archiveReason = body.reason.trim();
    rec.revision++;
    this.#audit(actor, "field_builder.archived",
      `${ownerKey}/${fieldKey}`);
    return { field: this.#view(actor, rec),
      archivedDependents: dependents, alreadyArchived: false };
  }

  // ---- মান যাচাই: সার্ভারই শেষ কথা, মান সংরক্ষণ/লগ নয় ----
  #isEmpty(value) {
    return value === undefined || value === null
      || (typeof value === "string" && value.trim() === "")
      || (Array.isArray(value) && value.length === 0);
  }
  #valueErrorSync(def, value) {
    // ফাইল ছাড়া সব ধরনের যাচাই; ফাইল পোর্টে আলাদা।
    const v = def.validation ?? {};
    switch (def.type) {
      case "text": case "long_text": {
        if (typeof value !== "string") return "PATTERN_MISMATCH";
        if (SECRET_VALUE_RE.test(value))
          return "SECRET_VALUE_REJECTED";
        if (value.length > (v.maxLength ?? 500)) return "TOO_LONG";
        if (value.trim().length < (v.minLength ?? 0))
          return "TOO_SHORT";
        const patterns = {
          slug: /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
          email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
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
  async #valueError(actor, rec, value) {
    if (this.#isEmpty(value))
      return rec.required ? "REQUIRED" : null;
    if (rec.type !== "file")
      return this.#valueErrorSync(rec, value);
    if (typeof value !== "object" || Array.isArray(value))
      return "INVALID_FILE";
    for (const f of Object.keys(value))
      if (!["fileRef", "mimeType", "sizeBytes"].includes(f))
        return "INVALID_FILE";
    if (!FILE_REF_RE.test(value.fileRef ?? "")
      || MARKUP_RE.test(value.fileRef)
      || !Number.isInteger(value.sizeBytes)
      || value.sizeBytes < 1) return "INVALID_FILE";
    if (!rec.validation.allowedMimeTypes.includes(value.mimeType))
      return "FILE_TYPE_NOT_ALLOWED";
    if (value.sizeBytes > rec.validation.maxSizeBytes)
      return "FILE_TOO_LARGE";
    if (!this.filePortBound())
      return "FILE_VALIDATION_UNAVAILABLE";
    const result = await this.#callPort(this.fileValidationPort,
      { tenantId: actor.tenantId, ownerKey: rec.ownerKey,
        fieldKey: rec.fieldKey, fileRef: value.fileRef,
        mimeType: value.mimeType, sizeBytes: value.sizeBytes });
    if (!result || result.verified !== true
      || (result.fileRef !== undefined
        && result.fileRef !== value.fileRef)
      || typeof result.verificationRef !== "string"
      || result.verificationRef.trim().length < 3)
      return "FILE_VALIDATION_UNAVAILABLE";
    return null;
  }
  #errorEntry(fieldKey, code) {
    return { fieldKey, code,
      messages: VALUE_ERROR_TEXT[code] };
  }
  async validateValue(actor, ownerKey, fieldKey, body = {}) {
    this.#role(actor, "tenant_admin", "editor", "form_filler");
    this.#body(body, ["value"]);
    const rec = this.#field(actor, ownerKey, fieldKey);
    if (rec.status === "archived") fail("INVALID_STATE", 409);
    const code = await this.#valueError(actor, rec, body.value);
    return { ownerKey, fieldKey, valid: code === null,
      errors: code ? [this.#errorEntry(fieldKey, code)] : [],
      auditChain: false };
  }
  #isVisible(rec, byKey, values, seen = new Set()) {
    if (!rec.visibility) return true;
    if (seen.has(rec.fieldKey)) return false;
    seen.add(rec.fieldKey);
    const dep = byKey.get(rec.visibility.dependsOnFieldKey);
    if (!dep) return false;
    if (!this.#isVisible(dep, byKey, values, seen)) return false;
    const depValue = values[dep.fieldKey];
    const { operator, value } = rec.visibility;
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
  async validateSubmission(actor, ownerKey, body = {}) {
    this.#role(actor, "tenant_admin", "editor", "form_filler");
    this.#body(body, ["values"]);
    if (!KEY_RE.test(ownerKey ?? "")) fail("VALIDATION");
    const all = this.#ownFields(actor, ownerKey);
    if (all.length === 0) fail("NOT_FOUND", 404);
    const published = all.filter((f) => f.status === "published");
    if (published.length === 0) {
      if (actor.role === "form_filler") fail("NOT_FOUND", 404);
      return { ownerKey, valid: false,
        errors: [this.#errorEntry(null, "NO_PUBLISHED_FIELDS")],
        visibleFieldKeys: [], hiddenFieldKeys: [],
        auditChain: false };
    }
    const values = body.values;
    if (!values || typeof values !== "object"
      || Array.isArray(values)
      || Object.keys(values).length > this.maxFieldsPerOwner)
      fail("VALIDATION");
    const byKey = new Map(published.map((f) => [f.fieldKey, f]));
    const visible = published.filter(
      (f) => this.#isVisible(f, byKey, values));
    const hidden = published.filter(
      (f) => !this.#isVisible(f, byKey, values));
    const errors = [];
    for (const k of Object.keys(values))
      if (!byKey.has(k))
        errors.push(this.#errorEntry(k, "UNKNOWN_FIELD"));
    for (const f of hidden)
      if (!this.#isEmpty(values[f.fieldKey]))
        errors.push(this.#errorEntry(f.fieldKey, "HIDDEN_FIELD_VALUE"));
    for (const f of visible) {
      const code = await this.#valueError(
        actor, f, values[f.fieldKey]);
      if (code) errors.push(this.#errorEntry(f.fieldKey, code));
    }
    return { ownerKey, valid: errors.length === 0, errors,
      visibleFieldKeys: visible.map((f) => f.fieldKey),
      hiddenFieldKeys: hidden.map((f) => f.fieldKey),
      auditChain: false };
  }

  screenData(actor, ownerKey = null, fieldKey = null) {
    this.#actor(actor);
    const list = this.listFields(actor, ownerKey);
    const field = ownerKey && fieldKey
      ? this.getField(actor, ownerKey, fieldKey)
      : (list.fields[0] ?? null);
    return { role: actor.role, actorId: actor.actorId,
      isStaff: this.#isStaff(actor), fields: list.fields, field,
      writesFrozen: this.#frozen(),
      ownerPortBound: this.ownerPortBound(),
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
    const own = this.#ownFields(actor);
    const byStatus = {}; const byType = {};
    for (const s of FIELD_STATES) byStatus[s] = 0;
    for (const t of FIELD_TYPES) byType[t] = 0;
    for (const f of own) { byStatus[f.status]++; byType[f.type]++; }
    return { fields: own.length,
      owners: new Set(own.map((f) => f.ownerKey)).size,
      byStatus, byType,
      personalFields: own.filter(
        (f) => f.classification === "personal").length,
      ownerPortBound: this.ownerPortBound(),
      filePortBound: this.filePortBound(),
      writesFrozen: this.#frozen(), auditChain: false,
      customers: 0, revenue: 0, pilot: 0 };
  }
}
