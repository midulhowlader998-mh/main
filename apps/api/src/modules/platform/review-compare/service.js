// ধাপ ৯৩১–৯৩৫ রিভিউ তুলনা মূল প্রবাহ। স্মৃতিভিত্তিক রেফারেন্স সেবা:
// উৎপাদনে Map-এর জায়গায় টেবিল বসবে, অবস্থা-যন্ত্র ও অনুমতির
// নিয়মই চুক্তি। শারীরিক ও ডিজিটাল পণ্য/সেবার রিভিউ
// (digital-only বাধা নেই), মান-নম্বর, ক্রয়/ব্যবহার
// প্রমাণের চিহ্ন, পাশাপাশি তুলনা ছক, সহায়ক ভোট, ভুয়া রিভিউ
// জানানো ও অপসারণ, বিক্রেতার জবাব (মুছতে পারে না)।
// সৎ সীমা: ক্রয়-যাচাই পোর্ট (purchaseVerificationPort) অসংযুক্ত/
// অস্বীকার/ব্যর্থ/অমিল হলে প্রমাণ unverified — যাচাইকৃত চিহ্ন কখনো
// বানানো হয় না। মডারেশন পোর্ট (moderationPort) অসংযুক্ত থাকলে
// মানুষের অনুমোদনের পরেও রিভিউ/জবাব moderation_pending, দৃশ্যমান
// নয়। অর্থ/সুবিধার বিনিময়ে রিভিউ ঘোষণা ছাড়া জমাই হয় না।
// গড় রেটিং শুধু প্রকাশিত আসল রিভিউ থেকে; রিভিউ না থাকলে গড়
// null — ভুয়া রেটিং/ভোট-সংখ্যা বসানোর ক্ষেত্রই নেই। তালিকা
// কালানুক্রমিক (seq), ভোটে ক্রম বদলায় না, তারিখ/সময় কোথাও নেই।
// অন্য ভাড়াটের পণ্য/রিভিউ/তুলনা কখনো দেখা যায় না (NOT_FOUND)।
import { createHash } from "node:crypto";
import { fail } from "./errors.js";

// ভূমিকা শুধু ভাড়াটে-সদস্যপদ থেকে। কর্মী ভূমিকা (staff/
// super_admin/qa/verifier ইত্যাদি) staffGrant থাকলেও denied।
// খণ্ডের রিভিউ লেখক ও পাঠক member, বিক্রেতা seller,
// মডারেটর moderator ভূমিকায়।
export const REVIEW_ROLES = Object.freeze([
  "tenant_admin", "moderator", "seller", "member",
]);
export const AUDIENCE_CLASSES = Object.freeze([
  "general", "teen", "child_directed", "adult_only",
]);
export const ITEM_STATES = Object.freeze(["active", "withdrawn"]);
export const REVIEW_STATES = Object.freeze([
  "pending_moderation", "moderation_pending", "published",
  "under_review", "rejected", "removed", "withdrawn",
]);
export const REPLY_STATES = Object.freeze([
  "pending_moderation", "moderation_pending", "published",
  "rejected", "withdrawn",
]);
export const REPORT_STATES = Object.freeze([
  "open", "dismissed", "actioned",
]);
export const PROOF_KINDS = Object.freeze(["none", "purchase", "usage"]);
export const PROOF_STATUSES = Object.freeze([
  "not_claimed", "unverified", "verified",
]);
export const REPORT_REASONS = Object.freeze([
  "fake_review", "undisclosed_incentive", "personal_info",
  "abuse", "child_safety", "other",
]);

const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "role", "staffGrant", "isAdmin", "superAdmin", "status", "state",
  "authorId", "sellerId", "voterId", "reporterId", "moderatedBy",
  "reviewedBy", "onBehalfOf", "auditChain", "writesEnabled",
  "killSwitch", "purchasePortBound", "moderationPortBound",
  "entitlementPortBound", "revision", "seq", "reviewId", "reportId",
  "comparisonId", "contentHash", "hash",
  // ভুয়া রেটিং/জনপ্রিয়তা ও যাচাই-চিহ্ন নিজে বসানোর পথই নেই।
  "verified", "proofStatus", "verificationRef", "moderationRef",
  "averageRating", "ratingAverage", "reviewCount", "helpfulCount",
  "voteCount", "votes", "likes", "views", "popularity", "score",
  "ranking", "paidAmount", "incentiveAmount", "createdAt",
  "updatedAt", "publishedAt"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const ITEM_RE = /^[a-z][a-z0-9-]{2,127}$/;
const KEY_RE = /^[a-z][a-z0-9-]{2,63}$/;
const REF_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{2,255}$/;
const MARKUP_RE = /<[^>]*>|javascript:|on\w+\s*=|https?:\/\/|www\./i;
const SECRET_RE = /(password\s*[:=]|passwd\s*[:=]|api[_-]?key\s*[:=]|bearer\s+[A-Za-z0-9]|private[_-]?key|-----BEGIN|token\s*[:=])/i;
const CONTACT_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}|(?:\+?\d[\s-]?){10,}/;
const ACTIVE_REVIEW = ["pending_moderation", "moderation_pending",
  "published", "under_review"];
const SAFETY_REASONS = ["personal_info", "child_safety"];
const isText = (v, min, max) =>
  typeof v === "string" && v.trim().length >= min && v.length <= max
  && !/[\u0000-\u001f]/.test(v);
const digest = (v) => createHash("sha256")
  .update(JSON.stringify(v)).digest("hex");

