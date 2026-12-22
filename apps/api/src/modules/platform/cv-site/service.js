// ধাপ ৯১১–৯১৫ সিভি সাইট মূল প্রবাহ। স্মৃতিভিত্তিক রেফারেন্স সেবা:
// উৎপাদনে Map-এর জায়গায় টেবিল বসবে, অবস্থা-যন্ত্র ও অনুমতির নিয়মই
// চুক্তি। একজন প্রাপ্তবয়স্ক নিজের শিক্ষা, অভিজ্ঞতা, দক্ষতা ও কাজের
// নমুনা সাজিয়ে প্রকাশ্য সিভি পৃষ্ঠা বানান এবং প্রকাশিত রূপ থেকে
// PDF রপ্তানি চান। সৎ সীমা: সিভির সব তথ্যই মালিকের নিজের দাবি —
// claimStatus সবসময় self_declared_unverified; প্রমাণের লিংক বা
// সনদের উল্লেখ থাকলেও প্ল্যাটফর্ম যোগ্যতা/সনদ যাচাই করেছে বলে
// কখনো দেখানো হয় না, যাচাইয়ের ক্ষেত্রই গ্রহণ করা হয় না। বয়সের
// ঘোষণাও স্ব-ঘোষণা মাত্র (ageVerified সবসময় false); শিশুর সিভি
// নয়, জন্মতারিখ/জাতীয় পরিচয় সংগ্রহই হয় না। ব্যক্তিগত যোগাযোগ
// মালিকের নিয়ন্ত্রণে: সাধারণত লুকানো, প্রকাশের পছন্দ আলাদা, লুকানো ও
// মোছা বন্ধ-অবস্থাতেও চলে। প্রকাশ-পোর্ট (publishPort) অসংযুক্ত/
// অস্বীকার/ব্যর্থ/অমিল হলে publish_pending — জনসমক্ষে নয়; রপ্তানি
// পোর্ট (exportPort) অসংযুক্ত হলে export_pending, ভুয়া ফাইল/লিংক
// নয়। অন্যের সিভি (খসড়া, যোগাযোগ, রপ্তানি) সব পথে NOT_FOUND।
import { createHash } from "node:crypto";
import { fail } from "./errors.js";

// ভূমিকা শুধু সদস্যপদ থেকে (খণ্ড: সিভির মালিক, অতিথি দর্শক,
// নিয়োগকর্তা দর্শক, মডারেটর)। কর্মী ভূমিকা staffGrant থাকলেও
// denied। মডারেটর অন্যের খসড়া/যোগাযোগ দেখেন না; শুধু অপব্যবহারে
// প্রত্যাহার ও ফেরত দেওয়া।
export const CV_ROLES = Object.freeze([
  "cv_owner", "employer", "viewer", "moderator",
]);
export const CV_STATES = Object.freeze([
  "draft", "publish_pending", "published", "withdrawn",
]);
export const ENTRY_KINDS = Object.freeze([
  "education", "experience", "project", "language",
  "certificate_claim",
]);
export const SKILL_LEVELS = Object.freeze([
  "beginner", "intermediate", "advanced", "expert",
]);
export const CONTACT_VISIBILITIES = Object.freeze([
  "hidden", "employers", "public",
]);
export const EXPORT_FORMATS = Object.freeze(["pdf"]);
export const EXPORT_STATES = Object.freeze([
  "export_pending", "export_ready", "revoked",
]);
export const CLAIM_STATUS = "self_declared_unverified";
export const RESERVED_SLUGS = Object.freeze([
  "admin", "api", "login", "logout", "register", "account",
  "settings", "dashboard", "preview", "draft", "publish", "export",
  "screen", "audit", "stats", "cv", "cv-site", "public", "profile",
]);

const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "ownerId", "userId", "user_id", "role", "staffGrant", "isAdmin",
  "superAdmin", "status", "state", "visibilityStatus", "published",
  "publicVisible", "publicationRef", "publishedRevision",
  "pendingRevision", "verified", "isVerified", "credentialVerified",
  "certificateVerified", "qualificationVerified", "ageVerified",
  "endorsed", "endorsedBy", "claimStatus", "dateOfBirth", "birthDate",
  "age", "nationalId", "passport", "contentHash", "hash", "fileId",
  "fileRef", "downloadUrl", "exportId", "auditChain", "writesEnabled",
  "killSwitch", "publishPortBound", "exportPortBound", "viewCount",
  "visitorCount", "revision", "withdrawnBy", "onBehalfOf"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SLUG_RE = /^[a-z][a-z0-9-]{2,63}$/;
const KEY_RE = /^[a-z][a-z0-9_-]{1,63}$/;
const LABEL_RE = /^(19|20)\d\d(-(0[1-9]|1[0-2]))?$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_RE = /^\+?[0-9][0-9 -]{6,19}$/;
const MARKUP_RE = /<[^>]*>|javascript:|data:text\/html|on\w+\s*=/i;
const SECRET_RE = /(password\s*[:=]|passwd\s*[:=]|api[_-]?key\s*[:=]|bearer\s+[A-Za-z0-9]|private[_-]?key|-----BEGIN|token\s*[:=])/i;
const CONTACT_RANK = { hidden: 0, employers: 1, public: 2 };
const isText = (v, min, max) =>
  typeof v === "string" && v.trim().length >= min && v.length <= max
  && !/[\u0000-\u001f]/.test(v);
const digest = (v) => createHash("sha256")
  .update(JSON.stringify(v)).digest("hex");
