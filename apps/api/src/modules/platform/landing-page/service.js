// ধাপ ৮৯৬–৯০০ ল্যান্ডিং পৃষ্ঠা মূল প্রবাহ। স্মৃতিভিত্তিক রেফারেন্স
// সেবা: উৎপাদনে Map-এর জায়গায় টেবিল বসবে, অবস্থা-যন্ত্র ও অনুমতির
// নিয়মই চুক্তি। একটি ডিজিটাল প্রস্তাবের মনোযোগী পৃষ্ঠা — বার্তা,
// প্রমাণ ও কাজের আহ্বান — মাপা যায় এমনভাবে: প্রতিটি দাবির উৎস
// বাধ্যতামূলক, আগ্রহীর তথ্য শুধু উদ্দেশ্য জানিয়ে সম্মতিসহ, ঘটনা
// (দেখা/আহ্বানে যাওয়া) ও জমার কাঁচা গণনাই প্রতিবেদন। ভুয়া সাক্ষ্য,
// বানানো গ্রাহক-লোগো, মিথ্যা জরুরিত্ব ও বানানো রূপান্তর-হার
// পরিধির বাইরে এবং কোডেও বসানো যায় না — এমন ক্ষেত্রই নেই,
// রূপান্তর-হার কখনো হিসাব/দাবি করা হয় না (conversionRate: null)।
// সৎ সীমা: প্রকাশ-পোর্ট (publishPort) অসংযুক্ত/অস্বীকার/ব্যর্থ/অমিল
// হলে প্রকাশ publish_pending থাকে; lead-পোর্ট (leadPort) অসংযুক্ত/
// ব্যর্থ/অমিল হলে জমা নিজের কাছে থাকে কিন্তু delivery not_sent —
// পাঠানো হয়েছে বলে দাবি হয় না। পাসওয়ার্ড/কার্ডের তথ্য সংগ্রহের
// ক্ষেত্রই নেই, মানের ভেতরে থাকলেও জমা প্রত্যাখ্যান হয়। অন্য
// ভাড়াটের পৃষ্ঠা/আগ্রহীর তথ্য সব পথে NOT_FOUND।
import { createHash } from "node:crypto";
import { fail } from "./errors.js";

// ভূমিকা শুধু ভাড়াটে-সদস্যপদ থেকে (খণ্ড: ভাড়াটে-অ্যাডমিন, সম্পাদক,
// দর্শক, সম্ভাব্য গ্রাহক)। কর্মী ভূমিকা staffGrant থাকলেও denied।
export const LANDING_ROLES = Object.freeze([
  "tenant_admin", "editor", "viewer", "prospect",
]);
export const AUDIENCE_CLASSES = Object.freeze([
  "general", "teen", "child_directed", "adult_only",
]);
export const ACCESS_CLASSES = Object.freeze([
  "public", "members", "entitled",
]);
export const PAGE_STATES = Object.freeze([
  "draft", "publish_pending", "published", "withdrawn",
]);
export const REVIEW_STATES = Object.freeze([
  "none", "in_review", "changes_requested",
]);
// দাবির উৎসের বদ্ধ তালিকা। গ্রাহক-উদ্ধৃতি (সাক্ষ্য) শুধু সম্মতির
// সূত্রসহ; লোগো বসানোর ক্ষেত্রই নেই।
export const CLAIM_SOURCE_KINDS = Object.freeze([
  "own_record", "public_document", "measurement", "customer_quote",
]);
// আহ্বানের গন্তব্য অভ্যন্তরীণই: নিজের ভাড়াটের পৃষ্ঠা, তথ্য-ফর্ম বা
// নিবন্ধন। বাইরের লিংক (ভাঙা/প্রতারণামূলক আহ্বান) বসানো যায় না।
export const CTA_KINDS = Object.freeze([
  "internal_page", "lead_form", "signup",
]);
export const EVENT_TYPES = Object.freeze(["view", "cta_click"]);
export const RESERVED_SLUGS = Object.freeze([
  "admin", "api", "login", "logout", "register", "account",
  "settings", "dashboard", "preview", "draft", "publish",
  "screen", "audit", "stats", "pages", "landing-page", "events",
  "leads", "report",
]);

const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "role", "staffGrant", "isAdmin", "superAdmin", "status", "state",
  "reviewStatus", "published", "publicVisible", "publicationRef",
  "publishedVersion", "currentVersion", "pendingVersion", "entitled",
  "entitlementRef", "contentHash", "hash", "authorId", "createdBy",
  "publishedBy", "reviewedBy", "onBehalfOf", "auditChain",
  "writesEnabled", "killSwitch", "publishPortBound", "leadPortBound",
  "entitlementPortBound", "viewCount", "visitorCount", "clickCount",
  "leadCount", "conversionRate", "conversionCount", "customerCount",
  "revenue", "testimonial", "testimonials", "logo", "logos",
  "customerLogos", "countdown", "deadline", "urgency", "password",
  "passwd", "cardNumber", "card_number", "cvv", "pin", "otp",
  "deliveryStatus", "deliveryRef", "sent", "revision"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SLUG_RE = /^[a-z][a-z0-9-]{2,63}$/;
