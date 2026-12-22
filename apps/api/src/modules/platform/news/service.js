// ধাপ ৮৮৬–৮৯০ সংবাদ মূল প্রবাহ। স্মৃতিভিত্তিক রেফারেন্স সেবা:
// উৎপাদনে Map-এর জায়গায় টেবিল বসবে, অবস্থা-যন্ত্র ও অনুমতির নিয়মই
// চুক্তি। ভাড়াটের নিজের ডিজিটাল সংবাদ সাইট: প্রতিবেদক খসড়া লেখে,
// সম্পাদক সূত্র যাচাই ও অনুমোদন করে (নিজের লেখা/সম্পাদনা নিজে নয়),
// তারপর প্রকাশ-পোর্ট নিশ্চিত করলে তবেই প্রকাশিত। সূত্রহীন বা
// যাচাইহীন দাবি, অন্য মাধ্যমের হুবহু খবর ও গুজব প্রকাশের পথ নেই;
// সংবেদনশীল খবরে দুটি ভিন্ন ধরনের যাচাই করা সূত্র লাগে। প্রকাশিত
// খবর চুপচাপ বদলানো যায় না — দৃশ্যমান সংশোধনী মূল খবরের সঙ্গে
// থাকে, নয়তো প্রত্যাহার। পাঠক/প্রচার-সংখ্যা মাপা হয় না, বানানোও
// হয় না (readerCount: null, not_measured)। সৎ সীমা: প্রকাশ-পোর্ট
// (publishPort) অসংযুক্ত থাকলে খবর publish_pending থাকে — প্রকাশিত
// বলে দাবি হয় না। শিশু সুরক্ষা শ্রেণি ও অপ্রাপ্তবয়স্ক-জড়িত খবরের
// নিয়ম কাঠামোতেই বাঁধা; খসড়া ও সূত্রের ব্যক্তিগত তথ্য পাঠক দেখে
// না, অন্য ভাড়াটের খবর কখনো দেখা যায় না (NOT_FOUND)।
import { createHash } from "node:crypto";
import { fail } from "./errors.js";

// ভূমিকা শুধু ভাড়াটে-সদস্যপদ থেকে: tenant_admin প্রধান সম্পাদক,
// editor সম্পাদক, reporter প্রতিবেদক, member পাঠক। কর্মী ভূমিকা
// (staff/super_admin/qa/verifier ইত্যাদি) staffGrant থাকলেও
// denied — কর্মীরা ভাড়াটের খসড়া বা সূত্রে ঢুকতে পারে না। দেহ
// থেকে ভূমিকা কখনো আসে না।
export const NEWS_ROLES = Object.freeze([
  "tenant_admin", "editor", "reporter", "member",
]);
export const SECTION_STATES = Object.freeze([
  "active", "retired", "withdrawn",
]);
export const ARTICLE_STATES = Object.freeze([
  "draft", "in_review", "changes_requested", "approved",
  "publish_pending", "published", "withdrawn",
]);
export const AUDIENCE_CLASSES = Object.freeze([
  "general", "teen", "child_directed", "adult_only",
]);
export const SENSITIVITIES = Object.freeze(["standard", "sensitive"]);
export const ORIGINS = Object.freeze([
  "own_reporting", "agency", "other_media_rewrite", "press_release",
]);
export const SOURCE_KINDS = Object.freeze([
  "primary_document", "official_statement", "eyewitness", "expert",
  "interview", "data", "agency_wire", "other_media", "confidential",
]);
export const SOURCE_STATES = Object.freeze([
  "unverified", "verified", "disputed",
]);
// অপ্রাপ্তবয়স্ক জড়িত থাকলে শনাক্তকরণের একমাত্র অনুমোদিত মান "none"।
export const MINOR_IDENTIFICATIONS = Object.freeze([
  "none", "named", "photo", "location", "contact",
]);

const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "role", "staffGrant", "isAdmin", "superAdmin", "status", "state",
  "published", "publicVisible", "publicationRef", "approvedBy",
  "verifiedBy", "verification", "contentHash", "hash", "authorId",
  "reporterId", "createdBy", "editedBy", "readerCount", "readers",
  "views", "viewCount", "reach", "shares", "onBehalfOf", "auditChain",
  "writesEnabled", "killSwitch", "publishPortBound", "revision"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const KEY_RE = /^[a-z][a-z0-9-]{2,63}$/;
const REF_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{2,255}$/;
const MARKUP_RE = /<[^>]*>|javascript:|on\w+\s*=|https?:\/\/|www\./i;
const SECRET_RE = /(password\s*[:=]|passwd\s*[:=]|api[_-]?key\s*[:=]|bearer\s+[A-Za-z0-9]|private[_-]?key|-----BEGIN|token\s*[:=])/i;
const isText = (v, min, max) =>
  typeof v === "string" && v.trim().length >= min && v.length <= max
  && !/[\u0000-\u001f]/.test(v);
const digest = (v) => createHash("sha256")
  .update(JSON.stringify(v)).digest("hex");

