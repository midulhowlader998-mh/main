// ধাপ ৮৫১–৮৫৫ কনটেন্ট টাইপ মূল প্রবাহ। স্মৃতিভিত্তিক রেফারেন্স সেবা:
// উৎপাদনে Map-এর জায়গায় টেবিল বসবে, অবস্থা-যন্ত্র ও অনুমতির নিয়মই
// চুক্তি। ভাড়াটে নিজের ডিজিটাল ও শারীরিক বিষয়বস্তুর ধরন কাঠামোসহ সংজ্ঞায়িত
// করে; ক্ষেত্র বদলালে নতুন কাঠামো-সংস্করণ হয়, পুরোনো বিষয়বস্তু তার
// নিজের সংস্করণে অক্ষত থাকে, ব্যবহৃত ধরন মোছা যায় না (অনাথ নয়)।
// সৎ সীমা: প্রকাশ-পোর্ট (publishPort) অসংযুক্ত থাকলে বিষয়বস্তু
// publish_pending থাকে — প্রকাশিত বলে দাবি হয় না; entitlement
// পোর্ট অসংযুক্ত থাকলে সীমাবদ্ধ বিষয়বস্তুর মান আটকে থাকে (pending)।
// শিশু সুরক্ষা শ্রেণি কাঠামোতেই বাঁধা; অন্য ভাড়াটের সংজ্ঞা/খসড়া
// কখনো দেখা যায় না (NOT_FOUND)।
import { createHash } from "node:crypto";
import { fail } from "./errors.js";

// ভূমিকা শুধু ভাড়াটে-সদস্যপদ থেকে। কর্মী ভূমিকা (staff/super_admin/
// qa/verifier ইত্যাদি) staffGrant থাকলেও denied — কর্মীরা ভাড়াটের
// সংজ্ঞা বা খসড়ায় ঢুকতে পারে না। দেহ থেকে ভূমিকা কখনো আসে না।
export const CONTENT_ROLES = Object.freeze([
  "tenant_admin", "editor", "author", "member",
]);
export const CONTENT_PURPOSES = Object.freeze([
  "lesson", "announcement", "article", "product_info",
  "course_material", "document", "event_info", "media_info",
  // শারীরিক বাণিজ্যের ধরনও অনুমোদিত (Midul-এর ২০২৬-১২-২১
  // সংশোধন: তিনি নিজে শারীরিক পণ্য বিক্রি করবেন না, কিন্তু
  // platform বিক্রেতারা পারবে; e-commerce শারীরিক+ডিজিটাল)।
  // ধরন সংজ্ঞা মানেই checkout/fulfilment চালু নয় — সেটি
  // e-commerce ব্যবস্থার নিজের port-এর কাজ, এখানে দাবি নয়।
  "physical_product", "inventory", "warehouse", "restaurant_order",
  "travel_booking", "marketplace_listing",
]);
// সামাজিক ফিড এখনকার পরিধিতে নেই (বাতিল সিদ্ধান্ত) — এটি
// ডিজিটাল-সীমা নয়, শারীরিক/ডিজিটাল দুটোই উপরে অনুমোদিত।
export const FORBIDDEN_PURPOSES = Object.freeze([
  "social_post",
]);
export const FIELD_TYPES = Object.freeze([
  "short_text", "long_text", "number", "boolean",
  "choice", "media_ref", "reference",
]);
// শিশু সুরক্ষা শ্রেণি: দর্শক কে, তা সংজ্ঞাতেই বাঁধা।
export const AUDIENCE_CLASSES = Object.freeze([
  "general", "teen", "child_directed", "adult_only",
]);
export const ACCESS_CLASSES = Object.freeze([
  "public", "members", "entitled",
]);
export const PUBLISH_RULES = Object.freeze([
  "review_required", "editor_direct",
]);
export const TYPE_STATES = Object.freeze([
  "draft", "active", "retired", "withdrawn",
]);
export const ENTRY_STATES = Object.freeze([
  "draft", "in_review", "changes_requested",
  "publish_pending", "published", "withdrawn",
]);

const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "role", "staffGrant", "isAdmin", "superAdmin", "status", "state",
  "published", "publicVisible", "publicationRef", "entitled",
  "entitlementRef", "contentHash", "hash", "authorId", "createdBy",
  "reviewedBy", "publishedBy", "onBehalfOf", "auditChain",
  "writesEnabled", "killSwitch", "publishPortBound",
  "entitlementPortBound", "schemaVersion", "revision"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const KEY_RE = /^[a-z][a-z0-9-]{2,63}$/;
const FIELD_KEY_RE = /^[a-z][a-z0-9_]{1,63}$/;
const REF_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{2,255}$/;
const MARKUP_RE = /<[^>]*>|javascript:|on\w+\s*=|https?:\/\/|www\./i;
const SECRET_RE = /(password\s*[:=]|passwd\s*[:=]|api[_-]?key\s*[:=]|bearer\s+[A-Za-z0-9]|private[_-]?key|-----BEGIN|token\s*[:=])/i;
// সব শ্রেণিতে নিষিদ্ধ ক্ষেত্র-নাম: গোপন/আর্থিক/পরিচয়-নথি সংগ্রহ নয়।
const SENSITIVE_KEY_RE = /(password|passwd|secret|token|api_key|payment|card_number|bank|national_id|passport|nid_number)/i;
// শিশু-নির্দেশিত ধরনে শিশুর ব্যক্তিগত তথ্য/যোগাযোগ/অবস্থান/ছবির
// ক্ষেত্রই থাকতে পারে না; কিশোর শ্রেণিতে অবস্থান/যোগাযোগ নয়।
const CHILD_KEY_RE = /(location|gps|address|phone|email|contact|photo|image|video|chat|message|school_name|guardian)/i;
const TEEN_KEY_RE = /(location|gps|address|phone|contact)/i;
const RESERVED_FIELD_KEYS = new Set(["tenant_id", "actor_id", "role",
  "status", "state", "published", "author_id", "created_by",
  "schema_version", "content_hash"]);