const ITEM_ID_RE = /^[a-z][a-z0-9_-]{1,63}$/;
const REF_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{2,255}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_RE = /^\+?[0-9]{7,15}$/;
const MARKUP_RE = /<[^>]*>|javascript:|data:text\/html|on\w+\s*=|https?:\/\/|www\./i;
const SECRET_RE = /(password\s*[:=]|passwd\s*[:=]|api[_-]?key\s*[:=]|bearer\s+[A-Za-z0-9]|private[_-]?key|-----BEGIN|token\s*[:=])/i;
// কার্ড-জাতীয় সংখ্যা (ফাঁক/ড্যাশসহ ১৩–১৯ অঙ্ক) কোনো মানে থাকলেই নয়।
// মিথ্যা জরুরিত্বের চেনা ভাষা; আসল সময়সীমা এই মডিউলে নেই বলেই
// জরুরিত্বের দাবি যাচাই করা যায় না, তাই বসানোই যায় না।
const URGENCY_RE = /(only today|limited time|hurry|act now|last chance|মাত্র আজ|শুধু আজ|আজই শেষ|তাড়াতাড়ি করুন|সীমিত সময়)/i;
const ACCESS_RANK = { public: 0, members: 1, entitled: 2 };
const AUDIENCE_RANK = { general: 0, teen: 1, child_directed: 2,
  adult_only: 2 };
const isText = (v, min, max) =>
  typeof v === "string" && v.trim().length >= min && v.length <= max
  && !/[\u0000-\u001f]/.test(v);
// কার্ড-সংখ্যা শনাক্ত Luhn যাচাইয়ে, যাতে লম্বা ফোন নম্বর ভুলে না আটকায়।
const hasCardNumber = (v) => {
  for (const m of v.matchAll(/(?:\d[ -]?){12,18}\d/g)) {
    const d = m[0].replace(/\D/g, "");
    if (d.length < 13 || d.length > 19) continue;
    let sum = 0;
    for (let i = 0; i < d.length; i++) {
      let n = Number(d[d.length - 1 - i]);
      if (i % 2 === 1) { n *= 2; if (n > 9) n -= 9; }
      sum += n;
    }
    if (sum % 10 === 0) return true;
  }
  return false;
};
const digest = (v) => createHash("sha256")
  .update(JSON.stringify(v)).digest("hex");

