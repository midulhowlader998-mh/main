// ধাপ ৯৬১–৯৬৫ SaaS পণ্য পৃষ্ঠা মূল প্রবাহ। স্মৃতিভিত্তিক রেফারেন্স
// সেবা: উৎপাদনে Map-এর জায়গায় টেবিল বসবে, অবস্থা-যন্ত্র ও অনুমতির
// নিয়মই চুক্তি। একটি সফটওয়্যার সেবার বৈশিষ্ট্য, মূল্য-পরিকল্পনা ও
// প্রতিটির সীমা, শুরু করার ধাপ, শর্ত/অতিরিক্ত ফি/বাতিলের পথ,
// সাধারণ প্রশ্নের উত্তর ও পরিবর্তনের ইতিহাস সৎভাবে তুলে ধরা হয়।
// মূল্য কখনো হাতে লেখা যায় না: পরিকল্পনা শুধু বিলিংয়ের পরিচয়
// (billingPlanRef) ধরে, মূল্য ও সীমা বিলিং-পোর্ট যাচাই করলেই
// দেখানো হয়। সৎ সীমা: billingPort অসংযুক্ত/অস্বীকার/অমিল হলে
// মূল্য pending/mismatch থাকে, লেবেল null — বানানো মূল্য নয়;
// publishPort অসংযুক্ত/অস্বীকার/অমিল হলে প্রকাশ publish_pending।
// ভুয়া গ্রাহক-সংখ্যা, সাজানো প্রশংসা, লোগো, ছাড়ের দাবি ও লুকানো
// ফি পরিধির বাইরে এবং কোডেও বসানো যায় না — এমন ক্ষেত্রই নেই।
// প্রতিটি বৈশিষ্ট্য ও প্রশ্নোত্তরের দাবির উৎস বাধ্যতামূলক। অন্য
// ভাড়াটের পৃষ্ঠা সব পথে NOT_FOUND। গ্রাহক/আয়/পাইলট ০/০/০।
import { createHash } from "node:crypto";
import { fail } from "./errors.js";

// ভূমিকা শুধু ভাড়াটে-সদস্যপদ থেকে (খণ্ড: পণ্যের মালিক, সম্পাদক,
// অতিথি দর্শক, বিলিং প্রশাসক)। কর্মী ভূমিকা staffGrant থাকলেও denied।
export const SAAS_ROLES = Object.freeze([
  "tenant_admin", "editor", "billing_admin", "viewer",
]);
export const PAGE_STATES = Object.freeze([
  "draft", "publish_pending", "published", "withdrawn",
]);
export const REVIEW_STATES = Object.freeze([
  "none", "in_review", "changes_requested",
]);
// দাবির উৎসের বদ্ধ তালিকা। গ্রাহক-উদ্ধৃতি ইচ্ছাকৃতভাবে নেই:
// গ্রাহক ০ থাকায় প্রশংসা-দাবির কোনো সৎ উৎস হতে পারে না।
export const CLAIM_SOURCE_KINDS = Object.freeze([
  "own_record", "public_document", "measurement",
]);
export const FEATURE_AVAILABILITY = Object.freeze([
  "available", "coming_soon",
]);
export const BILLING_PERIODS = Object.freeze([
  "month", "year", "one_time",
]);
export const PRICE_STATES = Object.freeze([
  "pending", "verified", "mismatch",
]);
export const RESERVED_SLUGS = Object.freeze([
  "admin", "api", "login", "logout", "register", "account",
  "settings", "dashboard", "preview", "draft", "publish",
  "screen", "audit", "stats", "pages", "saas-pages", "plans",
  "billing", "checkout", "signup", "public",
]);

const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "role", "staffGrant", "isAdmin", "superAdmin", "status", "state",
  "reviewStatus", "published", "publicVisible", "publicationRef",
  "publishedVersion", "currentVersion", "pendingVersion",
  "contentHash", "hash", "authorId", "createdBy", "publishedBy",
  "reviewedBy", "onBehalfOf", "auditChain", "writesEnabled",
  "killSwitch", "publishPortBound", "billingPortBound", "price",
  "priceLabel", "priceLabelBn", "priceLabelEn", "amount",
  "amountMinor", "currency", "billingPeriod", "period", "discount",
  "discountPercent", "compareAtPrice", "listPrice", "salePrice",
  "hiddenFee", "customerCount", "customers", "userCount", "revenue",
  "testimonial", "testimonials", "review", "reviews", "rating",
  "logo", "logos", "customerLogos", "countdown", "deadline",
  "urgency", "password", "passwd", "cardNumber", "card_number",
  "cvv", "pin", "otp", "billingRef", "priceStatus", "verified",
  "signupPath", "checkoutStatus", "revision"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SLUG_RE = /^[a-z][a-z0-9-]{2,63}$/;
