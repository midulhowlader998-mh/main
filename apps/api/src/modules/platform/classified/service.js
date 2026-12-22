// ধাপ ৯২৬–৯৩০ ক্লাসিফাইড মূল প্রবাহ। স্মৃতিভিত্তিক রেফারেন্স সেবা:
// উৎপাদনে Map-এর জায়গায় টেবিল বসবে, অবস্থা-যন্ত্র ও অনুমতির
// নিয়মই চুক্তি। Midul-এর সংশোধন (খণ্ডের digital-only বাতিল):
// বিক্রেতা শারীরিক পণ্য, ডিজিটাল পণ্য, সেবা ও কাজ — সবই
// তালিকাভুক্ত করতে পারে; digital-only বাধা এখানে নেই।
// সৎ সীমা: moderationPort (প্রকাশ-পর্যালোচনা) অসংযুক্ত/অস্বীকার/
// ব্যর্থ/অমিল হলে বিজ্ঞাপন pending_moderation থাকে, প্রকাশ্য নয়,
// ভুয়া প্রকাশ বানানো হয় না। paymentPort (featured ফি) অসংযুক্ত
// হলে featured pending_payment, paid:false — ভুয়া paid/বিক্রি নয়।
// বিক্রি এখানে যাচাই হয় না: মালিকের বন্ধ-ঘোষণা owner-reported,
// saleVerified সবসময় false, বিক্রির সংখ্যা/আয় গোনা হয় না।
// যোগাযোগ শুধু প্ল্যাটফর্মের বার্তায়; ফোন/ইমেইল/লিংক/পেমেন্ট
// নম্বর ও বাইরে অগ্রিম টাকার কথা আটকায়। অন্য ভাড়াটের বিজ্ঞাপন
// কখনো দেখা যায় না (NOT_FOUND)। তারিখ/সময় কোথাও নেই: মেয়াদ
// লেবেল (days_7/14/30), মেয়াদ-শেষ হোস্টের sweep-ডাকে।
import { createHash } from "node:crypto";
import { fail } from "./errors.js";

// ভূমিকা শুধু ভাড়াটে-সদস্যপদ থেকে। কর্মী ভূমিকা (staff/
// super_admin/qa/verifier ইত্যাদি) staffGrant থাকলেও denied।
// বিক্রেতা/ক্রেতা = যেকোনো সদস্য, মডারেটর = editor/tenant_admin,
// অতিথি দর্শক = সদস্য (শুধু প্রকাশিত); লগইন-ছাড়া প্রকাশ্য
// পৃষ্ঠা যৌথ সার্ভারের কাজ, এখানে দাবি নয়।
export const CLASSIFIED_ROLES = Object.freeze([
  "tenant_admin", "editor", "member",
]);
export const LISTING_KINDS = Object.freeze([
  "physical", "digital", "service", "job",
]);
export const AD_STATES = Object.freeze([
  "draft", "pending_moderation", "published", "expired",
  "rejected", "suspended", "withdrawn", "closed",
]);
export const PRICE_KINDS = Object.freeze([
  "free", "fixed", "negotiable",
]);
export const CURRENCIES = Object.freeze(["BDT", "USD", "EUR", "GBP"]);
export const CONDITIONS = Object.freeze([
  "new", "used", "refurbished",
]);
export const DELIVERY_KINDS = Object.freeze([
  "pickup", "seller_delivery", "courier",
  "digital_delivery", "remote", "on_site",
]);
export const WINDOW_LABELS = Object.freeze([
  "days_7", "days_14", "days_30",
]);
export const AUDIENCE_CLASSES = Object.freeze([
  "general", "child_directed",
]);
export const REPORT_REASONS = Object.freeze([
  "prohibited_item", "scam", "misleading_price",
  "stolen_or_counterfeit", "child_safety", "spam", "other",
]);
export const FEATURED_TIERS = Object.freeze({
  days_7: 9900, days_14: 17900, days_30: 29900,
}); // featured ফি (BDT minor), সার্ভার-নির্ধারিত; দেহ থেকে নয়।
// শ্রেণি বীজ-তালিকা: শারীরিক ও ডিজিটাল দুটোই। নিষিদ্ধ শ্রেণি
// এই তালিকায় নেই এবং তৈরি করাও যায় না (নিচে নাম-যাচাই)।
export const CATEGORIES = Object.freeze([
  { slug: "electronics", nameBn: "ইলেকট্রনিক্স", nameEn: "Electronics", kinds: ["physical"] },
  { slug: "home-and-living", nameBn: "বাসা ও আসবাব", nameEn: "Home and living", kinds: ["physical"] },
  { slug: "fashion", nameBn: "পোশাক ও ফ্যাশন", nameEn: "Fashion", kinds: ["physical"] },
  { slug: "books-and-media", nameBn: "বই ও মিডিয়া", nameEn: "Books and media", kinds: ["physical", "digital"] },
  { slug: "vehicles", nameBn: "যানবাহন", nameEn: "Vehicles", kinds: ["physical"] },
  { slug: "property", nameBn: "সম্পত্তি", nameEn: "Property", kinds: ["physical", "service"] },
  { slug: "kids-items", nameBn: "শিশুদের জিনিস", nameEn: "Kids items", kinds: ["physical"] },
  { slug: "digital-goods", nameBn: "ডিজিটাল পণ্য", nameEn: "Digital goods", kinds: ["digital"] },
  { slug: "software-and-courses", nameBn: "সফটওয়্যার ও কোর্স", nameEn: "Software and courses", kinds: ["digital", "service"] },
  { slug: "services", nameBn: "সেবা", nameEn: "Services", kinds: ["service"] },
  { slug: "jobs", nameBn: "কাজ", nameEn: "Jobs", kinds: ["job"] },
  { slug: "free-items", nameBn: "বিনামূল্যের জিনিস", nameEn: "Free items", kinds: ["physical", "digital"] },
].map((c) => Object.freeze({ ...c, kinds: Object.freeze(c.kinds) })));
// নিষিদ্ধ পণ্য/সেবা: শ্রেণির নাম ও বিজ্ঞাপন/বার্তার লেখায় আটকায়।
// শব্দ-ছাঁকনি প্রমাণ নয় (ঘোষিত) — আসল দরজা moderationPort;
// পোর্ট অসংযুক্ত থাকলে কিছুই প্রকাশিত হয় না।
const PROHIBITED_TERMS = [
  "weapon", "firearm", "gun for sale", "ammunition", "explosive",
  "cocaine", "heroin", "methamphetamine", "cannabis for sale",
  "counterfeit", "replica watch", "stolen phone", "hacked account",
  "sexual service", "escort service", "child sexual", "csam",
  "gambling account", "betting account", "exam answer leak",
  "fake certificate", "fake passport", "personal data for sale",
  "prescription medicine", "alcohol for sale", "tobacco for sale",
  "vape for sale", "endangered animal", "ivory for sale",
  "অস্ত্র বিক্রি", "মাদক বিক্রি", "নকল পণ্য", "চোরাই",
  "যৌন সেবা", "জুয়ার অ্যাকাউন্ট", "ভুয়া সার্টিফিকেট",
  "পরীক্ষার প্রশ্ন ফাঁস", "মদ বিক্রি", "তামাক বিক্রি",
];
const SUSPICIOUS_TERMS = [
  "gift card", "crypto only", "western union", "money gram",
  "send code", "otp code", "গিফট কার্ড", "কোড পাঠান",
];
const ADVANCE_RE =
  /(advance payment|pay in advance|send (money|payment) first|অগ্রিম টাকা|আগে টাকা পাঠান|বিকাশে পাঠান|নগদে পাঠান)/i;