export class LandingPageService {
  // publishPort: async ({tenantId, slug, version, contentHash}) =>
  // {published:true, publicationRef, slug, version, contentHash}।
  // অসংযুক্ত (null) হলে সব প্রকাশ সৎভাবে publish_pending থাকে।
  // leadPort: async ({tenantId, slug, leadId, contactKind}) =>
  // {sent:true, deliveryRef, leadId} — আগ্রহীর জমা বাইরের
  // ব্যবস্থায় (CRM/মেইল) পৌঁছানোর একমাত্র পথ; যোগাযোগের আসল মান
  // এই রেফারেন্সে পোর্টে যায় না। অসংযুক্ত/ব্যর্থ/অমিল হলে জমা
  // থাকে, deliveryStatus not_sent — পাঠানোর দাবি হয় না।
  // entitlementPort: async ({tenantId, actorId, slug, accessClass,
  // audienceClass}) => {entitled:true, entitlementRef, slug} —
  // entitled/প্রাপ্তবয়স্ক প্রকাশিত পৃষ্ঠা পড়া/ঘটনা/জমার একমাত্র
  // পথ; অসংযুক্ত হলে বিষয়বস্তু আটকে থাকে (pending), মেটাডেটা মাত্র।
  constructor({ writesEnabled = true, killSwitch = null,
    publishPort = null, leadPort = null, entitlementPort = null,
    portTimeoutMs = 5000, maxPagesPerTenant = 500,
    maxVariantsPerPage = 4, maxClaimsPerPage = 20,
    maxEventsPerPage = 100000, maxLeadsPerPage = 10000,
    maxAuditRows = 5000 } = {}) {
    this.writesEnabled = writesEnabled;
    this.killSwitch = killSwitch;
    this.publishPort = publishPort;
    this.leadPort = leadPort;
    this.entitlementPort = entitlementPort;
    this.portTimeoutMs = portTimeoutMs;
    this.maxPagesPerTenant = maxPagesPerTenant;
    this.maxVariantsPerPage = maxVariantsPerPage;
    this.maxClaimsPerPage = maxClaimsPerPage;
    this.maxEventsPerPage = maxEventsPerPage;
    this.maxLeadsPerPage = maxLeadsPerPage;
    this.maxAuditRows = maxAuditRows;
    this.pages = new Map(); // `${tenantId}\0${slug}` -> record
    this.audit = []; this.auditDropped = 0; this.seq = 0;
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !LANDING_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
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
      try { return this.killSwitch.isEnabled("landing_page") === false; }
      catch { return true; }
    }
    return false;
  }
  #writable() { if (this.#frozen()) fail("MODULE_DISABLED", 503); }
  isFrozen() { return this.#frozen(); }
  publishPortBound() { return typeof this.publishPort === "function"; }
  leadPortBound() { return typeof this.leadPort === "function"; }
  entitlementPortBound() {
    return typeof this.entitlementPort === "function";
  }
  #audit(actor, action, targetId, outcome = "ok") {
    // অডিটে শুধু কাজ ও পৃষ্ঠার ঠিকানা-নাম; দাবির লেখা, আগ্রহীর
    // নাম/যোগাযোগ/বার্তা কখনো নয়।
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
    if (URGENCY_RE.test(value)) fail("FALSE_URGENCY", 422);
    return value.trim();
  }
  #page(actor, slug) {
    const rec = typeof slug === "string"
      ? this.pages.get(`${actor.tenantId}\0${slug}`) : undefined;
    if (!rec) fail("NOT_FOUND", 404);
    return rec;
  }
  #isManager(actor) {
    return actor.role === "tenant_admin" || actor.role === "editor";
  }
  #managerPage(actor, slug) {
    const rec = this.#page(actor, slug);
    if (!this.#isManager(actor)) fail("NOT_FOUND", 404);
    return rec;
  }
  // শিশু সুরক্ষা শ্রেণির বাঁধা শর্ত: শিশু-নির্দেশিত কখনো public নয়,
  // তথ্য-সংগ্রহ কখনো নয়; শিশু/কিশোরে সুরক্ষা-নোট আবশ্যিক;
  // প্রাপ্তবয়স্ক শুধু entitled।
  #safety(audienceClass, accessClass, leadCollection, noteBn, noteEn) {
    if (audienceClass === "child_directed" && accessClass === "public")
      fail("CHILD_SAFETY", 422);
    if (audienceClass === "child_directed" && leadCollection)
      fail("CHILD_SAFETY", 422);
    if (audienceClass === "adult_only" && accessClass !== "entitled")
      fail("CHILD_SAFETY", 422);
    if (audienceClass === "child_directed" || audienceClass === "teen") {
      if (!isText(noteBn, 10, 1000) || !isText(noteEn, 10, 1000))
        fail("CHILD_SAFETY", 422);
      return { safeguardingNoteBn: this.#plain(noteBn, 10, 1000),
        safeguardingNoteEn: this.#plain(noteEn, 10, 1000) };
    }
    if (noteBn !== undefined || noteEn !== undefined)
      return { safeguardingNoteBn: this.#plain(noteBn, 1, 1000),
        safeguardingNoteEn: this.#plain(noteEn, 1, 1000) };
    return { safeguardingNoteBn: null, safeguardingNoteEn: null };
  }
  // প্রতিটি দাবির উৎস বাধ্যতামূলক; গ্রাহক-উদ্ধৃতিতে সম্মতির সূত্রও।
  // উৎসহীন দাবি খসড়াতেও বসে না, যাতে প্রকাশে ফাঁক না থাকে।
  #claims(value) {
    if (!Array.isArray(value) || value.length > this.maxClaimsPerPage)
      fail("VALIDATION");
    const seen = new Set();
    return value.map((c) => {
      if (!c || typeof c !== "object" || Array.isArray(c))
        fail("VALIDATION");
      for (const k of Object.keys(c))
        if (!["claimId", "textBn", "textEn", "sourceKind",
          "sourceRef", "consentRef"].includes(k))
          fail("FORBIDDEN_FIELD");
      if (!ITEM_ID_RE.test(c.claimId ?? "") || seen.has(c.claimId))
        fail("VALIDATION");
      seen.add(c.claimId);
      if (!CLAIM_SOURCE_KINDS.includes(c.sourceKind)
        || !REF_RE.test(c.sourceRef ?? ""))
        fail("CLAIM_SOURCE_REQUIRED", 422);
      let consentRef = null;
      if (c.sourceKind === "customer_quote") {
        if (!REF_RE.test(c.consentRef ?? ""))
          fail("CLAIM_SOURCE_REQUIRED", 422);
        consentRef = c.consentRef;
      } else if (c.consentRef !== undefined
        && c.consentRef !== null) fail("VALIDATION");
      return { claimId: c.claimId,
        textBn: this.#plain(c.textBn, 3, 500),
        textEn: this.#plain(c.textEn, 3, 500),
        sourceKind: c.sourceKind, sourceRef: c.sourceRef, consentRef };
    });
  }
  #variants(value) {
    if (!Array.isArray(value) || value.length === 0
      || value.length > this.maxVariantsPerPage) fail("VALIDATION");
    const seen = new Set();
    return value.map((v) => {
      if (!v || typeof v !== "object" || Array.isArray(v))
        fail("VALIDATION");
      for (const k of Object.keys(v))
        if (!["variantId", "headlineBn", "headlineEn", "messageBn",
          "messageEn", "ctaLabelBn", "ctaLabelEn"].includes(k))
          fail("FORBIDDEN_FIELD");
      if (!ITEM_ID_RE.test(v.variantId ?? "") || seen.has(v.variantId))
        fail("VALIDATION");
      seen.add(v.variantId);
      return { variantId: v.variantId,
        headlineBn: this.#plain(v.headlineBn, 3, 200),
        headlineEn: this.#plain(v.headlineEn, 3, 200),
        messageBn: this.#plain(v.messageBn, 3, 2000),
        messageEn: this.#plain(v.messageEn, 3, 2000),
        ctaLabelBn: this.#plain(v.ctaLabelBn, 2, 80),
        ctaLabelEn: this.#plain(v.ctaLabelEn, 2, 80) };
    });
  }
  #content(body) {
    if (!AUDIENCE_CLASSES.includes(body.audienceClass))
      fail("VALIDATION");
    const accessClass = body.accessClass ?? "public";
    if (!ACCESS_CLASSES.includes(accessClass)) fail("VALIDATION");
    if (typeof body.leadCollection !== "boolean") fail("VALIDATION");
    if (!CTA_KINDS.includes(body.ctaKind)) fail("VALIDATION");
    // ভাঙা আহ্বান-লিংক: অভ্যন্তরীণ পৃষ্ঠায় গেলে ঠিকানা-নাম আবশ্যিক
    // ও বৈধ; অন্য আহ্বানে গন্তব্য বসানো যায় না। বাইরের লিংক নয়।
    let ctaTargetSlug = null;
    if (body.ctaKind === "internal_page") {
      if (!SLUG_RE.test(body.ctaTargetSlug ?? "")
        || RESERVED_SLUGS.includes(body.ctaTargetSlug))
        fail("VALIDATION");
      ctaTargetSlug = body.ctaTargetSlug;
    } else if (body.ctaTargetSlug !== undefined
      && body.ctaTargetSlug !== null) fail("VALIDATION");
    if (body.ctaKind === "lead_form" && !body.leadCollection)
      fail("VALIDATION");
    // তথ্য নিলে উদ্দেশ্য দুই ভাষাতেই আগেই জানানো আবশ্যিক।
    let leadPurposeBn = null; let leadPurposeEn = null;
    if (body.leadCollection) {
      leadPurposeBn = this.#plain(body.leadPurposeBn, 10, 1000);
      leadPurposeEn = this.#plain(body.leadPurposeEn, 10, 1000);
    } else if (body.leadPurposeBn !== undefined
      || body.leadPurposeEn !== undefined) fail("VALIDATION");
    return {
      titleBn: this.#plain(body.titleBn, 3, 200),
      titleEn: this.#plain(body.titleEn, 3, 200),
      offerBn: this.#plain(body.offerBn, 3, 2000),
      offerEn: this.#plain(body.offerEn, 3, 2000),
      audienceClass: body.audienceClass, accessClass,
      leadCollection: body.leadCollection, leadPurposeBn,
      leadPurposeEn, ctaKind: body.ctaKind, ctaTargetSlug,
      claims: this.#claims(body.claims ?? []),
      variants: this.#variants(body.variants),
      ...this.#safety(body.audienceClass, accessClass,
        body.leadCollection, body.safeguardingNoteBn,
        body.safeguardingNoteEn),
    };
  }
  #contentFields() {
    return ["titleBn", "titleEn", "offerBn", "offerEn",
      "audienceClass", "accessClass", "leadCollection",
      "leadPurposeBn", "leadPurposeEn", "ctaKind", "ctaTargetSlug",
      "claims", "variants", "safeguardingNoteBn", "safeguardingNoteEn"];
  }
  #view(rec, content) {
    return {
      slug: rec.slug, status: rec.status,
      reviewStatus: rec.reviewStatus,
      titleBn: content.titleBn, titleEn: content.titleEn,
      offerBn: content.offerBn, offerEn: content.offerEn,
      audienceClass: rec.audienceClass, accessClass: rec.accessClass,
      leadCollection: content.leadCollection,
      leadPurposeBn: content.leadPurposeBn,
      leadPurposeEn: content.leadPurposeEn,
      ctaKind: content.ctaKind, ctaTargetSlug: content.ctaTargetSlug,
      claims: content.claims.map((c) => ({ ...c })),
      variants: content.variants.map((v) => ({ ...v })),
      safeguardingNoteBn: content.safeguardingNoteBn,
      safeguardingNoteEn: content.safeguardingNoteEn,
      authorId: rec.authorId, lastEditedBy: rec.lastEditedBy,
      currentVersion: rec.currentVersion,
      publishedVersion: rec.publishedVersion,
      pendingVersion: rec.pendingVersion,
      publicationStatus: rec.publicationStatus,
      publicationRef: rec.publicationRef,
      hasUnpublishedChanges: rec.publishedVersion !== null
        && rec.currentVersion !== rec.publishedVersion,
      revision: rec.revision, auditChain: false,
    };
  }
  #draftView(rec) {
    return this.#view(rec, rec.versions.get(rec.currentVersion));
  }
  #checkRevision(rec, body) {
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
  }
  createPage(actor, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["slug", ...this.#contentFields()]);
    this.#writable();
    if (!SLUG_RE.test(body.slug ?? "")) fail("VALIDATION");
    if (RESERVED_SLUGS.includes(body.slug))
      fail("SLUG_RESERVED", 422);
    const content = this.#content(body);
    const key = `${actor.tenantId}\0${body.slug}`;
    const existing = this.pages.get(key);
    if (existing) {
      // হুবহু দ্বৈত জমায় একই ফল; ভিন্ন বিবরণে সংঘর্ষ।
      const first = existing.versions.get(1);
      if (existing.authorId === actor.actorId
        && digest(first) === digest(content)
        && existing.currentVersion === 1)
        return this.#draftView(existing);
      fail("SLUG_EXISTS", 409);
    }
    const mine = [...this.pages.values()]
      .filter((p) => p.tenantId === actor.tenantId).length;
    if (mine >= this.maxPagesPerTenant) fail("LIMIT_REACHED", 422);
    const rec = {
      tenantId: actor.tenantId, slug: body.slug, status: "draft",
      reviewStatus: "none", authorId: actor.actorId,
      lastEditedBy: actor.actorId, reviewedBy: null,
      audienceClass: content.audienceClass,
      accessClass: content.accessClass,
      versions: new Map([[1, content]]), currentVersion: 1,
      publishedVersion: null, pendingVersion: null,
      publicationStatus: "not_published", publicationRef: null,
      revision: 1, events: new Map(), leads: new Map(),
    };
    this.pages.set(key, rec);
    this.#audit(actor, "page_created", rec.slug);
    return this.#draftView(rec);
  }
  // বদল নতুন সংস্করণ; প্রকাশিত রূপ দর্শকের কাছে অপরিবর্তিত থাকে,
  // আবার প্রকাশ না হওয়া পর্যন্ত। শ্রেণি/প্রবেশ শিথিল হয় না।
  updatePage(actor, slug, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, [...this.#contentFields(), "expectedRevision"]);
    this.#writable();
    const rec = this.#page(actor, slug);
    this.#checkRevision(rec, body);
    const content = this.#content(body);
    if (AUDIENCE_RANK[content.audienceClass]
        < AUDIENCE_RANK[rec.audienceClass]
      || (AUDIENCE_RANK[content.audienceClass] === 2
        && content.audienceClass !== rec.audienceClass
        && AUDIENCE_RANK[rec.audienceClass] === 2)
      || ACCESS_RANK[content.accessClass]
        < ACCESS_RANK[rec.accessClass])
      fail("LOOSENING_FORBIDDEN", 422);
    rec.currentVersion += 1;
    rec.versions.set(rec.currentVersion, content);
    rec.audienceClass = content.audienceClass;
    rec.accessClass = content.accessClass;
    rec.lastEditedBy = actor.actorId;
    if (rec.status === "withdrawn") rec.status = "draft";
    if (rec.reviewStatus !== "none") rec.reviewStatus = "none";
    rec.revision += 1;
    this.#audit(actor, "page_updated", rec.slug);
    return this.#draftView(rec);
  }
  listPages(actor) {
    this.#actor(actor);
    const all = [...this.pages.values()]
      .filter((p) => p.tenantId === actor.tenantId);
    const visible = this.#isManager(actor) ? all
      : all.filter((p) => p.status === "published"
        && this.#accessAllows(actor, p));
    return { pages: visible.map((p) => this.#isManager(actor)
      ? this.#draftView(p)
      : this.#publicView(p)),
      auditChain: false };
  }
  getPage(actor, slug) {
    this.#actor(actor);
    const rec = this.#page(actor, slug);
    if (this.#isManager(actor)) return this.#draftView(rec);
    // দর্শক/সম্ভাব্য গ্রাহকের কাছে খসড়া অস্তিত্বহীন।
    if (rec.status !== "published" || !this.#accessAllows(actor, rec))
      fail("NOT_FOUND", 404);
    return this.#publicView(rec);
  }
  // entitled/প্রাপ্তবয়স্ক পৃষ্ঠার বিষয়বস্তু সাধারণ পড়া/তালিকায়
  // নয়; অধিকার যাচাই শুধু getPublished পথে (পোর্ট দিয়ে) হয়।
  #publicView(rec) {
    const content = rec.versions.get(rec.publishedVersion);
    const view = this.#view(rec, content);
    if (rec.accessClass === "entitled"
      || rec.audienceClass === "adult_only")
      return { ...view, offerBn: null, offerEn: null, claims: [],
        variants: [], leadPurposeBn: null, leadPurposeEn: null,
        contentWithheld: true,
        withheldReason: this.entitlementPortBound()
          ? "pending_entitlement_check" : "pending_port_unbound" };
    return { ...view, contentWithheld: false };
  }
  preview(actor, slug, { viewport = "mobile" } = {}) {
    this.#role(actor, "tenant_admin", "editor");
    if (!["mobile", "desktop"].includes(viewport)) fail("VALIDATION");
    const rec = this.#page(actor, slug);
    return { slug: rec.slug, viewport,
      version: rec.currentVersion, status: rec.status,
      page: this.#draftView(rec), auditChain: false };
  }
  submitPage(actor, slug, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["expectedRevision"]);
    this.#writable();
    const rec = this.#page(actor, slug);
    this.#checkRevision(rec, body);
    if (rec.status === "withdrawn") fail("INVALID_STATE", 409);
    rec.reviewStatus = "in_review"; rec.revision += 1;
    this.#audit(actor, "page_submitted", rec.slug);
    return this.#draftView(rec);
  }
  // কিল-সুইচ/লেখা-বন্ধ থাকলেও পরিবর্তন-চাওয়া চলে।
  requestChanges(actor, slug, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["reasonBn", "reasonEn", "expectedRevision"]);
    const rec = this.#page(actor, slug);
    this.#checkRevision(rec, body);
    if (!isText(body.reasonBn, 3, 1000)
      || !isText(body.reasonEn, 3, 1000)) fail("REASON_REQUIRED", 422);
    this.#plain(body.reasonBn, 3, 1000);
    this.#plain(body.reasonEn, 3, 1000);
    if (rec.reviewStatus !== "in_review") fail("INVALID_STATE", 409);
    rec.reviewStatus = "changes_requested"; rec.revision += 1;
    this.#audit(actor, "changes_requested", rec.slug);
    return this.#draftView(rec);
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
  // প্রকাশ তৈরিকারীর কাজ নয়। পোর্ট নিশ্চিত না করলে publish_pending;
  // আগে প্রকাশিত থাকলে পুরোনো প্রকাশিত রূপই দর্শকের কাছে থাকে।
  async publishPage(actor, slug, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["expectedRevision"]);
    this.#writable();
    const rec = this.#page(actor, slug);
    this.#checkRevision(rec, body);
    if (rec.reviewStatus !== "in_review") fail("INVALID_STATE", 409);
    if (actor.actorId === rec.authorId
      || actor.actorId === rec.lastEditedBy)
      fail("SELF_PUBLISH", 403);
    const content = rec.versions.get(rec.currentVersion);
    const contentHash = digest(content);
    let verdict = { ok: false, reason: "port_unbound" };
    if (this.publishPortBound()) {
      const result = await this.#callPort(this.publishPort, {
        tenantId: rec.tenantId, slug: rec.slug,
        version: rec.currentVersion, contentHash });
      if (!result || result.published !== true) {
        verdict = { ok: false, reason: "port_declined" };
      } else if ((result.slug !== undefined
          && result.slug !== rec.slug)
        || (result.version !== undefined
          && result.version !== rec.currentVersion)
        || (result.contentHash !== undefined
          && result.contentHash !== contentHash)
        || typeof result.publicationRef !== "string"
        || result.publicationRef.trim().length < 3) {
        verdict = { ok: false, reason: "port_mismatch" };
      } else {
        verdict = { ok: true, reason: "published",
          publicationRef: result.publicationRef.trim() };
      }
    }
    rec.reviewedBy = actor.actorId;
    if (verdict.ok) {
      rec.status = "published";
      rec.publishedVersion = rec.currentVersion;
      rec.pendingVersion = null;
      rec.publicationStatus = "published";
      rec.publicationRef = verdict.publicationRef;
      rec.reviewStatus = "none";
    } else {
      rec.pendingVersion = rec.currentVersion;
      rec.publicationStatus = "publish_pending";
      if (rec.publishedVersion === null) {
        rec.status = "publish_pending"; rec.publicationRef = null;
      }
    }
    rec.revision += 1;
    this.#audit(actor, verdict.ok ? "page_published"
      : "page_publish_pending", rec.slug,
      verdict.ok ? "ok" : verdict.reason);
    return { ...this.#draftView(rec),
      publishOutcome: verdict.ok ? "published" : "publish_pending",
      publishReason: verdict.reason };
  }
  #accessAllows(actor, rec) {
    if (rec.accessClass === "public") return true;
    if (rec.accessClass === "members")
      return actor.role !== "prospect";
    return true; // entitled: পোর্টই ঠিক করে, নিচে আটকানো হয়
  }
  async #entitlement(actor, rec) {
    if (rec.accessClass !== "entitled"
      && rec.audienceClass !== "adult_only")
      return { ok: true, reason: "not_required" };
    if (!this.entitlementPortBound())
      return { ok: false, reason: "pending_port_unbound" };
    const result = await this.#callPort(this.entitlementPort, {
      tenantId: rec.tenantId, actorId: actor.actorId, slug: rec.slug,
      accessClass: rec.accessClass, audienceClass: rec.audienceClass });
    if (!result || result.entitled !== true
      || (result.slug !== undefined && result.slug !== rec.slug)
      || typeof result.entitlementRef !== "string"
      || result.entitlementRef.trim().length < 3)
      return { ok: false, reason: "pending_port_declined" };
    return { ok: true, reason: "entitled" };
  }
  #publishedFor(actor, slug) {
    const rec = this.#page(actor, slug);
    if (rec.status !== "published" || rec.publishedVersion === null
      || (!this.#isManager(actor) && !this.#accessAllows(actor, rec)))
      fail("NOT_FOUND", 404);
    return rec;
  }
  async getPublished(actor, slug) {
    this.#actor(actor);
    const rec = this.#publishedFor(actor, slug);
    const content = rec.versions.get(rec.publishedVersion);
    if (!this.#isManager(actor)) {
      const ent = await this.#entitlement(actor, rec);
      if (!ent.ok) {
        // অধিকার যাচাই না হলে বিষয়বস্তু নয়, মেটাডেটা মাত্র।
        return { slug: rec.slug, status: rec.status,
          titleBn: content.titleBn, titleEn: content.titleEn,
          audienceClass: rec.audienceClass,
          accessClass: rec.accessClass, contentWithheld: true,
          withheldReason: ent.reason, claims: [], variants: [],
          auditChain: false };
      }
    }
    return { ...this.#view(rec, content), contentWithheld: false };
  }
  // ঘটনা শুধু প্রকাশিত পৃষ্ঠায়, বদ্ধ ধরনে, দ্বৈত পরিচয়ে একবারই
  // গণনা। শিশু-নির্দেশিত পৃষ্ঠায় ঘটনা-মাপা (ট্র্যাকিং) বন্ধ।
  async recordEvent(actor, slug, body = {}) {
    this.#actor(actor);
    this.#body(body, ["eventId", "type", "variantId"]);
    this.#writable();
    const rec = this.#publishedFor(actor, slug);
    if (!ITEM_ID_RE.test(body.eventId ?? "")
      || !EVENT_TYPES.includes(body.type)) fail("VALIDATION");
    const content = rec.versions.get(rec.publishedVersion);
    if (!content.variants.some((v) => v.variantId === body.variantId))
      fail("VALIDATION");
    if (rec.audienceClass === "child_directed")
      fail("CHILD_SAFETY", 422);
    if (!this.#isManager(actor)) {
      const ent = await this.#entitlement(actor, rec);
      if (!ent.ok) fail("FORBIDDEN", 403);
    }
    const existing = rec.events.get(body.eventId);
    if (existing) {
      if (existing.type === body.type
        && existing.variantId === body.variantId
        && existing.actorId === actor.actorId)
        return { slug: rec.slug, eventId: body.eventId,
          type: body.type, variantId: body.variantId,
          recorded: true, deduplicated: true, auditChain: false };
      fail("EVENT_EXISTS", 409);
    }
    if (rec.events.size >= this.maxEventsPerPage)
      fail("LIMIT_REACHED", 422);
    rec.events.set(body.eventId, { eventId: body.eventId,
      type: body.type, variantId: body.variantId,
      actorId: actor.actorId, version: rec.publishedVersion });
    this.#audit(actor, "event_recorded", rec.slug);
    return { slug: rec.slug, eventId: body.eventId, type: body.type,
      variantId: body.variantId, recorded: true,
      deduplicated: false, auditChain: false };
  }
  // আগ্রহীর তথ্য: উদ্দেশ্য পৃষ্ঠাতেই জানানো, সম্মতি আবশ্যিক, শুধু
  // নাম + একটি যোগাযোগ + ঐচ্ছিক বার্তা। পাসওয়ার্ড/কার্ড ক্ষেত্রই
  // নেই; মানে কার্ড-সংখ্যা থাকলেও পুরো জমা প্রত্যাখ্যান, কিছুই
  // সংরক্ষণ হয় না। lead-পোর্ট নিশ্চিত না করলে not_sent।
  async submitLead(actor, slug, body = {}) {
    this.#actor(actor);
    this.#body(body, ["leadId", "variantId", "name", "contactEmail",
      "contactPhone", "message", "consent", "guardianConsent"]);
    this.#writable();
    const rec = this.#publishedFor(actor, slug);
    const content = rec.versions.get(rec.publishedVersion);
    if (rec.audienceClass === "child_directed")
      fail("CHILD_SAFETY", 422);
    if (!content.leadCollection) fail("INVALID_STATE", 409);
    if (body.consent !== true) fail("CONSENT_REQUIRED", 422);
    if (rec.audienceClass === "teen" && body.guardianConsent !== true)
      fail("CHILD_SAFETY", 422);
    if (!ITEM_ID_RE.test(body.leadId ?? "")) fail("VALIDATION");
    if (!content.variants.some((v) => v.variantId === body.variantId))
      fail("VALIDATION");
    const hasEmail = body.contactEmail !== undefined
      && body.contactEmail !== null;
    const hasPhone = body.contactPhone !== undefined
      && body.contactPhone !== null;
    if (hasEmail === hasPhone) fail("VALIDATION");
    if (hasEmail && !EMAIL_RE.test(body.contactEmail ?? ""))
      fail("VALIDATION");
    if (hasPhone && !PHONE_RE.test(
      String(body.contactPhone ?? "").replace(/[\s-]/g, "")))
      fail("VALIDATION");
    const name = this.#plain(body.name, 2, 120);
    let message = null;
    if (body.message !== undefined && body.message !== null)
      message = this.#plain(body.message, 1, 2000);
    for (const v of [name, message, body.contactEmail])
      if (typeof v === "string" && hasCardNumber(v))
        fail("SENSITIVE_FIELD", 422);
    if (!this.#isManager(actor)) {
      const ent = await this.#entitlement(actor, rec);
      if (!ent.ok) fail("FORBIDDEN", 403);
    }
    const contact = hasEmail ? body.contactEmail.trim()
      : String(body.contactPhone).replace(/[\s-]/g, "");
    const fingerprint = digest({ variantId: body.variantId, name,
      contact, message, actorId: actor.actorId });
    const existing = rec.leads.get(body.leadId);
    if (existing) {
      if (existing.fingerprint === fingerprint)
        return { slug: rec.slug, leadId: body.leadId,
          collected: true, deduplicated: true,
          deliveryStatus: existing.deliveryStatus,
          deliveryRef: existing.deliveryRef, auditChain: false };
      fail("LEAD_EXISTS", 409);
    }
    if (rec.leads.size >= this.maxLeadsPerPage)
      fail("LIMIT_REACHED", 422);
    const lead = { leadId: body.leadId, variantId: body.variantId,
      name, contactKind: hasEmail ? "email" : "phone", contact,
      message, consent: true,
      guardianConsent: body.guardianConsent === true,
      actorId: actor.actorId, version: rec.publishedVersion,
      fingerprint, deliveryStatus: "not_sent", deliveryRef: null,
      deliveryReason: "port_unbound" };
    rec.leads.set(body.leadId, lead);
    if (this.leadPortBound()) {
      const result = await this.#callPort(this.leadPort, {
        tenantId: rec.tenantId, slug: rec.slug, leadId: lead.leadId,
        contactKind: lead.contactKind });
      if (result && result.sent === true
        && (result.leadId === undefined
          || result.leadId === lead.leadId)
        && typeof result.deliveryRef === "string"
        && result.deliveryRef.trim().length >= 3) {
        lead.deliveryStatus = "sent";
        lead.deliveryRef = result.deliveryRef.trim();
        lead.deliveryReason = "sent";
      } else {
        lead.deliveryReason = result && result.sent === true
          ? "port_mismatch" : "port_declined";
      }
    }
    this.#audit(actor, "lead_collected", rec.slug,
      lead.deliveryStatus);
    return { slug: rec.slug, leadId: lead.leadId, collected: true,
      deduplicated: false, deliveryStatus: lead.deliveryStatus,
      deliveryRef: lead.deliveryRef,
      deliveryReason: lead.deliveryReason, auditChain: false };
  }
  // আগ্রহীর ব্যক্তিগত তথ্য শুধু নিজের ভাড়াটের অ্যাডমিন/সম্পাদক;
  // দর্শক/সম্ভাব্য গ্রাহকের কাছে তালিকা খোলে না।
  listLeads(actor, slug) {
    this.#actor(actor);
    const rec = this.#managerPage(actor, slug);
    return { slug: rec.slug,
      leads: [...rec.leads.values()].map((l) => ({
        leadId: l.leadId, variantId: l.variantId, name: l.name,
        contactKind: l.contactKind, contact: l.contact,
        message: l.message, consent: l.consent,
        guardianConsent: l.guardianConsent,
        deliveryStatus: l.deliveryStatus,
        deliveryRef: l.deliveryRef })),
      auditChain: false };
  }
  // প্রতিবেদন: কাঁচা গণনা মাত্র (দেখা, আহ্বানে যাওয়া, জমা), দাবির
  // উৎসের তালিকা ও সম্মতির উদ্দেশ্য। রূপান্তর-হার বানানো/দাবি হয়
  // না — গ্রাহক/আয়/পাইলট ০, আসল দর্শক ছাড়া সফল বলা যায় না।
  report(actor, slug) {
    this.#actor(actor);
    const rec = this.#managerPage(actor, slug);
    const content = rec.versions.get(
      rec.publishedVersion ?? rec.currentVersion);
    const counts = (variantId) => {
      const ev = [...rec.events.values()]
        .filter((e) => !variantId || e.variantId === variantId);
      const ld = [...rec.leads.values()]
        .filter((l) => !variantId || l.variantId === variantId);
      return {
        views: ev.filter((e) => e.type === "view").length,
        ctaClicks: ev.filter((e) => e.type === "cta_click").length,
        leads: ld.length,
        leadsSent: ld.filter((l) => l.deliveryStatus === "sent").length,
        leadsNotSent: ld.filter(
          (l) => l.deliveryStatus === "not_sent").length,
      };
    };
    return {
      slug: rec.slug, status: rec.status,
      publicationStatus: rec.publicationStatus,
      publishedVersion: rec.publishedVersion,
      counts: counts(null),
      byVariant: content.variants.map((v) => ({
        variantId: v.variantId, ...counts(v.variantId) })),
      claimSources: content.claims.map((c) => ({
        claimId: c.claimId, sourceKind: c.sourceKind,
        sourceRef: c.sourceRef })),
      leadPurposeBn: content.leadPurposeBn,
      leadPurposeEn: content.leadPurposeEn,
      conversionRate: null, customers: 0, revenue: 0, pilot: 0,
      auditChain: false,
    };
  }
  // প্রত্যাহার কিল-সুইচ/লেখা-বন্ধ থাকলেও চলে; মোছার পদ্ধতিই নেই।
  withdrawPage(actor, slug, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["reasonBn", "reasonEn", "expectedRevision"]);
    const rec = this.#page(actor, slug);
    this.#checkRevision(rec, body);
    if (body.reasonBn !== undefined || body.reasonEn !== undefined) {
      this.#plain(body.reasonBn, 3, 1000);
      this.#plain(body.reasonEn, 3, 1000);
    }
    rec.status = "withdrawn"; rec.reviewStatus = "none";
    rec.pendingVersion = null;
    rec.publicationStatus = "withdrawn"; rec.revision += 1;
    this.#audit(actor, "page_withdrawn", rec.slug);
    return this.#draftView(rec);
  }
  // শুধু কড়া করা; কিল-সুইচ থাকলেও চলে।
  tightenPage(actor, slug, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["audienceClass", "accessClass",
      "safeguardingNoteBn", "safeguardingNoteEn", "expectedRevision"]);
    const rec = this.#page(actor, slug);
    this.#checkRevision(rec, body);
    const audienceClass = body.audienceClass ?? rec.audienceClass;
    const accessClass = body.accessClass ?? rec.accessClass;
    if (!AUDIENCE_CLASSES.includes(audienceClass)
      || !ACCESS_CLASSES.includes(accessClass)) fail("VALIDATION");
    if (AUDIENCE_RANK[audienceClass] < AUDIENCE_RANK[rec.audienceClass]
      || (AUDIENCE_RANK[audienceClass] === 2
        && audienceClass !== rec.audienceClass
        && AUDIENCE_RANK[rec.audienceClass] === 2)
      || ACCESS_RANK[accessClass] < ACCESS_RANK[rec.accessClass])
      fail("LOOSENING_FORBIDDEN", 422);
    const content = rec.versions.get(rec.currentVersion);
    const safety = this.#safety(audienceClass, accessClass,
      content.leadCollection,
      body.safeguardingNoteBn ?? content.safeguardingNoteBn
        ?? undefined,
      body.safeguardingNoteEn ?? content.safeguardingNoteEn
        ?? undefined);
    rec.audienceClass = audienceClass; rec.accessClass = accessClass;
    for (const v of rec.versions.values()) {
      v.audienceClass = audienceClass; v.accessClass = accessClass;
      v.safeguardingNoteBn = safety.safeguardingNoteBn;
      v.safeguardingNoteEn = safety.safeguardingNoteEn;
      if (audienceClass === "child_directed") v.leadCollection = false;
    }
    rec.revision += 1;
    this.#audit(actor, "page_tightened", rec.slug);
    return this.#draftView(rec);
  }
  auditTrail(actor) {
    this.#role(actor, "tenant_admin");
    return { audit: this.audit
      .filter((a) => a.tenantId === actor.tenantId)
      .map((a) => ({ ...a })),
      auditDropped: this.auditDropped, auditChain: false };
  }
  stats(actor) {
    this.#role(actor, "tenant_admin", "editor");
    const mine = [...this.pages.values()]
      .filter((p) => p.tenantId === actor.tenantId);
    const by = (s) => mine.filter((p) => p.status === s).length;
    return {
      pages: mine.length, draft: by("draft"),
      publishPending: by("publish_pending"),
      published: by("published"), withdrawn: by("withdrawn"),
      events: mine.reduce((n, p) => n + p.events.size, 0),
      leads: mine.reduce((n, p) => n + p.leads.size, 0),
      leadsNotSent: mine.reduce((n, p) => n
        + [...p.leads.values()]
          .filter((l) => l.deliveryStatus === "not_sent").length, 0),
      conversionRate: null, customers: 0, revenue: 0, pilot: 0,
      publishPortBound: this.publishPortBound(),
      leadPortBound: this.leadPortBound(),
      entitlementPortBound: this.entitlementPortBound(),
      writesFrozen: this.isFrozen(), auditChain: false,
    };
  }
  screenData(actor, slug = null) {
    this.#actor(actor);
    const { pages } = this.listPages(actor);
    let page = null; let report = null;
    if (slug) {
      page = this.getPage(actor, slug);
      if (this.#isManager(actor)) report = this.report(actor, slug);
    } else if (pages.length) {
      page = pages[0];
      if (this.#isManager(actor)) report = this.report(actor, page.slug);
    }
    return { role: actor.role, pages, page, report,
      publishPortBound: this.publishPortBound(),
      leadPortBound: this.leadPortBound(),
      entitlementPortBound: this.entitlementPortBound(),
      writesFrozen: this.isFrozen(), auditChain: false };
  }
}