export class ReviewCompareService {
  // purchaseVerificationPort: async ({tenantId, itemId, authorId,
  // proofKind, proofRef}) => {verified:true, verificationRef,
  // itemId, authorId, proofKind} — ক্রয়/ব্যবহার প্রমাণের একমাত্র
  // পথ; অসংযুক্ত থাকলে প্রমাণ unverified-ই থাকে।
  // moderationPort: async ({tenantId, reviewId, contentHash}) =>
  // {approved:true, moderationRef, reviewId, contentHash} —
  // ভুয়া-শনাক্তকরণের একমাত্র পথ; মানুষের অনুমোদনের পরেও এটি
  // নিশ্চিত না করলে রিভিউ/জবাব দৃশ্যমান নয়।
  // entitlementPort: প্রাপ্তবয়স্ক-শ্রেণির পণ্য দেখার একমাত্র পথ।
  constructor({ writesEnabled = true, killSwitch = null,
    purchaseVerificationPort = null, moderationPort = null,
    entitlementPort = null, portTimeoutMs = 5000,
    maxItemsPerTenant = 5000, maxReviewsPerItem = 5000,
    maxAuditRows = 5000 } = {}) {
    this.writesEnabled = writesEnabled;
    this.killSwitch = killSwitch;
    this.purchaseVerificationPort = purchaseVerificationPort;
    this.moderationPort = moderationPort;
    this.entitlementPort = entitlementPort;
    this.portTimeoutMs = portTimeoutMs;
    this.maxItemsPerTenant = maxItemsPerTenant;
    this.maxReviewsPerItem = maxReviewsPerItem;
    this.maxAuditRows = maxAuditRows;
    this.items = new Map(); // `${tenantId}\0${itemId}` -> record
    this.reviews = new Map(); // `${tenantId}\0${reviewId}` -> record
    this.comparisons = new Map(); // `${tenantId}\0${comparisonId}`
    this.idempotency = new Map(); // tenant\0actor\0key -> {hash, reviewId}
    this.audit = []; this.auditDropped = 0; this.seq = 0;
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !REVIEW_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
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
        return this.killSwitch.isEnabled("review-compare") === false;
      } catch { return true; }
    }
    return false;
  }
  #writable() { if (this.#frozen()) fail("MODULE_DISABLED", 503); }
  isFrozen() { return this.#frozen(); }
  purchasePortBound() {
    return typeof this.purchaseVerificationPort === "function";
  }
  moderationPortBound() {
    return typeof this.moderationPort === "function";
  }
  entitlementPortBound() {
    return typeof this.entitlementPort === "function";
  }
  #audit(actor, action, targetId, outcome = "ok") {
    // অডিটে শুধু কাজ ও লক্ষ্য-চাবি; রিভিউয়ের লেখা/প্রমাণ-সূত্র নয়।
    this.audit.push({ seq: ++this.seq, tenantId: actor.tenantId,
      actorId: actor.actorId, role: actor.role, action, targetId,
      outcome });
    if (this.audit.length > this.maxAuditRows) {
      const removed = this.audit.length - this.maxAuditRows;
      this.audit.splice(0, removed); this.auditDropped += removed;
    }
  }
  #plain(value, min, max, { contact = false } = {}) {
    if (!isText(value, min, max)) fail("VALIDATION");
    if (MARKUP_RE.test(value)) fail("PLAIN_TEXT_ONLY", 422);
    if (SECRET_RE.test(value)) fail("SECRET_IN_CONTENT", 422);
    if (contact && CONTACT_RE.test(value))
      fail("CONTACT_NOT_ALLOWED", 422);
    return value.trim();
  }
  #isManager(actor) {
    return actor.role === "tenant_admin" || actor.role === "moderator";
  }
  #item(actor, itemId) {
    const rec = typeof itemId === "string"
      ? this.items.get(`${actor.tenantId}\0${itemId}`) : undefined;
    if (!rec) fail("NOT_FOUND", 404);
    return rec;
  }
  #review(actor, reviewId) {
    const rec = typeof reviewId === "string"
      ? this.reviews.get(`${actor.tenantId}\0${reviewId}`) : undefined;
    if (!rec) fail("NOT_FOUND", 404);
    return rec;
  }
  async #callPort(port, payload, check) {
    let timer;
    try {
      const result = await Promise.race([
        Promise.resolve().then(() => port(payload)),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("timeout")),
            this.portTimeoutMs);
        }),
      ]);
      return check(result);
    } catch {
      return { ok: false, reason: "port_failed", ref: null };
    } finally { clearTimeout(timer); }
  }
  // প্রাপ্তবয়স্ক শ্রেণি: মালিক/ব্যবস্থাপক ছাড়া অধিকার-পোর্টই পথ;
  // অসংযুক্ত থাকলে সৎভাবে আটকে থাকে, দেখানো হয় না।
  async #entitled(actor, item) {
    if (item.audienceClass !== "adult_only") return true;
    if (this.#isManager(actor) || item.sellerId === actor.actorId)
      return true;
    if (!this.entitlementPortBound()) return false;
    const verdict = await this.#callPort(this.entitlementPort,
      { tenantId: item.tenantId, itemId: item.itemId,
        actorId: actor.actorId },
      (r) => (r && r.entitled === true
        && (r.itemId === undefined || r.itemId === item.itemId)
        && typeof r.entitlementRef === "string"
        && r.entitlementRef.trim().length >= 3
        ? { ok: true, reason: "port_entitled", ref: r.entitlementRef }
        : { ok: false, reason: "port_declined", ref: null }));
    return verdict.ok;
  }
  // তুলনার বৈশিষ্ট্য শুধু পণ্যের নিজের যাচাইযোগ্য ঘোষণা থেকে;
  // তুলনা বানানোর সময় বৈশিষ্ট্য ঢোকানোর ক্ষেত্রই নেই।
  #features(value) {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > 12) fail("VALIDATION");
    const seen = new Set();
    return value.map((f) => {
      if (!f || typeof f !== "object" || Array.isArray(f)
        || !KEY_RE.test(f.key ?? "") || seen.has(f.key)
        || Object.keys(f).some((k) =>
          !["key", "valueBn", "valueEn"].includes(k)))
        fail("VALIDATION");
      seen.add(f.key);
      return { key: f.key,
        valueBn: this.#plain(f.valueBn, 1, 300, { contact: true }),
        valueEn: this.#plain(f.valueEn, 1, 300, { contact: true }) };
    });
  }
  #itemDefinition(body, existing = null) {
    const audienceClass = body.audienceClass
      ?? existing?.audienceClass ?? "general";
    if (!AUDIENCE_CLASSES.includes(audienceClass)) fail("VALIDATION");
    // সুরক্ষা শ্রেণি বদলে শিথিল করার পথ নেই; শ্রেণি স্থায়ী।
    if (existing && audienceClass !== existing.audienceClass)
      fail("CHILD_SAFETY", 422);
    let safeguardingNoteBn = existing?.safeguardingNoteBn ?? null;
    let safeguardingNoteEn = existing?.safeguardingNoteEn ?? null;
    if (body.safeguardingNoteBn !== undefined
      || body.safeguardingNoteEn !== undefined) {
      safeguardingNoteBn = this.#plain(body.safeguardingNoteBn, 10, 1000);
      safeguardingNoteEn = this.#plain(body.safeguardingNoteEn, 10, 1000);
    }
    if ((audienceClass === "child_directed" || audienceClass === "teen")
      && (!safeguardingNoteBn || !safeguardingNoteEn))
      fail("CHILD_SAFETY", 422);
    return { audienceClass, safeguardingNoteBn, safeguardingNoteEn };
  }
  #publishedReviews(item) {
    return [...this.reviews.values()]
      .filter((r) => r.tenantId === item.tenantId
        && r.itemId === item.itemId && r.status === "published")
      .sort((a, b) => a.seq - b.seq);
  }
  // গড় শুধু প্রকাশিত আসল রিভিউ থেকে; শূন্য রিভিউতে গড় null।
  #ratingSummary(item) {
    const published = this.#publishedReviews(item);
    const distribution = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    for (const r of published) distribution[r.rating]++;
    const average = published.length === 0 ? null
      : Math.round((published.reduce((s, r) => s + r.rating, 0)
        / published.length) * 10) / 10;
    return { publishedReviewCount: published.length,
      averageRating: average, distribution,
      verifiedProofCount: published
        .filter((r) => r.proofStatus === "verified").length,
      incentivizedCount: published
        .filter((r) => r.incentivized).length };
  }
  async #itemView(actor, item) {
    const entitled = await this.#entitled(actor, item);
    const withheld = !entitled;
    return { itemId: item.itemId, seq: item.seq, status: item.status,
      category: item.category, audienceClass: item.audienceClass,
      titleBn: withheld ? null : item.titleBn,
      titleEn: withheld ? null : item.titleEn,
      summaryBn: withheld ? null : item.summaryBn,
      summaryEn: withheld ? null : item.summaryEn,
      features: withheld ? [] : structuredClone(item.features),
      safeguardingNoteBn: item.safeguardingNoteBn,
      safeguardingNoteEn: item.safeguardingNoteEn,
      reviewsEnabled: item.audienceClass !== "child_directed"
        && item.status === "active",
      bodyWithheld: withheld,
      withheldReason: withheld ? "pending_port_unbound" : null,
      ratingSummary: withheld ? null : this.#ratingSummary(item),
      ownItem: item.sellerId === actor.actorId,
      revision: item.revision };
  }
  async createItem(actor, body = {}) {
    this.#role(actor, "seller", "tenant_admin");
    this.#body(body, ["itemId", "titleBn", "titleEn", "category",
      "summaryBn", "summaryEn", "features", "audienceClass",
      "safeguardingNoteBn", "safeguardingNoteEn"]);
    this.#writable();
    if (!ITEM_RE.test(body.itemId ?? "")) fail("VALIDATION");
    if (!KEY_RE.test(body.category ?? "")) fail("VALIDATION");
    const definition = this.#itemDefinition(body);
    const content = {
      titleBn: this.#plain(body.titleBn, 3, 200, { contact: true }),
      titleEn: this.#plain(body.titleEn, 3, 200, { contact: true }),
      summaryBn: this.#plain(body.summaryBn, 10, 2000,
        { contact: true }),
      summaryEn: this.#plain(body.summaryEn, 10, 2000,
        { contact: true }),
      features: this.#features(body.features),
    };
    const key = `${actor.tenantId}\0${body.itemId}`;
    const existing = this.items.get(key);
    if (existing) {
      // হুবহু দ্বৈত জমায় একই ফল; ভিন্ন তথ্যে একই পরিচয় নয়।
      if (existing.sellerId === actor.actorId
        && existing.category === body.category
        && digest(content) === existing.contentHash)
        return { ...(await this.#itemView(actor, existing)),
          duplicate: true };
      fail("VALIDATION", 409);
    }
    const own = [...this.items.values()]
      .filter((i) => i.tenantId === actor.tenantId).length;
    if (own >= this.maxItemsPerTenant) fail("LIMIT_REACHED", 409);
    const rec = { tenantId: actor.tenantId, itemId: body.itemId,
      sellerId: actor.actorId, category: body.category,
      status: "active", seq: ++this.seq, revision: 1,
      ...definition, ...content, contentHash: digest(content) };
    this.items.set(key, rec);
    this.#audit(actor, "review_compare.item_created", rec.itemId);
    return { ...(await this.#itemView(actor, rec)), duplicate: false };
  }
  async listItems(actor) {
    this.#actor(actor);
    const items = [...this.items.values()]
      .filter((i) => i.tenantId === actor.tenantId)
      .sort((a, b) => a.seq - b.seq);
    const views = [];
    for (const item of items) views.push(await this.#itemView(actor, item));
    return { items: views, total: views.length, auditChain: false };
  }
  async getItem(actor, itemId) {
    this.#actor(actor);
    return this.#itemView(actor, this.#item(actor, itemId));
  }
  async updateItem(actor, itemId, body = {}) {
    this.#role(actor, "seller", "tenant_admin");
    this.#body(body, ["titleBn", "titleEn", "summaryBn", "summaryEn",
      "features", "audienceClass", "safeguardingNoteBn",
      "safeguardingNoteEn", "expectedRevision"]);
    this.#writable();
    const rec = this.#item(actor, itemId);
    if (actor.role !== "tenant_admin" && rec.sellerId !== actor.actorId)
      fail("NOT_FOUND", 404);
    if (rec.status === "withdrawn") fail("INVALID_STATE", 409);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    const definition = this.#itemDefinition(body, rec);
    const content = {
      titleBn: body.titleBn !== undefined
        ? this.#plain(body.titleBn, 3, 200, { contact: true })
        : rec.titleBn,
      titleEn: body.titleEn !== undefined
        ? this.#plain(body.titleEn, 3, 200, { contact: true })
        : rec.titleEn,
      summaryBn: body.summaryBn !== undefined
        ? this.#plain(body.summaryBn, 10, 2000, { contact: true })
        : rec.summaryBn,
      summaryEn: body.summaryEn !== undefined
        ? this.#plain(body.summaryEn, 10, 2000, { contact: true })
        : rec.summaryEn,
      features: body.features !== undefined
        ? this.#features(body.features) : structuredClone(rec.features),
    };
    Object.assign(rec, definition, content,
      { contentHash: digest(content) });
    rec.revision++;
    this.#audit(actor, "review_compare.item_updated", rec.itemId);
    return this.#itemView(actor, rec);
  }
  // প্রত্যাহার বন্ধ অবস্থাতেও চলে; মোছার পদ্ধতিই নেই — প্রত্যাহার
  // করা পণ্যের প্রকাশিত রিভিউ থেকে যায়, নতুন রিভিউ আটকায়।
  async withdrawItem(actor, itemId, body = {}) {
    this.#role(actor, "seller", "tenant_admin");
    this.#body(body, ["reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.#item(actor, itemId);
    if (actor.role !== "tenant_admin" && rec.sellerId !== actor.actorId)
      fail("NOT_FOUND", 404);
    if (rec.status === "withdrawn")
      return { ...(await this.#itemView(actor, rec)),
        alreadyWithdrawn: true };
    rec.status = "withdrawn"; rec.revision++;
    this.#audit(actor, "review_compare.item_withdrawn", rec.itemId);
    return { ...(await this.#itemView(actor, rec)),
      alreadyWithdrawn: false };
  }
  // রিভিউয়ের বাধ্যতামূলক ঘোষণা: মান-নম্বর, অর্থ/সুবিধার ঘোষণা,
  // প্রমাণের দাবি। ঘোষণা ছাড়া অর্থের বিনিময়ে রিভিউ জমাই হয় না।
  #reviewContent(body) {
    if (!Number.isInteger(body.rating)
      || body.rating < 1 || body.rating > 5)
      fail("RATING_REQUIRED", 422);
    if (typeof body.incentivized !== "boolean")
      fail("INCENTIVE_DISCLOSURE_REQUIRED", 422);
    let disclosureBn = null; let disclosureEn = null;
    if (body.incentivized) {
      if (!isText(body.disclosureBn, 10, 500)
        || !isText(body.disclosureEn, 10, 500))
        fail("INCENTIVE_DISCLOSURE_REQUIRED", 422);
      disclosureBn = this.#plain(body.disclosureBn, 10, 500,
        { contact: true });
      disclosureEn = this.#plain(body.disclosureEn, 10, 500,
        { contact: true });
    } else if (body.disclosureBn != null || body.disclosureEn != null) {
      fail("INCENTIVE_DISCLOSURE_REQUIRED", 422);
    }
    const proofKind = body.proofKind ?? "none";
    if (!PROOF_KINDS.includes(proofKind)) fail("VALIDATION");
    let proofRef = null;
    if (proofKind !== "none") {
      if (typeof body.proofRef !== "string"
        || !REF_RE.test(body.proofRef) || MARKUP_RE.test(body.proofRef))
        fail("PROOF_REF_REQUIRED", 422);
      proofRef = body.proofRef;
    } else if (body.proofRef != null) {
      fail("PROOF_REF_REQUIRED", 422);
    }
    return { rating: body.rating,
      body: this.#plain(body.body, 20, 5000, { contact: true }),
      incentivized: body.incentivized, disclosureBn, disclosureEn,
      proofKind, proofRef };
  }
  // ক্রয়-যাচাই পোর্টই যাচাইকৃত চিহ্নের একমাত্র পথ; অসংযুক্ত/
  // অস্বীকার/ব্যর্থ/অমিল সবই সৎ unverified, রিভিউ আটকায় না।
  async #verifyProof(actor, item, content) {
    if (content.proofKind === "none")
      return { proofStatus: "not_claimed", proofStatusReason: null,
        verificationRef: null };
    if (!this.purchasePortBound())
      return { proofStatus: "unverified",
        proofStatusReason: "pending_port_unbound",
        verificationRef: null };
    const verdict = await this.#callPort(
      this.purchaseVerificationPort,
      { tenantId: item.tenantId, itemId: item.itemId,
        authorId: actor.actorId, proofKind: content.proofKind,
        proofRef: content.proofRef },
      (r) => {
        if (!r || r.verified !== true)
          return { ok: false, reason: "port_declined", ref: null };
        if ((r.itemId !== undefined && r.itemId !== item.itemId)
          || (r.authorId !== undefined && r.authorId !== actor.actorId)
          || (r.proofKind !== undefined
            && r.proofKind !== content.proofKind)
          || typeof r.verificationRef !== "string"
          || r.verificationRef.trim().length < 3)
          return { ok: false, reason: "port_mismatch", ref: null };
        return { ok: true, reason: "port_verified",
          ref: r.verificationRef.slice(0, 255) };
      });
    return verdict.ok
      ? { proofStatus: "verified", proofStatusReason: verdict.reason,
        verificationRef: verdict.ref }
      : { proofStatus: "unverified",
        proofStatusReason: `pending_${verdict.reason}`,
        verificationRef: null };
  }
  #reviewView(actor, rec) {
    const item = this.items.get(`${rec.tenantId}\0${rec.itemId}`);
    const manager = this.#isManager(actor);
    const own = rec.authorId === actor.actorId;
    const votes = [...rec.votes.values()];
    return { reviewId: rec.reviewId, itemId: rec.itemId, seq: rec.seq,
      status: rec.status,
      visible: rec.status === "published",
      rating: rec.rating, body: rec.body,
      incentivized: rec.incentivized,
      disclosureBn: rec.disclosureBn, disclosureEn: rec.disclosureEn,
      proofKind: rec.proofKind, proofStatus: rec.proofStatus,
      proofStatusReason: rec.proofStatusReason,
      // লেখকের পরিচয় ও প্রমাণ-সূত্র প্রকাশ্য নয়; হয়রানির পথ বন্ধ।
      authorId: manager || own ? rec.authorId : null,
      proofRef: manager || own ? rec.proofRef : null,
      helpfulCount: votes.filter((v) => v.isHelpful).length,
      notHelpfulCount: votes.filter((v) => !v.isHelpful).length,
      ownReview: own,
      openReportCount: manager
        ? rec.reports.filter((r) => r.status === "open").length : null,
      reply: rec.reply && (rec.reply.status === "published"
        || manager || rec.reply.sellerId === actor.actorId)
        ? { status: rec.reply.status,
          visible: rec.reply.status === "published",
          body: rec.reply.status === "published" || manager
            || rec.reply.sellerId === actor.actorId
            ? rec.reply.body : null }
        : null,
      itemStatus: item?.status ?? null,
      revision: rec.revision };
  }
  async createReview(actor, body = {}) {
    this.#role(actor, "member", "seller");
    this.#body(body, ["itemId", "rating", "body", "incentivized",
      "disclosureBn", "disclosureEn", "proofKind", "proofRef",
      "idempotencyKey"]);
    this.#writable();
    const item = this.#item(actor, body.itemId);
    if (item.sellerId === actor.actorId) fail("SELF_REVIEW", 403);
    if (item.audienceClass === "child_directed")
      fail("REVIEWS_DISABLED", 422);
    if (item.status !== "active") fail("INVALID_STATE", 409);
    if (!(await this.#entitled(actor, item))) fail("FORBIDDEN", 403);
    const content = this.#reviewContent(body);
    const payloadHash = digest({ itemId: item.itemId, ...content });
    if (body.idempotencyKey !== undefined) {
      if (!REF_RE.test(body.idempotencyKey ?? "")) fail("VALIDATION");
      const seen = this.idempotency.get(
        `${actor.tenantId}\0${actor.actorId}\0${body.idempotencyKey}`);
      if (seen) {
        if (seen.hash !== payloadHash)
          fail("IDEMPOTENCY_CONFLICT", 409);
        return { ...this.#reviewView(actor,
          this.#review(actor, seen.reviewId)), duplicate: true };
      }
    }
    const mine = [...this.reviews.values()].filter((r) =>
      r.tenantId === actor.tenantId && r.itemId === item.itemId
      && r.authorId === actor.actorId);
    const active = mine.find((r) => ACTIVE_REVIEW.includes(r.status));
    if (active) {
      if (active.payloadHash === payloadHash)
        return { ...this.#reviewView(actor, active), duplicate: true };
      fail("DUPLICATE_REVIEW", 409);
    }
    if (mine.some((r) => r.status === "removed"))
      fail("INVALID_STATE", 409);
    // হুবহু একই লেখা অন্য লেখক/অন্য পণ্যে: সাজানো রিভিউয়ের চিহ্ন।
    const bodyHash = digest({ body: content.body });
    for (const other of this.reviews.values()) {
      if (other.tenantId !== actor.tenantId
        || !ACTIVE_REVIEW.includes(other.status)) continue;
      if (other.bodyHash === bodyHash
        && !(other.authorId === actor.actorId
          && other.itemId === item.itemId))
        fail("DUPLICATE_CONTENT", 409);
    }
    const onItem = [...this.reviews.values()].filter((r) =>
      r.tenantId === actor.tenantId && r.itemId === item.itemId).length;
    if (onItem >= this.maxReviewsPerItem) fail("LIMIT_REACHED", 409);
    const proof = await this.#verifyProof(actor, item, content);
    const seq = ++this.seq;
    const rec = { tenantId: actor.tenantId, reviewId: `rev-${seq}`,
      itemId: item.itemId, authorId: actor.actorId,
      status: "pending_moderation", seq, revision: 1,
      ...content, ...proof, payloadHash, bodyHash,
      moderatedBy: null, moderationRef: null,
      votes: new Map(), reports: [], reply: null };
    this.reviews.set(`${actor.tenantId}\0${rec.reviewId}`, rec);
    if (body.idempotencyKey !== undefined)
      this.idempotency.set(
        `${actor.tenantId}\0${actor.actorId}\0${body.idempotencyKey}`,
        { hash: payloadHash, reviewId: rec.reviewId });
    this.#audit(actor, "review_compare.review_created", rec.reviewId,
      proof.proofStatus === "verified" ? "ok" : "pending");
    return { ...this.#reviewView(actor, rec), duplicate: false };
  }
  async listReviews(actor, itemId) {
    this.#actor(actor);
    const item = this.#item(actor, itemId);
    if (!(await this.#entitled(actor, item)))
      return { itemId: item.itemId, reviews: [], total: 0,
        bodyWithheld: true, withheldReason: "pending_port_unbound",
        ratingSummary: null, auditChain: false };
    const manager = this.#isManager(actor);
    // কালানুক্রমিক ক্রম; ভোট কারসাজিতে ক্রম বদলায় না।
    const reviews = [...this.reviews.values()]
      .filter((r) => r.tenantId === actor.tenantId
        && r.itemId === item.itemId
        && (manager || r.authorId === actor.actorId
          || r.status === "published"))
      .sort((a, b) => a.seq - b.seq)
      .map((r) => this.#reviewView(actor, r));
    return { itemId: item.itemId, reviews, total: reviews.length,
      bodyWithheld: false, ratingSummary: this.#ratingSummary(item),
      auditChain: false };
  }
  async getReview(actor, reviewId) {
    this.#actor(actor);
    const rec = this.#review(actor, reviewId);
    const item = this.#item(actor, rec.itemId);
    const canSee = this.#isManager(actor)
      || rec.authorId === actor.actorId || rec.status === "published";
    if (!canSee) fail("NOT_FOUND", 404);
    if (!(await this.#entitled(actor, item))) fail("NOT_FOUND", 404);
    return this.#reviewView(actor, rec);
  }
  async updateReview(actor, reviewId, body = {}) {
    this.#role(actor, "member", "seller");
    this.#body(body, ["rating", "body", "incentivized",
      "disclosureBn", "disclosureEn", "proofKind", "proofRef",
      "expectedRevision"]);
    this.#writable();
    const rec = this.#review(actor, reviewId);
    if (rec.authorId !== actor.actorId) fail("NOT_FOUND", 404);
    if (!["pending_moderation", "moderation_pending", "published",
      "rejected"].includes(rec.status)) fail("INVALID_STATE", 409);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    const item = this.#item(actor, rec.itemId);
    const content = this.#reviewContent(body);
    const bodyHash = digest({ body: content.body });
    for (const other of this.reviews.values()) {
      if (other.tenantId !== actor.tenantId
        || other.reviewId === rec.reviewId
        || !ACTIVE_REVIEW.includes(other.status)) continue;
      if (other.bodyHash === bodyHash) fail("DUPLICATE_CONTENT", 409);
    }
    const proof = await this.#verifyProof(actor, item, content);
    const wasPublished = rec.status === "published";
    Object.assign(rec, content, proof, { bodyHash,
      payloadHash: digest({ itemId: rec.itemId, ...content }),
      status: "pending_moderation", moderatedBy: null,
      moderationRef: null });
    // বদলে যাওয়া লেখায় পুরোনো সহায়ক ভোট টেকে না।
    if (wasPublished) rec.votes.clear();
    rec.revision++;
    this.#audit(actor, "review_compare.review_updated", rec.reviewId);
    return this.#reviewView(actor, rec);
  }
  // প্রত্যাহার বন্ধ অবস্থাতেও চলে। বিক্রেতার মোছার পথই নেই।
  async withdrawReview(actor, reviewId, body = {}) {
    this.#actor(actor);
    this.#body(body, ["reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.#review(actor, reviewId);
    const item = this.#item(actor, rec.itemId);
    if (item.sellerId === actor.actorId
      && rec.authorId !== actor.actorId)
      fail("SELLER_CANNOT_REMOVE", 403);
    if (rec.authorId !== actor.actorId
      && actor.role !== "tenant_admin") fail("NOT_FOUND", 404);
    if (rec.status === "withdrawn")
      return { ...this.#reviewView(actor, rec),
        alreadyWithdrawn: true };
    if (rec.status === "removed") fail("INVALID_STATE", 409);
    rec.status = "withdrawn"; rec.revision++;
    this.#audit(actor, "review_compare.review_withdrawn", rec.reviewId);
    return { ...this.#reviewView(actor, rec),
      alreadyWithdrawn: false };
  }
  async #moderationVerdict(actor, rec, kind) {
    const contentHash = digest({ reviewId: rec.reviewId,
      rating: rec.rating, body: rec.body, kind,
      replyBody: kind === "reply" ? rec.reply?.body : null });
    if (!this.moderationPortBound())
      return { ok: false, reason: "port_unbound", ref: null };
    return this.#callPort(this.moderationPort,
      { tenantId: rec.tenantId, reviewId: rec.reviewId, kind,
        contentHash },
      (r) => {
        if (!r || r.approved !== true)
          return { ok: false, reason: "port_declined", ref: null };
        if ((r.reviewId !== undefined && r.reviewId !== rec.reviewId)
          || (r.contentHash !== undefined
            && r.contentHash !== contentHash)
          || typeof r.moderationRef !== "string"
          || r.moderationRef.trim().length < 3)
          return { ok: false, reason: "port_mismatch", ref: null };
        return { ok: true, reason: "port_approved",
          ref: r.moderationRef.slice(0, 255) };
      });
  }
  // প্রকাশ মডারেটরের কাজ, লেখক/বিক্রেতার নয়; মডারেশন পোর্ট
  // নিশ্চিত না করলে moderation_pending — প্রকাশিত বলে দাবি নয়।
  async approveReview(actor, reviewId, body = {}) {
    this.#role(actor, "moderator", "tenant_admin");
    this.#body(body, ["expectedRevision"]);
    this.#writable();
    const rec = this.#review(actor, reviewId);
    const item = this.#item(actor, rec.itemId);
    if (rec.authorId === actor.actorId
      || item.sellerId === actor.actorId)
      fail("SELF_MODERATION", 403);
    if (rec.status === "published")
      return { ...this.#reviewView(actor, rec),
        alreadyPublished: true };
    if (!["pending_moderation", "moderation_pending",
      "under_review"].includes(rec.status))
      fail("INVALID_STATE", 409);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    const verdict = await this.#moderationVerdict(actor, rec, "review");
    rec.moderatedBy = actor.actorId; rec.revision++;
    if (verdict.ok) {
      rec.status = "published"; rec.moderationRef = verdict.ref;
    } else {
      rec.status = "moderation_pending"; rec.moderationRef = null;
    }
    this.#audit(actor, verdict.ok
      ? "review_compare.review_published"
      : "review_compare.review_moderation_pending", rec.reviewId,
    verdict.ok ? "ok" : "pending");
    return { ...this.#reviewView(actor, rec),
      alreadyPublished: false };
  }
  async #closeReview(actor, reviewId, body, target, action) {
    this.#role(actor, "moderator", "tenant_admin");
    this.#body(body, ["reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.#review(actor, reviewId);
    if (rec.authorId === actor.actorId)
      fail("SELF_MODERATION", 403);
    if (rec.status === target)
      return { ...this.#reviewView(actor, rec), alreadyClosed: true };
    if (!ACTIVE_REVIEW.includes(rec.status))
      fail("INVALID_STATE", 409);
    rec.status = target; rec.moderatedBy = actor.actorId;
    rec.moderationRef = null; rec.revision++;
    if (target === "removed")
      for (const report of rec.reports)
        if (report.status === "open") report.status = "actioned";
    this.#audit(actor, action, rec.reviewId);
    return { ...this.#reviewView(actor, rec), alreadyClosed: false };
  }
  // প্রত্যাখ্যান/অপসারণ বন্ধ অবস্থাতেও চলে (সুরক্ষার কাজ)।
  async rejectReview(actor, reviewId, body = {}) {
    return this.#closeReview(actor, reviewId, body, "rejected",
      "review_compare.review_rejected");
  }
  async removeReview(actor, reviewId, body = {}) {
    // বিক্রেতা সরাতে এলে সৎ ত্রুটি; পথ শুধু মডারেটরের।
    if (actor?.role === "seller") {
      this.#actor(actor);
      const rec = this.#review(actor, reviewId);
      const item = this.#item(actor, rec.itemId);
      if (item.sellerId === actor.actorId)
        fail("SELLER_CANNOT_REMOVE", 403);
    }
    return this.#closeReview(actor, reviewId, body, "removed",
      "review_compare.review_removed");
  }
  async voteReview(actor, reviewId, body = {}) {
    this.#actor(actor);
    this.#body(body, ["isHelpful"]);
    this.#writable();
    if (typeof body.isHelpful !== "boolean") fail("VALIDATION");
    const rec = this.#review(actor, reviewId);
    const item = this.#item(actor, rec.itemId);
    if (item.audienceClass === "child_directed")
      fail("REVIEWS_DISABLED", 422);
    if (rec.authorId === actor.actorId) fail("SELF_VOTE", 403);
    if (rec.status !== "published") fail("NOT_FOUND", 404);
    if (!(await this.#entitled(actor, item))) fail("NOT_FOUND", 404);
    const existing = rec.votes.get(actor.actorId);
    if (existing && existing.isHelpful === body.isHelpful)
      return { ...this.#reviewView(actor, rec), duplicate: true };
    rec.votes.set(actor.actorId, { voterId: actor.actorId,
      isHelpful: body.isHelpful });
    rec.revision++;
    this.#audit(actor, "review_compare.review_voted", rec.reviewId);
    return { ...this.#reviewView(actor, rec), duplicate: false };
  }
  // জানানো বন্ধ অবস্থাতেও চলে। নিরাপত্তা-কারণে (ব্যক্তিগত তথ্য/
  // শিশু সুরক্ষা) রিভিউ সঙ্গে সঙ্গে আড়ালে যায়; অন্য কারণে
  // প্রতিদ্বন্দ্বীর জানানোতেই রিভিউ নামে না — মডারেটর ঠিক করেন।
  async reportReview(actor, reviewId, body = {}) {
    this.#actor(actor);
    this.#body(body, ["reason", "details"]);
    if (!REPORT_REASONS.includes(body.reason)) fail("VALIDATION");
    const details = body.details === undefined
      || body.details === null ? null
      : this.#plain(body.details, 3, 1000, { contact: true });
    const rec = this.#review(actor, reviewId);
    if (rec.authorId === actor.actorId) fail("FORBIDDEN", 403);
    if (rec.status !== "published" && rec.status !== "under_review")
      fail("NOT_FOUND", 404);
    const existing = rec.reports.find((r) =>
      r.reporterId === actor.actorId && r.status === "open");
    if (existing)
      return { reportId: existing.reportId, reviewId: rec.reviewId,
        status: existing.status, reviewStatus: rec.status,
        duplicate: true, auditChain: false };
    const seq = ++this.seq;
    const report = { reportId: `rep-${seq}`, seq,
      reporterId: actor.actorId, reason: body.reason, details,
      status: "open" };
    rec.reports.push(report);
    if (SAFETY_REASONS.includes(body.reason)
      && rec.status === "published") {
      rec.status = "under_review"; rec.revision++;
    }
    this.#audit(actor, "review_compare.review_reported", rec.reviewId);
    return { reportId: report.reportId, reviewId: rec.reviewId,
      status: report.status, reviewStatus: rec.status,
      duplicate: false, auditChain: false };
  }
  async dismissReports(actor, reviewId, body = {}) {
    this.#role(actor, "moderator", "tenant_admin");
    this.#body(body, ["reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.#review(actor, reviewId);
    if (rec.authorId === actor.actorId)
      fail("SELF_MODERATION", 403);
    // আগে পুরো যাচাই, তারপর বদল — মাঝপথে ব্যর্থতায় আংশিক নয়।
    for (const report of rec.reports)
      if (report.status === "open"
        && report.reporterId === actor.actorId)
        fail("SELF_MODERATION", 403);
    let dismissed = 0;
    for (const report of rec.reports) {
      if (report.status !== "open") continue;
      report.status = "dismissed"; dismissed++;
    }
    if (rec.status === "under_review" && rec.moderationRef)
      rec.status = "published";
    else if (rec.status === "under_review")
      rec.status = "pending_moderation";
    if (dismissed > 0) rec.revision++;
    this.#audit(actor, "review_compare.reports_dismissed", rec.reviewId);
    return { ...this.#reviewView(actor, rec), dismissed };
  }
  // বিক্রেতার ভদ্র জবাব: নিজের পণ্যের প্রকাশিত রিভিউতে, মডারেশন
  // পেরিয়ে; রিভিউ মোছা/বদলানোর কোনো পথ বিক্রেতার হাতে নেই।
  async replyToReview(actor, reviewId, body = {}) {
    this.#role(actor, "seller", "tenant_admin");
    this.#body(body, ["body"]);
    this.#writable();
    const rec = this.#review(actor, reviewId);
    const item = this.#item(actor, rec.itemId);
    if (item.sellerId !== actor.actorId) fail("NOT_FOUND", 404);
    if (item.audienceClass === "child_directed")
      fail("REVIEWS_DISABLED", 422);
    if (rec.status !== "published") fail("INVALID_STATE", 409);
    const text = this.#plain(body.body, 10, 2000, { contact: true });
    if (rec.reply && ["pending_moderation", "moderation_pending",
      "published"].includes(rec.reply.status)) {
      if (rec.reply.body === text)
        return { ...this.#reviewView(actor, rec), duplicate: true };
      fail("INVALID_STATE", 409);
    }
    rec.reply = { sellerId: actor.actorId, body: text,
      status: "pending_moderation", moderatedBy: null,
      moderationRef: null };
    rec.revision++;
    this.#audit(actor, "review_compare.reply_created", rec.reviewId);
    return { ...this.#reviewView(actor, rec), duplicate: false };
  }
  async approveReply(actor, reviewId, body = {}) {
    this.#role(actor, "moderator", "tenant_admin");
    this.#body(body, []);
    this.#writable();
    const rec = this.#review(actor, reviewId);
    if (!rec.reply) fail("NOT_FOUND", 404);
    if (rec.reply.sellerId === actor.actorId
      || rec.authorId === actor.actorId)
      fail("SELF_MODERATION", 403);
    if (rec.reply.status === "published")
      return { ...this.#reviewView(actor, rec),
        alreadyPublished: true };
    if (!["pending_moderation", "moderation_pending"]
      .includes(rec.reply.status)) fail("INVALID_STATE", 409);
    if (rec.status !== "published") fail("INVALID_STATE", 409);
    const verdict = await this.#moderationVerdict(actor, rec, "reply");
    rec.reply.moderatedBy = actor.actorId; rec.revision++;
    if (verdict.ok) {
      rec.reply.status = "published";
      rec.reply.moderationRef = verdict.ref;
    } else {
      rec.reply.status = "moderation_pending";
      rec.reply.moderationRef = null;
    }
    this.#audit(actor, verdict.ok
      ? "review_compare.reply_published"
      : "review_compare.reply_moderation_pending", rec.reviewId,
    verdict.ok ? "ok" : "pending");
    return { ...this.#reviewView(actor, rec),
      alreadyPublished: false };
  }
  async rejectReply(actor, reviewId, body = {}) {
    this.#role(actor, "moderator", "tenant_admin");
    this.#body(body, ["reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.#review(actor, reviewId);
    if (!rec.reply) fail("NOT_FOUND", 404);
    if (rec.reply.sellerId === actor.actorId)
      fail("SELF_MODERATION", 403);
    if (!["pending_moderation", "moderation_pending"]
      .includes(rec.reply.status)) fail("INVALID_STATE", 409);
    rec.reply.status = "rejected"; rec.reply.moderationRef = null;
    rec.revision++;
    this.#audit(actor, "review_compare.reply_rejected", rec.reviewId);
    return this.#reviewView(actor, rec);
  }
  async #comparisonView(actor, rec) {
    const items = rec.itemIds.map((id) =>
      this.items.get(`${rec.tenantId}\0${id}`));
    const columns = [];
    for (const item of items) {
      const entitled = await this.#entitled(actor, item);
      columns.push({ itemId: item.itemId, status: item.status,
        category: item.category, audienceClass: item.audienceClass,
        titleBn: entitled ? item.titleBn : null,
        titleEn: entitled ? item.titleEn : null,
        bodyWithheld: !entitled,
        ratingSummary: entitled ? this.#ratingSummary(item) : null,
        features: entitled ? structuredClone(item.features) : [] });
    }
    // ছকের সারি শুধু পণ্যের ঘোষিত বৈশিষ্ট্য থেকে; কোনো পণ্যে
    // বৈশিষ্ট্য না থাকলে সৎ null — মিথ্যা বৈশিষ্ট্য বসে না।
    const keys = [];
    for (const col of columns)
      for (const f of col.features)
        if (!keys.includes(f.key)) keys.push(f.key);
    const rows = keys.map((key) => ({ key,
      values: columns.map((col) => {
        const found = col.features.find((f) => f.key === key);
        return found
          ? { valueBn: found.valueBn, valueEn: found.valueEn }
          : null;
      }) }));
    return { comparisonId: rec.comparisonId, seq: rec.seq,
      status: rec.status, titleBn: rec.titleBn, titleEn: rec.titleEn,
      category: rec.category, itemIds: [...rec.itemIds],
      columns: columns.map(({ features, ...rest }) => rest),
      rows, ownComparison: rec.ownerId === actor.actorId,
      revision: rec.revision, auditChain: false };
  }
  async createComparison(actor, body = {}) {
    this.#actor(actor);
    this.#body(body, ["titleBn", "titleEn", "itemIds"]);
    this.#writable();
    const titleBn = this.#plain(body.titleBn, 3, 200, { contact: true });
    const titleEn = this.#plain(body.titleEn, 3, 200, { contact: true });
    if (!Array.isArray(body.itemIds) || body.itemIds.length < 2
      || body.itemIds.length > 4
      || new Set(body.itemIds).size !== body.itemIds.length)
      fail("VALIDATION");
    const items = body.itemIds.map((id) => this.#item(actor, id));
    const category = items[0].category;
    if (items.some((i) => i.category !== category))
      fail("CATEGORY_MISMATCH", 422);
    if (items.some((i) => i.status !== "active"))
      fail("INVALID_STATE", 409);
    const seq = ++this.seq;
    const rec = { tenantId: actor.tenantId,
      comparisonId: `cmp-${seq}`, ownerId: actor.actorId,
      titleBn, titleEn, category, itemIds: [...body.itemIds],
      status: "active", seq, revision: 1 };
    this.comparisons.set(`${actor.tenantId}\0${rec.comparisonId}`, rec);
    this.#audit(actor, "review_compare.comparison_created",
      rec.comparisonId);
    return this.#comparisonView(actor, rec);
  }
  async getComparison(actor, comparisonId) {
    this.#actor(actor);
    const rec = typeof comparisonId === "string"
      ? this.comparisons.get(`${actor.tenantId}\0${comparisonId}`)
      : undefined;
    // তুলনা মালিকের নিজের; অন্যের কাছে অস্তিত্বহীন।
    if (!rec || (rec.ownerId !== actor.actorId
      && actor.role !== "tenant_admin")) fail("NOT_FOUND", 404);
    return this.#comparisonView(actor, rec);
  }
  async listComparisons(actor) {
    this.#actor(actor);
    const own = [...this.comparisons.values()]
      .filter((c) => c.tenantId === actor.tenantId
        && c.ownerId === actor.actorId)
      .sort((a, b) => a.seq - b.seq);
    const views = [];
    for (const rec of own) views.push(await this.#comparisonView(actor, rec));
    return { comparisons: views, total: views.length,
      auditChain: false };
  }
  async withdrawComparison(actor, comparisonId, body = {}) {
    this.#actor(actor);
    this.#body(body, ["reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = typeof comparisonId === "string"
      ? this.comparisons.get(`${actor.tenantId}\0${comparisonId}`)
      : undefined;
    if (!rec || (rec.ownerId !== actor.actorId
      && actor.role !== "tenant_admin")) fail("NOT_FOUND", 404);
    if (rec.status === "withdrawn")
      return { ...(await this.#comparisonView(actor, rec)),
        alreadyWithdrawn: true };
    rec.status = "withdrawn"; rec.revision++;
    this.#audit(actor, "review_compare.comparison_withdrawn",
      rec.comparisonId);
    return { ...(await this.#comparisonView(actor, rec)),
      alreadyWithdrawn: false };
  }

  async screenData(actor, itemId = null, comparisonId = null) {
    this.#actor(actor);
    const list = await this.listItems(actor);
    const item = itemId ? await this.getItem(actor, itemId)
      : (list.items[0] ?? null);
    const reviews = item
      ? (await this.listReviews(actor, item.itemId)).reviews : [];
    const comparison = comparisonId
      ? await this.getComparison(actor, comparisonId) : null;
    return { role: actor.role, actorId: actor.actorId,
      items: list.items, item, reviews, comparison,
      writesFrozen: this.#frozen(),
      purchasePortBound: this.purchasePortBound(),
      moderationPortBound: this.moderationPortBound(),
      entitlementPortBound: this.entitlementPortBound(),
      auditChain: false };
  }
  auditTrail(actor) {
    this.#role(actor, "tenant_admin");
    const entries = structuredClone(this.audit)
      .filter((e) => e.tenantId === actor.tenantId);
    return { entries, total: entries.length,
      auditDropped: this.auditDropped, auditChain: false };
  }
  stats(actor) {
    this.#role(actor, "tenant_admin", "moderator");
    const items = [...this.items.values()]
      .filter((i) => i.tenantId === actor.tenantId);
    const reviews = [...this.reviews.values()]
      .filter((r) => r.tenantId === actor.tenantId);
    const byStatus = {};
    for (const s of REVIEW_STATES) byStatus[s] = 0;
    for (const r of reviews) byStatus[r.status]++;
    const claimed = reviews.filter((r) => r.proofKind !== "none");
    const verified = claimed
      .filter((r) => r.proofStatus === "verified").length;
    return { items: items.length,
      activeItems: items.filter((i) => i.status === "active").length,
      reviews: reviews.length, byStatus,
      published: byStatus.published,
      held: byStatus.pending_moderation + byStatus.moderation_pending
        + byStatus.under_review,
      proofClaimed: claimed.length, proofVerified: verified,
      // প্রমাণসহ অনুপাত; দাবি শূন্য হলে সৎ null।
      verifiedProofRatio: claimed.length === 0 ? null
        : Math.round((verified / claimed.length) * 1000) / 1000,
      incentivized: reviews.filter((r) => r.incentivized).length,
      openReports: reviews.reduce((s, r) => s
        + r.reports.filter((x) => x.status === "open").length, 0),
      comparisons: [...this.comparisons.values()]
        .filter((c) => c.tenantId === actor.tenantId).length,
      purchasePortBound: this.purchasePortBound(),
      moderationPortBound: this.moderationPortBound(),
      entitlementPortBound: this.entitlementPortBound(),
      writesFrozen: this.#frozen(), auditChain: false,
      customers: 0, revenue: 0, pilot: 0 };
  }
}