const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "role", "staffGrant", "isAdmin", "superAdmin", "status", "state",
  "sellerId", "ownerId", "createdBy", "reviewedBy", "reporterId",
  "adId", "messageId", "reportId", "moderationRef", "paymentRef",
  "featured", "featuredStatus", "paid", "saleVerified", "soldCount",
  "salesCount", "views", "viewCount", "likes", "likeCount",
  "popularity", "score", "ranking", "boostScore", "reportCount",
  "auditChain", "writesEnabled", "killSwitch", "moderationPortBound",
  "paymentPortBound", "revision", "seq", "renewalCount",
  "contentDigest", "moderationFlag", "priceLabel", "expiresLabel",
  // সরাসরি যোগাযোগ, ঠিকানা ও অবস্থান কখনো গ্রহণ বা প্রকাশ নয়।
  "phone", "phoneNumber", "email", "whatsapp", "telegram",
  "contactInfo", "address", "exactAddress", "gps", "latitude",
  "longitude", "location", "bkashNumber", "paymentNumber",
  "bankAccount", "cardNumber",
  // শিশুর তথ্য কখনো নয়।
  "childName", "childAge", "childPhoto", "schoolName",
  "publishedAt", "createdAt", "updatedAt", "expiresAt"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SLUG_RE = /^[a-z][a-z0-9-]{2,127}$/;
const MARKUP_RE = /<[^>]*>|javascript:|on\w+\s*=|https?:\/\/|www\./i;
const SECRET_RE = /(password\s*[:=]|passwd\s*[:=]|api[_-]?key\s*[:=]|bearer\s+[A-Za-z0-9]|private[_-]?key|-----BEGIN|token\s*[:=])/i;
const CONTACT_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}|(?:\+?\d[\s-]?){10,}/;
const FREE_CLAIM_RE = /(বিনামূল্যে|ফ্রি|free)/i;
const isText = (v, min, max) =>
  typeof v === "string" && v.trim().length >= min && v.length <= max
  && !/[\u0000-\u001f]/.test(v);
const digest = (v) => createHash("sha256")
  .update(JSON.stringify(v)).digest("hex");
// কোড-ভাষা এড়াতে স্বাভাবিকীকরণ: ফাঁক/চিহ্ন সরিয়ে, leet মিলিয়ে।
const normalize = (v) => String(v ?? "").toLowerCase()
  .replaceAll("0", "o").replaceAll("1", "i").replaceAll("3", "e")
  .replaceAll("4", "a").replaceAll("5", "s").replaceAll("7", "t")
  .replace(/[^a-z0-9\u0980-\u09ff]+/g, "");
const hasTerm = (text, terms) => {
  const flat = normalize(text);
  return terms.some((t) => flat.includes(normalize(t)));
};