export class NewsService {
  // publishPort: async ({tenantId, sectionKey, articleId, revision,
  // contentHash}) => {published:true, publicationRef, articleId,
  // contentHash} — আসল প্রকাশ-ব্যবস্থায় পৌঁছানোর একমাত্র পথ।
  // অসংযুক্ত (null) হলে সব প্রকাশ সৎভাবে publish_pending থাকে।
  constructor({ writesEnabled = true, killSwitch = null,
    publishPort = null, portTimeoutMs = 5000,
    maxSectionsPerTenant = 100, maxArticlesPerTenant = 5000,
    maxSourcesPerArticle = 20, maxCorrectionsPerArticle = 100,
    maxAuditRows = 5000 } = {}) {
    this.writesEnabled = writesEnabled;
    this.killSwitch = killSwitch;
    this.publishPort = publishPort;
    this.portTimeoutMs = portTimeoutMs;
    this.maxSectionsPerTenant = maxSectionsPerTenant;
    this.maxArticlesPerTenant = maxArticlesPerTenant;
    this.maxSourcesPerArticle = maxSourcesPerArticle;
    this.maxCorrectionsPerArticle = maxCorrectionsPerArticle;
    this.maxAuditRows = maxAuditRows;
    this.sections = new Map(); // `${tenantId}\0${sectionKey}` -> record
    this.articles = new Map(); // `${tenantId}\0${articleId}` -> record
    this.audit = []; this.auditDropped = 0; this.seq = 0;
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !NEWS_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
    return actor;
  }
  #role(actor, ...roles) {
    this.#actor(actor);
    if (!roles.includes(actor.role)) fail("FORBIDDEN", 403);
  }
  #isManager(actor) {
    return actor.role === "tenant_admin" || actor.role === "editor";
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
      try { return this.killSwitch.isEnabled("news") === false; }
      catch { return true; }
    }
    return false;
  }
  #writable() { if (this.#frozen()) fail("MODULE_DISABLED", 503); }
  isFrozen() { return this.#frozen(); }
  publishPortBound() { return typeof this.publishPort === "function"; }
  #audit(actor, action, targetId, outcome = "ok") {
    // অডিটে শুধু কাজ ও লক্ষ্য-চাবি; শিরোনাম, মূল খবর বা সূত্র নয়।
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
    return value.trim();
  }
  #plainOpt(value, max) {
    if (value === undefined || value === null || value === "")
      return null;
    return this.#plain(value, 1, max);
  }
  #section(actor, sectionKey) {
    // অন্য ভাড়াটের বিভাগ এই ভাড়াটের কাছে নেই বলেই উত্তর।
    const rec = typeof sectionKey === "string"
      ? this.sections.get(`${actor.tenantId}\0${sectionKey}`) : undefined;
    if (!rec) fail("NOT_FOUND", 404);
    return rec;
  }
  #article(actor, articleId) {
    const rec = typeof articleId === "string"
      ? this.articles.get(`${actor.tenantId}\0${articleId}`) : undefined;
    if (!rec) fail("NOT_FOUND", 404);
    return rec;
  }
  #ownSections(actor) {
    return [...this.sections.values()]
      .filter((s) => s.tenantId === actor.tenantId);
  }
  #ownArticles(actor) {
    return [...this.articles.values()]
      .filter((a) => a.tenantId === actor.tenantId);
  }
  #sectionVisible(actor, rec) {
    return this.#isManager(actor) || rec.status !== "withdrawn";
  }
  #canSee(actor, rec) {
    if (this.#isManager(actor)) return true;
    if (rec.authorId === actor.actorId) return true;
    // পাঠক/অন্য প্রতিবেদক শুধু প্রকাশিত খবর; খসড়া অস্তিত্বহীন।
    // বিভাগ প্রত্যাহার হলে প্রকাশিত খবরও পাঠকের কাছে নেই।
    const section = this.sections.get(
      `${rec.tenantId}\0${rec.sectionKey}`);
    return rec.status === "published"
      && section && section.status !== "withdrawn";
  }
  #visibleArticle(actor, articleId) {
    const rec = this.#article(actor, articleId);
    if (!this.#canSee(actor, rec)) fail("NOT_FOUND", 404);
    return rec;
  }
  // সংস্করণ-ইতিহাসে আগের শিরোনাম/মূল খবরের ছবি থাকে (শুধু
  // সম্পাদকীয় দল ও লেখক দেখে); চুপচাপ বদলের পথ এতে বন্ধ থাকে।
  #pushRevision(rec, actor) {
    rec.revisions.push({ revision: rec.revision,
      editedBy: actor.actorId, status: rec.status,
      headlineBn: rec.headlineBn, headlineEn: rec.headlineEn,
      bodyBn: rec.bodyBn, bodyEn: rec.bodyEn });
  }

  // ---- বিভাগ: প্রধান সম্পাদকের, মোছা নেই — বন্ধ/প্রত্যাহার হয় ----
  #sectionView(actor, rec) {
    const articles = this.#ownArticles(actor)
      .filter((a) => a.sectionKey === rec.sectionKey
        && this.#canSee(actor, a));
    const byStatus = {};
    for (const s of ARTICLE_STATES) byStatus[s] = 0;
    for (const a of articles) byStatus[a.status]++;
    return {
      sectionKey: rec.sectionKey, status: rec.status,
      titleBn: rec.titleBn, titleEn: rec.titleEn,
      descriptionBn: rec.descriptionBn,
      descriptionEn: rec.descriptionEn,
      // পাঠকের কাছে শুধু প্রকাশিতের গণনা; খসড়ার গণনা ফাঁস নয়।
      articleCount: articles.length,
      articlesByStatus: this.#isManager(actor) ? byStatus
        : { published: byStatus.published },
      revision: rec.revision, auditChain: false,
    };
  }
  createSection(actor, body = {}) {
    this.#role(actor, "tenant_admin");
    this.#body(body, ["sectionKey", "titleBn", "titleEn",
      "descriptionBn", "descriptionEn"]);
    this.#writable();
    if (!KEY_RE.test(body.sectionKey ?? "")) fail("VALIDATION");
    const def = {
      titleBn: this.#plain(body.titleBn, 2, 200),
      titleEn: this.#plain(body.titleEn, 2, 200),
      descriptionBn: this.#plain(body.descriptionBn, 3, 1000),
      descriptionEn: this.#plain(body.descriptionEn, 3, 1000),
    };
    const key = `${actor.tenantId}\0${body.sectionKey}`;
    const existing = this.sections.get(key);
    if (existing) {
      const same = digest(def) === digest({
        titleBn: existing.titleBn, titleEn: existing.titleEn,
        descriptionBn: existing.descriptionBn,
        descriptionEn: existing.descriptionEn });
      if (!same) fail("SECTION_EXISTS", 409);
      return { ...this.#sectionView(actor, existing),
        alreadyExists: true };
    }
    const clash = this.#ownSections(actor).some((s) =>
      s.titleBn === def.titleBn || s.titleEn === def.titleEn);
    if (clash) fail("SECTION_EXISTS", 409);
    if (this.#ownSections(actor).length >= this.maxSectionsPerTenant)
      fail("LIMIT_REACHED", 409);
    const rec = { tenantId: actor.tenantId,
      sectionKey: body.sectionKey, ...def, status: "active",
      createdBy: actor.actorId, revision: 1 };
    this.sections.set(key, rec);
    this.#audit(actor, "news.section_created", rec.sectionKey);
    return { ...this.#sectionView(actor, rec), alreadyExists: false };
  }
  listSections(actor) {
    this.#actor(actor);
    const sections = this.#ownSections(actor)
      .filter((s) => this.#sectionVisible(actor, s))
      .sort((a, b) => a.sectionKey.localeCompare(b.sectionKey))
      .map((s) => this.#sectionView(actor, s));
    return { sections, total: sections.length,
      publishPortBound: this.publishPortBound(), auditChain: false };
  }
  getSection(actor, sectionKey) {
    this.#actor(actor);
    const rec = this.#section(actor, sectionKey);
    if (!this.#sectionVisible(actor, rec)) fail("NOT_FOUND", 404);
    const articles = this.#ownArticles(actor)
      .filter((a) => a.sectionKey === rec.sectionKey
        && this.#canSee(actor, a))
      .sort((a, b) => b.createdSeq - a.createdSeq)
      .map((a) => this.#articleView(actor, a));
    return { ...this.#sectionView(actor, rec), articles,
      total: articles.length };
  }
  // বন্ধ/প্রত্যাহার kill-switch বন্ধ অবস্থাতেও চলে। বন্ধ বিভাগে
  // নতুন খবর নয়, পুরোনো প্রকাশিত অক্ষত; প্রত্যাহারে পাঠকের কাছে
  // বিভাগ ও তার খবর অস্তিত্বহীন, ব্যবস্থাপকের কাছে অক্ষত।
  retireSection(actor, sectionKey, body = {}) {
    this.#role(actor, "tenant_admin");
    this.#body(body, ["reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.#section(actor, sectionKey);
    if (rec.status === "retired")
      return { ...this.#sectionView(actor, rec), alreadyRetired: true };
    if (rec.status === "withdrawn") fail("INVALID_STATE", 409);
    rec.status = "retired"; rec.revision++;
    this.#audit(actor, "news.section_retired", rec.sectionKey);
    return { ...this.#sectionView(actor, rec), alreadyRetired: false };
  }
  withdrawSection(actor, sectionKey, body = {}) {
    this.#role(actor, "tenant_admin");
    this.#body(body, ["reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.#section(actor, sectionKey);
    if (rec.status === "withdrawn")
      return { ...this.#sectionView(actor, rec),
        alreadyWithdrawn: true };
    rec.status = "withdrawn"; rec.revision++;
    this.#audit(actor, "news.section_withdrawn", rec.sectionKey);
    return { ...this.#sectionView(actor, rec), alreadyWithdrawn: false };
  }

  // ---- সূত্র: উল্লেখ বাধ্যতামূলক, ব্যক্তিগত তথ্য সংগ্রহই নয় ----
  #sources(value) {
    if (value === undefined) return [];
    if (!Array.isArray(value)
      || value.length > this.maxSourcesPerArticle) fail("VALIDATION");
    const seen = new Set();
    return value.map((s) => {
      if (!s || typeof s !== "object" || Array.isArray(s))
        fail("VALIDATION");
      // সূত্রের ব্যক্তিগত তথ্য (নাম/ফোন/ঠিকানা/যোগাযোগ) এই ব্যবস্থায়
      // রাখাই হয় না; যাচাইয়ের অবস্থাও দেহ থেকে আসে না।
      for (const k of Object.keys(s))
        if (!["sourceKey", "kind", "labelBn", "labelEn", "reference"]
          .includes(k)) fail("FORBIDDEN_FIELD");
      if (!KEY_RE.test(s.sourceKey ?? "") || seen.has(s.sourceKey))
        fail("VALIDATION");
      seen.add(s.sourceKey);
      if (!SOURCE_KINDS.includes(s.kind)) fail("VALIDATION");
      let reference = null;
      if (s.kind === "confidential") {
        // গোপন সূত্রের পরিচয়-সূত্র সংরক্ষণ নয়; শুধু সাধারণ উল্লেখ।
        if (s.reference !== undefined && s.reference !== null
          && s.reference !== "") fail("FORBIDDEN_FIELD");
      } else {
        if (typeof s.reference !== "string" || !REF_RE.test(s.reference)
          || MARKUP_RE.test(s.reference)) fail("VALIDATION");
        if (SECRET_RE.test(s.reference)) fail("SECRET_IN_CONTENT", 422);
        reference = s.reference;
      }
      return { sourceKey: s.sourceKey, kind: s.kind,
        labelBn: this.#plain(s.labelBn, 2, 300),
        labelEn: this.#plain(s.labelEn, 2, 300),
        reference, verification: "unverified",
        verifiedBy: null, verificationNote: null };
    });
  }
  // ---- খবরের বিবরণ ও শিশু সুরক্ষা বাঁধন ----
  #articleDef(body, base = null) {
    const pick = (f) => (body[f] !== undefined ? body[f]
      : base ? base[f] : undefined);
    if (pick("copiedVerbatim") === true)
      fail("COPIED_CONTENT", 422);
    if (pick("copiedVerbatim") !== undefined
      && typeof pick("copiedVerbatim") !== "boolean")
      fail("VALIDATION");
    const audienceClass = pick("audienceClass") ?? "general";
    const sensitivity = pick("sensitivity") ?? "standard";
    const origin = pick("origin") ?? "own_reporting";
    if (!AUDIENCE_CLASSES.includes(audienceClass)
      || !SENSITIVITIES.includes(sensitivity)
      || !ORIGINS.includes(origin)) fail("VALIDATION");
    const minorInvolved = pick("minorInvolved") ?? false;
    if (typeof minorInvolved !== "boolean") fail("VALIDATION");
    const minorIdentification = pick("minorIdentification") ?? "none";
    if (!MINOR_IDENTIFICATIONS.includes(minorIdentification))
      fail("VALIDATION");
    // শিশু সুরক্ষা: অপ্রাপ্তবয়স্ক জড়িত হলে বা শিশু/কিশোর শ্রেণি হলে
    // সুরক্ষা-নোট (বাংলা+ইংরেজি) আবশ্যিক, শিশুকে চেনা যায় এমন
    // তথ্য নয়, ছবি/মিডিয়া-সূত্র নয়।
    const needsSafeguarding = minorInvolved
      || audienceClass === "child_directed" || audienceClass === "teen";
    let safeguardingNoteBn = null; let safeguardingNoteEn = null;
    if (needsSafeguarding) {
      if (!isText(pick("safeguardingNoteBn"), 10, 1000)
        || !isText(pick("safeguardingNoteEn"), 10, 1000))
        fail("CHILD_SAFETY", 422);
      safeguardingNoteBn = this.#plain(pick("safeguardingNoteBn"), 10, 1000);
      safeguardingNoteEn = this.#plain(pick("safeguardingNoteEn"), 10, 1000);
      if (minorIdentification !== "none") fail("CHILD_SAFETY", 422);
    } else {
      safeguardingNoteBn = this.#plainOpt(pick("safeguardingNoteBn"), 1000);
      safeguardingNoteEn = this.#plainOpt(pick("safeguardingNoteEn"), 1000);
      if ((safeguardingNoteBn === null) !== (safeguardingNoteEn === null))
        fail("VALIDATION");
    }
    let mediaRef = pick("mediaRef") ?? null;
    let mediaAltBn = null; let mediaAltEn = null;
    if (mediaRef !== null && mediaRef !== "") {
      if (needsSafeguarding) fail("CHILD_SAFETY", 422);
      if (typeof mediaRef !== "string" || !REF_RE.test(mediaRef)
        || MARKUP_RE.test(mediaRef)) fail("VALIDATION");
      mediaAltBn = this.#plain(pick("mediaAltBn"), 3, 300);
      mediaAltEn = this.#plain(pick("mediaAltEn"), 3, 300);
    } else mediaRef = null;
    return {
      headlineBn: this.#plainOpt(pick("headlineBn"), 300),
      headlineEn: this.#plainOpt(pick("headlineEn"), 300),
      summaryBn: this.#plainOpt(pick("summaryBn"), 1000),
      summaryEn: this.#plainOpt(pick("summaryEn"), 1000),
      bodyBn: this.#plainOpt(pick("bodyBn"), 50000),
      bodyEn: this.#plainOpt(pick("bodyEn"), 50000),
      audienceClass, sensitivity, origin, minorInvolved,
      minorIdentification, safeguardingNoteBn, safeguardingNoteEn,
      mediaRef, mediaAltBn, mediaAltEn,
      sources: body.sources !== undefined ? this.#sources(body.sources)
        : base ? structuredClone(base.sources) : [],
    };
  }
  #complete(rec) {
    return rec.headlineBn && rec.headlineEn && rec.bodyBn && rec.bodyEn;
  }
  #contentHash(rec) {
    return digest({ sectionKey: rec.sectionKey,
      headlineBn: rec.headlineBn, headlineEn: rec.headlineEn,
      summaryBn: rec.summaryBn, summaryEn: rec.summaryEn,
      bodyBn: rec.bodyBn, bodyEn: rec.bodyEn,
      audienceClass: rec.audienceClass, sensitivity: rec.sensitivity,
      origin: rec.origin, mediaRef: rec.mediaRef,
      sources: rec.sources.map((s) => ({ sourceKey: s.sourceKey,
        kind: s.kind, labelBn: s.labelBn, labelEn: s.labelEn,
        reference: s.reference })) });
  }

  #articleView(actor, rec) {
    const manager = this.#isManager(actor);
    const own = rec.authorId === actor.actorId;
    const insider = manager || own;
    const section = this.sections.get(
      `${rec.tenantId}\0${rec.sectionKey}`);
    // প্রাপ্তবয়স্ক শ্রেণির মূল খবর বয়স-যাচাই ছাড়া পাঠককে নয়:
    // আটকে থাকে, pending বলে ঘোষিত — ভুয়া প্রবেশ নয়।
    const bodyWithheld = rec.audienceClass === "adult_only" && !insider;
    const view = {
      articleId: rec.articleId, sectionKey: rec.sectionKey,
      status: rec.status,
      headlineBn: rec.headlineBn, headlineEn: rec.headlineEn,
      summaryBn: rec.summaryBn, summaryEn: rec.summaryEn,
      bodyBn: bodyWithheld ? null : rec.bodyBn,
      bodyEn: bodyWithheld ? null : rec.bodyEn,
      bodyWithheld,
      ageVerificationStatus: rec.audienceClass === "adult_only"
        ? (insider ? "management_view" : "pending_not_connected")
        : "not_required",
      audienceClass: rec.audienceClass, sensitivity: rec.sensitivity,
      origin: rec.origin, minorInvolved: rec.minorInvolved,
      mediaRef: rec.mediaRef, mediaAltBn: rec.mediaAltBn,
      mediaAltEn: rec.mediaAltEn,
      // সূত্রের প্রকাশ্য উল্লেখ পাঠক দেখে; ভেতরের সূত্র-চাবি,
      // যাচাইকারী ও নোট শুধু সম্পাদকীয় দলের।
      sources: rec.sources.map((s) => insider ? { ...s } : {
        sourceKey: s.sourceKey, kind: s.kind, labelBn: s.labelBn,
        labelEn: s.labelEn, verification: s.verification }),
      sourcesTotal: rec.sources.length,
      sourcesVerified: rec.sources
        .filter((s) => s.verification === "verified").length,
      // সংশোধনী মূল খবরের সঙ্গে দৃশ্যমান; কারণ ভেতরের নোট।
      corrections: rec.corrections.map((c) => insider ? { ...c } : {
        seq: c.seq, correctionBn: c.correctionBn,
        correctionEn: c.correctionEn, correctedByRole: c.correctedByRole }),
      correctionCount: rec.corrections.length,
      publicationStatus: rec.publicationStatus,
      publicationRef: rec.publicationRef,
      publishPortBound: this.publishPortBound(),
      // প্রকাশিত মানেই জনসমক্ষে নয়: শিশু/কিশোর/প্রাপ্তবয়স্ক শ্রেণি
      // ও বন্ধ/প্রত্যাহার বিভাগে জনসমক্ষে নয়।
      publicVisible: rec.status === "published"
        && rec.audienceClass === "general"
        && section?.status === "active",
      publishedLive: rec.status === "published"
        && section?.status !== "withdrawn",
      revision: rec.revision,
      // পাঠক-সংখ্যা মাপা হয় না; বানানো সংখ্যা কোথাও নেই।
      readerCount: null, readerCountStatus: "not_measured",
      auditChain: false,
    };
    if (insider) {
      view.authorId = rec.authorId;
      view.lastEditedBy = rec.lastEditedBy;
      view.approvedBy = rec.approvedBy;
      view.safeguardingNoteBn = rec.safeguardingNoteBn;
      view.safeguardingNoteEn = rec.safeguardingNoteEn;
      view.withdrawReason = rec.withdrawReason;
      view.approvalNote = rec.approvalNote;
      view.revisions = rec.revisions.map((r) => ({ ...r }));
    }
    return view;
  }
  createArticle(actor, body = {}) {
    this.#role(actor, "tenant_admin", "editor", "reporter");
    this.#body(body, ["articleKey", "sectionKey", "headlineBn",
      "headlineEn", "summaryBn", "summaryEn", "bodyBn", "bodyEn",
      "audienceClass", "sensitivity", "origin", "copiedVerbatim",
      "minorInvolved", "minorIdentification", "safeguardingNoteBn",
      "safeguardingNoteEn", "mediaRef", "mediaAltBn", "mediaAltEn",
      "sources"]);
    this.#writable();
    if (!KEY_RE.test(body.articleKey ?? "")) fail("VALIDATION");
    const section = this.#section(actor, body.sectionKey);
    if (section.status !== "active") fail("INVALID_STATE", 409);
    const def = this.#articleDef(body);
    if (!def.headlineBn && !def.headlineEn) fail("VALIDATION");
    const key = `${actor.tenantId}\0${body.articleKey}`;
    const existing = this.articles.get(key);
    if (existing) {
      const same = existing.authorId === actor.actorId
        && existing.sectionKey === body.sectionKey
        && this.#contentHash({ ...def, sectionKey: body.sectionKey })
          === this.#contentHash(existing);
      if (!same) fail("ARTICLE_EXISTS", 409);
      return { ...this.#articleView(actor, existing),
        alreadyExists: true };
    }
    // একই খবর দুইবার নয়: একই শিরোনাম+মূল খবর ভিন্ন চাবিতে নয়।
    const dup = this.#ownArticles(actor).some((a) =>
      a.status !== "withdrawn"
      && ((def.headlineBn && def.bodyBn
            && a.headlineBn === def.headlineBn
            && a.bodyBn === def.bodyBn)
        || (def.headlineEn && def.bodyEn
            && a.headlineEn === def.headlineEn
            && a.bodyEn === def.bodyEn)));
    if (dup) fail("DUPLICATE_ARTICLE", 409);
    if (this.#ownArticles(actor).length >= this.maxArticlesPerTenant)
      fail("LIMIT_REACHED", 409);
    const rec = { tenantId: actor.tenantId,
      articleId: body.articleKey, sectionKey: body.sectionKey, ...def,
      status: "draft", authorId: actor.actorId,
      lastEditedBy: actor.actorId, approvedBy: null,
      approvedHash: null, approvalNote: null,
      publicationStatus: "not_published", publicationRef: null,
      withdrawReason: null, corrections: [], revision: 1,
      createdSeq: ++this.seq,
      revisions: [{ revision: 1, editedBy: actor.actorId,
        status: "draft", headlineBn: def.headlineBn,
        headlineEn: def.headlineEn, bodyBn: def.bodyBn,
        bodyEn: def.bodyEn }] };
    this.articles.set(key, rec);
    this.#audit(actor, "news.article_created", rec.articleId);
    return { ...this.#articleView(actor, rec), alreadyExists: false };
  }
  listArticles(actor, sectionKey = null) {
    this.#actor(actor);
    let list = this.#ownArticles(actor)
      .filter((a) => this.#canSee(actor, a));
    if (sectionKey !== null && sectionKey !== undefined) {
      const section = this.#section(actor, sectionKey);
      if (!this.#sectionVisible(actor, section))
        fail("NOT_FOUND", 404);
      list = list.filter((a) => a.sectionKey === sectionKey);
    }
    const articles = list
      .sort((a, b) => b.createdSeq - a.createdSeq)
      .map((a) => this.#articleView(actor, a));
    return { articles, total: articles.length,
      publishPending: articles
        .filter((a) => a.status === "publish_pending").length,
      readerCount: null, readerCountStatus: "not_measured",
      auditChain: false };
  }
  getArticle(actor, articleId) {
    this.#actor(actor);
    return this.#articleView(actor,
      this.#visibleArticle(actor, articleId));
  }
  // সম্পাদনা: প্রকাশিত খবর চুপচাপ বদলানো যায় না; পর্যালোচনা/
  // অনুমোদনের পর বদলালে আবার খসড়া, অনুমোদন ও সূত্র-যাচাই বাতিল —
  // পুরোনো যাচাই নতুন লেখার প্রমাণ নয়। বিভাগ বদল শুধু খসড়ায়।
  updateArticle(actor, articleId, body = {}) {
    this.#role(actor, "tenant_admin", "editor", "reporter");
    this.#body(body, ["sectionKey", "headlineBn", "headlineEn",
      "summaryBn", "summaryEn", "bodyBn", "bodyEn", "audienceClass",
      "sensitivity", "origin", "copiedVerbatim", "minorInvolved",
      "minorIdentification", "safeguardingNoteBn",
      "safeguardingNoteEn", "mediaRef", "mediaAltBn", "mediaAltEn",
      "sources", "expectedRevision"]);
    this.#writable();
    const rec = this.#article(actor, articleId);
    if (!this.#isManager(actor) && rec.authorId !== actor.actorId)
      fail("NOT_FOUND", 404);
    if (rec.status === "published")
      fail("SILENT_EDIT_FORBIDDEN", 409);
    if (rec.status === "withdrawn" || rec.status === "publish_pending")
      fail("INVALID_STATE", 409);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    let sectionKey = rec.sectionKey;
    if (body.sectionKey !== undefined
      && body.sectionKey !== rec.sectionKey) {
      if (rec.status !== "draft" && rec.status !== "changes_requested")
        fail("INVALID_STATE", 409);
      const section = this.#section(actor, body.sectionKey);
      if (section.status !== "active") fail("INVALID_STATE", 409);
      sectionKey = body.sectionKey;
    }
    const def = this.#articleDef(body, rec);
    if (!def.headlineBn && !def.headlineEn) fail("VALIDATION");
    Object.assign(rec, def, { sectionKey });
    // বদলের পর সূত্র-যাচাই আবার করতে হবে।
    for (const s of rec.sources) {
      s.verification = "unverified"; s.verifiedBy = null;
      s.verificationNote = null;
    }
    rec.status = "draft"; rec.approvedBy = null;
    rec.approvedHash = null; rec.approvalNote = null;
    rec.publicationStatus = "not_published";
    rec.publicationRef = null;
    rec.lastEditedBy = actor.actorId; rec.revision++;
    this.#pushRevision(rec, actor);
    this.#audit(actor, "news.article_updated", rec.articleId);
    return this.#articleView(actor, rec);
  }
  submitArticle(actor, articleId, body = {}) {
    this.#role(actor, "tenant_admin", "editor", "reporter");
    this.#body(body, []);
    this.#writable();
    const rec = this.#article(actor, articleId);
    if (!this.#isManager(actor) && rec.authorId !== actor.actorId)
      fail("NOT_FOUND", 404);
    if (rec.status !== "draft" && rec.status !== "changes_requested")
      fail("INVALID_STATE", 409);
    if (!this.#complete(rec)) fail("INCOMPLETE_ARTICLE", 422);
    if (rec.sources.length === 0) fail("SOURCE_REQUIRED", 422);
    rec.status = "in_review"; rec.revision++;
    this.#pushRevision(rec, actor);
    this.#audit(actor, "news.article_submitted", rec.articleId);
    return this.#articleView(actor, rec);
  }
  // পরিবর্তন-চাওয়া নিরাপত্তার পথ: বন্ধ অবস্থাতেও চলে।
  requestChanges(actor, articleId, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.#article(actor, articleId);
    if (rec.authorId === actor.actorId
      || rec.lastEditedBy === actor.actorId)
      fail("SELF_APPROVAL", 403);
    if (!["in_review", "approved", "publish_pending"]
      .includes(rec.status)) fail("INVALID_STATE", 409);
    rec.status = "changes_requested"; rec.approvedBy = null;
    rec.approvedHash = null; rec.approvalNote = null;
    rec.publicationStatus = "not_published";
    rec.publicationRef = null; rec.revision++;
    this.#audit(actor, "news.article_changes_requested", rec.articleId);
    return this.#articleView(actor, rec);
  }

  // সূত্র যাচাই সম্পাদকীয় কাজ: লেখক বা শেষ সম্পাদক নিজে নয়।
  verifySource(actor, articleId, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["sourceKey", "outcome", "note"]);
    this.#writable();
    const rec = this.#article(actor, articleId);
    if (rec.authorId === actor.actorId
      || rec.lastEditedBy === actor.actorId)
      fail("SELF_APPROVAL", 403);
    if (rec.status !== "in_review") fail("INVALID_STATE", 409);
    if (!["verified", "disputed"].includes(body.outcome))
      fail("VALIDATION");
    if (body.outcome === "disputed" && !isText(body.note, 3, 500))
      fail("REASON_REQUIRED");
    const source = rec.sources.find((s) => s.sourceKey === body.sourceKey);
    if (!source) fail("NOT_FOUND", 404);
    source.verification = body.outcome;
    source.verifiedBy = actor.actorId;
    source.verificationNote = this.#plainOpt(body.note, 500);
    rec.revision++;
    this.#audit(actor, `news.source_${body.outcome}`,
      `${rec.articleId}/${source.sourceKey}`,
      body.outcome === "verified" ? "ok" : "disputed");
    return this.#articleView(actor, rec);
  }
  // অনুমোদন: পূর্ণ খবর, সব সূত্র যাচাই করা, বিতর্কিত নয়,
  // সংবেদনশীল হলে দুটি ভিন্ন ধরনের যাচাই করা সূত্র, অন্য মাধ্যম/
  // প্রেস-বিজ্ঞপ্তি একমাত্র ভিত্তি নয়। অনুমোদন বিষয়বস্তুর
  // হ্যাশে বাঁধা — পরে বদলালে অনুমোদন থাকে না।
  approveArticle(actor, articleId, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["note", "expectedRevision"]);
    this.#writable();
    const rec = this.#article(actor, articleId);
    if (rec.authorId === actor.actorId
      || rec.lastEditedBy === actor.actorId)
      fail("SELF_APPROVAL", 403);
    if (rec.status === "approved")
      return { ...this.#articleView(actor, rec), alreadyApproved: true };
    if (rec.status !== "in_review") fail("INVALID_STATE", 409);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    if (!this.#complete(rec)) fail("INCOMPLETE_ARTICLE", 422);
    if (rec.sources.length === 0) fail("SOURCE_REQUIRED", 422);
    if (rec.sources.some((s) => s.verification === "disputed"))
      fail("SOURCE_DISPUTED", 422);
    if (rec.sources.some((s) => s.verification !== "verified"))
      fail("SOURCE_UNVERIFIED", 422);
    const verifiedKinds = new Set(rec.sources.map((s) => s.kind));
    if (rec.sensitivity === "sensitive" && verifiedKinds.size < 2)
      fail("SENSITIVE_TWO_SOURCES", 422);
    const ownKinds = ["primary_document", "eyewitness", "expert",
      "interview", "data"];
    if ((rec.origin === "other_media_rewrite"
        || rec.origin === "press_release")
      && !rec.sources.some((s) => ownKinds.includes(s.kind)))
      fail("OTHER_MEDIA_SOLE_SOURCE", 422);
    if (rec.sources.every((s) => s.kind === "other_media"))
      fail("OTHER_MEDIA_SOLE_SOURCE", 422);
    rec.status = "approved"; rec.approvedBy = actor.actorId;
    rec.approvedHash = this.#contentHash(rec);
    rec.approvalNote = this.#plainOpt(body.note, 500);
    rec.revision++;
    this.#pushRevision(rec, actor);
    this.#audit(actor, "news.article_approved", rec.articleId);
    return { ...this.#articleView(actor, rec), alreadyApproved: false };
  }
  async #publishViaPort(rec, contentHash) {
    if (!this.publishPortBound())
      return { published: false, reason: "port_unbound", ref: null };
    let timer;
    try {
      const result = await Promise.race([
        Promise.resolve().then(() => this.publishPort({
          tenantId: rec.tenantId, sectionKey: rec.sectionKey,
          articleId: rec.articleId, revision: rec.revision,
          contentHash })),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("timeout")),
            this.portTimeoutMs);
        }),
      ]);
      if (!result || result.published !== true)
        return { published: false, reason: "port_declined", ref: null };
      if ((result.articleId !== undefined
          && result.articleId !== rec.articleId)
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
  // প্রকাশ অনুমোদনের পরেই, লেখক/শেষ সম্পাদকের হাতে নয়। পোর্ট
  // নিশ্চিত না করলে publish_pending — ভুয়া প্রকাশ কখনো নয়।
  async publishArticle(actor, articleId, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["expectedRevision"]);
    this.#writable();
    const rec = this.#article(actor, articleId);
    if (rec.authorId === actor.actorId
      || rec.lastEditedBy === actor.actorId)
      fail("SELF_APPROVAL", 403);
    if (rec.status === "published")
      return { ...this.#articleView(actor, rec),
        alreadyPublished: true };
    if (rec.status !== "approved" && rec.status !== "publish_pending")
      fail("INVALID_STATE", 409);
    const section = this.#section(actor, rec.sectionKey);
    if (section.status === "withdrawn") fail("INVALID_STATE", 409);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    const contentHash = this.#contentHash(rec);
    if (rec.approvedHash !== contentHash) fail("INVALID_STATE", 409);
    const verdict = await this.#publishViaPort(rec, contentHash);
    rec.revision++;
    if (verdict.published) {
      rec.status = "published";
      rec.publicationStatus = "published";
      rec.publicationRef = verdict.ref;
    } else {
      rec.status = "publish_pending";
      rec.publicationStatus = `pending_${verdict.reason}`;
      rec.publicationRef = null;
    }
    this.#pushRevision(rec, actor);
    this.#audit(actor, verdict.published
      ? "news.article_published" : "news.article_publish_pending",
    rec.articleId, verdict.published ? "ok" : "pending");
    return { ...this.#articleView(actor, rec),
      alreadyPublished: false };
  }
  // সংশোধনী: প্রকাশিত খবরে দৃশ্যমানভাবে যোগ হয়, মূল লেখা বদলায়
  // না। বন্ধ অবস্থাতেও চলে — ভুল খবর সংশোধন নিরাপত্তার পথ।
  addCorrection(actor, articleId, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["correctionBn", "correctionEn", "reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.#article(actor, articleId);
    if (rec.status !== "published") fail("INVALID_STATE", 409);
    if (rec.corrections.length >= this.maxCorrectionsPerArticle)
      fail("LIMIT_REACHED", 409);
    const correction = {
      seq: rec.corrections.length + 1,
      correctionBn: this.#plain(body.correctionBn, 10, 2000),
      correctionEn: this.#plain(body.correctionEn, 10, 2000),
      reason: this.#plain(body.reason, 3, 500),
      correctedBy: actor.actorId, correctedByRole: actor.role,
    };
    rec.corrections.push(correction);
    rec.revision++;
    this.#pushRevision(rec, actor);
    this.#audit(actor, "news.article_corrected", rec.articleId);
    return this.#articleView(actor, rec);
  }
  // প্রত্যাহার বন্ধ অবস্থাতেও চলে। প্রকাশিত খবর প্রত্যাহার শুধু
  // সম্পাদকীয় দলের; প্রতিবেদক নিজের অপ্রকাশিত খসড়া তুলতে পারে।
  // প্রত্যাহারের পর পুরোনো লিংক পাঠকের কাছে NOT_FOUND।
  withdrawArticle(actor, articleId, body = {}) {
    this.#role(actor, "tenant_admin", "editor", "reporter");
    this.#body(body, ["reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.#article(actor, articleId);
    if (!this.#isManager(actor) && rec.authorId !== actor.actorId)
      fail("NOT_FOUND", 404);
    if (!this.#isManager(actor) && rec.status === "published")
      fail("FORBIDDEN", 403);
    if (rec.status === "withdrawn")
      return { ...this.#articleView(actor, rec),
        alreadyWithdrawn: true };
    rec.status = "withdrawn";
    rec.publicationStatus = "withdrawn";
    rec.publicationRef = null;
    rec.withdrawReason = this.#plain(body.reason, 3, 500);
    rec.revision++;
    this.#pushRevision(rec, actor);
    this.#audit(actor, "news.article_withdrawn", rec.articleId);
    return { ...this.#articleView(actor, rec), alreadyWithdrawn: false };
  }

  screenData(actor, sectionKey = null, articleId = null) {
    this.#actor(actor);
    const sections = this.listSections(actor).sections;
    const section = sectionKey
      ? this.getSection(actor, sectionKey)
      : (sections[0] ? this.getSection(actor, sections[0].sectionKey)
        : null);
    let articles = section ? section.articles
      : this.listArticles(actor).articles;
    let selected = null;
    if (articleId) {
      selected = this.getArticle(actor, articleId);
    } else if (articles.length > 0) {
      selected = articles[0];
    }
    // পর্দায় সূত্রের ভেতরের চাবি কখনো যায় না।
    const strip = (a) => a && ({
      ...a,
      sources: a.sources.map((s) => ({
        sourceKey: s.sourceKey, kind: s.kind, labelBn: s.labelBn,
        labelEn: s.labelEn, verification: s.verification })),
      corrections: a.corrections.map((c) => ({
        seq: c.seq, correctionBn: c.correctionBn,
        correctionEn: c.correctionEn,
        correctedByRole: c.correctedByRole })),
    });
    articles = articles.map(strip);
    selected = strip(selected);
    return { role: actor.role, actorId: actor.actorId,
      sections, section: section
        ? { ...section, articles: undefined } : null,
      articles, selected,
      writesFrozen: this.#frozen(),
      publishPortBound: this.publishPortBound(),
      readerCount: null, readerCountStatus: "not_measured",
      auditChain: false };
  }
  auditTrail(actor) {
    this.#role(actor, "tenant_admin");
    // Tenant admin sees only own tenant's audit rows;
    // other tenants' actor/target rows never leak.
    const own = this.audit.filter(
      (e) => e.tenantId === actor.tenantId);
    return { entries: structuredClone(own),
      total: own.length, auditDropped: this.auditDropped,
      auditChain: false };
  }
  stats(actor) {
    this.#role(actor, "tenant_admin");
    const sections = this.#ownSections(actor);
    const sectionByStatus = {};
    for (const s of SECTION_STATES) sectionByStatus[s] = 0;
    for (const s of sections) sectionByStatus[s.status]++;
    const articles = this.#ownArticles(actor);
    const articleByStatus = {};
    for (const s of ARTICLE_STATES) articleByStatus[s] = 0;
    for (const a of articles) articleByStatus[a.status]++;
    return { sections: sections.length, sectionByStatus,
      articles: articles.length, articleByStatus,
      publishPending: articleByStatus.publish_pending,
      published: articleByStatus.published,
      withdrawn: articleByStatus.withdrawn,
      corrections: articles
        .reduce((n, a) => n + a.corrections.length, 0),
      publishPortBound: this.publishPortBound(),
      writesFrozen: this.#frozen(), auditChain: false,
      readerCount: null, readerCountStatus: "not_measured",
      customers: 0, revenue: 0, pilot: 0 };
  }
}