const ITEM_ID_RE = /^[a-z][a-z0-9_-]{1,63}$/;
const REF_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{2,255}$/;
const CURRENCY_RE = /^[A-Z]{3}$/;
const MARKUP_RE = /<[^>]*>|javascript:|data:text\/html|on\w+\s*=|https?:\/\/|www\./i;
const SECRET_RE = /(password\s*[:=]|passwd\s*[:=]|api[_-]?key\s*[:=]|bearer\s+[A-Za-z0-9]|private[_-]?key|-----BEGIN|token\s*[:=])/i;
const URGENCY_RE = /(only today|limited time|hurry|act now|last chance|মাত্র আজ|শুধু আজ|আজই শেষ|তাড়াতাড়ি করুন|সীমিত সময়)/i;
// ছাড়ের দাবি বিপণন-লেখায় নয়; শর্ত/প্রশ্নোত্তরে "ছাড় নেই" জাতীয়
// সৎ বাক্য চলতে পারে বলে সেখানে এই বাধা নেই।
const DISCOUNT_RE = /(\bdiscount\b|% ?off|ছাড়|মূল্যহ্রাস|free forever|চিরদিন ফ্রি|আজীবন ফ্রি)/i;
const VAGUE_LIMIT_RE = /(unlimited|সীমাহীন|অসীম|যথেষ্ট|fair use|reasonable use)/i;
const DIGIT_RE = /[0-9০-৯]/;
const isText = (v, min, max) =>
  typeof v === "string" && v.trim().length >= min && v.length <= max
  && !/[\u0000-\u001f]/.test(v);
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
const norm = (v) => String(v ?? "").trim().replace(/\s+/g, " ");
const BN_DIGITS = "০১২৩৪৫৬৭৮৯";
const toBnDigits = (v) => String(v)
  .replace(/[0-9]/g, (d) => BN_DIGITS[Number(d)]);
const PERIOD_LABEL = {
  month: { bn: "মাস", en: "month" },
  year: { bn: "বছর", en: "year" },
  one_time: { bn: "একবার", en: "one time" },
};