const ACCESS_RANK = { public: 0, members: 1, entitled: 2 };
const isText = (v, min, max) =>
  typeof v === "string" && v.trim().length >= min && v.length <= max
  && !/[\u0000-\u001f]/.test(v);
const digest = (v) => createHash("sha256")
  .update(JSON.stringify(v)).digest("hex");

export class ContentTypeService {
  // publishPort: async ({tenantId, typeKey, entryId, schemaVersion,
  // contentHash}) => {published:true, publicationRef, entryId,
  // contentHash} — আসল প্রকাশ-ব্যবস্থায় পৌঁছানোর একমাত্র পথ।
  // অসংযুক্ত (null) হলে সব প্রকাশ সৎভাবে publish_pending থাকে।
  // entitlementPort: async ({tenantId, actorId, typeKey, entryId,
  // accessClass, audienceClass}) => {entitled:true, entitlementRef,
  // entryId} — সীমাবদ্ধ/প্রাপ্তবয়স্ক বিষয়বস্তু পড়ার একমাত্র পথ।
  // অসংযুক্ত হলে মান আটকে থাকে, entitlement pending বলে ঘোষিত।
  constructor({ writesEnabled = true, killSwitch = null,
    publishPort = null, entitlementPort = null, portTimeoutMs = 5000,
    maxTypesPerTenant = 200, maxEntriesPerType = 5000,
    maxFieldsPerType = 50, maxAuditRows = 5000 } = {}) {
    this.writesEnabled = writesEnabled;
    this.killSwitch = killSwitch;
    this.publishPort = publishPort;
    this.entitlementPort = entitlementPort;
    this.portTimeoutMs = portTimeoutMs;
    this.maxTypesPerTenant = maxTypesPerTenant;
    this.maxEntriesPerType = maxEntriesPerType;
    this.maxFieldsPerType = maxFieldsPerType;
    this.maxAuditRows = maxAuditRows;
    this.types = new Map(); // `${tenantId}\0${typeKey}` -> record
    this.audit = []; this.auditDropped = 0; this.seq = 0;
  }
  #actor(actor) {
    // সদস্যপদের বাইরের ভূমিকা (কর্মীসহ) সবসময় denied।
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !CONTENT_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
    return actor;
  }
  #role(actor, ...roles) {
    this.#actor(actor);
    if (!roles.includes(actor.role)) fail("FORBIDDEN", 403);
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
      try { return this.killSwitch.isEnabled("content_type") === false; }
      catch { return true; }
    }
    return false;
  }
  #writable() { if (this.#frozen()) fail("MODULE_DISABLED", 503); }
  isFrozen() { return this.#frozen(); }
  publishPortBound() { return typeof this.publishPort === "function"; }
  entitlementPortBound() {
    return typeof this.entitlementPort === "function";
  }
  #audit(actor, action, targetId, outcome = "ok") {
    // অডিটে শুধু কাজ ও লক্ষ্য-চাবি; বিষয়বস্তুর মান/শিরোনাম নয়।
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
  #type(actor, typeKey) {
    // অন্য ভাড়াটের সংজ্ঞা এই ভাড়াটের কাছে নেই বলেই উত্তর।
    const rec = typeof typeKey === "string"
      ? this.types.get(`${actor.tenantId}\0${typeKey}`) : undefined;
    if (!rec) fail("NOT_FOUND", 404);
    return rec;
  }
  #fields(value, audienceClass) {
    if (!Array.isArray(value) || value.length === 0
      || value.length > this.maxFieldsPerType) fail("VALIDATION");
    const seen = new Set();
    return value.map((f) => {
      if (!f || typeof f !== "object" || Array.isArray(f))
        fail("VALIDATION");
      for (const k of Object.keys(f))
        if (!["key", "labelBn", "labelEn", "type", "required",
          "maxLength", "options"].includes(k)) fail("FORBIDDEN_FIELD");
      if (!FIELD_KEY_RE.test(f.key ?? "")
        || RESERVED_FIELD_KEYS.has(f.key) || seen.has(f.key))
        fail("VALIDATION");
      seen.add(f.key);
      if (!FIELD_TYPES.includes(f.type)) fail("VALIDATION");
      if (typeof f.required !== "boolean") fail("VALIDATION");
      if (SENSITIVE_KEY_RE.test(f.key)) fail("VALIDATION");
      if (audienceClass === "child_directed"
        && (CHILD_KEY_RE.test(f.key)
          || f.type === "media_ref" || f.type === "reference"))
        fail("CHILD_SAFETY", 422);
      if (audienceClass === "teen" && TEEN_KEY_RE.test(f.key))
        fail("CHILD_SAFETY", 422);
      const isTextType = f.type === "short_text"
        || f.type === "long_text";
      let maxLength = null;
      if (isTextType) {
        maxLength = f.maxLength
          ?? (f.type === "short_text" ? 200 : 5000);
        if (!Number.isInteger(maxLength) || maxLength < 1
          || maxLength > 20000) fail("VALIDATION");
      } else if (f.maxLength !== undefined) fail("VALIDATION");
      let options = [];
      if (f.type === "choice") {
        if (!Array.isArray(f.options) || f.options.length < 2
          || f.options.length > 50
          || new Set(f.options).size !== f.options.length
          || f.options.some((o) => !isText(o, 1, 100)
            || MARKUP_RE.test(o))) fail("VALIDATION");
        options = f.options.map((o) => o.trim());
      } else if (f.options !== undefined) fail("VALIDATION");
      return { key: f.key,
        labelBn: this.#plain(f.labelBn, 1, 200),
        labelEn: this.#plain(f.labelEn, 1, 200),
        type: f.type, required: f.required, maxLength, options };
    });
  }
  #definition(body) {
    if (FORBIDDEN_PURPOSES.includes(body.purpose))
      fail("PURPOSE_NOT_IN_SCOPE", 422);
    if (!CONTENT_PURPOSES.includes(body.purpose)) fail("VALIDATION");
    if (!AUDIENCE_CLASSES.includes(body.audienceClass))
      fail("VALIDATION");
    const accessClass = body.accessClass ?? "members";
    const publishRule = body.publishRule ?? "review_required";
    if (!ACCESS_CLASSES.includes(accessClass)
      || !PUBLISH_RULES.includes(publishRule)) fail("VALIDATION");
    // শিশু সুরক্ষা শ্রেণির বাঁধা শর্ত: শিশু-নির্দেশিত কখনো public
    // নয়; শিশু/কিশোর/প্রাপ্তবয়স্ক শ্রেণিতে পর্যালোচনা আবশ্যিক;
    // প্রাপ্তবয়স্ক শুধু entitled (entitlement পোর্টই বয়স/অধিকার
    // যাচাই করে, অসংযুক্ত থাকলে পড়া আটকে থাকে)।
    if (body.audienceClass === "child_directed"
      && accessClass === "public") fail("CHILD_SAFETY", 422);
    if (body.audienceClass !== "general"
      && publishRule !== "review_required") fail("CHILD_SAFETY", 422);
    if (body.audienceClass === "adult_only"
      && accessClass !== "entitled") fail("CHILD_SAFETY", 422);
    let safeguardingNoteBn = null; let safeguardingNoteEn = null;
    if (body.audienceClass === "child_directed"
      || body.audienceClass === "teen") {
      if (!isText(body.safeguardingNoteBn, 10, 1000)
        || !isText(body.safeguardingNoteEn, 10, 1000))
        fail("CHILD_SAFETY", 422);
      safeguardingNoteBn = this.#plain(body.safeguardingNoteBn, 10, 1000);
      safeguardingNoteEn = this.#plain(body.safeguardingNoteEn, 10, 1000);
    } else if (body.safeguardingNoteBn !== undefined
      || body.safeguardingNoteEn !== undefined) {
      safeguardingNoteBn = this.#plain(body.safeguardingNoteBn, 1, 1000);
      safeguardingNoteEn = this.#plain(body.safeguardingNoteEn, 1, 1000);
    }
    return {
      titleBn: this.#plain(body.titleBn, 3, 200),
      titleEn: this.#plain(body.titleEn, 3, 200),
      descriptionBn: this.#plain(body.descriptionBn, 3, 1000),
      descriptionEn: this.#plain(body.descriptionEn, 3, 1000),
      purpose: body.purpose, audienceClass: body.audienceClass,
      accessClass, publishRule, safeguardingNoteBn, safeguardingNoteEn,
      fields: this.#fields(body.fields, body.audienceClass),
    };
  }
  #typeView(rec) {
    const entries = [...rec.entries.values()];
    const byStatus = {};
    for (const s of ENTRY_STATES) byStatus[s] = 0;
    for (const e of entries) byStatus[e.status]++;
    return {
      typeKey: rec.typeKey, status: rec.status,
      titleBn: rec.titleBn, titleEn: rec.titleEn,
      descriptionBn: rec.descriptionBn,
      descriptionEn: rec.descriptionEn,
      purpose: rec.purpose, audienceClass: rec.audienceClass,
      accessClass: rec.accessClass, publishRule: rec.publishRule,
      safeguardingNoteBn: rec.safeguardingNoteBn,
      safeguardingNoteEn: rec.safeguardingNoteEn,
      schemaVersion: rec.schemaVersion,
      fields: structuredClone(rec.fields),
      versions: rec.versions.map((v) => ({
        schemaVersion: v.schemaVersion,
        fieldKeys: v.fields.map((f) => f.key),
        fields: structuredClone(v.fields) })),
      createdBy: rec.createdBy, revision: rec.revision,
      entryCount: entries.length, entriesByStatus: byStatus,
      publishPending: byStatus.publish_pending,
      publishedCount: byStatus.published,
      publishPortBound: this.publishPortBound(),
      entitlementPortBound: this.entitlementPortBound(),
      auditChain: false,
    };
  }

  // ---- ধরন তৈরি/বদল: সংজ্ঞা ভাড়াটে-অ্যাডমিনের, অন্যের নয় ----
  createType(actor, body = {}) {
    this.#role(actor, "tenant_admin");
    this.#body(body, ["typeKey", "titleBn", "titleEn", "descriptionBn",
      "descriptionEn", "purpose", "audienceClass", "accessClass",
      "publishRule", "safeguardingNoteBn", "safeguardingNoteEn",
      "fields"]);
    this.#writable();
    if (!KEY_RE.test(body.typeKey ?? "")) fail("VALIDATION");
    const def = this.#definition(body);
    const key = `${actor.tenantId}\0${body.typeKey}`;
    const existing = this.types.get(key);
    if (existing) {
      const same = digest(def) === digest({
        titleBn: existing.titleBn, titleEn: existing.titleEn,
        descriptionBn: existing.descriptionBn,
        descriptionEn: existing.descriptionEn,
        purpose: existing.purpose,
        audienceClass: existing.audienceClass,
        accessClass: existing.accessClass,
        publishRule: existing.publishRule,
        safeguardingNoteBn: existing.safeguardingNoteBn,
        safeguardingNoteEn: existing.safeguardingNoteEn,
        fields: existing.fields });
      if (!same) fail("TYPE_EXISTS", 409);
      return { ...this.#typeView(existing), alreadyExists: true };
    }
    // একই নামে দুই ধরন নয় (নিজের ভাড়াটের ভিতরে)।
    const titleClash = [...this.types.values()].some((t) =>
      t.tenantId === actor.tenantId
      && (t.titleBn === def.titleBn || t.titleEn === def.titleEn));
    if (titleClash) fail("TYPE_EXISTS", 409);
    const own = [...this.types.values()]
      .filter((t) => t.tenantId === actor.tenantId).length;
    if (own >= this.maxTypesPerTenant) fail("LIMIT_REACHED", 409);
    const rec = { tenantId: actor.tenantId, typeKey: body.typeKey,
      ...def, status: "draft", schemaVersion: 1,
      versions: [{ schemaVersion: 1, fields: structuredClone(def.fields) }],
      createdBy: actor.actorId, revision: 1, entries: new Map() };
    this.types.set(key, rec);
    this.#audit(actor, "content_type.created", rec.typeKey);
    return { ...this.#typeView(rec), alreadyExists: false };
  }
  listTypes(actor) {
    this.#actor(actor);
    const types = [...this.types.values()]
      .filter((t) => t.tenantId === actor.tenantId)
      .sort((a, b) => a.typeKey.localeCompare(b.typeKey))
      .map((t) => this.#typeView(t));
    return { types, total: types.length,
      publishPortBound: this.publishPortBound(),
      entitlementPortBound: this.entitlementPortBound(),
      auditChain: false };
  }
  getType(actor, typeKey) {
    this.#actor(actor);
    return this.#typeView(this.#type(actor, typeKey));
  }
  // ক্ষেত্র বদল = নতুন কাঠামো-সংস্করণ; পুরোনো বিষয়বস্তু তার নিজের
  // সংস্করণে থাকে, ভাঙে না। ক্ষেত্র মোছা/ধরন-বদল/বাধ্যতামূলক
  // শিথিল নিষিদ্ধ; প্রবেশাধিকার/পর্যালোচনা শিথিল নিষিদ্ধ।
  updateType(actor, typeKey, body = {}) {
    this.#role(actor, "tenant_admin");
    this.#body(body, ["titleBn", "titleEn", "descriptionBn",
      "descriptionEn", "accessClass", "publishRule", "fields",
      "expectedRevision"]);
    this.#writable();
    const rec = this.#type(actor, typeKey);
    if (rec.status === "retired" || rec.status === "withdrawn")
      fail("INVALID_STATE", 409);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    if (body.accessClass !== undefined) {
      if (!ACCESS_CLASSES.includes(body.accessClass))
        fail("VALIDATION");
      if (ACCESS_RANK[body.accessClass]
        < ACCESS_RANK[rec.accessClass]) fail("LOOSENING_FORBIDDEN", 422);
      if (rec.audienceClass === "child_directed"
        && body.accessClass === "public") fail("CHILD_SAFETY", 422);
    }
    if (body.publishRule !== undefined) {
      if (!PUBLISH_RULES.includes(body.publishRule)) fail("VALIDATION");
      if (rec.publishRule === "review_required"
        && body.publishRule === "editor_direct")
        fail("LOOSENING_FORBIDDEN", 422);
    }
    let newFields = null;
    if (body.fields !== undefined) {
      newFields = this.#fields(body.fields, rec.audienceClass);
      const byKey = new Map(newFields.map((f) => [f.key, f]));
      for (const old of rec.fields) {
        const next = byKey.get(old.key);
        if (!next || next.type !== old.type
          || (old.required && !next.required)
          || (old.type === "choice"
            && old.options.some((o) => !next.options.includes(o))))
          fail("SCHEMA_BREAKING", 422);
      }
    }
    for (const f of ["titleBn", "titleEn"])
      if (body[f] !== undefined) rec[f] = this.#plain(body[f], 3, 200);
    for (const f of ["descriptionBn", "descriptionEn"])
      if (body[f] !== undefined) rec[f] = this.#plain(body[f], 3, 1000);
    if (body.accessClass !== undefined)
      rec.accessClass = body.accessClass;
    if (body.publishRule !== undefined)
      rec.publishRule = body.publishRule;
    let versionBumped = false;
    if (newFields
      && digest(newFields) !== digest(rec.fields)) {
      rec.fields = newFields;
      rec.schemaVersion++;
      rec.versions.push({ schemaVersion: rec.schemaVersion,
        fields: structuredClone(newFields) });
      versionBumped = true;
    }
    rec.revision++;
    this.#audit(actor, "content_type.updated", rec.typeKey);
    return { ...this.#typeView(rec), versionBumped };
  }
  activateType(actor, typeKey, body = {}) {
    this.#role(actor, "tenant_admin");
    this.#body(body, ["expectedRevision"]);
    this.#writable();
    const rec = this.#type(actor, typeKey);
    if (rec.status === "active")
      return { ...this.#typeView(rec), alreadyActive: true };
    if (rec.status !== "draft") fail("INVALID_STATE", 409);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    rec.status = "active"; rec.revision++;
    this.#audit(actor, "content_type.activated", rec.typeKey);
    return { ...this.#typeView(rec), alreadyActive: false };
  }
  // বন্ধ/প্রত্যাহার/কড়া করা kill-switch বন্ধ অবস্থাতেও চলে;
  // শিথিল করার কোনো পথই নেই। মোছার পদ্ধতিই নেই — বিষয়বস্তু
  // অনাথ হয় না।
  retireType(actor, typeKey, body = {}) {
    this.#role(actor, "tenant_admin");
    this.#body(body, ["reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.#type(actor, typeKey);
    if (rec.status === "retired")
      return { ...this.#typeView(rec), alreadyRetired: true };
    if (rec.status === "withdrawn") fail("INVALID_STATE", 409);
    rec.status = "retired"; rec.revision++;
    this.#audit(actor, "content_type.retired", rec.typeKey);
    return { ...this.#typeView(rec), alreadyRetired: false };
  }
  withdrawType(actor, typeKey, body = {}) {
    this.#role(actor, "tenant_admin");
    this.#body(body, ["reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.#type(actor, typeKey);
    if (rec.status === "withdrawn")
      return { ...this.#typeView(rec), alreadyWithdrawn: true };
    rec.status = "withdrawn"; rec.revision++;
    this.#audit(actor, "content_type.withdrawn", rec.typeKey);
    return { ...this.#typeView(rec), alreadyWithdrawn: false };
  }
  // কড়া করা: প্রবেশাধিকার শুধু ওপরে, পর্যালোচনা শুধু আবশ্যিকের দিকে।
  tightenType(actor, typeKey, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["accessClass", "requireReview"]);
    const rec = this.#type(actor, typeKey);
    if (rec.status === "withdrawn") fail("INVALID_STATE", 409);
    let changed = false;
    if (body.accessClass !== undefined) {
      if (!ACCESS_CLASSES.includes(body.accessClass))
        fail("VALIDATION");
      if (ACCESS_RANK[body.accessClass]
        < ACCESS_RANK[rec.accessClass]) fail("LOOSENING_FORBIDDEN", 422);
      if (ACCESS_RANK[body.accessClass]
        > ACCESS_RANK[rec.accessClass]) {
        rec.accessClass = body.accessClass; changed = true;
      }
    }
    if (body.requireReview !== undefined) {
      if (body.requireReview !== true) fail("LOOSENING_FORBIDDEN", 422);
      if (rec.publishRule !== "review_required") {
        rec.publishRule = "review_required"; changed = true;
      }
    }
    if (!changed)
      return { ...this.#typeView(rec), alreadyTight: true };
    rec.revision++;
    this.#audit(actor, "content_type.tightened", rec.typeKey);
    return { ...this.#typeView(rec), alreadyTight: false };
  }

  // ---- বিষয়বস্তু: খসড়া আংশিক হতে পারে, প্রকাশ পূর্ণ ছাড়া নয় ----
  #validateValues(fields, values, { complete }) {
    if (!values || typeof values !== "object" || Array.isArray(values))
      fail("VALIDATION");
    const byKey = new Map(fields.map((f) => [f.key, f]));
    for (const k of Object.keys(values))
      if (!byKey.has(k)) fail("FORBIDDEN_FIELD");
    const out = {};
    for (const f of fields) {
      const v = values[f.key];
      if (v === undefined || v === null || v === "") {
        if (complete && f.required)
          fail("REQUIRED_FIELD_MISSING", 422, { field: f.key });
        continue;
      }
      if (f.type === "short_text" || f.type === "long_text") {
        if (!isText(v, 1, f.maxLength)) fail("VALIDATION");
        if (MARKUP_RE.test(v)) fail("PLAIN_TEXT_ONLY", 422);
        if (SECRET_RE.test(v)) fail("SECRET_IN_CONTENT", 422);
        out[f.key] = v.trim();
      } else if (f.type === "number") {
        if (typeof v !== "number" || !Number.isFinite(v)
          || Math.abs(v) > 1e12) fail("VALIDATION");
        out[f.key] = v;
      } else if (f.type === "boolean") {
        if (typeof v !== "boolean") fail("VALIDATION");
        out[f.key] = v;
      } else if (f.type === "choice") {
        if (!f.options.includes(v)) fail("VALIDATION");
        out[f.key] = v;
      } else { // media_ref / reference: সূত্র মাত্র, বাইরের লিংক নয়
        if (typeof v !== "string" || !REF_RE.test(v)
          || MARKUP_RE.test(v)) fail("VALIDATION");
        if (SECRET_RE.test(v)) fail("SECRET_IN_CONTENT", 422);
        out[f.key] = v;
      }
    }
    return out;
  }
  #entry(rec, entryId) {
    const entry = typeof entryId === "string"
      ? rec.entries.get(entryId) : undefined;
    if (!entry) fail("NOT_FOUND", 404);
    return entry;
  }
  #isManager(actor) {
    return actor.role === "tenant_admin" || actor.role === "editor";
  }
  #canSee(actor, rec, entry) {
    if (this.#isManager(actor)) return true;
    if (entry.authorId === actor.actorId) return true;
    // সদস্য/অন্য লেখক শুধু প্রকাশিত বিষয়বস্তু; খসড়া অস্তিত্বহীন।
    return entry.status === "published"
      && rec.status !== "withdrawn";
  }
  async #entitlement(actor, rec, entry) {
    // ব্যবস্থাপক ও নিজের লেখক কাজের জন্য মান দেখেন; বাকিদের জন্য
    // entitled/প্রাপ্তবয়স্ক মান entitlement পোর্ট ছাড়া আটকে থাকে।
    if (this.#isManager(actor) || entry.authorId === actor.actorId)
      return { status: "management_view", canRead: true, ref: null };
    if (rec.accessClass !== "entitled"
      && rec.audienceClass !== "adult_only")
      return { status: "not_required", canRead: true, ref: null };
    if (!this.entitlementPortBound())
      return { status: "pending_port_unbound", canRead: false,
        ref: null };
    let timer;
    try {
      const result = await Promise.race([
        Promise.resolve().then(() => this.entitlementPort({
          tenantId: rec.tenantId, actorId: actor.actorId,
          typeKey: rec.typeKey, entryId: entry.entryId,
          accessClass: rec.accessClass,
          audienceClass: rec.audienceClass })),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("timeout")),
            this.portTimeoutMs);
        }),
      ]);
      if (!result || result.entitled !== true)
        return { status: "denied", canRead: false, ref: null };
      if ((result.entryId !== undefined
          && result.entryId !== entry.entryId)
        || typeof result.entitlementRef !== "string"
        || result.entitlementRef.trim().length < 3)
        return { status: "pending_port_mismatch", canRead: false,
          ref: null };
      return { status: "entitled", canRead: true,
        ref: result.entitlementRef.slice(0, 255) };
    } catch {
      return { status: "pending_port_failed", canRead: false,
        ref: null };
    } finally { clearTimeout(timer); }
  }
  async #entryView(actor, rec, entry) {
    const ent = await this.#entitlement(actor, rec, entry);
    const version = rec.versions.find(
      (v) => v.schemaVersion === entry.schemaVersion);
    return {
      entryId: entry.entryId, typeKey: rec.typeKey,
      status: entry.status, schemaVersion: entry.schemaVersion,
      fieldKeys: version ? version.fields.map((f) => f.key) : [],
      authorId: entry.authorId, reviewedBy: entry.reviewedBy,
      values: ent.canRead ? structuredClone(entry.values) : null,
      valuesWithheld: !ent.canRead,
      entitlementStatus: ent.status, entitlementRef: ent.ref,
      entitlementPortBound: this.entitlementPortBound(),
      publicationStatus: entry.publicationStatus,
      publicationRef: entry.publicationRef,
      publishPortBound: this.publishPortBound(),
      // প্রকাশিত মানেই জীবন্ত নয়: ধরন প্রত্যাহার হলে জনসমক্ষে নয়।
      publicVisible: entry.status === "published"
        && rec.status === "active" && rec.accessClass === "public",
      publishedLive: entry.status === "published"
        && rec.status !== "withdrawn",
      revision: entry.revision,
      revisions: entry.revisions.map((r) => ({
        revision: r.revision, editedBy: r.editedBy,
        schemaVersion: r.schemaVersion })),
      auditChain: false,
    };
  }
  async createEntry(actor, typeKey, body = {}) {
    this.#role(actor, "tenant_admin", "editor", "author");
    this.#body(body, ["entryKey", "values"]);
    this.#writable();
    const rec = this.#type(actor, typeKey);
    if (rec.status !== "active") fail("INVALID_STATE", 409);
    if (!KEY_RE.test(body.entryKey ?? "")) fail("VALIDATION");
    const values = this.#validateValues(rec.fields, body.values,
      { complete: false });
    const existing = rec.entries.get(body.entryKey);
    if (existing) {
      const same = existing.authorId === actor.actorId
        && digest(values) === digest(existing.values)
        && existing.schemaVersion === rec.schemaVersion;
      if (!same) fail("ENTRY_EXISTS", 409);
      return { ...(await this.#entryView(actor, rec, existing)),
        alreadyExists: true };
    }
    if (rec.entries.size >= this.maxEntriesPerType)
      fail("LIMIT_REACHED", 409);
    const entry = { entryId: body.entryKey, authorId: actor.actorId,
      status: "draft", schemaVersion: rec.schemaVersion, values,
      reviewedBy: null, publicationStatus: "not_published",
      publicationRef: null, revision: 1,
      revisions: [{ revision: 1, editedBy: actor.actorId,
        schemaVersion: rec.schemaVersion,
        values: structuredClone(values) }] };
    rec.entries.set(entry.entryId, entry);
    this.#audit(actor, "content_type.entry_created",
      `${rec.typeKey}/${entry.entryId}`);
    return { ...(await this.#entryView(actor, rec, entry)),
      alreadyExists: false };
  }
  async listEntries(actor, typeKey) {
    this.#actor(actor);
    const rec = this.#type(actor, typeKey);
    const visible = [...rec.entries.values()]
      .filter((e) => this.#canSee(actor, rec, e))
      .sort((a, b) => a.entryId.localeCompare(b.entryId));
    const entries = [];
    for (const e of visible)
      entries.push(await this.#entryView(actor, rec, e));
    return { typeKey: rec.typeKey, entries, total: entries.length,
      publishPending: entries
        .filter((e) => e.status === "publish_pending").length,
      auditChain: false };
  }
  async getEntry(actor, typeKey, entryId) {
    this.#actor(actor);
    const rec = this.#type(actor, typeKey);
    const entry = this.#entry(rec, entryId);
    if (!this.#canSee(actor, rec, entry)) fail("NOT_FOUND", 404);
    return this.#entryView(actor, rec, entry);
  }
  async updateEntry(actor, typeKey, entryId, body = {}) {
    this.#role(actor, "tenant_admin", "editor", "author");
    this.#body(body, ["values", "expectedRevision"]);
    this.#writable();
    const rec = this.#type(actor, typeKey);
    const entry = this.#entry(rec, entryId);
    if (!this.#isManager(actor)
      && entry.authorId !== actor.actorId) fail("NOT_FOUND", 404);
    if (entry.status === "withdrawn"
      || entry.status === "publish_pending")
      fail("INVALID_STATE", 409);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== entry.revision)
      fail("REVISION_CONFLICT", 409);
    // পুরোনো বিষয়বস্তু তার নিজের কাঠামো-সংস্করণেই সম্পাদিত হয়।
    const version = rec.versions.find(
      (v) => v.schemaVersion === entry.schemaVersion);
    entry.values = this.#validateValues(version.fields, body.values,
      { complete: false });
    entry.revision++;
    entry.revisions.push({ revision: entry.revision,
      editedBy: actor.actorId, schemaVersion: entry.schemaVersion,
      values: structuredClone(entry.values) });
    if (entry.status === "published"
      || entry.status === "in_review") {
      // বদলালে আবার খসড়া: পুরোনো প্রকাশ নতুন লেখার প্রমাণ নয়।
      entry.status = "draft"; entry.reviewedBy = null;
      entry.publicationStatus = "not_published";
      entry.publicationRef = null;
    }
    this.#audit(actor, "content_type.entry_updated",
      `${rec.typeKey}/${entry.entryId}`);
    return this.#entryView(actor, rec, entry);
  }
  async submitEntry(actor, typeKey, entryId, body = {}) {
    this.#role(actor, "tenant_admin", "editor", "author");
    this.#body(body, []);
    this.#writable();
    const rec = this.#type(actor, typeKey);
    const entry = this.#entry(rec, entryId);
    if (!this.#isManager(actor)
      && entry.authorId !== actor.actorId) fail("NOT_FOUND", 404);
    if (entry.status !== "draft"
      && entry.status !== "changes_requested")
      fail("INVALID_STATE", 409);
    const version = rec.versions.find(
      (v) => v.schemaVersion === entry.schemaVersion);
    this.#validateValues(version.fields, entry.values,
      { complete: true });
    entry.status = "in_review"; entry.revision++;
    this.#audit(actor, "content_type.entry_submitted",
      `${rec.typeKey}/${entry.entryId}`);
    return this.#entryView(actor, rec, entry);
  }
  // পরিবর্তন চাওয়া নিরাপত্তার পথ: বন্ধ অবস্থাতেও চলে।
  async requestChanges(actor, typeKey, entryId, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.#type(actor, typeKey);
    const entry = this.#entry(rec, entryId);
    if (entry.authorId === actor.actorId) fail("SELF_PUBLISH", 403);
    if (entry.status !== "in_review"
      && entry.status !== "publish_pending")
      fail("INVALID_STATE", 409);
    entry.status = "changes_requested";
    entry.reviewedBy = actor.actorId;
    entry.publicationStatus = "not_published";
    entry.publicationRef = null; entry.revision++;
    this.#audit(actor, "content_type.entry_changes_requested",
      `${rec.typeKey}/${entry.entryId}`);
    return this.#entryView(actor, rec, entry);
  }
  async #publishViaPort(rec, entry, contentHash) {
    if (!this.publishPortBound())
      return { published: false, reason: "port_unbound", ref: null };
    let timer;
    try {
      const result = await Promise.race([
        Promise.resolve().then(() => this.publishPort({
          tenantId: rec.tenantId, typeKey: rec.typeKey,
          entryId: entry.entryId,
          schemaVersion: entry.schemaVersion, contentHash })),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("timeout")),
            this.portTimeoutMs);
        }),
      ]);
      if (!result || result.published !== true)
        return { published: false, reason: "port_declined", ref: null };
      if ((result.entryId !== undefined
          && result.entryId !== entry.entryId)
        || (result.contentHash !== undefined
          && result.contentHash !== contentHash)
        || typeof result.publicationRef !== "string"
        || result.publicationRef.trim().length < 3)
        return { published: false, reason: "port_mismatch", ref: null };
      return { published: true, reason: "port_published",
        ref: result.publicationRef.slice(0, 255) };
    } catch {
      return { published: false, reason: "port_failed", ref: null };
    } finally { clearTimeout(timer); }
  }
  // প্রকাশ লেখকের কাজ নয়: সম্পাদক/অ্যাডমিন, নিজের লেখা হলে নয়।
  // পোর্ট নিশ্চিত না করলে publish_pending — ভুয়া প্রকাশ কখনো নয়।
  async publishEntry(actor, typeKey, entryId, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["expectedRevision"]);
    this.#writable();
    const rec = this.#type(actor, typeKey);
    const entry = this.#entry(rec, entryId);
    if (entry.authorId === actor.actorId) fail("SELF_PUBLISH", 403);
    if (rec.status !== "active") fail("INVALID_STATE", 409);
    const directOk = rec.publishRule === "editor_direct"
      && entry.status === "draft";
    if (entry.status !== "in_review"
      && entry.status !== "publish_pending" && !directOk) {
      if (entry.status === "published")
        return { ...(await this.#entryView(actor, rec, entry)),
          alreadyPublished: true };
      fail("INVALID_STATE", 409);
    }
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== entry.revision)
      fail("REVISION_CONFLICT", 409);
    const version = rec.versions.find(
      (v) => v.schemaVersion === entry.schemaVersion);
    this.#validateValues(version.fields, entry.values,
      { complete: true });
    const contentHash = digest({ typeKey: rec.typeKey,
      entryId: entry.entryId, schemaVersion: entry.schemaVersion,
      values: entry.values });
    const verdict = await this.#publishViaPort(rec, entry, contentHash);
    entry.reviewedBy = actor.actorId;
    entry.revision++;
    if (verdict.published) {
      entry.status = "published";
      entry.publicationStatus = "published";
      entry.publicationRef = verdict.ref;
    } else {
      entry.status = "publish_pending";
      entry.publicationStatus = `pending_${verdict.reason}`;
      entry.publicationRef = null;
    }
    this.#audit(actor, verdict.published
      ? "content_type.entry_published"
      : "content_type.entry_publish_pending",
    `${rec.typeKey}/${entry.entryId}`,
    verdict.published ? "ok" : "pending");
    return { ...(await this.#entryView(actor, rec, entry)),
      alreadyPublished: false };
  }
  async withdrawEntry(actor, typeKey, entryId, body = {}) {
    this.#role(actor, "tenant_admin", "editor", "author");
    this.#body(body, ["reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.#type(actor, typeKey);
    const entry = this.#entry(rec, entryId);
    if (!this.#isManager(actor)
      && entry.authorId !== actor.actorId) fail("NOT_FOUND", 404);
    if (entry.status === "withdrawn")
      return { ...(await this.#entryView(actor, rec, entry)),
        alreadyWithdrawn: true };
    entry.status = "withdrawn";
    entry.publicationStatus = "withdrawn";
    entry.publicationRef = null; entry.revision++;
    this.#audit(actor, "content_type.entry_withdrawn",
      `${rec.typeKey}/${entry.entryId}`);
    return { ...(await this.#entryView(actor, rec, entry)),
      alreadyWithdrawn: false };
  }

  screenData(actor, typeKey = null) {
    this.#actor(actor);
    const list = this.listTypes(actor);
    const type = typeKey ? this.getType(actor, typeKey)
      : (list.types[0] ?? null);
    let entries = [];
    if (type) {
      const rec = this.#type(actor, type.typeKey);
      entries = [...rec.entries.values()]
        .filter((e) => this.#canSee(actor, rec, e))
        .sort((a, b) => a.entryId.localeCompare(b.entryId))
        .map((e) => ({ entryId: e.entryId, status: e.status,
          schemaVersion: e.schemaVersion, authorId: e.authorId,
          publicationStatus: e.publicationStatus,
          valuesWithheld: !(this.#isManager(actor)
            || e.authorId === actor.actorId)
            && (rec.accessClass === "entitled"
              || rec.audienceClass === "adult_only") }));
    }
    return { role: actor.role, actorId: actor.actorId,
      types: list.types, type, entries,
      writesFrozen: this.#frozen(),
      publishPortBound: this.publishPortBound(),
      entitlementPortBound: this.entitlementPortBound(),
      auditChain: false };
  }
  auditTrail(actor) {
    this.#role(actor, "tenant_admin");
    return { entries: structuredClone(this.audit),
      total: this.audit.length, auditDropped: this.auditDropped,
      auditChain: false };
  }
  stats(actor) {
    this.#role(actor, "tenant_admin");
    const own = [...this.types.values()]
      .filter((t) => t.tenantId === actor.tenantId);
    const byStatus = {};
    for (const s of TYPE_STATES) byStatus[s] = 0;
    for (const t of own) byStatus[t.status]++;
    const entries = own.flatMap((t) => [...t.entries.values()]);
    const entryByStatus = {};
    for (const s of ENTRY_STATES) entryByStatus[s] = 0;
    for (const e of entries) entryByStatus[e.status]++;
    return { types: own.length, byStatus, entries: entries.length,
      entryByStatus,
      publishPending: entryByStatus.publish_pending,
      published: entryByStatus.published,
      publishPortBound: this.publishPortBound(),
      entitlementPortBound: this.entitlementPortBound(),
      writesFrozen: this.#frozen(), auditChain: false,
      customers: 0, revenue: 0, pilot: 0 };
  }
}