// লেখার ভিতরে ফোন/ইমেইল: যোগাযোগ আলাদা ক্ষেত্রেই থাকবে, যাতে
// মালিকের লুকানোর পছন্দ বিবরণের ভিতর দিয়ে ফাঁস না হয়।
const hasContact = (v) => {
  if (/[^\s@]+@[^\s@]+\.[^\s@]{2,}/.test(v)) return true;
  for (const m of v.matchAll(/\+?\d[\d -]{7,}\d/g)) {
    const digits = m[0].replace(/\D/g, "");
    if (digits.length >= 10
      && (m[0].startsWith("+") || digits.startsWith("0"))) return true;
  }
  return false;
};

export class CvSiteService {
  // publishPort: async ({tenantId, slug, revision, contentHash}) =>
  // {published:true, publicationRef, slug, revision, contentHash} —
  // আসল প্রকাশ-ব্যবস্থায় পৌঁছানোর একমাত্র পথ। অসংযুক্ত (null) হলে
  // সব প্রকাশ সৎভাবে publish_pending থাকে, জনসমক্ষে নয়।
  // exportPort: async ({tenantId, slug, format, revision,
  // contentHash}) => {ready:true, fileRef, format, revision,
  // contentHash} — আসল PDF তৈরির একমাত্র পথ। অসংযুক্ত হলে
  // export_pending; ভুয়া ফাইল-সূত্র বা নামানোর লিংক বানানো হয় না।
  constructor({ writesEnabled = true, killSwitch = null,
    publishPort = null, exportPort = null, portTimeoutMs = 5000,
    maxProfilesPerTenant = 5000, maxEntriesPerProfile = 100,
    maxSkillsPerProfile = 100, maxExportsPerProfile = 50,
    maxAuditRows = 5000 } = {}) {
    this.writesEnabled = writesEnabled;
    this.killSwitch = killSwitch;
    this.publishPort = publishPort;
    this.exportPort = exportPort;
    this.portTimeoutMs = portTimeoutMs;
    this.maxProfilesPerTenant = maxProfilesPerTenant;
    this.maxEntriesPerProfile = maxEntriesPerProfile;
    this.maxSkillsPerProfile = maxSkillsPerProfile;
    this.maxExportsPerProfile = maxExportsPerProfile;
    this.maxAuditRows = maxAuditRows;
    this.profiles = new Map(); // `${tenantId}\0${slug}` -> record
    this.audit = []; this.auditDropped = 0; this.seq = 0;
    this.exportSeq = 0;
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !CV_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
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
      try { return this.killSwitch.isEnabled("cv_site") === false; }
      catch { return true; }
    }
    return false;
  }
  #writable() { if (this.#frozen()) fail("MODULE_DISABLED", 503); }
  isFrozen() { return this.#frozen(); }
  publishPortBound() { return typeof this.publishPort === "function"; }
  exportPortBound() { return typeof this.exportPort === "function"; }
  #audit(actor, action, targetId, outcome = "ok") {
    // অডিটে শুধু কাজ ও ঠিকানা-নাম; যোগাযোগ, বিবরণ বা দাবির লেখা নয়।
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
    if (SECRET_RE.test(value)) fail("SECRET_IN_CONTENT", 422);
    if (hasContact(value)) fail("CONTACT_IN_TEXT", 422);
    return value.trim();
  }
  #optionalPlain(value, max) {
    if (value === undefined || value === null || value === "")
      return null;
    return this.#plain(value, 1, max);
  }
  // প্রমাণের লিংক: শুধু https, পরিচয়-তথ্যসহ ঠিকানা নয়, স্থানীয়/
  // ভেতরের ঠিকানা নয়। লিংক থাকা মানেই যাচাই নয় — দাবির অবস্থা
  // বদলায় না।
  #evidenceUrl(value) {
    if (value === undefined || value === null || value === "")
      return null;
    if (!isText(value, 10, 500)) fail("INVALID_EVIDENCE_URL", 422);
    let url;
    try { url = new URL(value.trim()); }
    catch { fail("INVALID_EVIDENCE_URL", 422); }
    const host = url.hostname.toLowerCase();
    if (url.protocol !== "https:" || url.username || url.password
      || !host.includes(".") || host === "localhost"
      || host.endsWith(".local") || /^127\./.test(host)
      || /^10\./.test(host) || /^192\.168\./.test(host)
      || /^172\.(1[6-9]|2\d|3[01])\./.test(host)
      || SECRET_RE.test(value)) fail("INVALID_EVIDENCE_URL", 422);
    return url.toString();
  }
  #bySlug(actor, slug) {
    return typeof slug === "string"
      ? this.profiles.get(`${actor.tenantId}\0${slug}`) : undefined;
  }
  #own(actor) {
    for (const rec of this.profiles.values())
      if (rec.tenantId === actor.tenantId
        && rec.ownerId === actor.actorId) return rec;
    return undefined;
  }
  #ownOrFail(actor) {
    const rec = this.#own(actor);
    if (!rec) fail("NOT_FOUND", 404);
    return rec;
  }
  #checkRevision(rec, body) {
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
  }
  #entries(rec) {
    return [...rec.entries.values()]
      .sort((a, b) => a.sortOrder - b.sortOrder
        || a.entryId.localeCompare(b.entryId))
      .map((e) => structuredClone(e));
  }
  #skills(rec) {
    return [...rec.skills.values()]
      .sort((a, b) => a.skillNameEn.localeCompare(b.skillNameEn))
      .map((s) => structuredClone(s));
  }
  #candidate(rec) {
    return { slug: rec.slug, headlineBn: rec.headlineBn,
      headlineEn: rec.headlineEn, summaryBn: rec.summaryBn,
      summaryEn: rec.summaryEn, entries: this.#entries(rec),
      skills: this.#skills(rec), claimStatus: CLAIM_STATUS };
  }
  // মালিকের নিজের দৃশ্য: যোগাযোগসহ সব নিজের তথ্য, দাবির সৎ অবস্থা।
  #ownerView(rec) {
    return { slug: rec.slug, headlineBn: rec.headlineBn,
      headlineEn: rec.headlineEn, summaryBn: rec.summaryBn,
      summaryEn: rec.summaryEn, visibility: rec.visibility,
      contactVisibility: rec.contactVisibility,
      contactEmail: rec.contactEmail, contactPhone: rec.contactPhone,
      adultDeclared: true, ageVerified: false,
      claimStatus: CLAIM_STATUS, status: rec.status,
      publicationStatus: rec.publicationStatus,
      publicVisible: rec.status === "published"
        && rec.visibility === "public",
      publishedRevision: rec.publishedRevision,
      pendingRevision: rec.pendingRevision,
      hasUnpublishedChanges: rec.publishedRevision !== null
        && rec.publishedRevision !== rec.revision,
      withdrawnBy: rec.withdrawnBy, entries: this.#entries(rec),
      skills: this.#skills(rec),
      exports: [...rec.exports.values()]
        .map((e) => this.#exportView(rec, e)),
      revision: rec.revision, auditChain: false };
  }
  #exportView(rec, exp) {
    const revoked = rec.status === "withdrawn"
      || exp.status === "revoked";
    return { exportId: exp.exportId, format: exp.format,
      status: revoked ? "revoked" : exp.status,
      // প্রত্যাহারের পর পুরোনো ফাইল-সূত্রও আর দেওয়া হয় না।
      fileRef: revoked ? null : exp.fileRef,
      generatedFromRevision: exp.generatedFromRevision,
      includesContact: exp.includesContact,
      exportPortBound: this.exportPortBound(), auditChain: false };
  }
  #contactFor(actor, rec) {
    if (actor.role === "moderator") return null;
    const show = rec.contactVisibility === "public"
      || (rec.contactVisibility === "employers"
        && actor.role === "employer");
    if (!show) return null;
    if (!rec.contactEmail && !rec.contactPhone) return null;
    return { contactEmail: rec.contactEmail,
      contactPhone: rec.contactPhone };
  }
  async #callPort(port, payload) {
    try {
      return await Promise.race([
        Promise.resolve().then(() => port(payload)),
        new Promise((resolve) => {
          const t = setTimeout(() => resolve(null),
            this.portTimeoutMs);
          if (typeof t.unref === "function") t.unref();
        }),
      ]);
    } catch { return null; }
  }

  // প্রোফাইল তৈরি/হালনাগাদ (PUT /api/cv/profile): এক মালিকের এক
  // সিভি। প্রাপ্তবয়স্ক ঘোষণা আবশ্যিক, কিন্তু যাচাই বলে দেখানো হয়
  // না। যোগাযোগের প্রকাশ আলাদা পছন্দ, সাধারণত লুকানো।
  upsertProfile(actor, body = {}) {
    this.#role(actor, "cv_owner");
    this.#body(body, ["slug", "headlineBn", "headlineEn", "summaryBn",
      "summaryEn", "visibility", "contactVisibility", "contactEmail",
      "contactPhone", "adultDeclared", "expectedRevision"]);
    this.#writable();
    if (body.adultDeclared !== true) fail("CHILD_CV_FORBIDDEN", 422);
    if (!SLUG_RE.test(body.slug ?? "")) fail("VALIDATION");
    if (RESERVED_SLUGS.includes(body.slug)) fail("SLUG_RESERVED", 422);
    const visibility = body.visibility ?? "private";
    if (!["private", "public"].includes(visibility))
      fail("VALIDATION");
    const contactVisibility = body.contactVisibility ?? "hidden";
    if (!CONTACT_VISIBILITIES.includes(contactVisibility))
      fail("VALIDATION");
    const contactEmail = body.contactEmail == null
      || body.contactEmail === "" ? null
      : (isText(body.contactEmail, 5, 254)
        && EMAIL_RE.test(body.contactEmail.trim())
        ? body.contactEmail.trim() : fail("VALIDATION"));
    const contactPhone = body.contactPhone == null
      || body.contactPhone === "" ? null
      : (isText(body.contactPhone, 7, 20)
        && PHONE_RE.test(body.contactPhone.trim())
        ? body.contactPhone.trim() : fail("VALIDATION"));
    const def = { slug: body.slug,
      headlineBn: this.#plain(body.headlineBn, 3, 200),
      headlineEn: this.#plain(body.headlineEn, 3, 200),
      summaryBn: this.#plain(body.summaryBn, 10, 2000),
      summaryEn: this.#plain(body.summaryEn, 10, 2000),
      visibility, contactVisibility, contactEmail, contactPhone };
    const own = this.#own(actor);
    const clash = this.#bySlug(actor, body.slug);
    if (clash && clash !== own) fail("SLUG_EXISTS", 409);
    if (!own) {
      const count = [...this.profiles.values()]
        .filter((p) => p.tenantId === actor.tenantId).length;
      if (count >= this.maxProfilesPerTenant)
        fail("LIMIT_REACHED", 409);
      const rec = { tenantId: actor.tenantId, ownerId: actor.actorId,
        ...def, status: "draft", publicationStatus: "not_published",
        publicationRef: null, publishedRevision: null,
        pendingRevision: null, publishedSnapshot: null,
        publishedHash: null, withdrawnBy: null, withdrawReason: null,
        entries: new Map(), skills: new Map(), exports: new Map(),
        revision: 1 };
      this.profiles.set(`${actor.tenantId}\0${rec.slug}`, rec);
      this.#audit(actor, "cv_site.profile_created", rec.slug);
      return { ...this.#ownerView(rec), alreadyExists: false };
    }
    this.#checkRevision(own, body);
    if (body.slug !== own.slug
      && (own.publishedRevision !== null
        || own.pendingRevision !== null
        || own.status === "withdrawn"))
      fail("SLUG_LOCKED", 409);
    const same = ["slug", "headlineBn", "headlineEn", "summaryBn",
      "summaryEn", "visibility", "contactVisibility", "contactEmail",
      "contactPhone"].every((f) => own[f] === def[f]);
    if (same) return { ...this.#ownerView(own), alreadyExists: true };
    if (body.slug !== own.slug) {
      this.profiles.delete(`${actor.tenantId}\0${own.slug}`);
      this.profiles.set(`${actor.tenantId}\0${body.slug}`, own);
    }
    Object.assign(own, def);
    // দৃশ্যমানতা ব্যক্তিগত করলে প্রকাশিত রূপও জনসমক্ষে থাকে না।
    if (visibility === "private" && own.status === "published") {
      own.status = "draft"; own.publicationStatus = "not_published";
      own.publicationRef = null; own.publishedRevision = null;
      own.publishedSnapshot = null; own.publishedHash = null;
      for (const e of own.exports.values()) e.status = "revoked";
    }
    own.revision++;
    this.#audit(actor, "cv_site.profile_updated", own.slug);
    return { ...this.#ownerView(own), alreadyExists: false };
  }
  getOwnProfile(actor) {
    this.#role(actor, "cv_owner");
    return this.#ownerView(this.#ownOrFail(actor));
  }
  listCvs(actor) {
    this.#actor(actor);
    const all = [...this.profiles.values()]
      .filter((p) => p.tenantId === actor.tenantId);
    if (actor.role === "cv_owner") {
      const own = this.#own(actor);
      return { cvs: own ? [{ slug: own.slug, status: own.status,
        headlineBn: own.headlineBn, headlineEn: own.headlineEn,
        claimStatus: CLAIM_STATUS }] : [], auditChain: false };
    }
    if (actor.role === "moderator") {
      // মডারেটর মেটাডেটা মাত্র: খসড়ার লেখা বা যোগাযোগ নয়।
      return { cvs: all.filter((p) => p.status !== "draft")
        .map((p) => ({ slug: p.slug, status: p.status,
          publicationStatus: p.publicationStatus,
          ownerId: p.ownerId, withdrawnBy: p.withdrawnBy,
          claimStatus: CLAIM_STATUS })), auditChain: false };
    }
    return { cvs: all.filter((p) => p.status === "published"
        && p.visibility === "public")
      .map((p) => ({ slug: p.slug,
        headlineBn: p.publishedSnapshot.headlineBn,
        headlineEn: p.publishedSnapshot.headlineEn,
        claimStatus: CLAIM_STATUS })), auditChain: false };
  }

  #entryDef(body) {
    if (!ENTRY_KINDS.includes(body.entryKind)) fail("VALIDATION");
    const startLabel = body.startLabel ?? null;
    const endLabel = body.endLabel ?? null;
    if (startLabel !== null && !LABEL_RE.test(startLabel))
      fail("VALIDATION");
    if (endLabel !== null && endLabel !== "present"
      && !LABEL_RE.test(endLabel)) fail("VALIDATION");
    if (startLabel && endLabel && endLabel !== "present") {
      const norm = (v) => v.length === 4 ? `${v}-01` : v;
      if (norm(endLabel) < norm(startLabel)) fail("DATE_ORDER", 422);
    }
    const sortOrder = body.sortOrder ?? 0;
    if (!Number.isInteger(sortOrder) || sortOrder < 0
      || sortOrder > 10000) fail("VALIDATION");
    return { entryKind: body.entryKind,
      titleBn: this.#plain(body.titleBn, 2, 200),
      titleEn: this.#plain(body.titleEn, 2, 200),
      organizationBn: this.#optionalPlain(body.organizationBn, 200),
      organizationEn: this.#optionalPlain(body.organizationEn, 200),
      startLabel, endLabel,
      descriptionBn: this.#optionalPlain(body.descriptionBn, 2000),
      descriptionEn: this.#optionalPlain(body.descriptionEn, 2000),
      evidenceUrl: this.#evidenceUrl(body.evidenceUrl),
      sortOrder, claimStatus: CLAIM_STATUS };
  }
  // আইটেম যোগ (POST /api/cv/entries): হুবহু দ্বৈত জমায় একই ফল,
  // একই চাবিতে ভিন্ন বিবরণ সংঘর্ষ। সনদ-দাবিও স্ব-ঘোষণাই থাকে।
  addEntry(actor, body = {}) {
    this.#role(actor, "cv_owner");
    this.#body(body, ["entryId", "entryKind", "titleBn", "titleEn",
      "organizationBn", "organizationEn", "startLabel", "endLabel",
      "descriptionBn", "descriptionEn", "evidenceUrl", "sortOrder",
      "expectedRevision"]);
    this.#writable();
    const rec = this.#ownOrFail(actor);
    this.#checkRevision(rec, body);
    if (!KEY_RE.test(body.entryId ?? "")) fail("VALIDATION");
    const def = { entryId: body.entryId, ...this.#entryDef(body) };
    const existing = rec.entries.get(body.entryId);
    if (existing) {
      if (digest(existing) === digest(def))
        return { entry: structuredClone(existing),
          alreadyExists: true, revision: rec.revision,
          auditChain: false };
      fail("ENTRY_EXISTS", 409);
    }
    if (rec.entries.size >= this.maxEntriesPerProfile)
      fail("LIMIT_REACHED", 409);
    rec.entries.set(def.entryId, def);
    rec.revision++;
    this.#audit(actor, "cv_site.entry_added", rec.slug);
    return { entry: structuredClone(def), alreadyExists: false,
      revision: rec.revision, auditChain: false };
  }
  updateEntry(actor, entryId, body = {}) {
    this.#role(actor, "cv_owner");
    this.#body(body, ["entryId", "entryKind", "titleBn", "titleEn",
      "organizationBn", "organizationEn", "startLabel", "endLabel",
      "descriptionBn", "descriptionEn", "evidenceUrl", "sortOrder",
      "expectedRevision"]);
    this.#writable();
    if (body.entryId !== undefined && body.entryId !== entryId)
      fail("VALIDATION");
    const rec = this.#ownOrFail(actor);
    this.#checkRevision(rec, body);
    if (!rec.entries.has(entryId)) fail("NOT_FOUND", 404);
    const def = { entryId, ...this.#entryDef(body) };
    if (digest(rec.entries.get(entryId)) === digest(def))
      return { entry: structuredClone(def), alreadyCurrent: true,
        revision: rec.revision, auditChain: false };
    rec.entries.set(entryId, def);
    rec.revision++;
    this.#audit(actor, "cv_site.entry_updated", rec.slug);
    return { entry: structuredClone(def), alreadyCurrent: false,
      revision: rec.revision, auditChain: false };
  }
  // নিজের আইটেম সরানো মালিকের অধিকার; প্রকাশিত ছবি আবার প্রকাশ না
  // হওয়া পর্যন্ত বদলায় না, জরুরি হলে প্রত্যাহারই তাৎক্ষণিক পথ।
  removeEntry(actor, entryId) {
    this.#role(actor, "cv_owner");
    this.#writable();
    const rec = this.#ownOrFail(actor);
    if (!rec.entries.delete(entryId)) fail("NOT_FOUND", 404);
    rec.revision++;
    this.#audit(actor, "cv_site.entry_removed", rec.slug);
    return { removed: true, entryId, revision: rec.revision,
      publishedSnapshotUnchanged: rec.publishedRevision !== null,
      auditChain: false };
  }
  #skillDef(body) {
    if (!SKILL_LEVELS.includes(body.levelLabel)) fail("VALIDATION");
    return { skillNameBn: this.#plain(body.skillNameBn, 1, 100),
      skillNameEn: this.#plain(body.skillNameEn, 1, 100),
      levelLabel: body.levelLabel,
      evidenceUrl: this.#evidenceUrl(body.evidenceUrl),
      claimStatus: CLAIM_STATUS };
  }
  addSkill(actor, body = {}) {
    this.#role(actor, "cv_owner");
    this.#body(body, ["skillId", "skillNameBn", "skillNameEn",
      "levelLabel", "evidenceUrl", "expectedRevision"]);
    this.#writable();
    const rec = this.#ownOrFail(actor);
    this.#checkRevision(rec, body);
    if (!KEY_RE.test(body.skillId ?? "")) fail("VALIDATION");
    const def = { skillId: body.skillId, ...this.#skillDef(body) };
    const existing = rec.skills.get(body.skillId);
    if (existing) {
      if (digest(existing) === digest(def))
        return { skill: structuredClone(existing),
          alreadyExists: true, revision: rec.revision,
          auditChain: false };
      fail("SKILL_EXISTS", 409);
    }
    const norm = (v) => v.trim().toLowerCase();
    for (const s of rec.skills.values())
      if (norm(s.skillNameEn) === norm(def.skillNameEn)
        || norm(s.skillNameBn) === norm(def.skillNameBn))
        fail("DUPLICATE_SKILL", 409);
    if (rec.skills.size >= this.maxSkillsPerProfile)
      fail("LIMIT_REACHED", 409);
    rec.skills.set(def.skillId, def);
    rec.revision++;
    this.#audit(actor, "cv_site.skill_added", rec.slug);
    return { skill: structuredClone(def), alreadyExists: false,
      revision: rec.revision, auditChain: false };
  }
  updateSkill(actor, skillId, body = {}) {
    this.#role(actor, "cv_owner");
    this.#body(body, ["skillId", "skillNameBn", "skillNameEn", "levelLabel",
      "evidenceUrl", "expectedRevision"]);
    this.#writable();
    if (body.skillId !== undefined && body.skillId !== skillId)
      fail("VALIDATION");
    const rec = this.#ownOrFail(actor);
    this.#checkRevision(rec, body);
    if (!rec.skills.has(skillId)) fail("NOT_FOUND", 404);
    const def = { skillId, ...this.#skillDef(body) };
    const norm = (v) => v.trim().toLowerCase();
    for (const s of rec.skills.values())
      if (s.skillId !== skillId
        && (norm(s.skillNameEn) === norm(def.skillNameEn)
          || norm(s.skillNameBn) === norm(def.skillNameBn)))
        fail("DUPLICATE_SKILL", 409);
    if (digest(rec.skills.get(skillId)) === digest(def))
      return { skill: structuredClone(def), alreadyCurrent: true,
        revision: rec.revision, auditChain: false };
    rec.skills.set(skillId, def);
    rec.revision++;
    this.#audit(actor, "cv_site.skill_updated", rec.slug);
    return { skill: structuredClone(def), alreadyCurrent: false,
      revision: rec.revision, auditChain: false };
  }
  removeSkill(actor, skillId) {
    this.#role(actor, "cv_owner");
    this.#writable();
    const rec = this.#ownOrFail(actor);
    if (!rec.skills.delete(skillId)) fail("NOT_FOUND", 404);
    rec.revision++;
    this.#audit(actor, "cv_site.skill_removed", rec.slug);
    return { removed: true, skillId, revision: rec.revision,
      publishedSnapshotUnchanged: rec.publishedRevision !== null,
      auditChain: false };
  }

  // পূর্বদর্শন: মালিক প্রকাশের আগে ঠিক যা যাবে তাই দেখেন, সতর্কতাসহ।
  preview(actor) {
    this.#role(actor, "cv_owner");
    const rec = this.#ownOrFail(actor);
    const warnings = [];
    if (rec.entries.size === 0) warnings.push("empty_cv");
    if (rec.visibility !== "public") warnings.push("visibility_private");
    if (rec.contactVisibility !== "hidden")
      warnings.push("contact_will_be_shown");
    if (!this.publishPortBound()) warnings.push("publish_port_unbound");
    return { preview: this.#candidate(rec),
      contactVisibility: rec.contactVisibility,
      claimStatus: CLAIM_STATUS, ageVerified: false, warnings,
      viewport: "mobile", auditChain: false };
  }

  // প্রকাশ: পোর্টের সফল ও মিলে-যাওয়া উত্তর ছাড়া জনসমক্ষে নয়।
  // খসড়া বদলালে প্রকাশিত ছবি বদলায় না; যোগাযোগের পছন্দ ও
  // প্রত্যাহার তাৎক্ষণিক কার্যকর (মালিকের নিয়ন্ত্রণ)।
  async publish(actor, body = {}) {
    this.#role(actor, "cv_owner");
    this.#body(body, ["expectedRevision"]);
    this.#writable();
    const rec = this.#ownOrFail(actor);
    this.#checkRevision(rec, body);
    if (rec.status === "withdrawn"
      && rec.withdrawnBy === "moderator")
      fail("MODERATOR_WITHDRAWN", 409);
    if (rec.visibility !== "public")
      fail("VISIBILITY_PRIVATE", 422);
    if (rec.entries.size === 0) fail("EMPTY_CV", 422);
    const candidate = this.#candidate(rec);
    const contentHash = digest(candidate);
    if (rec.status === "published"
      && rec.publishedHash === contentHash)
      return { ...this.#ownerView(rec), alreadyPublished: true };
    let verdict;
    let publicationRef = null;
    if (!this.publishPortBound()) {
      verdict = { ok: false, reason: "port_unbound" };
    } else {
      const result = await this.#callPort(this.publishPort, {
        tenantId: rec.tenantId, slug: rec.slug,
        revision: rec.revision, contentHash });
      if (!result) verdict = { ok: false, reason: "port_failed" };
      else if (result.published !== true)
        verdict = { ok: false, reason: "port_declined" };
      else if ((result.slug !== undefined && result.slug !== rec.slug)
        || (result.revision !== undefined
          && result.revision !== rec.revision)
        || (result.contentHash !== undefined
          && result.contentHash !== contentHash)
        || typeof result.publicationRef !== "string"
        || result.publicationRef.trim().length < 3) {
        verdict = { ok: false, reason: "port_mismatch" };
      } else {
        verdict = { ok: true, reason: "port_published" };
        publicationRef = result.publicationRef.slice(0, 255);
      }
    }
    if (verdict.ok) {
      rec.publishedSnapshot = structuredClone(candidate);
      rec.publishedHash = contentHash;
      rec.publishedRevision = rec.revision;
      rec.pendingRevision = null;
      rec.status = "published";
      rec.publicationStatus = "published";
      rec.publicationRef = publicationRef;
      rec.withdrawnBy = null; rec.withdrawReason = null;
    } else {
      rec.pendingRevision = rec.revision;
      rec.publicationStatus = `pending_${verdict.reason}`;
      if (rec.publishedRevision === null) {
        rec.status = "publish_pending";
        rec.publicationRef = null;
      }
    }
    this.#audit(actor, verdict.ok
      ? "cv_site.cv_published" : "cv_site.cv_publish_pending",
    rec.slug, verdict.ok ? "ok" : "pending");
    return { ...this.#ownerView(rec), alreadyPublished: false };
  }

  // প্রত্যাহার বন্ধ-অবস্থা/kill-switch-এও চলে: মালিক নিজেরটা,
  // মডারেটর অপব্যবহারে যেকোনোটা (খসড়া না দেখেই)। প্রকাশ্য পৃষ্ঠা
  // ও আগের রপ্তানি দুটোই সঙ্গে সঙ্গে বন্ধ; মোছা হয় না।
  withdraw(actor, slug = null, body = {}) {
    this.#role(actor, "cv_owner", "moderator");
    this.#body(body, ["slug", "reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const target = slug ?? body.slug ?? null;
    let rec;
    if (actor.role === "cv_owner") {
      rec = this.#own(actor);
      if (!rec || (target !== null && target !== rec.slug))
        fail("NOT_FOUND", 404);
    } else {
      rec = this.#bySlug(actor, target);
      if (!rec) fail("NOT_FOUND", 404);
    }
    if (rec.status === "withdrawn") {
      // মডারেটরের প্রত্যাহার মালিকের দ্বিতীয় প্রত্যাহারে হালকা হয় না।
      if (actor.role === "moderator"
        && rec.withdrawnBy !== "moderator") {
        rec.withdrawnBy = "moderator";
        rec.withdrawReason = body.reason.trim();
        rec.revision++;
        this.#audit(actor, "cv_site.cv_withdrawn", rec.slug);
        return { slug: rec.slug, status: rec.status,
          withdrawnBy: rec.withdrawnBy, alreadyWithdrawn: false,
          auditChain: false };
      }
      return { slug: rec.slug, status: rec.status,
        withdrawnBy: rec.withdrawnBy, alreadyWithdrawn: true,
        auditChain: false };
    }
    rec.status = "withdrawn";
    rec.withdrawnBy = actor.role === "moderator"
      ? "moderator" : "owner";
    rec.withdrawReason = body.reason.trim();
    rec.pendingRevision = null;
    rec.publicationStatus = "withdrawn";
    rec.publicationRef = null;
    for (const e of rec.exports.values()) e.status = "revoked";
    rec.revision++;
    this.#audit(actor, "cv_site.cv_withdrawn", rec.slug);
    return { slug: rec.slug, status: rec.status,
      withdrawnBy: rec.withdrawnBy, alreadyWithdrawn: false,
      publicVisible: false, auditChain: false };
  }
  // মডারেটরের ফেরত দেওয়া শিথিল করা, তাই বন্ধ-অবস্থায় চলে না;
  // ফেরত পেলে খসড়া, আবার প্রকাশ মালিকের সিদ্ধান্ত।
  reinstate(actor, slug, body = {}) {
    this.#role(actor, "moderator");
    this.#body(body, ["reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    this.#writable();
    const rec = this.#bySlug(actor, slug);
    if (!rec) fail("NOT_FOUND", 404);
    if (rec.status !== "withdrawn"
      || rec.withdrawnBy !== "moderator")
      fail("INVALID_STATE", 409);
    rec.status = "draft";
    rec.publicationStatus = "not_published";
    rec.publishedRevision = null;
    rec.publishedSnapshot = null;
    rec.publishedHash = null;
    rec.withdrawnBy = null; rec.withdrawReason = null;
    rec.revision++;
    this.#audit(actor, "cv_site.cv_reinstated", rec.slug);
    return { slug: rec.slug, status: rec.status,
      publicVisible: false, auditChain: false };
  }

  // যোগাযোগ কড়া করা (লুকানো) সবসময় চলে, শিথিল করা বন্ধ-অবস্থায়
  // নয়। পছন্দ বদল তাৎক্ষণিক প্রকাশ্য পৃষ্ঠায় কার্যকর।
  setContactVisibility(actor, body = {}) {
    this.#role(actor, "cv_owner");
    this.#body(body, ["contactVisibility"]);
    if (!CONTACT_VISIBILITIES.includes(body.contactVisibility))
      fail("VALIDATION");
    const rec = this.#ownOrFail(actor);
    if (CONTACT_RANK[body.contactVisibility]
      > CONTACT_RANK[rec.contactVisibility]) this.#writable();
    if (body.contactVisibility === rec.contactVisibility)
      return { slug: rec.slug,
        contactVisibility: rec.contactVisibility,
        alreadyCurrent: true, auditChain: false };
    rec.contactVisibility = body.contactVisibility;
    rec.revision++;
    this.#audit(actor, "cv_site.contact_visibility_changed", rec.slug);
    return { slug: rec.slug,
      contactVisibility: rec.contactVisibility,
      alreadyCurrent: false, auditChain: false };
  }
  clearContact(actor) {
    this.#role(actor, "cv_owner");
    const rec = this.#ownOrFail(actor);
    if (!rec.contactEmail && !rec.contactPhone
      && rec.contactVisibility === "hidden")
      return { slug: rec.slug, alreadyClear: true, auditChain: false };
    rec.contactEmail = null;
    rec.contactPhone = null;
    rec.contactVisibility = "hidden";
    rec.revision++;
    this.#audit(actor, "cv_site.contact_cleared", rec.slug);
    return { slug: rec.slug, alreadyClear: false, auditChain: false };
  }

  // PDF রপ্তানি শুধু প্রকাশিত ছবি থেকে, একই তথ্য; পোর্ট অসংযুক্ত
  // হলে export_pending, ভুয়া ফাইল নয়। প্রত্যাহারে রপ্তানি বাতিল।
  async requestExport(actor, body = {}) {
    this.#role(actor, "cv_owner");
    this.#body(body, ["format"]);
    this.#writable();
    const rec = this.#ownOrFail(actor);
    const format = body.format ?? "pdf";
    if (!EXPORT_FORMATS.includes(format)) fail("VALIDATION");
    if (rec.status !== "published" || rec.publishedRevision === null)
      fail("EXPORT_NOT_PUBLISHED", 409);
    if (rec.exports.size >= this.maxExportsPerProfile)
      fail("LIMIT_REACHED", 409);
    const includesContact = rec.contactVisibility !== "hidden"
      && Boolean(rec.contactEmail || rec.contactPhone);
    let status = "export_pending";
    let fileRef = null;
    let exportStatus = "pending_port_unbound";
    if (this.exportPortBound()) {
      const result = await this.#callPort(this.exportPort, {
        tenantId: rec.tenantId, slug: rec.slug, format,
        revision: rec.publishedRevision,
        contentHash: rec.publishedHash });
      if (!result) exportStatus = "pending_port_failed";
      else if (result.ready !== true)
        exportStatus = "pending_port_declined";
      else if ((result.format !== undefined
          && result.format !== format)
        || (result.revision !== undefined
          && result.revision !== rec.publishedRevision)
        || (result.contentHash !== undefined
          && result.contentHash !== rec.publishedHash)
        || typeof result.fileRef !== "string"
        || result.fileRef.trim().length < 3) {
        exportStatus = "pending_port_mismatch";
      } else {
        status = "export_ready";
        exportStatus = "ready";
        fileRef = result.fileRef.slice(0, 255);
      }
    }
    const exp = { exportId: `exp-${++this.exportSeq}`, format,
      status, fileRef,
      generatedFromRevision: rec.publishedRevision,
      includesContact };
    rec.exports.set(exp.exportId, exp);
    this.#audit(actor, status === "export_ready"
      ? "cv_site.export_ready" : "cv_site.export_pending",
    rec.slug, status === "export_ready" ? "ok" : "pending");
    return { ...this.#exportView(rec, exp), exportStatus };
  }
  getExport(actor, exportId) {
    this.#role(actor, "cv_owner");
    const rec = this.#ownOrFail(actor);
    const exp = rec.exports.get(exportId);
    if (!exp) fail("NOT_FOUND", 404);
    return this.#exportView(rec, exp);
  }

  // প্রকাশ্য পৃষ্ঠা (GET /api/public/cv/{slug}): শুধু সত্যিকারের
  // প্রকাশিত ছবি; খসড়া/pending/প্রত্যাহার/ব্যক্তিগত slug অনুমান
  // করলেও NOT_FOUND। দাবি স্ব-ঘোষিত ও যাচাইহীন বলে স্পষ্ট থাকে;
  // যোগাযোগ শুধু মালিকের পছন্দ অনুযায়ী, মডারেটরের কাছে নয়।
  getPublic(actor, slug) {
    this.#actor(actor);
    const rec = this.#bySlug(actor, slug);
    if (!rec || rec.status !== "published"
      || rec.visibility !== "public" || !rec.publishedSnapshot)
      fail("NOT_FOUND", 404);
    const snap = rec.publishedSnapshot;
    return { slug: rec.slug, headlineBn: snap.headlineBn,
      headlineEn: snap.headlineEn, summaryBn: snap.summaryBn,
      summaryEn: snap.summaryEn,
      entries: structuredClone(snap.entries),
      skills: structuredClone(snap.skills),
      claimStatus: CLAIM_STATUS, ageVerified: false,
      contact: this.#contactFor(actor, rec),
      contactVisibility: rec.contactVisibility,
      publishedRevision: rec.publishedRevision,
      publicVisible: true, auditChain: false };
  }

  screenData(actor, slug = null) {
    this.#actor(actor);
    const list = this.listCvs(actor);
    let profile = null;
    if (actor.role === "cv_owner") {
      const own = this.#own(actor);
      profile = own ? this.#ownerView(own) : null;
    } else if (actor.role !== "moderator") {
      const target = slug ?? list.cvs[0]?.slug ?? null;
      if (target) {
        try { profile = this.getPublic(actor, target); }
        catch { profile = null; }
      }
    }
    return { role: actor.role, cards: list.cvs, profile,
      writesFrozen: this.#frozen(),
      publishPortBound: this.publishPortBound(),
      exportPortBound: this.exportPortBound(), auditChain: false };
  }
  auditTrail(actor) {
    this.#role(actor, "moderator");
    const own = this.audit.filter(
      (e) => e.tenantId === actor.tenantId);
    return { entries: structuredClone(own),
      total: own.length, auditDropped: this.auditDropped,
      auditChain: false };
  }
  stats(actor) {
    this.#role(actor, "moderator");
    const own = [...this.profiles.values()]
      .filter((p) => p.tenantId === actor.tenantId);
    const byStatus = {};
    for (const s of CV_STATES) byStatus[s] = 0;
    for (const p of own) byStatus[p.status]++;
    return { profiles: own.length, byStatus,
      entries: own.reduce((n, p) => n + p.entries.size, 0),
      skills: own.reduce((n, p) => n + p.skills.size, 0),
      published: own.filter((p) => p.status === "published").length,
      publishPending: own
        .filter((p) => p.status === "publish_pending").length,
      exportsReady: own.reduce((n, p) => n + [...p.exports.values()]
        .filter((e) => e.status === "export_ready"
          && p.status !== "withdrawn").length, 0),
      publishPortBound: this.publishPortBound(),
      exportPortBound: this.exportPortBound(),
      writesFrozen: this.#frozen(), auditChain: false,
      customers: 0, revenue: 0, pilot: 0 };
  }
}