export class SaasProductPageService {
  // billingPort: async ({tenantId, slug, billingPlanRef}) =>
  // {billingPlanRef, amountMinor, currency, period, limitsBn,
  // limitsEn, billingRef} — মূল্য ও সীমার একমাত্র সত্য। অসংযুক্ত
  // (null) হলে সব মূল্য pending, লেবেল null; সীমা না মিললে
  // mismatch। প্রকাশও তখন publish_pending থাকে।
  // publishPort: async ({tenantId, slug, version, contentHash}) =>
  // {published:true, publicationRef, slug, version, contentHash}।
  // অসংযুক্ত হলে সব প্রকাশ সৎভাবে publish_pending থাকে।
  constructor({ writesEnabled = true, killSwitch = null,
    publishPort = null, billingPort = null, portTimeoutMs = 5000,
    maxPagesPerTenant = 500, maxFeaturesPerPage = 30,
    maxPlansPerPage = 10, maxFaqsPerPage = 50,
    maxAuditRows = 5000 } = {}) {
    this.writesEnabled = writesEnabled;
    this.killSwitch = killSwitch;
    this.publishPort = publishPort;
    this.billingPort = billingPort;
    this.portTimeoutMs = portTimeoutMs;
    this.maxPagesPerTenant = maxPagesPerTenant;
    this.maxFeaturesPerPage = maxFeaturesPerPage;
    this.maxPlansPerPage = maxPlansPerPage;
    this.maxFaqsPerPage = maxFaqsPerPage;
    this.maxAuditRows = maxAuditRows;
    this.pages = new Map(); // `${tenantId}\0${slug}` -> record
    this.audit = []; this.auditDropped = 0; this.seq = 0;
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !SAAS_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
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
      try {
        return this.killSwitch.isEnabled("saas_product_page") === false;
      } catch { return true; }
    }
    return false;
  }
  #writable() { if (this.#frozen()) fail("MODULE_DISABLED", 503); }
  isFrozen() { return this.#frozen(); }
  publishPortBound() { return typeof this.publishPort === "function"; }
  billingPortBound() { return typeof this.billingPort === "function"; }
  #audit(actor, action, targetId, outcome = "ok") {
    // অডিটে শুধু কাজ ও পৃষ্ঠার ঠিকানা-নাম; বৈশিষ্ট্য/শর্তের লেখা,
    // মূল্য বা সীমার বিবরণ কখনো নয়।
    this.audit.push({ seq: ++this.seq, tenantId: actor.tenantId,
      actorId: actor.actorId, role: actor.role, action, targetId,
      outcome });
    if (this.audit.length > this.maxAuditRows) {
      const removed = this.audit.length - this.maxAuditRows;
      this.audit.splice(0, removed); this.auditDropped += removed;
    }
  }
  #plain(value, min, max, { marketing = false } = {}) {
    if (!isText(value, min, max)) fail("VALIDATION");
    if (MARKUP_RE.test(value)) fail("PLAIN_TEXT_ONLY", 422);
    if (SECRET_RE.test(value)) fail("SECRET_IN_CONTENT", 422);
    if (hasCardNumber(value)) fail("SENSITIVE_FIELD", 422);
    if (URGENCY_RE.test(value)) fail("FALSE_URGENCY", 422);
    if (marketing && DISCOUNT_RE.test(value))
      fail("FAKE_DISCOUNT", 422);
    return value.trim();
  }
  #page(actor, slug) {
    const rec = typeof slug === "string"
      ? this.pages.get(`${actor.tenantId}\0${slug}`) : undefined;
    if (!rec) fail("NOT_FOUND", 404);
    return rec;
  }
  // খসড়া দেখতে পারে মালিক/সম্পাদক/বিলিং প্রশাসক; বদলাতে পারে
  // শুধু মালিক/সম্পাদক — বিলিং প্রশাসক মূল্য বসায় না, পোর্টই সত্য।
  #isManager(actor) {
    return ["tenant_admin", "editor", "billing_admin"]
      .includes(actor.role);
  }
  #managerPage(actor, slug) {
    const rec = this.#page(actor, slug);
    if (!this.#isManager(actor)) fail("NOT_FOUND", 404);
    return rec;
  }
  // প্রতিটি দাবির উৎস বাধ্যতামূলক; উৎসহীন দাবি খসড়াতেও বসে না।
  #source(item) {
    if (!CLAIM_SOURCE_KINDS.includes(item.sourceKind)
      || !REF_RE.test(item.sourceRef ?? ""))
      fail("CLAIM_SOURCE_REQUIRED", 422);
    return { sourceKind: item.sourceKind, sourceRef: item.sourceRef };
  }
  #features(value) {
    if (!Array.isArray(value) || value.length === 0
      || value.length > this.maxFeaturesPerPage) fail("VALIDATION");
    const seen = new Set();
    return value.map((f) => {
      if (!f || typeof f !== "object" || Array.isArray(f))
        fail("VALIDATION");
      for (const k of Object.keys(f))
        if (!["featureId", "nameBn", "nameEn", "descriptionBn",
          "descriptionEn", "availability", "sourceKind",
          "sourceRef"].includes(k)) fail("FORBIDDEN_FIELD");
      if (!ITEM_ID_RE.test(f.featureId ?? "") || seen.has(f.featureId))
        fail("VALIDATION");
      seen.add(f.featureId);
      if (!FEATURE_AVAILABILITY.includes(f.availability))
        fail("VALIDATION");
      return { featureId: f.featureId,
        nameBn: this.#plain(f.nameBn, 3, 200, { marketing: true }),
        nameEn: this.#plain(f.nameEn, 3, 200, { marketing: true }),
        descriptionBn: this.#plain(f.descriptionBn, 3, 1000,
          { marketing: true }),
        descriptionEn: this.#plain(f.descriptionEn, 3, 1000,
          { marketing: true }),
        availability: f.availability, ...this.#source(f) };
    });
  }
  // পরিকল্পনায় মূল্যের ক্ষেত্রই নেই: শুধু বিলিং-পরিচয়, নাম, সংখ্যাসহ
  // স্পষ্ট সীমা ও ক্রম। সীমা পরে বিলিংয়ের সীমার সঙ্গে মিলিয়ে দেখা হয়।
  #plans(value) {
    if (!Array.isArray(value) || value.length > this.maxPlansPerPage)
      fail("VALIDATION");
    const seen = new Set(); const refs = new Set();
    const plans = value.map((p) => {
      if (!p || typeof p !== "object" || Array.isArray(p))
        fail("VALIDATION");
      for (const k of Object.keys(p))
        if (!["planId", "billingPlanRef", "nameBn", "nameEn",
          "limitsBn", "limitsEn", "sortOrder"].includes(k))
          fail("FORBIDDEN_FIELD");
      if (!ITEM_ID_RE.test(p.planId ?? "") || seen.has(p.planId))
        fail("VALIDATION");
      seen.add(p.planId);
      if (!REF_RE.test(p.billingPlanRef ?? "")
        || refs.has(p.billingPlanRef)) fail("VALIDATION");
      refs.add(p.billingPlanRef);
      if (!Number.isInteger(p.sortOrder) || p.sortOrder < 0
        || p.sortOrder > 999) fail("VALIDATION");
      const limitsBn = this.#plain(p.limitsBn, 3, 1000);
      const limitsEn = this.#plain(p.limitsEn, 3, 1000);
      if (VAGUE_LIMIT_RE.test(limitsBn) || VAGUE_LIMIT_RE.test(limitsEn)
        || !DIGIT_RE.test(limitsBn) || !DIGIT_RE.test(limitsEn))
        fail("LIMITS_VAGUE", 422);
      return { planId: p.planId, billingPlanRef: p.billingPlanRef,
        nameBn: this.#plain(p.nameBn, 2, 120, { marketing: true }),
        nameEn: this.#plain(p.nameEn, 2, 120, { marketing: true }),
        limitsBn, limitsEn, sortOrder: p.sortOrder };
    });
    return plans.sort((a, b) => a.sortOrder - b.sortOrder
      || a.planId.localeCompare(b.planId));
  }
  #faqs(value) {
    if (!Array.isArray(value) || value.length > this.maxFaqsPerPage)
      fail("VALIDATION");
    const seen = new Set();
    const faqs = value.map((q) => {
      if (!q || typeof q !== "object" || Array.isArray(q))
        fail("VALIDATION");
      for (const k of Object.keys(q))
        if (!["faqId", "questionBn", "questionEn", "answerBn",
          "answerEn", "sourceKind", "sourceRef",
          "sortOrder"].includes(k)) fail("FORBIDDEN_FIELD");
      if (!ITEM_ID_RE.test(q.faqId ?? "") || seen.has(q.faqId))
        fail("VALIDATION");
      seen.add(q.faqId);
      if (!Number.isInteger(q.sortOrder) || q.sortOrder < 0
        || q.sortOrder > 999) fail("VALIDATION");
      return { faqId: q.faqId,
        questionBn: this.#plain(q.questionBn, 3, 500),
        questionEn: this.#plain(q.questionEn, 3, 500),
        answerBn: this.#plain(q.answerBn, 3, 2000),
        answerEn: this.#plain(q.answerEn, 3, 2000),
        ...this.#source(q), sortOrder: q.sortOrder };
    });
    return faqs.sort((a, b) => a.sortOrder - b.sortOrder
      || a.faqId.localeCompare(b.faqId));
  }
  #terms(body, fieldBn, fieldEn) {
    if (!isText(body[fieldBn], 10, 3000)
      || !isText(body[fieldEn], 10, 3000))
      fail("TERMS_REQUIRED", 422);
    return {
      [fieldBn]: this.#plain(body[fieldBn], 10, 3000),
      [fieldEn]: this.#plain(body[fieldEn], 10, 3000),
    };
  }
  #content(body, { requireChangeNote = false } = {}) {
    let changeNoteBn = "প্রাথমিক খসড়া";
    let changeNoteEn = "Initial draft";
    if (requireChangeNote
      || body.changeNoteBn !== undefined
      || body.changeNoteEn !== undefined) {
      changeNoteBn = this.#plain(body.changeNoteBn, 3, 500);
      changeNoteEn = this.#plain(body.changeNoteEn, 3, 500);
    }
    return {
      productName: this.#plain(body.productName, 2, 120,
        { marketing: true }),
      headlineBn: this.#plain(body.headlineBn, 3, 200,
        { marketing: true }),
      headlineEn: this.#plain(body.headlineEn, 3, 200,
        { marketing: true }),
      summaryBn: this.#plain(body.summaryBn, 3, 2000,
        { marketing: true }),
      summaryEn: this.#plain(body.summaryEn, 3, 2000,
        { marketing: true }),
      features: this.#features(body.features),
      plans: this.#plans(body.plans ?? []),
      faqs: this.#faqs(body.faqs ?? []),
      gettingStartedBn: this.#plain(body.gettingStartedBn, 10, 3000),
      gettingStartedEn: this.#plain(body.gettingStartedEn, 10, 3000),
      ...this.#terms(body, "termsBn", "termsEn"),
      ...this.#terms(body, "additionalFeesBn", "additionalFeesEn"),
      ...this.#terms(body, "cancellationBn", "cancellationEn"),
      changeNoteBn, changeNoteEn,
    };
  }
  #contentFields() {
    return ["productName", "headlineBn", "headlineEn", "summaryBn",
      "summaryEn", "features", "plans", "faqs", "gettingStartedBn",
      "gettingStartedEn", "termsBn", "termsEn", "additionalFeesBn",
      "additionalFeesEn", "cancellationBn", "cancellationEn",
      "changeNoteBn", "changeNoteEn"];
  }
  // দৃশ্যে মূল্য শুধু যাচাই-তালিকা থেকেই আসে; যাচাই ছাড়া লেবেল
  // null ও priceStatus pending — খসড়া/তালিকায় বানানো মূল্য নয়।
  #planView(plan, verification) {
    const v = verification?.find((x) => x.planId === plan.planId);
    return { ...plan,
      priceStatus: v?.priceStatus ?? "pending",
      priceReason: v?.reason ?? "not_checked",
      priceLabelBn: v?.priceLabelBn ?? null,
      priceLabelEn: v?.priceLabelEn ?? null,
      billingRef: v?.billingRef ?? null };
  }
  #view(rec, content, verification = null) {
    return {
      slug: rec.slug, status: rec.status,
      reviewStatus: rec.reviewStatus,
      productName: content.productName,
      headlineBn: content.headlineBn, headlineEn: content.headlineEn,
      summaryBn: content.summaryBn, summaryEn: content.summaryEn,
      features: content.features.map((f) => ({ ...f })),
      plans: content.plans.map((p) => this.#planView(p, verification)),
      faqs: content.faqs.map((q) => ({ ...q })),
      gettingStartedBn: content.gettingStartedBn,
      gettingStartedEn: content.gettingStartedEn,
      termsBn: content.termsBn, termsEn: content.termsEn,
      additionalFeesBn: content.additionalFeesBn,
      additionalFeesEn: content.additionalFeesEn,
      cancellationBn: content.cancellationBn,
      cancellationEn: content.cancellationEn,
      // শর্ত ছোট অক্ষরে লুকানোর পথ নেই: পর্দা একই আকারে দেখাবে।
      termsProminence: "same_as_body",
      authorId: rec.authorId, lastEditedBy: rec.lastEditedBy,
      currentVersion: rec.currentVersion,
      publishedVersion: rec.publishedVersion,
      pendingVersion: rec.pendingVersion,
      publicationStatus: rec.publicationStatus,
      publicationRef: rec.publicationRef,
      hasUnpublishedChanges: rec.publishedVersion !== null
        && rec.currentVersion !== rec.publishedVersion,
      customers: 0, revenue: 0, pilot: 0,
      revision: rec.revision, auditChain: false,
    };
  }
  #draftView(rec, verification = null) {
    return this.#view(rec, rec.versions.get(rec.currentVersion),
      verification);
  }
  #checkRevision(rec, body) {
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
  }
  #logRevision(rec, actor, kind, content) {
    rec.revisionLog.push({
      seq: rec.revisionLog.length + 1, version: rec.currentVersion,
      kind, authorId: actor.actorId,
      changeNoteBn: content.changeNoteBn,
      changeNoteEn: content.changeNoteEn });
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
      versions: new Map([[1, content]]), currentVersion: 1,
      publishedVersion: null, pendingVersion: null,
      publicationStatus: "not_published", publicationRef: null,
      revision: 1, revisionLog: [],
    };
    this.pages.set(key, rec);
    this.#logRevision(rec, actor, "create", content);
    this.#audit(actor, "page_created", rec.slug);
    return this.#draftView(rec);
  }
  // বদল নতুন সংস্করণ; প্রকাশিত রূপ দর্শকের কাছে অপরিবর্তিত থাকে,
  // আবার প্রকাশ না হওয়া পর্যন্ত। হুবহু একই বদলে নতুন সংস্করণ নয়।
  #replaceVersion(actor, rec, content, kind) {
    const current = rec.versions.get(rec.currentVersion);
    if (digest(current) === digest(content))
      return this.#draftView(rec);
    rec.currentVersion += 1;
    rec.versions.set(rec.currentVersion, content);
    rec.lastEditedBy = actor.actorId;
    if (rec.status === "withdrawn") rec.status = "draft";
    if (rec.reviewStatus !== "none") rec.reviewStatus = "none";
    rec.revision += 1;
    this.#logRevision(rec, actor, kind, content);
    this.#audit(actor, `page_${kind}`, rec.slug);
    return this.#draftView(rec);
  }
  updatePage(actor, slug, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["slug", ...this.#contentFields(),
      "expectedRevision"]);
    this.#writable();
    if (body.slug !== undefined && body.slug !== slug)
      fail("VALIDATION");
    const rec = this.#page(actor, slug);
    this.#checkRevision(rec, body);
    const content = this.#content(body, { requireChangeNote: true });
    return this.#replaceVersion(actor, rec, content, "updated");
  }
  // মূল্য-পরিকল্পনা সাজানো: শুধু বিলিং-পরিচয়/নাম/সীমা/ক্রম বদলায়,
  // মূল্য বসানোর ক্ষেত্রই নেই।
  setPlans(actor, slug, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["plans", "changeNoteBn", "changeNoteEn",
      "expectedRevision"]);
    this.#writable();
    const rec = this.#page(actor, slug);
    this.#checkRevision(rec, body);
    const current = rec.versions.get(rec.currentVersion);
    const content = { ...current, plans: this.#plans(body.plans),
      changeNoteBn: this.#plain(body.changeNoteBn, 3, 500),
      changeNoteEn: this.#plain(body.changeNoteEn, 3, 500) };
    return this.#replaceVersion(actor, rec, content, "plans_updated");
  }
  setFaqs(actor, slug, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["faqs", "changeNoteBn", "changeNoteEn",
      "expectedRevision"]);
    this.#writable();
    const rec = this.#page(actor, slug);
    this.#checkRevision(rec, body);
    const current = rec.versions.get(rec.currentVersion);
    const content = { ...current, faqs: this.#faqs(body.faqs),
      changeNoteBn: this.#plain(body.changeNoteBn, 3, 500),
      changeNoteEn: this.#plain(body.changeNoteEn, 3, 500) };
    return this.#replaceVersion(actor, rec, content, "faqs_updated");
  }
  listPages(actor) {
    this.#actor(actor);
    const all = [...this.pages.values()]
      .filter((p) => p.tenantId === actor.tenantId);
    const visible = this.#isManager(actor) ? all
      : all.filter((p) => p.status === "published"
        && p.publishedVersion !== null);
    return { pages: visible.map((p) => this.#isManager(actor)
      ? this.#draftView(p)
      : this.#view(p, p.versions.get(p.publishedVersion))),
      auditChain: false };
  }
  getPage(actor, slug) {
    this.#actor(actor);
    const rec = this.#page(actor, slug);
    if (this.#isManager(actor)) return this.#draftView(rec);
    // দর্শকের কাছে খসড়া/প্রকাশ-বাকি/প্রত্যাহার অস্তিত্বহীন।
    if (rec.status !== "published" || rec.publishedVersion === null)
      fail("NOT_FOUND", 404);
    return this.#view(rec, rec.versions.get(rec.publishedVersion));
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
  // বিলিং যাচাই: পোর্টের মূল্য/মুদ্রা/মেয়াদ ঠিকঠাক ও সীমা পৃষ্ঠার
  // সীমার সঙ্গে হুবহু মিললেই verified; লেবেল সার্ভারই বানায়।
  async #verifyPlan(rec, plan) {
    const base = { planId: plan.planId,
      billingPlanRef: plan.billingPlanRef,
      priceLabelBn: null, priceLabelEn: null, billingRef: null };
    if (!this.billingPortBound())
      return { ...base, priceStatus: "pending",
        reason: "billing_port_unbound" };
    const result = await this.#callPort(this.billingPort, {
      tenantId: rec.tenantId, slug: rec.slug,
      billingPlanRef: plan.billingPlanRef });
    if (!result)
      return { ...base, priceStatus: "pending",
        reason: "billing_port_declined" };
    if (result.billingPlanRef !== plan.billingPlanRef
      || !Number.isInteger(result.amountMinor)
      || result.amountMinor < 0
      || !CURRENCY_RE.test(result.currency ?? "")
      || !BILLING_PERIODS.includes(result.period)
      || typeof result.billingRef !== "string"
      || !REF_RE.test(result.billingRef))
      return { ...base, priceStatus: "pending",
        reason: "billing_port_mismatch" };
    if (norm(result.limitsBn) !== norm(plan.limitsBn)
      || norm(result.limitsEn) !== norm(plan.limitsEn))
      return { ...base, priceStatus: "mismatch",
        reason: "limits_mismatch" };
    const amount = (result.amountMinor / 100).toFixed(2);
    const period = PERIOD_LABEL[result.period];
    const labelEn = result.amountMinor === 0
      ? "Free"
      : `${result.currency} ${amount} / ${period.en}`;
    const labelBn = result.amountMinor === 0
      ? "ফ্রি"
      : `${result.currency} ${toBnDigits(amount)} / ${period.bn}`;
    return { ...base, priceStatus: "verified", reason: "verified",
      priceLabelBn: labelBn, priceLabelEn: labelEn,
      billingRef: result.billingRef };
  }
  async #verifyPlans(rec, content) {
    const out = [];
    for (const plan of content.plans)
      out.push(await this.#verifyPlan(rec, plan));
    return out;
  }
  // প্রিভিউতে দুই ভাষার খসড়ার সঙ্গে বিলিং যাচাইয়ের ফলও থাকে;
  // বিলিং প্রশাসক এখানেই মূল্য মিল দেখে, নিজে মূল্য বসাতে পারে না।
  async preview(actor, slug, { viewport = "mobile" } = {}) {
    this.#role(actor, "tenant_admin", "editor", "billing_admin");
    if (!["mobile", "desktop"].includes(viewport)) fail("VALIDATION");
    const rec = this.#page(actor, slug);
    const content = rec.versions.get(rec.currentVersion);
    const verification = await this.#verifyPlans(rec, content);
    return { slug: rec.slug, viewport,
      version: rec.currentVersion, status: rec.status,
      page: this.#draftView(rec, verification),
      priceVerification: verification,
      claimSources: [
        ...content.features.map((f) => ({ kind: "feature",
          id: f.featureId, sourceKind: f.sourceKind,
          sourceRef: f.sourceRef })),
        ...content.faqs.map((q) => ({ kind: "faq", id: q.faqId,
          sourceKind: q.sourceKind, sourceRef: q.sourceRef })),
      ],
      auditChain: false };
  }
  submitPage(actor, slug, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["expectedRevision"]);
    this.#writable();
    const rec = this.#page(actor, slug);
    this.#checkRevision(rec, body);
    if (rec.status === "withdrawn") fail("INVALID_STATE", 409);
    const content = rec.versions.get(rec.currentVersion);
    if (content.plans.length === 0) fail("INVALID_STATE", 409);
    rec.reviewStatus = "in_review"; rec.revision += 1;
    this.#audit(actor, "page_submitted", rec.slug);
    return this.#draftView(rec);
  }
  // কিল-সুইচ/লেখা-বন্ধ থাকলেও পরিবর্তন-চাওয়া চলে; বিলিং প্রশাসকও
  // মূল্য/সীমা অমিলে পরিবর্তন চাইতে পারে।
  requestChanges(actor, slug, body = {}) {
    this.#role(actor, "tenant_admin", "editor", "billing_admin");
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
  // প্রকাশ তৈরিকারীর কাজ নয়। আগে বিলিং যাচাই: কোনো পরিকল্পনার
  // মূল্য pending/mismatch হলে প্রকাশ publish_pending থাকে,
  // publishPort ডাকাই হয় না। পোর্ট নিশ্চিত না করলেও একই; আগে
  // প্রকাশিত থাকলে পুরোনো প্রকাশিত রূপই দর্শকের কাছে থাকে।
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
    const verification = await this.#verifyPlans(rec, content);
    let verdict;
    if (content.plans.length === 0
      || verification.some((v) => v.priceStatus !== "verified")) {
      verdict = { ok: false,
        reason: verification.some((v) => v.priceStatus === "mismatch")
          ? "billing_limits_mismatch" : "billing_pending" };
    } else if (!this.publishPortBound()) {
      verdict = { ok: false, reason: "port_unbound" };
    } else {
      const contentHash = digest(content);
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
      this.#logRevision(rec, actor, "published", content);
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
    return { ...this.#draftView(rec, verification),
      publishOutcome: verdict.ok ? "published" : "publish_pending",
      publishReason: verdict.reason,
      priceVerification: verification };
  }
  #publishedFor(actor, slug) {
    const rec = this.#page(actor, slug);
    if (rec.status !== "published" || rec.publishedVersion === null)
      fail("NOT_FOUND", 404);
    return rec;
  }
  // প্রকাশ্য পৃষ্ঠায় মূল্য প্রতিবার বিলিং থেকে যাচাই হয়ে আসে:
  // বিলিংয়ে মূল্য বদলালে পৃষ্ঠাতেও বদলায়, অমিল/অসংযুক্ত হলে
  // পুরোনো মূল্য দেখানো হয় না — লেবেল null, অবস্থা সৎভাবে pending।
  async getPublished(actor, slug) {
    this.#actor(actor);
    const rec = this.#publishedFor(actor, slug);
    const content = rec.versions.get(rec.publishedVersion);
    const verification = await this.#verifyPlans(rec, content);
    return { ...this.#view(rec, content, verification),
      priceVerification: verification };
  }
  // দর্শক পরিকল্পনা বেছে নিবন্ধনের পথে যায়: শুধু প্রকাশিত ও
  // বিলিং-যাচাই মূল্যেই; এখানে অর্থ নেওয়া বা নিবন্ধন সম্পন্ন
  // দাবি হয় না।
  async selectPlan(actor, slug, body = {}) {
    this.#actor(actor);
    this.#body(body, ["planId"]);
    this.#writable();
    const rec = this.#publishedFor(actor, slug);
    const content = rec.versions.get(rec.publishedVersion);
    const plan = content.plans.find((p) => p.planId === body.planId);
    if (!plan) fail("NOT_FOUND", 404);
    const v = await this.#verifyPlan(rec, plan);
    if (v.priceStatus === "mismatch") fail("PRICE_MISMATCH", 409);
    if (v.priceStatus !== "verified") fail("PRICE_PENDING", 409);
    this.#audit(actor, "plan_selected", rec.slug);
    return { slug: rec.slug, planId: plan.planId,
      billingPlanRef: plan.billingPlanRef,
      priceStatus: v.priceStatus,
      priceLabelBn: v.priceLabelBn, priceLabelEn: v.priceLabelEn,
      billingRef: v.billingRef,
      signupPath: `/signup?plan=${encodeURIComponent(plan.billingPlanRef)}`,
      checkoutStatus: "not_started", paymentCollected: false,
      customers: 0, revenue: 0, pilot: 0, auditChain: false };
  }
  // পরিবর্তনের ইতিহাস: সংস্করণ, ধরন, লেখক ও বদলের নোট (সময় নয়)।
  listRevisions(actor, slug) {
    this.#actor(actor);
    const rec = this.#managerPage(actor, slug);
    return { slug: rec.slug,
      revisions: rec.revisionLog.map((r) => ({ ...r })),
      currentVersion: rec.currentVersion,
      publishedVersion: rec.publishedVersion,
      auditChain: false };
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
  auditTrail(actor) {
    this.#role(actor, "tenant_admin");
    return { audit: this.audit
      .filter((a) => a.tenantId === actor.tenantId)
      .map((a) => ({ ...a })),
      auditDropped: this.auditDropped, auditChain: false };
  }
  stats(actor) {
    this.#role(actor, "tenant_admin", "editor", "billing_admin");
    const mine = [...this.pages.values()]
      .filter((p) => p.tenantId === actor.tenantId);
    const by = (s) => mine.filter((p) => p.status === s).length;
    return {
      pages: mine.length, draft: by("draft"),
      publishPending: by("publish_pending"),
      published: by("published"), withdrawn: by("withdrawn"),
      plans: mine.reduce((n, p) => n
        + p.versions.get(p.currentVersion).plans.length, 0),
      customers: 0, revenue: 0, pilot: 0,
      billingPortBound: this.billingPortBound(),
      publishPortBound: this.publishPortBound(),
      writesFrozen: this.isFrozen(), auditChain: false,
    };
  }
  async screenData(actor, slug = null) {
    this.#actor(actor);
    const { pages } = this.listPages(actor);
    let page = null; let revisions = null;
    const target = slug ?? pages[0]?.slug ?? null;
    if (target) {
      if (this.#isManager(actor)) {
        const preview = await this.preview(actor, target, {});
        page = preview.page;
        revisions = this.listRevisions(actor, target).revisions;
      } else {
        page = await this.getPublished(actor, target);
      }
    }
    return { role: actor.role, pages, page, revisions,
      billingPortBound: this.billingPortBound(),
      publishPortBound: this.publishPortBound(),
      writesFrozen: this.isFrozen(), auditChain: false };
  }
}