export class ClassifiedService {
  // moderationPort: async ({tenantId, adSlug, contentDigest,
  // categorySlug, listingKind}) => {decision:"approved"|"rejected",
  // moderationRef, adSlug, contentDigest} — প্রকাশের একমাত্র পথ।
  // paymentPort: async ({tenantId, adSlug, purpose:"featured",
  // amountMinor, currency, idempotencyKey}) => {paid:true,
  // paymentRef, adSlug, amountMinor, currency} — paid-এর একমাত্র পথ।
  constructor({ writesEnabled = true, killSwitch = null,
    moderationPort = null, paymentPort = null,
    portTimeoutMs = 5000, maxAdsPerSeller = 50,
    maxMessagesPerThread = 200, maxReportsPerAd = 100,
    maxAuditRows = 5000 } = {}) {
    this.writesEnabled = writesEnabled;
    this.killSwitch = killSwitch;
    this.moderationPort = moderationPort;
    this.paymentPort = paymentPort;
    this.portTimeoutMs = portTimeoutMs;
    this.maxAdsPerSeller = maxAdsPerSeller;
    this.maxMessagesPerThread = maxMessagesPerThread;
    this.maxReportsPerAd = maxReportsPerAd;
    this.maxAuditRows = maxAuditRows;
    this.ads = new Map(); // `${tenantId}\0${slug}` -> record
    this.audit = []; this.auditDropped = 0; this.seq = 0;
    this.messageSeq = 0; this.reportSeq = 0;
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !CLASSIFIED_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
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
      try { return this.killSwitch.isEnabled("classified") === false; }
      catch { return true; }
    }
    return false;
  }
  #writable() { if (this.#frozen()) fail("MODULE_DISABLED", 503); }
  isFrozen() { return this.#frozen(); }
  moderationPortBound() {
    return typeof this.moderationPort === "function";
  }
  paymentPortBound() { return typeof this.paymentPort === "function"; }
  #audit(actor, action, targetId, outcome = "ok") {
    // অডিটে শুধু কাজ ও লক্ষ্য-চাবি; বিজ্ঞাপন/বার্তার মান নয়।
    this.audit.push({ seq: ++this.seq, tenantId: actor.tenantId,
      actorId: actor.actorId, role: actor.role, action, targetId,
      outcome });
    if (this.audit.length > this.maxAuditRows) {
      const removed = this.audit.length - this.maxAuditRows;
      this.audit.splice(0, removed); this.auditDropped += removed;
    }
  }
  #plain(value, min, max, { contact = true } = {}) {
    if (!isText(value, min, max)) fail("VALIDATION");
    if (MARKUP_RE.test(value)) fail("PLAIN_TEXT_ONLY", 422);
    if (SECRET_RE.test(value)) fail("SECRET_IN_CONTENT", 422);
    if (contact && CONTACT_RE.test(value))
      fail("CONTACT_NOT_ALLOWED", 422);
    if (hasTerm(value, PROHIBITED_TERMS))
      fail("PROHIBITED_CONTENT", 422);
    return value.trim();
  }
  #isModerator(actor) {
    return actor.role === "tenant_admin" || actor.role === "editor";
  }
  #ad(actor, slug) {
    const rec = typeof slug === "string"
      ? this.ads.get(`${actor.tenantId}\0${slug}`) : undefined;
    if (!rec) fail("NOT_FOUND", 404);
    return rec;
  }
  #privileged(actor, rec) {
    return this.#isModerator(actor) || rec.sellerId === actor.actorId;
  }
  #canView(actor, rec) {
    if (this.#privileged(actor, rec)) return true;
    return rec.status === "published";
  }
  #visibleAd(actor, slug) {
    const rec = this.#ad(actor, slug);
    if (!this.#canView(actor, rec)) fail("NOT_FOUND", 404);
    return rec;
  }
  #ownAd(actor, slug) {
    const rec = this.#ad(actor, slug);
    if (rec.sellerId !== actor.actorId) fail("NOT_FOUND", 404);
    return rec;
  }
  #category(slug) {
    if (typeof slug === "string"
      && hasTerm(slug.replaceAll("-", " "), PROHIBITED_TERMS))
      fail("PROHIBITED_CATEGORY", 422);
    const cat = CATEGORIES.find((c) => c.slug === slug);
    if (!cat) fail("VALIDATION");
    return cat;
  }
  // বিজ্ঞাপনের সংজ্ঞা: ধরন, শ্রেণি, দাম, সরবরাহ, শিশু সুরক্ষা।
  #definition(body, existing = null) {
    const pick = (f, fallback) => body[f] !== undefined
      ? body[f] : (existing?.[f] ?? fallback);
    const listingKind = pick("listingKind", null);
    const category = this.#category(pick("categorySlug", null));
    if (!LISTING_KINDS.includes(listingKind)
      || !category.kinds.includes(listingKind)) fail("VALIDATION");
    const audienceClass = pick("audienceClass",
      category.slug === "kids-items" ? "child_directed" : "general");
    if (!AUDIENCE_CLASSES.includes(audienceClass)) fail("VALIDATION");
    if (category.slug === "kids-items"
      && audienceClass !== "child_directed") fail("CHILD_SAFETY", 422);
    let safeguardingNoteBn = existing?.safeguardingNoteBn ?? null;
    let safeguardingNoteEn = existing?.safeguardingNoteEn ?? null;
    if (body.safeguardingNoteBn !== undefined
      || body.safeguardingNoteEn !== undefined) {
      safeguardingNoteBn = this.#plain(body.safeguardingNoteBn, 10, 1000);
      safeguardingNoteEn = this.#plain(body.safeguardingNoteEn, 10, 1000);
    }
    if (audienceClass === "child_directed"
      && (!safeguardingNoteBn || !safeguardingNoteEn))
      fail("CHILD_SAFETY", 422);
    const priceKind = pick("priceKind", null);
    const currency = pick("currency", "BDT");
    let amountMinor = pick("amountMinor", null);
    if (!PRICE_KINDS.includes(priceKind)
      || !CURRENCIES.includes(currency)) fail("VALIDATION");
    if (priceKind === "free") {
      if (amountMinor !== null && amountMinor !== 0)
        fail("PRICE_MISLEADING", 422);
      amountMinor = 0;
    } else if (!Number.isInteger(amountMinor) || amountMinor < 1
      || amountMinor > 100000000000) fail("PRICE_MISLEADING", 422);
    const condition = pick("condition", null);
    if (listingKind === "physical") {
      if (!CONDITIONS.includes(condition)) fail("VALIDATION");
    } else if (condition !== null) fail("VALIDATION");
    const deliveryKind = pick("deliveryKind", null);
    const allowedDelivery = {
      physical: ["pickup", "seller_delivery", "courier"],
      digital: ["digital_delivery"],
      service: ["remote", "on_site"],
      job: ["remote", "on_site"],
    }[listingKind];
    if (!DELIVERY_KINDS.includes(deliveryKind)
      || !allowedDelivery.includes(deliveryKind)) fail("VALIDATION");
    const windowLabel = pick("windowLabel", "days_14");
    if (!WINDOW_LABELS.includes(windowLabel)) fail("VALIDATION");
    // এলাকা মোটা দাগে (জেলা/এলাকা), ঠিকানা/অবস্থান নয়।
    let areaBn = existing?.areaBn ?? null;
    let areaEn = existing?.areaEn ?? null;
    if (body.areaBn !== undefined || body.areaEn !== undefined) {
      areaBn = body.areaBn === null ? null
        : this.#plain(body.areaBn, 2, 120);
      areaEn = body.areaEn === null ? null
        : this.#plain(body.areaEn, 2, 120);
    }
    if (listingKind === "physical" && (!areaBn || !areaEn))
      fail("VALIDATION");
    return { listingKind, categorySlug: category.slug,
      audienceClass, safeguardingNoteBn, safeguardingNoteEn,
      priceKind, amountMinor, currency, condition, deliveryKind,
      windowLabel, areaBn, areaEn };
  }
  #text(body, existing = null) {
    const pick = (f, min, max) => body[f] !== undefined
      ? this.#plain(body[f], min, max) : existing?.[f];
    const out = {
      titleBn: pick("titleBn", 3, 160),
      titleEn: pick("titleEn", 3, 160),
      descriptionBn: pick("descriptionBn", 10, 4000),
      descriptionEn: pick("descriptionEn", 10, 4000),
    };
    if (Object.values(out).some((v) => !v)) fail("VALIDATION");
    return out;
  }
  #checkPriceClaim(text, def) {
    if (def.priceKind !== "free"
      && (FREE_CLAIM_RE.test(text.titleBn)
        || FREE_CLAIM_RE.test(text.titleEn)))
      fail("PRICE_MISLEADING", 422);
    if (def.categorySlug === "free-items" && def.priceKind !== "free")
      fail("PRICE_MISLEADING", 422);
  }
  #contentDigest(rec) {
    return digest({ slug: rec.slug, listingKind: rec.listingKind,
      categorySlug: rec.categorySlug, titleBn: rec.titleBn,
      titleEn: rec.titleEn, descriptionBn: rec.descriptionBn,
      descriptionEn: rec.descriptionEn, priceKind: rec.priceKind,
      amountMinor: rec.amountMinor, currency: rec.currency,
      condition: rec.condition, deliveryKind: rec.deliveryKind,
      audienceClass: rec.audienceClass, areaBn: rec.areaBn,
      areaEn: rec.areaEn });
  }
  #adView(actor, rec) {
    const privileged = this.#privileged(actor, rec);
    const cat = CATEGORIES.find((c) => c.slug === rec.categorySlug);
    return {
      slug: rec.slug, seq: rec.seq, status: rec.status,
      processingStatus: rec.processingStatus,
      listingKind: rec.listingKind,
      categorySlug: rec.categorySlug,
      categoryNameBn: cat.nameBn, categoryNameEn: cat.nameEn,
      audienceClass: rec.audienceClass,
      titleBn: rec.titleBn, titleEn: rec.titleEn,
      descriptionBn: rec.descriptionBn,
      descriptionEn: rec.descriptionEn,
      safeguardingNoteBn: rec.safeguardingNoteBn,
      safeguardingNoteEn: rec.safeguardingNoteEn,
      priceKind: rec.priceKind, amountMinor: rec.amountMinor,
      currency: rec.currency, condition: rec.condition,
      deliveryKind: rec.deliveryKind, windowLabel: rec.windowLabel,
      areaBn: rec.areaBn, areaEn: rec.areaEn,
      sellerId: privileged ? rec.sellerId : null,
      publicVisible: rec.status === "published",
      contactMode: rec.audienceClass === "child_directed"
        ? "guardian_only" : "platform_message",
      renewalCount: rec.renewalCount,
      // featured শুধু পেমেন্ট-নিশ্চিত হলেই; pending হলে paid:false।
      featuredStatus: rec.featuredStatus,
      featured: rec.featuredStatus === "active",
      paid: rec.featuredStatus === "active",
      featuredTier: privileged ? rec.featuredTier : null,
      featuredAmountMinor: privileged ? rec.featuredAmountMinor : null,
      closureKind: rec.closureKind,
      saleVerified: false,
      openReportCount: this.#isModerator(actor)
        ? [...rec.reports.values()]
          .filter((r) => r.reviewStatus === "open").length : null,
      moderationPortBound: this.moderationPortBound(),
      paymentPortBound: this.paymentPortBound(),
      revision: rec.revision, auditChain: false,
    };
  }

  // ---- বিজ্ঞাপন: খসড়া, প্রকাশ-পর্যালোচনা, সম্পাদনা, নবায়ন ----
  createAd(actor, body = {}) {
    this.#actor(actor);
    this.#body(body, ["slug", "listingKind", "categorySlug",
      "audienceClass", "safeguardingNoteBn", "safeguardingNoteEn",
      "titleBn", "titleEn", "descriptionBn", "descriptionEn",
      "priceKind", "amountMinor", "currency", "condition",
      "deliveryKind", "windowLabel", "areaBn", "areaEn",
      "sellerAttestsAdult", "sellerAttestsOwnership",
      "sellerAttestsNotCounterfeitOrStolen"]);
    this.#writable();
    if (!SLUG_RE.test(body.slug ?? "")) fail("VALIDATION");
    if (body.sellerAttestsAdult !== true
      || body.sellerAttestsOwnership !== true
      || body.sellerAttestsNotCounterfeitOrStolen !== true)
      fail("ATTESTATION_REQUIRED", 422);
    const def = this.#definition(body);
    const text = this.#text(body);
    this.#checkPriceClaim(text, def);
    const key = `${actor.tenantId}\0${body.slug}`;
    const existing = this.ads.get(key);
    if (existing) {
      const same = existing.sellerId === actor.actorId
        && digest({ ...text, ...def }) === digest({
          titleBn: existing.titleBn, titleEn: existing.titleEn,
          descriptionBn: existing.descriptionBn,
          descriptionEn: existing.descriptionEn,
          listingKind: existing.listingKind,
          categorySlug: existing.categorySlug,
          audienceClass: existing.audienceClass,
          safeguardingNoteBn: existing.safeguardingNoteBn,
          safeguardingNoteEn: existing.safeguardingNoteEn,
          priceKind: existing.priceKind,
          amountMinor: existing.amountMinor,
          currency: existing.currency,
          condition: existing.condition,
          deliveryKind: existing.deliveryKind,
          windowLabel: existing.windowLabel,
          areaBn: existing.areaBn, areaEn: existing.areaEn });
      if (!same) fail("SLUG_EXISTS", 409);
      return { ...this.#adView(actor, existing), alreadyExists: true };
    }
    // একই বিজ্ঞাপন বারবার: সক্রিয় একই শিরোনাম+শ্রেণি আটকায়।
    const activeStates = ["draft", "pending_moderation", "published"];
    for (const other of this.ads.values()) {
      if (other.tenantId !== actor.tenantId
        || other.sellerId !== actor.actorId
        || !activeStates.includes(other.status)) continue;
      if (other.categorySlug === def.categorySlug
        && normalize(other.titleBn) === normalize(text.titleBn)
        && normalize(other.titleEn) === normalize(text.titleEn))
        fail("DUPLICATE_AD", 409);
    }
    const mine = [...this.ads.values()].filter((a) =>
      a.tenantId === actor.tenantId
      && a.sellerId === actor.actorId
      && activeStates.includes(a.status)).length;
    if (mine >= this.maxAdsPerSeller) fail("LIMIT_REACHED", 409);
    const rec = { tenantId: actor.tenantId, slug: body.slug,
      seq: ++this.seq, sellerId: actor.actorId, ...text, ...def,
      status: "draft", processingStatus: "draft",
      moderationRef: null, contentDigest: null, renewalCount: 0,
      featuredStatus: "none", featuredTier: null,
      featuredAmountMinor: null, paymentRef: null,
      featuredIdempotencyKey: null, closureKind: null,
      revision: 1, threads: new Map(), reports: new Map() };
    rec.contentDigest = this.#contentDigest(rec);
    this.ads.set(key, rec);
    this.#audit(actor, "classified.ad_created", rec.slug);
    return { ...this.#adView(actor, rec), alreadyExists: false };
  }
  listAds(actor, query = {}) {
    this.#actor(actor);
    const { categorySlug = null, listingKind = null,
      mine = false } = query ?? {};
    if (categorySlug !== null) this.#category(categorySlug);
    if (listingKind !== null
      && !LISTING_KINDS.includes(listingKind)) fail("VALIDATION");
    const visible = [...this.ads.values()]
      .filter((a) => a.tenantId === actor.tenantId
        && (mine ? a.sellerId === actor.actorId
          : this.#canView(actor, a))
        && (categorySlug === null || a.categorySlug === categorySlug)
        && (listingKind === null || a.listingKind === listingKind))
      // featured (paid-নিশ্চিত) আগে, তারপর নতুন ক্রমে; ভুয়া
      // জনপ্রিয়তা/র‍্যাংকিং নেই।
      .sort((x, y) => (y.featuredStatus === "active")
        - (x.featuredStatus === "active") || y.seq - x.seq);
    return { ads: visible.map((a) => this.#adView(actor, a)),
      total: visible.length,
      categories: CATEGORIES.map((c) => ({ slug: c.slug,
        nameBn: c.nameBn, nameEn: c.nameEn, kinds: [...c.kinds] })),
      moderationPortBound: this.moderationPortBound(),
      paymentPortBound: this.paymentPortBound(),
      auditChain: false };
  }
  getAd(actor, slug) {
    this.#actor(actor);
    return this.#adView(actor, this.#visibleAd(actor, slug));
  }
  updateAd(actor, slug, body = {}) {
    this.#actor(actor);
    this.#body(body, ["listingKind", "categorySlug",
      "audienceClass", "safeguardingNoteBn", "safeguardingNoteEn",
      "titleBn", "titleEn", "descriptionBn", "descriptionEn",
      "priceKind", "amountMinor", "currency", "condition",
      "deliveryKind", "windowLabel", "areaBn", "areaEn",
      "expectedRevision"]);
    this.#writable();
    const rec = this.#ownAd(actor, slug);
    if (["withdrawn", "closed", "suspended"].includes(rec.status))
      fail("INVALID_STATE", 409);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    // শিশু-নির্দেশিত থেকে সাধারণে নামিয়ে সুরক্ষা এড়ানো যায় না।
    if (rec.audienceClass === "child_directed"
      && body.audienceClass !== undefined
      && body.audienceClass !== "child_directed")
      fail("CHILD_SAFETY", 422);
    const def = this.#definition(body, rec);
    const text = this.#text(body, rec);
    this.#checkPriceClaim(text, def);
    Object.assign(rec, text, def);
    rec.contentDigest = this.#contentDigest(rec);
    rec.revision++;
    if (rec.status !== "draft") {
      // প্রকাশিত/অপেক্ষমাণ বিজ্ঞাপন বদলালে আবার খসড়া: পুরোনো
      // পর্যালোচনা নতুন রূপের প্রমাণ নয়; featured-ও বাতিল।
      rec.status = "draft"; rec.processingStatus = "draft";
      rec.moderationRef = null;
      rec.featuredStatus = "none"; rec.featuredTier = null;
      rec.featuredAmountMinor = null; rec.paymentRef = null;
      rec.featuredIdempotencyKey = null;
    }
    this.#audit(actor, "classified.ad_updated", rec.slug);
    return this.#adView(actor, rec);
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
      return { ok: false, reason: "port_failed" };
    } finally { clearTimeout(timer); }
  }
  // প্রকাশের একমাত্র পথ moderationPort। অসংযুক্ত/অস্বীকার/ব্যর্থ/
  // অমিল হলে pending_moderation; স্পষ্ট প্রত্যাখ্যানে rejected।
  async submitAd(actor, slug, body = {}) {
    this.#actor(actor);
    this.#body(body, ["expectedRevision"]);
    this.#writable();
    const rec = this.#ownAd(actor, slug);
    if (!["draft", "pending_moderation", "rejected", "expired"]
      .includes(rec.status)) fail("INVALID_STATE", 409);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    rec.status = "pending_moderation";
    rec.processingStatus = "pending_moderation";
    rec.revision++;
    if (!this.moderationPortBound()) {
      rec.processingStatus = "pending_port_unbound";
      this.#audit(actor, "classified.ad_submitted", rec.slug,
        "pending");
      return { ...this.#adView(actor, rec), published: false };
    }
    const verdict = await this.#callPort(this.moderationPort,
      { tenantId: rec.tenantId, adSlug: rec.slug,
        contentDigest: rec.contentDigest,
        categorySlug: rec.categorySlug,
        listingKind: rec.listingKind },
      (r) => {
        if (r && r.decision === "rejected")
          return { ok: false, reason: "moderation_rejected" };
        if (!r || r.decision !== "approved")
          return { ok: false, reason: "port_declined" };
        if ((r.adSlug !== undefined && r.adSlug !== rec.slug)
          || r.contentDigest !== rec.contentDigest
          || typeof r.moderationRef !== "string"
          || r.moderationRef.trim().length < 3)
          return { ok: false, reason: "port_mismatch" };
        return { ok: true, ref: r.moderationRef.slice(0, 255) };
      });
    if (!verdict.ok) {
      if (verdict.reason === "moderation_rejected") {
        rec.status = "rejected";
        rec.processingStatus = "moderation_rejected";
        rec.moderationRef = null;
        this.#audit(actor, "classified.ad_rejected", rec.slug,
          "rejected");
      } else {
        rec.processingStatus = `pending_${verdict.reason}`;
        this.#audit(actor, "classified.ad_submitted", rec.slug,
          "pending");
      }
      return { ...this.#adView(actor, rec), published: false };
    }
    rec.moderationRef = verdict.ref;
    rec.status = "published"; rec.processingStatus = "published";
    this.#audit(actor, "classified.ad_published", rec.slug);
    return { ...this.#adView(actor, rec), published: true };
  }
  // মেয়াদ-শেষ হোস্টের sweep ডাকে (সময় এখানে নেই); তালিকা থেকে
  // সরে, মালিক নবায়ন করতে পারে। বন্ধ অবস্থাতেও চলে।
  expireAd(actor, slug, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["reason"]);
    const rec = this.#ad(actor, slug);
    if (rec.status === "expired")
      return { ...this.#adView(actor, rec), alreadyExpired: true };
    if (rec.status !== "published") fail("INVALID_STATE", 409);
    rec.status = "expired"; rec.processingStatus = "expired";
    rec.featuredStatus = "none"; rec.featuredTier = null;
    rec.featuredAmountMinor = null; rec.paymentRef = null;
    rec.featuredIdempotencyKey = null; rec.revision++;
    this.#audit(actor, "classified.ad_expired", rec.slug);
    return { ...this.#adView(actor, rec), alreadyExpired: false };
  }
  // নবায়ন: প্রকাশিত হলে মেয়াদ-লেবেল নতুন; মেয়াদ-শেষ হলে আবার
  // পর্যালোচনা (submitAd পথে) — পুরোনো অনুমোদন টেকে না।
  async renewAd(actor, slug, body = {}) {
    this.#actor(actor);
    this.#body(body, ["windowLabel", "expectedRevision"]);
    this.#writable();
    const rec = this.#ownAd(actor, slug);
    if (!["published", "expired"].includes(rec.status))
      fail("INVALID_STATE", 409);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    if (body.windowLabel !== undefined) {
      if (!WINDOW_LABELS.includes(body.windowLabel))
        fail("VALIDATION");
      rec.windowLabel = body.windowLabel;
    }
    rec.renewalCount++; rec.revision++;
    this.#audit(actor, "classified.ad_renewed", rec.slug,
      rec.status === "published" ? "ok" : "pending");
    if (rec.status === "expired")
      return this.submitAd(actor, slug, {});
    return { ...this.#adView(actor, rec), published: true };
  }
  // প্রত্যাহার বন্ধ অবস্থাতেও চলে; মোছার পদ্ধতিই নেই।
  withdrawAd(actor, slug, body = {}) {
    this.#actor(actor);
    this.#body(body, ["reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.#ad(actor, slug);
    if (!this.#privileged(actor, rec)) fail("NOT_FOUND", 404);
    if (rec.status === "withdrawn")
      return { ...this.#adView(actor, rec), alreadyWithdrawn: true };
    if (rec.status === "closed") fail("INVALID_STATE", 409);
    rec.status = "withdrawn"; rec.processingStatus = "withdrawn";
    rec.featuredStatus = "none"; rec.revision++;
    this.#audit(actor, "classified.ad_withdrawn", rec.slug);
    return { ...this.#adView(actor, rec), alreadyWithdrawn: false };
  }
  // মডারেটর স্থগিত: নিরাপত্তার পথ, বন্ধ অবস্থাতেও চলে।
  suspendAd(actor, slug, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.#ad(actor, slug);
    if (rec.sellerId === actor.actorId) fail("SELF_REVIEW", 403);
    if (rec.status === "suspended")
      return { ...this.#adView(actor, rec), alreadySuspended: true };
    if (["withdrawn", "closed"].includes(rec.status))
      fail("INVALID_STATE", 409);
    rec.status = "suspended"; rec.processingStatus = "suspended";
    rec.featuredStatus = "none"; rec.revision++;
    this.#audit(actor, "classified.ad_suspended", rec.slug);
    return { ...this.#adView(actor, rec), alreadySuspended: false };
  }
  // মালিকের বন্ধ-ঘোষণা (বিক্রি হয়েছে বলে দাবি): যাচাই হয়নি,
  // saleVerified:false, বিক্রি/আয় হিসেবে গোনা হয় না।
  closeAd(actor, slug, body = {}) {
    this.#actor(actor);
    this.#body(body, ["closureKind"]);
    this.#writable();
    const rec = this.#ownAd(actor, slug);
    if (!["owner_reported_sold", "no_longer_available"]
      .includes(body.closureKind)) fail("VALIDATION");
    if (rec.status === "closed")
      return { ...this.#adView(actor, rec), alreadyClosed: true };
    if (["withdrawn", "suspended"].includes(rec.status))
      fail("INVALID_STATE", 409);
    rec.status = "closed"; rec.processingStatus = "closed";
    rec.closureKind = body.closureKind;
    rec.featuredStatus = "none"; rec.revision++;
    this.#audit(actor, "classified.ad_closed", rec.slug);
    return { ...this.#adView(actor, rec), alreadyClosed: false };
  }

  // ---- featured: paymentPort নিশ্চিত না করলে paid নয় ----
  async featureAd(actor, slug, body = {}) {
    this.#actor(actor);
    this.#body(body, ["tier", "idempotencyKey"]);
    this.#writable();
    const rec = this.#ownAd(actor, slug);
    if (rec.status !== "published") fail("INVALID_STATE", 409);
    if (!Object.hasOwn(FEATURED_TIERS, body.tier ?? "")
      || !ID_RE.test(body.idempotencyKey ?? "")) fail("VALIDATION");
    if (rec.featuredStatus === "active"
      && rec.featuredIdempotencyKey === body.idempotencyKey)
      return { ...this.#adView(actor, rec), alreadyFeatured: true };
    rec.featuredTier = body.tier;
    rec.featuredAmountMinor = FEATURED_TIERS[body.tier];
    rec.featuredIdempotencyKey = body.idempotencyKey;
    rec.featuredStatus = "pending_payment"; rec.paymentRef = null;
    rec.revision++;
    if (!this.paymentPortBound()) {
      this.#audit(actor, "classified.ad_feature_requested", rec.slug,
        "pending");
      return { ...this.#adView(actor, rec), alreadyFeatured: false };
    }
    const amountMinor = rec.featuredAmountMinor;
    const verdict = await this.#callPort(this.paymentPort,
      { tenantId: rec.tenantId, adSlug: rec.slug,
        purpose: "featured", amountMinor, currency: "BDT",
        idempotencyKey: body.idempotencyKey },
      (r) => {
        if (!r || r.paid !== true)
          return { ok: false, reason: "port_declined" };
        if ((r.adSlug !== undefined && r.adSlug !== rec.slug)
          || r.amountMinor !== amountMinor || r.currency !== "BDT"
          || typeof r.paymentRef !== "string"
          || r.paymentRef.trim().length < 3)
          return { ok: false, reason: "port_mismatch" };
        return { ok: true, ref: r.paymentRef.slice(0, 255) };
      });
    if (!verdict.ok) {
      rec.featuredStatus = `pending_${verdict.reason}`;
      this.#audit(actor, "classified.ad_feature_requested", rec.slug,
        "pending");
      return { ...this.#adView(actor, rec), alreadyFeatured: false };
    }
    rec.paymentRef = verdict.ref;
    rec.featuredStatus = "active";
    this.#audit(actor, "classified.ad_featured", rec.slug);
    return { ...this.#adView(actor, rec), alreadyFeatured: false };
  }

  // ---- বার্তা: শুধু প্ল্যাটফর্মের ভেতরে, দুই পক্ষই দেখে ----
  #thread(rec, buyerId) {
    let thread = rec.threads.get(buyerId);
    if (!thread) {
      thread = { buyerId, messages: [], blocked: false };
      rec.threads.set(buyerId, thread);
    }
    return thread;
  }
  #messageView(rec, thread, msg) {
    return { messageId: msg.messageId, adSlug: rec.slug,
      senderId: msg.senderId, body: msg.body,
      moderationFlag: msg.moderationFlag, seq: msg.seq,
      auditChain: false };
  }
  sendMessage(actor, slug, body = {}) {
    this.#actor(actor);
    this.#body(body, ["body", "buyerId", "senderAttestsAdult",
      "guardianAttested"]);
    this.#writable();
    const rec = this.#ad(actor, slug);
    const isSeller = rec.sellerId === actor.actorId;
    // ক্রেতা শুধু প্রকাশিত বিজ্ঞাপনে; বিক্রেতা জবাব দেয়
    // বিদ্যমান thread-এ (buyerId দিয়ে)।
    let buyerId;
    if (isSeller) {
      if (!ID_RE.test(body.buyerId ?? "")
        || !rec.threads.has(body.buyerId)) fail("NOT_FOUND", 404);
      buyerId = body.buyerId;
    } else {
      if (rec.status !== "published") fail("NOT_FOUND", 404);
      if (body.buyerId !== undefined) fail("FORBIDDEN_FIELD");
      buyerId = actor.actorId;
    }
    if (body.senderAttestsAdult !== true)
      fail("ATTESTATION_REQUIRED", 422);
    if (rec.audienceClass === "child_directed"
      && body.guardianAttested !== true) fail("CHILD_SAFETY", 422);
    const text = this.#plain(body.body, 1, 2000);
    if (ADVANCE_RE.test(text)) fail("ADVANCE_PAYMENT_RISK", 422);
    const thread = this.#thread(rec, buyerId);
    if (thread.blocked) fail("INVALID_STATE", 409);
    if (thread.messages.length >= this.maxMessagesPerThread)
      fail("LIMIT_REACHED", 409);
    const msg = { messageId: `m-${++this.messageSeq}`,
      seq: ++this.seq, senderId: actor.actorId, body: text,
      moderationFlag: hasTerm(text, SUSPICIOUS_TERMS) };
    thread.messages.push(msg);
    this.#audit(actor, "classified.message_sent", rec.slug,
      msg.moderationFlag ? "flagged" : "ok");
    return this.#messageView(rec, thread, msg);
  }
  listMessages(actor, slug, buyerId = null) {
    this.#actor(actor);
    const rec = this.#ad(actor, slug);
    const isSeller = rec.sellerId === actor.actorId;
    let thread;
    if (isSeller) {
      thread = typeof buyerId === "string"
        ? rec.threads.get(buyerId) : undefined;
      if (!thread) fail("NOT_FOUND", 404);
    } else if (this.#isModerator(actor)) {
      // মডারেটর বার্তা পড়ে শুধু খোলা রিপোর্ট থাকলে।
      const open = [...rec.reports.values()]
        .some((r) => r.reviewStatus === "open");
      thread = typeof buyerId === "string"
        ? rec.threads.get(buyerId) : undefined;
      if (!open || !thread) fail("NOT_FOUND", 404);
    } else {
      thread = rec.threads.get(actor.actorId);
      if (!thread) fail("NOT_FOUND", 404);
    }
    return { adSlug: rec.slug, buyerId: thread.buyerId,
      blocked: thread.blocked,
      messages: thread.messages.map((m) =>
        this.#messageView(rec, thread, m)),
      total: thread.messages.length, auditChain: false };
  }
  // thread বন্ধ করা নিরাপত্তার পথ: বন্ধ অবস্থাতেও চলে।
  blockThread(actor, slug, body = {}) {
    this.#actor(actor);
    this.#body(body, ["buyerId", "reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.#ad(actor, slug);
    const buyerId = rec.sellerId === actor.actorId
      ? body.buyerId : actor.actorId;
    const thread = typeof buyerId === "string"
      ? rec.threads.get(buyerId) : undefined;
    if (!thread) fail("NOT_FOUND", 404);
    if (thread.blocked)
      return { adSlug: rec.slug, buyerId, blocked: true,
        alreadyBlocked: true, auditChain: false };
    thread.blocked = true;
    this.#audit(actor, "classified.thread_blocked", rec.slug);
    return { adSlug: rec.slug, buyerId, blocked: true,
      alreadyBlocked: false, auditChain: false };
  }

  // ---- রিপোর্ট: সন্দেহজনক বিজ্ঞাপন, মডারেটর পর্যালোচনা ----
  #reportView(actor, rec, report) {
    return { reportId: report.reportId, adSlug: rec.slug,
      reasonKind: report.reasonKind,
      note: this.#isModerator(actor) ? report.note : null,
      reporterId: this.#isModerator(actor) ? report.reporterId : null,
      reviewStatus: report.reviewStatus,
      revision: report.revision, auditChain: false };
  }
  reportAd(actor, slug, body = {}) {
    this.#actor(actor);
    this.#body(body, ["reasonKind", "note"]);
    this.#writable();
    const rec = this.#ad(actor, slug);
    if (rec.sellerId === actor.actorId) fail("SELF_REPORT", 403);
    if (rec.status !== "published") fail("NOT_FOUND", 404);
    if (!REPORT_REASONS.includes(body.reasonKind))
      fail("VALIDATION");
    const note = this.#plain(body.note, 3, 1000);
    for (const other of rec.reports.values())
      if (other.reporterId === actor.actorId
        && other.reviewStatus === "open")
        return { ...this.#reportView(actor, rec, other),
          alreadyReported: true };
    if (rec.reports.size >= this.maxReportsPerAd)
      fail("LIMIT_REACHED", 409);
    const report = { reportId: `r-${++this.reportSeq}`,
      seq: ++this.seq, reporterId: actor.actorId,
      reasonKind: body.reasonKind, note,
      reviewStatus: "open", revision: 1 };
    rec.reports.set(report.reportId, report);
    this.#audit(actor, "classified.ad_reported", rec.slug);
    return { ...this.#reportView(actor, rec, report),
      alreadyReported: false };
  }
  listReports(actor, slug) {
    this.#role(actor, "tenant_admin", "editor");
    const rec = this.#ad(actor, slug);
    const reports = [...rec.reports.values()]
      .map((r) => this.#reportView(actor, rec, r));
    return { adSlug: rec.slug, reports, total: reports.length,
      auditChain: false };
  }
  // পর্যালোচনা নিরাপত্তার পথ: বন্ধ অবস্থাতেও চলে। uphold হলে
  // বিজ্ঞাপন স্থগিত; dismiss হলে প্রকাশিতই থাকে।
  reviewReport(actor, slug, reportId, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["decision", "reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    if (!["uphold", "dismiss"].includes(body.decision))
      fail("VALIDATION");
    const rec = this.#ad(actor, slug);
    if (rec.sellerId === actor.actorId) fail("SELF_REVIEW", 403);
    const report = typeof reportId === "string"
      ? rec.reports.get(reportId) : undefined;
    if (!report) fail("NOT_FOUND", 404);
    if (report.reviewStatus !== "open") fail("INVALID_STATE", 409);
    report.reviewStatus = body.decision === "uphold"
      ? "upheld" : "dismissed";
    report.revision++;
    if (body.decision === "uphold"
      && !["withdrawn", "closed"].includes(rec.status)) {
      rec.status = "suspended"; rec.processingStatus = "suspended";
      rec.featuredStatus = "none"; rec.revision++;
    }
    this.#audit(actor, "classified.report_reviewed", rec.slug,
      body.decision);
    return { ...this.#reportView(actor, rec, report),
      adStatus: rec.status };
  }

  async screenData(actor, slug = null) {
    this.#actor(actor);
    const list = this.listAds(actor);
    const ad = slug ? this.getAd(actor, slug)
      : (list.ads[0] ? this.getAd(actor, list.ads[0].slug) : null);
    return { role: actor.role, actorId: actor.actorId,
      ads: list.ads, ad, categories: list.categories,
      writesFrozen: this.#frozen(),
      moderationPortBound: this.moderationPortBound(),
      paymentPortBound: this.paymentPortBound(),
      auditChain: false };
  }
  auditTrail(actor) {
    this.#role(actor, "tenant_admin");
    return { entries: structuredClone(this.audit)
      .filter((e) => e.tenantId === actor.tenantId),
    total: this.audit.filter((e) => e.tenantId === actor.tenantId)
      .length,
    auditDropped: this.auditDropped, auditChain: false };
  }
  stats(actor) {
    this.#role(actor, "tenant_admin");
    const own = [...this.ads.values()]
      .filter((a) => a.tenantId === actor.tenantId);
    const byStatus = {};
    for (const s of AD_STATES) byStatus[s] = 0;
    const byKind = {};
    for (const k of LISTING_KINDS) byKind[k] = 0;
    for (const a of own) { byStatus[a.status]++; byKind[a.listingKind]++; }
    const reports = own.flatMap((a) => [...a.reports.values()]);
    return { ads: own.length, byStatus, byKind,
      publishedAds: byStatus.published,
      pendingModerationAds: byStatus.pending_moderation,
      featuredActiveAds: own.filter((a) =>
        a.featuredStatus === "active").length,
      featuredPendingAds: own.filter((a) =>
        a.featuredStatus.startsWith("pending")).length,
      openReports: reports.filter((r) =>
        r.reviewStatus === "open").length,
      flaggedMessages: own.flatMap((a) =>
        [...a.threads.values()].flatMap((t) => t.messages))
        .filter((m) => m.moderationFlag).length,
      // মালিকের বন্ধ-ঘোষণা বিক্রি নয়; যাচাইকৃত বিক্রি ০।
      ownerReportedClosures: own.filter((a) =>
        a.closureKind === "owner_reported_sold").length,
      verifiedSales: 0,
      moderationPortBound: this.moderationPortBound(),
      paymentPortBound: this.paymentPortBound(),
      writesFrozen: this.#frozen(), auditChain: false,
      customers: 0, revenue: 0, pilot: 0 };
  }
}
