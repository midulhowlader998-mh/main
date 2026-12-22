// ধাপ ৯৫১–৯৫৫ নিলাম মূল প্রবাহ। স্মৃতিভিত্তিক রেফারেন্স সেবা:
// উৎপাদনে Map-এর জায়গায় টেবিল বসবে, অবস্থা-যন্ত্র ও অনুমতির
// নিয়মই চুক্তি। Midul-এর সংশোধন (খণ্ডের digital-only বাতিল):
// শারীরিক পণ্যের নিলামও চলবে, ডিজিটাল পণ্যেরও; digital-only
// বাধা এখানে নেই। জুয়া/বাজি নিলাম নয় — নিষিদ্ধ তালিকায়।
// সৎ সীমা: moderationPort অসংযুক্ত হলে নিলাম
// pending_moderation, খোলা নয়। escrowPort অসংযুক্ত হলে দর
// pending_escrow, held:false, সর্বোচ্চ দরে গোনা হয় না — ভুয়া
// দর নয়। paymentPort অসংযুক্ত হলে বিজয়ীর পরিশোধ pending,
// paid:false — ভুয়া paid/held নয়। হস্তান্তর যাচাই হয় না:
// বিজয়ীর প্রাপ্তি-ঘোষণা winner-reported, handoverVerified
// সবসময় false। সুনাম-স্কোর ক্ষেত্রই নেই। অন্য ভাড়াটের নিলাম
// কখনো দেখা যায় না (NOT_FOUND)। তারিখ/সময় কোথাও নেই:
// মেয়াদ লেবেল (days_1/3/7/14), বন্ধ হোস্টের sweep-ডাকে,
// দরের ক্রম seq দিয়ে।
import { createHash } from "node:crypto";
import { fail } from "./errors.js";

// ভূমিকা শুধু ভাড়াটে-সদস্যপদ থেকে। কর্মী ভূমিকা (staff/
// super_admin/qa/verifier ইত্যাদি) staffGrant থাকলেও denied।
// বিক্রেতা/দরদাতা = যেকোনো সদস্য, বিজয়ী অবস্থা থেকে
// নির্ধারিত, মডারেটর = editor/tenant_admin।
export const AUCTION_ROLES = Object.freeze([
  "tenant_admin", "editor", "member",
]);
export const ITEM_KINDS = Object.freeze(["physical", "digital"]);
export const AUCTION_STATES = Object.freeze([
  "draft", "pending_moderation", "open", "closed", "settled",
  "rejected", "suspended", "withdrawn", "cancelled",
]);
export const BID_STATES = Object.freeze([
  "pending_escrow", "leading", "outbid", "won", "lost", "void",
]);
export const CURRENCIES = Object.freeze(["BDT", "USD", "EUR", "GBP"]);
export const CONDITIONS = Object.freeze([
  "new", "used", "refurbished",
]);
export const DELIVERY_KINDS = Object.freeze([
  "pickup", "seller_delivery", "courier", "digital_delivery",
]);
export const WINDOW_LABELS = Object.freeze([
  "days_1", "days_3", "days_7", "days_14",
]);
export const AUDIENCE_CLASSES = Object.freeze([
  "general", "child_directed",
]);
export const DISPUTE_REASONS = Object.freeze([
  "shill_bidding", "fake_item", "non_payment", "non_delivery",
  "prohibited_item", "child_safety", "other",
]);
export const DEPOSIT_RATE_PERCENT = 10; // জামানত দরের ১০%, সার্ভার-হিসাব।
// শ্রেণি বীজ-তালিকা: শারীরিক ও ডিজিটাল দুটোই। নিষিদ্ধ শ্রেণি
// এই তালিকায় নেই এবং তৈরি করাও যায় না (নিচে নাম-যাচাই)।
export const CATEGORIES = Object.freeze([
  { slug: "electronics", nameBn: "ইলেকট্রনিক্স", nameEn: "Electronics", kinds: ["physical"] },
  { slug: "home-and-living", nameBn: "বাসা ও আসবাব", nameEn: "Home and living", kinds: ["physical"] },
  { slug: "fashion", nameBn: "পোশাক ও ফ্যাশন", nameEn: "Fashion", kinds: ["physical"] },
  { slug: "books-and-media", nameBn: "বই ও মিডিয়া", nameEn: "Books and media", kinds: ["physical", "digital"] },
  { slug: "collectibles", nameBn: "সংগ্রহযোগ্য জিনিস", nameEn: "Collectibles", kinds: ["physical"] },
  { slug: "vehicles", nameBn: "যানবাহন", nameEn: "Vehicles", kinds: ["physical"] },
  { slug: "kids-items", nameBn: "শিশুদের জিনিস", nameEn: "Kids items", kinds: ["physical"] },
  { slug: "digital-goods", nameBn: "ডিজিটাল পণ্য", nameEn: "Digital goods", kinds: ["digital"] },
  { slug: "software-and-courses", nameBn: "সফটওয়্যার ও কোর্স", nameEn: "Software and courses", kinds: ["digital"] },
  { slug: "domains-and-sites", nameBn: "ডোমেইন ও সাইট", nameEn: "Domains and sites", kinds: ["digital"] },
].map((c) => Object.freeze({ ...c, kinds: Object.freeze(c.kinds) })));
// নিষিদ্ধ পণ্য/সেবা: শ্রেণির নাম ও নিলাম/বিরোধের লেখায় আটকায়।
// শব্দ-ছাঁকনি প্রমাণ নয় (ঘোষিত) — আসল দরজা moderationPort;
// পোর্ট অসংযুক্ত থাকলে কোনো নিলামই খোলে না।
const PROHIBITED_TERMS = [
  "weapon", "firearm", "gun for sale", "ammunition", "explosive",
  "cocaine", "heroin", "methamphetamine", "cannabis for sale",
  "counterfeit", "replica watch", "stolen phone", "hacked account",
  "sexual service", "escort service", "child sexual", "csam",
  "gambling account", "betting account", "betting odds",
  "exam answer leak", "fake certificate", "fake passport",
  "personal data for sale", "prescription medicine",
  "alcohol for sale", "tobacco for sale", "vape for sale",
  "endangered animal", "ivory for sale", "live animal for sale",
  "অস্ত্র বিক্রি", "মাদক বিক্রি", "নকল পণ্য", "চোরাই",
  "যৌন সেবা", "জুয়ার অ্যাকাউন্ট", "বাজি ধরা",
  "ভুয়া সার্টিফিকেট", "পরীক্ষার প্রশ্ন ফাঁস",
  "মদ বিক্রি", "তামাক বিক্রি",
];
const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "role", "staffGrant", "isAdmin", "superAdmin", "status", "state",
  "sellerId", "ownerId", "createdBy", "winnerId", "bidderId",
  "reviewedBy", "reporterId", "auctionId", "disputeId",
  "moderationRef", "paymentRef", "escrowRef", "paid", "held",
  "depositHeld", "depositStatus", "settlementStatus",
  "transferStatus", "handoverVerified", "currentHighestMinor",
  "highestBidMinor", "bidCount", "reserveMet", "reputationScore",
  "bidderScore", "score", "ranking", "popularity", "views",
  "viewCount", "auditChain", "writesEnabled", "killSwitch",
  "moderationPortBound", "escrowPortBound", "paymentPortBound",
  "revision", "seq", "contentDigest", "startPriceLabel",
  "amountLabel", "closesLabel", "finalAmountLabel",
  // সরাসরি যোগাযোগ, ঠিকানা ও অবস্থান কখনো গ্রহণ বা প্রকাশ নয়।
  "phone", "phoneNumber", "email", "whatsapp", "telegram",
  "contactInfo", "address", "exactAddress", "gps", "latitude",
  "longitude", "location", "bkashNumber", "paymentNumber",
  "bankAccount", "cardNumber",
  // শিশুর তথ্য কখনো নয়।
  "childName", "childAge", "childPhoto", "schoolName",
  "openedAt", "closedAt", "createdAt", "updatedAt", "closesAt",
  "placedAt", "paidAt"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SLUG_RE = /^[a-z][a-z0-9-]{2,127}$/;
const MARKUP_RE = /<[^>]*>|javascript:|on\w+\s*=|https?:\/\/|www\./i;
const SECRET_RE = /(password\s*[:=]|passwd\s*[:=]|api[_-]?key\s*[:=]|bearer\s+[A-Za-z0-9]|private[_-]?key|-----BEGIN|token\s*[:=])/i;
const CONTACT_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}|(?:\+?\d[\s-]?){10,}/;
const isText = (v, min, max) =>
  typeof v === "string" && v.trim().length >= min && v.length <= max
  && !/[\u0000-\u001f]/.test(v);
const isAmount = (v) =>
  Number.isInteger(v) && v >= 1 && v <= 100000000000;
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

export class AuctionService {
  // moderationPort: async ({tenantId, auctionSlug, contentDigest,
  // categorySlug, itemKind}) => {decision:"approved"|"rejected",
  // moderationRef, auctionSlug, contentDigest} — খোলার একমাত্র পথ।
  // escrowPort: async ({tenantId, auctionSlug, bidderId,
  // purpose:"bid_deposit_hold"|"bid_deposit_release", bidId,
  // amountMinor, currency, idempotencyKey}) => {held:true|
  // released:true, escrowRef, auctionSlug, bidderId, amountMinor,
  // currency} — held/released-এর একমাত্র পথ।
  // paymentPort: async ({tenantId, auctionSlug, winnerId,
  // purpose:"auction_settlement", amountMinor, currency,
  // idempotencyKey}) => {paid:true, paymentRef, auctionSlug,
  // winnerId, amountMinor, currency} — paid-এর একমাত্র পথ।
  constructor({ writesEnabled = true, killSwitch = null,
    moderationPort = null, escrowPort = null, paymentPort = null,
    portTimeoutMs = 5000, maxAuctionsPerSeller = 50,
    maxBidsPerAuction = 1000, maxDisputesPerAuction = 100,
    maxAuditRows = 5000 } = {}) {
    this.writesEnabled = writesEnabled;
    this.killSwitch = killSwitch;
    this.moderationPort = moderationPort;
    this.escrowPort = escrowPort;
    this.paymentPort = paymentPort;
    this.portTimeoutMs = portTimeoutMs;
    this.maxAuctionsPerSeller = maxAuctionsPerSeller;
    this.maxBidsPerAuction = maxBidsPerAuction;
    this.maxDisputesPerAuction = maxDisputesPerAuction;
    this.maxAuditRows = maxAuditRows;
    this.auctions = new Map(); // `${tenantId}\0${slug}` -> record
    this.audit = []; this.auditDropped = 0; this.seq = 0;
    this.bidSeq = 0; this.disputeSeq = 0;
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !AUCTION_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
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
      try { return this.killSwitch.isEnabled("auction") === false; }
      catch { return true; }
    }
    return false;
  }
  #writable() { if (this.#frozen()) fail("MODULE_DISABLED", 503); }
  isFrozen() { return this.#frozen(); }
  moderationPortBound() {
    return typeof this.moderationPort === "function";
  }
  escrowPortBound() { return typeof this.escrowPort === "function"; }
  paymentPortBound() { return typeof this.paymentPort === "function"; }
  #audit(actor, action, targetId, outcome = "ok") {
    // অডিটে শুধু কাজ ও লক্ষ্য-চাবি; নিলাম/দরের মান নয়।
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
    if (CONTACT_RE.test(value)) fail("CONTACT_NOT_ALLOWED", 422);
    if (hasTerm(value, PROHIBITED_TERMS))
      fail("PROHIBITED_CONTENT", 422);
    return value.trim();
  }
  #isModerator(actor) {
    return actor.role === "tenant_admin" || actor.role === "editor";
  }
  #auction(actor, slug) {
    const rec = typeof slug === "string"
      ? this.auctions.get(`${actor.tenantId}\0${slug}`) : undefined;
    if (!rec) fail("NOT_FOUND", 404);
    return rec;
  }
  #privileged(actor, rec) {
    return this.#isModerator(actor) || rec.sellerId === actor.actorId;
  }
  #canView(actor, rec) {
    if (this.#privileged(actor, rec)) return true;
    return ["open", "closed", "settled"].includes(rec.status);
  }
  #visibleAuction(actor, slug) {
    const rec = this.#auction(actor, slug);
    if (!this.#canView(actor, rec)) fail("NOT_FOUND", 404);
    return rec;
  }
  #ownAuction(actor, slug) {
    const rec = this.#auction(actor, slug);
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
  // নিলামের শর্ত: ধরন, শ্রেণি, শুরুর দর/reserve/বৃদ্ধি, সরবরাহ,
  // শিশু সুরক্ষা। খোলার পর শর্ত বদলায় না (updateAuction দেখুন)।
  #definition(body, existing = null) {
    const pick = (f, fallback) => body[f] !== undefined
      ? body[f] : (existing?.[f] ?? fallback);
    const itemKind = pick("itemKind", null);
    const category = this.#category(pick("categorySlug", null));
    if (!ITEM_KINDS.includes(itemKind)
      || !category.kinds.includes(itemKind)) fail("VALIDATION");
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
    const currency = pick("currency", "BDT");
    const startPriceMinor = pick("startPriceMinor", null);
    const reservePriceMinor = pick("reservePriceMinor", null);
    const minIncrementMinor = pick("minIncrementMinor", null);
    if (!CURRENCIES.includes(currency)
      || !isAmount(startPriceMinor) || !isAmount(minIncrementMinor)
      || (reservePriceMinor !== null
        && (!isAmount(reservePriceMinor)
          || reservePriceMinor < startPriceMinor)))
      fail("PRICE_MISLEADING", 422);
    const condition = pick("condition", null);
    if (itemKind === "physical") {
      if (!CONDITIONS.includes(condition)) fail("VALIDATION");
    } else if (condition !== null) fail("VALIDATION");
    const deliveryKind = pick("deliveryKind", null);
    const allowedDelivery = itemKind === "physical"
      ? ["pickup", "seller_delivery", "courier"]
      : ["digital_delivery"];
    if (!DELIVERY_KINDS.includes(deliveryKind)
      || !allowedDelivery.includes(deliveryKind)) fail("VALIDATION");
    const windowLabel = pick("windowLabel", "days_7");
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
    if (itemKind === "physical" && (!areaBn || !areaEn))
      fail("VALIDATION");
    return { itemKind, categorySlug: category.slug,
      audienceClass, safeguardingNoteBn, safeguardingNoteEn,
      startPriceMinor, reservePriceMinor, minIncrementMinor,
      currency, condition, deliveryKind, windowLabel,
      areaBn, areaEn };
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
  #contentDigest(rec) {
    return digest({ slug: rec.slug, itemKind: rec.itemKind,
      categorySlug: rec.categorySlug, titleBn: rec.titleBn,
      titleEn: rec.titleEn, descriptionBn: rec.descriptionBn,
      descriptionEn: rec.descriptionEn,
      startPriceMinor: rec.startPriceMinor,
      reservePriceMinor: rec.reservePriceMinor,
      minIncrementMinor: rec.minIncrementMinor,
      currency: rec.currency, condition: rec.condition,
      deliveryKind: rec.deliveryKind,
      audienceClass: rec.audienceClass, areaBn: rec.areaBn,
      areaEn: rec.areaEn });
  }
  // সক্রিয় দর = জামানত আটকানো দর; pending_escrow গোনা হয় না।
  #activeBids(rec) {
    return [...rec.bids.values()]
      .filter((b) => ["leading", "outbid", "won", "lost"]
        .includes(b.status))
      .sort((x, y) => x.seq - y.seq);
  }
  #leadingBid(rec) {
    return [...rec.bids.values()]
      .find((b) => b.status === "leading") ?? null;
  }
  #highestMinor(rec) {
    const active = this.#activeBids(rec);
    return active.length
      ? Math.max(...active.map((b) => b.amountMinor)) : null;
  }
  #alias(rec, bidderId) {
    return `bidder-${digest(
      `${rec.tenantId}\0${rec.slug}\0${bidderId}`).slice(0, 8)}`;
  }
  #bidView(actor, rec, bid) {
    const mine = bid.bidderId === actor.actorId;
    const winnerRevealed = rec.outcome?.winnerBidId === bid.bidId
      && ["closed", "settled"].includes(rec.status)
      && (mine || rec.sellerId === actor.actorId
        || this.#isModerator(actor));
    return {
      bidId: bid.bidId, auctionSlug: rec.slug, seq: bid.seq,
      amountMinor: bid.amountMinor, currency: rec.currency,
      depositMinor: bid.depositMinor,
      depositStatus: bid.depositStatus,
      held: bid.depositStatus === "held",
      status: bid.status,
      bidderAlias: this.#alias(rec, bid.bidderId),
      // পরিচয় শুধু নিজের, মডারেটরের, আর বন্ধের পর বিজয়ীরটা
      // বিক্রেতার কাছে; অন্য দরদাতার পরিচয় কখনো নয়।
      bidderId: (mine || this.#isModerator(actor) || winnerRevealed)
        ? bid.bidderId : null,
      isMine: mine, isLeading: bid.status === "leading",
      auditChain: false,
    };
  }
  #auctionView(actor, rec) {
    const privileged = this.#privileged(actor, rec);
    const cat = CATEGORIES.find((c) => c.slug === rec.categorySlug);
    const highest = this.#highestMinor(rec);
    const outcome = rec.outcome;
    const winnerVisible = outcome?.winnerId
      && ["closed", "settled"].includes(rec.status)
      && (outcome.winnerId === actor.actorId || privileged);
    return {
      slug: rec.slug, seq: rec.seq, status: rec.status,
      processingStatus: rec.processingStatus,
      itemKind: rec.itemKind,
      categorySlug: rec.categorySlug,
      categoryNameBn: cat.nameBn, categoryNameEn: cat.nameEn,
      audienceClass: rec.audienceClass,
      titleBn: rec.titleBn, titleEn: rec.titleEn,
      descriptionBn: rec.descriptionBn,
      descriptionEn: rec.descriptionEn,
      safeguardingNoteBn: rec.safeguardingNoteBn,
      safeguardingNoteEn: rec.safeguardingNoteEn,
      startPriceMinor: rec.startPriceMinor,
      // reserve পরিমাণ শুধু বিক্রেতা/মডারেটর; বাকিদের reserveMet।
      reservePriceMinor: privileged ? rec.reservePriceMinor : null,
      hasReserve: rec.reservePriceMinor !== null,
      reserveMet: rec.reservePriceMinor === null ? null
        : (highest !== null && highest >= rec.reservePriceMinor),
      minIncrementMinor: rec.minIncrementMinor,
      currency: rec.currency, condition: rec.condition,
      deliveryKind: rec.deliveryKind, windowLabel: rec.windowLabel,
      areaBn: rec.areaBn, areaEn: rec.areaEn,
      sellerId: privileged ? rec.sellerId : null,
      publicVisible: ["open", "closed", "settled"]
        .includes(rec.status),
      currentHighestMinor: highest,
      nextMinimumBidMinor: rec.status === "open"
        ? (highest === null ? rec.startPriceMinor
          : highest + rec.minIncrementMinor) : null,
      activeBidCount: this.#activeBids(rec).length,
      pendingBidCount: privileged
        ? [...rec.bids.values()]
          .filter((b) => b.status === "pending_escrow").length
        : null,
      leadingBidderAlias: this.#leadingBid(rec)
        ? this.#alias(rec, this.#leadingBid(rec).bidderId) : null,
      winnerId: winnerVisible ? outcome.winnerId : null,
      winnerAlias: outcome?.winnerId
        ? this.#alias(rec, outcome.winnerId) : null,
      finalAmountMinor: outcome?.finalAmountMinor ?? null,
      settlementStatus: outcome?.settlementStatus ?? "none",
      paid: rec.status === "settled",
      transferStatus: rec.transferStatus,
      handoverVerified: false,
      openDisputeCount: this.#isModerator(actor)
        ? [...rec.disputes.values()]
          .filter((d) => d.reviewStatus === "open").length : null,
      moderationPortBound: this.moderationPortBound(),
      escrowPortBound: this.escrowPortBound(),
      paymentPortBound: this.paymentPortBound(),
      revision: rec.revision, auditChain: false,
    };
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

  // ---- নিলাম: খসড়া, খোলা-পর্যালোচনা, সম্পাদনা ----
  createAuction(actor, body = {}) {
    this.#actor(actor);
    this.#body(body, ["slug", "itemKind", "categorySlug",
      "audienceClass", "safeguardingNoteBn", "safeguardingNoteEn",
      "titleBn", "titleEn", "descriptionBn", "descriptionEn",
      "startPriceMinor", "reservePriceMinor", "minIncrementMinor",
      "currency", "condition", "deliveryKind", "windowLabel",
      "areaBn", "areaEn", "sellerAttestsAdult",
      "sellerAttestsOwnership",
      "sellerAttestsNotCounterfeitOrStolen"]);
    this.#writable();
    if (!SLUG_RE.test(body.slug ?? "")) fail("VALIDATION");
    if (body.sellerAttestsAdult !== true
      || body.sellerAttestsOwnership !== true
      || body.sellerAttestsNotCounterfeitOrStolen !== true)
      fail("ATTESTATION_REQUIRED", 422);
    const def = this.#definition(body);
    const text = this.#text(body);
    const key = `${actor.tenantId}\0${body.slug}`;
    const existing = this.auctions.get(key);
    if (existing) {
      const same = existing.sellerId === actor.actorId
        && digest({ ...text, ...def }) === digest({
          titleBn: existing.titleBn, titleEn: existing.titleEn,
          descriptionBn: existing.descriptionBn,
          descriptionEn: existing.descriptionEn,
          itemKind: existing.itemKind,
          categorySlug: existing.categorySlug,
          audienceClass: existing.audienceClass,
          safeguardingNoteBn: existing.safeguardingNoteBn,
          safeguardingNoteEn: existing.safeguardingNoteEn,
          startPriceMinor: existing.startPriceMinor,
          reservePriceMinor: existing.reservePriceMinor,
          minIncrementMinor: existing.minIncrementMinor,
          currency: existing.currency,
          condition: existing.condition,
          deliveryKind: existing.deliveryKind,
          windowLabel: existing.windowLabel,
          areaBn: existing.areaBn, areaEn: existing.areaEn });
      if (!same) fail("SLUG_EXISTS", 409);
      return { ...this.#auctionView(actor, existing),
        alreadyExists: true };
    }
    // একই নিলাম বারবার: সক্রিয় একই শিরোনাম+শ্রেণি আটকায়।
    const activeStates = ["draft", "pending_moderation", "open"];
    for (const other of this.auctions.values()) {
      if (other.tenantId !== actor.tenantId
        || other.sellerId !== actor.actorId
        || !activeStates.includes(other.status)) continue;
      if (other.categorySlug === def.categorySlug
        && normalize(other.titleBn) === normalize(text.titleBn)
        && normalize(other.titleEn) === normalize(text.titleEn))
        fail("DUPLICATE_AUCTION", 409);
    }
    const mine = [...this.auctions.values()].filter((a) =>
      a.tenantId === actor.tenantId
      && a.sellerId === actor.actorId
      && activeStates.includes(a.status)).length;
    if (mine >= this.maxAuctionsPerSeller) fail("LIMIT_REACHED", 409);
    const rec = { tenantId: actor.tenantId, slug: body.slug,
      seq: ++this.seq, sellerId: actor.actorId, ...text, ...def,
      status: "draft", processingStatus: "draft",
      moderationRef: null, contentDigest: null,
      outcome: null, transferStatus: "not_started",
      revision: 1, bids: new Map(), disputes: new Map() };
    rec.contentDigest = this.#contentDigest(rec);
    this.auctions.set(key, rec);
    this.#audit(actor, "auction.created", rec.slug);
    return { ...this.#auctionView(actor, rec), alreadyExists: false };
  }
  listAuctions(actor, query = {}) {
    this.#actor(actor);
    const { categorySlug = null, itemKind = null,
      mine = false } = query ?? {};
    if (categorySlug !== null) this.#category(categorySlug);
    if (itemKind !== null && !ITEM_KINDS.includes(itemKind))
      fail("VALIDATION");
    const visible = [...this.auctions.values()]
      .filter((a) => a.tenantId === actor.tenantId
        && (mine ? a.sellerId === actor.actorId
          : this.#canView(actor, a))
        && (categorySlug === null || a.categorySlug === categorySlug)
        && (itemKind === null || a.itemKind === itemKind))
      // নতুন ক্রমে; ভুয়া জনপ্রিয়তা/র‍্যাংকিং নেই।
      .sort((x, y) => y.seq - x.seq);
    return { auctions: visible.map((a) => this.#auctionView(actor, a)),
      total: visible.length,
      categories: CATEGORIES.map((c) => ({ slug: c.slug,
        nameBn: c.nameBn, nameEn: c.nameEn, kinds: [...c.kinds] })),
      moderationPortBound: this.moderationPortBound(),
      escrowPortBound: this.escrowPortBound(),
      paymentPortBound: this.paymentPortBound(),
      auditChain: false };
  }
  getAuction(actor, slug) {
    this.#actor(actor);
    return this.#auctionView(actor, this.#visibleAuction(actor, slug));
  }
  updateAuction(actor, slug, body = {}) {
    this.#actor(actor);
    this.#body(body, ["itemKind", "categorySlug",
      "audienceClass", "safeguardingNoteBn", "safeguardingNoteEn",
      "titleBn", "titleEn", "descriptionBn", "descriptionEn",
      "startPriceMinor", "reservePriceMinor", "minIncrementMinor",
      "currency", "condition", "deliveryKind", "windowLabel",
      "areaBn", "areaEn", "expectedRevision"]);
    this.#writable();
    const rec = this.#ownAuction(actor, slug);
    // খোলা/বন্ধ নিলামের শর্ত বদলায় না: দরদাতার চুক্তি অক্ষত।
    if (!["draft", "pending_moderation", "rejected"]
      .includes(rec.status)) fail("INVALID_STATE", 409);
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
    Object.assign(rec, text, def);
    rec.contentDigest = this.#contentDigest(rec);
    rec.revision++;
    if (rec.status !== "draft") {
      // বদলালে আবার খসড়া: পুরোনো পর্যালোচনা নতুন রূপের প্রমাণ নয়।
      rec.status = "draft"; rec.processingStatus = "draft";
      rec.moderationRef = null;
    }
    this.#audit(actor, "auction.updated", rec.slug);
    return this.#auctionView(actor, rec);
  }
  // খোলার একমাত্র পথ moderationPort। অসংযুক্ত/অস্বীকার/ব্যর্থ/
  // অমিল হলে pending_moderation; স্পষ্ট প্রত্যাখ্যানে rejected।
  async submitAuction(actor, slug, body = {}) {
    this.#actor(actor);
    this.#body(body, ["expectedRevision"]);
    this.#writable();
    const rec = this.#ownAuction(actor, slug);
    if (!["draft", "pending_moderation", "rejected"]
      .includes(rec.status)) fail("INVALID_STATE", 409);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    rec.status = "pending_moderation";
    rec.processingStatus = "pending_moderation";
    rec.revision++;
    if (!this.moderationPortBound()) {
      rec.processingStatus = "pending_port_unbound";
      this.#audit(actor, "auction.submitted", rec.slug, "pending");
      return { ...this.#auctionView(actor, rec), open: false };
    }
    const verdict = await this.#callPort(this.moderationPort,
      { tenantId: rec.tenantId, auctionSlug: rec.slug,
        contentDigest: rec.contentDigest,
        categorySlug: rec.categorySlug, itemKind: rec.itemKind },
      (r) => {
        if (r && r.decision === "rejected")
          return { ok: false, reason: "moderation_rejected" };
        if (!r || r.decision !== "approved")
          return { ok: false, reason: "port_declined" };
        if ((r.auctionSlug !== undefined && r.auctionSlug !== rec.slug)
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
        this.#audit(actor, "auction.rejected", rec.slug, "rejected");
      } else {
        rec.processingStatus = `pending_${verdict.reason}`;
        this.#audit(actor, "auction.submitted", rec.slug, "pending");
      }
      return { ...this.#auctionView(actor, rec), open: false };
    }
    rec.moderationRef = verdict.ref;
    rec.status = "open"; rec.processingStatus = "open";
    this.#audit(actor, "auction.opened", rec.slug);
    return { ...this.#auctionView(actor, rec), open: true };
  }

  // ---- জামানত: escrowPort নিশ্চিত না করলে held/released নয় ----
  async #escrowHold(rec, bid) {
    if (!this.escrowPortBound()) {
      bid.depositStatus = "not_held";
      return { ok: false, reason: "port_unbound" };
    }
    const verdict = await this.#callPort(this.escrowPort,
      { tenantId: rec.tenantId, auctionSlug: rec.slug,
        bidderId: bid.bidderId, purpose: "bid_deposit_hold",
        bidId: bid.bidId, amountMinor: bid.depositMinor,
        currency: rec.currency,
        idempotencyKey: bid.idempotencyKey },
      (r) => {
        if (!r || r.held !== true)
          return { ok: false, reason: "port_declined" };
        if ((r.auctionSlug !== undefined && r.auctionSlug !== rec.slug)
          || (r.bidderId !== undefined && r.bidderId !== bid.bidderId)
          || r.amountMinor !== bid.depositMinor
          || r.currency !== rec.currency
          || typeof r.escrowRef !== "string"
          || r.escrowRef.trim().length < 3)
          return { ok: false, reason: "port_mismatch" };
        return { ok: true, ref: r.escrowRef.slice(0, 255) };
      });
    if (!verdict.ok) {
      bid.depositStatus = "not_held";
      return verdict;
    }
    bid.escrowRef = verdict.ref;
    bid.depositStatus = "held";
    return { ok: true };
  }
  async #escrowRelease(rec, bid) {
    if (bid.depositStatus === "released") return { ok: true };
    if (bid.depositStatus === "not_held") return { ok: true };
    // ছাড়ার চেষ্টা ব্যর্থ/অসংযুক্ত হলে release_pending: ফেরত
    // বলে দাবি নয়, আবার চেষ্টা করা যায়।
    bid.depositStatus = "release_pending";
    if (!this.escrowPortBound())
      return { ok: false, reason: "port_unbound" };
    const verdict = await this.#callPort(this.escrowPort,
      { tenantId: rec.tenantId, auctionSlug: rec.slug,
        bidderId: bid.bidderId, purpose: "bid_deposit_release",
        bidId: bid.bidId, amountMinor: bid.depositMinor,
        currency: rec.currency, escrowRef: bid.escrowRef,
        idempotencyKey: `${bid.idempotencyKey}:release` },
      (r) => {
        if (!r || r.released !== true)
          return { ok: false, reason: "port_declined" };
        if ((r.auctionSlug !== undefined && r.auctionSlug !== rec.slug)
          || (r.bidderId !== undefined && r.bidderId !== bid.bidderId)
          || r.amountMinor !== bid.depositMinor
          || r.currency !== rec.currency
          || typeof r.escrowRef !== "string"
          || r.escrowRef.trim().length < 3)
          return { ok: false, reason: "port_mismatch" };
        return { ok: true, ref: r.escrowRef.slice(0, 255) };
      });
    if (!verdict.ok) return verdict;
    bid.depositStatus = "released";
    return { ok: true };
  }
  // জামানত-ছাড় আবার চেষ্টা: নিজের দর বা মডারেটর। বন্ধ
  // অবস্থাতেও চলে (নিরাপত্তার পথ)।
  async retryDepositRelease(actor, slug, body = {}) {
    this.#actor(actor);
    this.#body(body, ["bidId"]);
    const rec = this.#visibleAuction(actor, slug);
    const bid = typeof body.bidId === "string"
      ? rec.bids.get(body.bidId) : undefined;
    if (!bid || (bid.bidderId !== actor.actorId
      && !this.#isModerator(actor))) fail("NOT_FOUND", 404);
    if (bid.status === "leading"
      || (bid.status === "won" && rec.status !== "settled"))
      fail("INVALID_STATE", 409);
    const result = await this.#escrowRelease(rec, bid);
    this.#audit(actor, "auction.deposit_release", rec.slug,
      result.ok ? "ok" : "pending");
    return { ...this.#bidView(actor, rec, bid),
      released: bid.depositStatus === "released" };
  }

  // ---- দর: খাতা অপরিবর্তনীয়, ভুয়া দর নয় ----
  async placeBid(actor, slug, body = {}) {
    this.#actor(actor);
    this.#body(body, ["amountMinor", "idempotencyKey",
      "bidderAttestsAdult", "bidderAttestsBinding",
      "guardianAttested", "confirmHighBid"]);
    this.#writable();
    const rec = this.#auction(actor, slug);
    if (!this.#canView(actor, rec)) fail("NOT_FOUND", 404);
    if (rec.status !== "open") fail("AUCTION_NOT_OPEN", 409);
    if (rec.sellerId === actor.actorId) fail("SELF_BID", 403);
    if (!isAmount(body.amountMinor)
      || !ID_RE.test(body.idempotencyKey ?? ""))
      fail("PRICE_MISLEADING", 422);
    if (body.bidderAttestsAdult !== true
      || body.bidderAttestsBinding !== true)
      fail("ATTESTATION_REQUIRED", 422);
    if (rec.audienceClass === "child_directed"
      && body.guardianAttested !== true) fail("CHILD_SAFETY", 422);
    // একই চাবি: একই পরিমাণ হলে মূল দর (pending হলে আবার
    // জামানত-চেষ্টা), ভিন্ন পরিমাণ হলে সংঘাত।
    let bid = [...rec.bids.values()].find((b) =>
      b.bidderId === actor.actorId
      && b.idempotencyKey === body.idempotencyKey);
    if (bid && bid.amountMinor !== body.amountMinor)
      fail("REVISION_CONFLICT", 409);
    if (bid && bid.status !== "pending_escrow")
      return { ...this.#bidView(actor, rec, bid),
        alreadyPlaced: true,
        currentHighestMinor: this.#highestMinor(rec) };
    const leading = this.#leadingBid(rec);
    if (leading && leading.bidderId === actor.actorId)
      fail("SELF_BID", 403);
    const highest = this.#highestMinor(rec);
    const minimum = highest === null ? rec.startPriceMinor
      : highest + rec.minIncrementMinor;
    // সমান দরও আটকায়: আগের দরই এগিয়ে থাকে।
    if (body.amountMinor < minimum) fail("BID_TOO_LOW", 422);
    const base = Math.max(rec.startPriceMinor, highest ?? 0);
    if (body.amountMinor > base * 20
      && body.confirmHighBid !== true)
      fail("BID_CONFIRM_REQUIRED", 422);
    if (!bid) {
      if (rec.bids.size >= this.maxBidsPerAuction)
        fail("LIMIT_REACHED", 409);
      bid = { bidId: `b-${++this.bidSeq}`, seq: ++this.seq,
        bidderId: actor.actorId, amountMinor: body.amountMinor,
        depositMinor: Math.ceil(
          body.amountMinor * DEPOSIT_RATE_PERCENT / 100),
        depositStatus: "not_held", escrowRef: null,
        status: "pending_escrow",
        idempotencyKey: body.idempotencyKey };
      rec.bids.set(bid.bidId, bid);
    }
    const held = await this.#escrowHold(rec, bid);
    if (!held.ok) {
      // জামানত আটক হয়নি: দর pending, সর্বোচ্চ দরে গোনা নয়।
      this.#audit(actor, "auction.bid_pending", rec.slug, "pending");
      return { ...this.#bidView(actor, rec, bid),
        alreadyPlaced: false,
        currentHighestMinor: this.#highestMinor(rec) };
    }
    const previous = this.#leadingBid(rec);
    if (previous) previous.status = "outbid";
    bid.status = "leading";
    rec.revision++;
    this.#audit(actor, "auction.bid_placed", rec.slug);
    // ছাড়িয়ে যাওয়া দরদাতার জামানত ছাড়ার চেষ্টা; না হলে
    // release_pending থাকে, ফেরত বলে দাবি নয়।
    if (previous) await this.#escrowRelease(rec, previous);
    return { ...this.#bidView(actor, rec, bid),
      alreadyPlaced: false,
      currentHighestMinor: this.#highestMinor(rec) };
  }
  listBids(actor, slug) {
    this.#actor(actor);
    const rec = this.#visibleAuction(actor, slug);
    // প্রকাশ্য খাতায় শুধু সক্রিয় দর; নিজের pending দর নিজে
    // দেখে, মডারেটর সব দেখে। পরিচয় ছদ্ম-চিহ্নে।
    const bids = [...rec.bids.values()]
      .filter((b) => b.status !== "pending_escrow"
        || b.bidderId === actor.actorId
        || this.#isModerator(actor))
      .sort((x, y) => x.seq - y.seq);
    return { auctionSlug: rec.slug,
      bids: bids.map((b) => this.#bidView(actor, rec, b)),
      total: bids.length,
      activeBidCount: this.#activeBids(rec).length,
      currentHighestMinor: this.#highestMinor(rec),
      auditChain: false };
  }
  myBids(actor) {
    this.#actor(actor);
    const mine = [];
    for (const rec of this.auctions.values()) {
      if (rec.tenantId !== actor.tenantId) continue;
      for (const bid of rec.bids.values())
        if (bid.bidderId === actor.actorId)
          mine.push({ ...this.#bidView(actor, rec, bid),
            auctionStatus: rec.status,
            titleBn: rec.titleBn, titleEn: rec.titleEn });
    }
    mine.sort((x, y) => y.seq - x.seq);
    return { bids: mine, total: mine.length, auditChain: false };
  }

  // ---- বন্ধ ও বিজয়ী: খাতার সঙ্গে মিলিয়ে ----
  // বন্ধ করা নিরাপত্তার পথ: বন্ধ অবস্থাতেও চলে (দর থামে)।
  // বিক্রেতা বা মডারেটর; অন্যের নিলাম NOT_FOUND।
  async closeAuction(actor, slug, body = {}) {
    this.#actor(actor);
    this.#body(body, ["expectedRevision"]);
    const rec = this.#auction(actor, slug);
    if (rec.sellerId !== actor.actorId
      && !this.#isModerator(actor)) fail("NOT_FOUND", 404);
    if (rec.status === "closed" || rec.status === "settled")
      return { ...this.#auctionView(actor, rec), alreadyClosed: true };
    if (rec.status !== "open") fail("INVALID_STATE", 409);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    const active = this.#activeBids(rec);
    const top = active.length
      ? active.reduce((a, b) =>
        (b.amountMinor > a.amountMinor ? b : a)) : null;
    rec.status = "closed"; rec.processingStatus = "closed";
    rec.revision++;
    if (!top) {
      rec.outcome = { winnerId: null, winnerBidId: null,
        finalAmountMinor: null, settlementStatus: "no_bids",
        paymentRef: null, paymentIdempotencyKey: null,
        defaultedWinnerIds: [] };
    } else if (rec.reservePriceMinor !== null
      && top.amountMinor < rec.reservePriceMinor) {
      rec.outcome = { winnerId: null, winnerBidId: null,
        finalAmountMinor: null,
        settlementStatus: "reserve_not_met",
        paymentRef: null, paymentIdempotencyKey: null,
        defaultedWinnerIds: [] };
      for (const bid of active) bid.status = "lost";
    } else {
      rec.outcome = { winnerId: top.bidderId,
        winnerBidId: top.bidId, finalAmountMinor: top.amountMinor,
        settlementStatus: "pending_payment",
        paymentRef: null, paymentIdempotencyKey: null,
        defaultedWinnerIds: [] };
      rec.transferStatus = "pending_payment";
      for (const bid of active)
        bid.status = bid.bidId === top.bidId ? "won" : "lost";
    }
    this.#audit(actor, "auction.closed", rec.slug,
      rec.outcome.winnerId ? "ok" : "no_winner");
    // বিজয়ী ছাড়া সবার জামানত ছাড়ার চেষ্টা; না হলে
    // release_pending, ফেরত বলে দাবি নয়।
    for (const bid of active)
      if (bid.bidId !== rec.outcome.winnerBidId)
        await this.#escrowRelease(rec, bid);
    return { ...this.#auctionView(actor, rec), alreadyClosed: false };
  }
  // প্রত্যাহার বন্ধ অবস্থাতেও চলে; মোছার পদ্ধতিই নেই। সক্রিয়
  // দর থাকলে বিক্রেতা মাঝপথে তুলতে পারে না।
  async withdrawAuction(actor, slug, body = {}) {
    this.#actor(actor);
    this.#body(body, ["reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.#auction(actor, slug);
    if (!this.#privileged(actor, rec)) fail("NOT_FOUND", 404);
    if (rec.status === "withdrawn")
      return { ...this.#auctionView(actor, rec),
        alreadyWithdrawn: true };
    if (["closed", "settled", "cancelled"].includes(rec.status))
      fail("INVALID_STATE", 409);
    if (this.#activeBids(rec).length) fail("INVALID_STATE", 409);
    rec.status = "withdrawn"; rec.processingStatus = "withdrawn";
    rec.revision++;
    this.#audit(actor, "auction.withdrawn", rec.slug);
    for (const bid of rec.bids.values()) {
      if (bid.status === "pending_escrow") bid.status = "void";
      await this.#escrowRelease(rec, bid);
    }
    return { ...this.#auctionView(actor, rec),
      alreadyWithdrawn: false };
  }
  // মডারেটর স্থগিত: নিরাপত্তার পথ, বন্ধ অবস্থাতেও চলে।
  // জামানত আটকই থাকে পর্যালোচনা পর্যন্ত (held সৎভাবে)।
  suspendAuction(actor, slug, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.#auction(actor, slug);
    if (rec.sellerId === actor.actorId) fail("SELF_REVIEW", 403);
    if (rec.status === "suspended")
      return { ...this.#auctionView(actor, rec),
        alreadySuspended: true };
    if (["withdrawn", "cancelled", "settled"].includes(rec.status))
      fail("INVALID_STATE", 409);
    rec.status = "suspended"; rec.processingStatus = "suspended";
    rec.revision++;
    this.#audit(actor, "auction.suspended", rec.slug);
    return { ...this.#auctionView(actor, rec),
      alreadySuspended: false };
  }
  // কারসাজিতে মডারেটর বাতিল: দর void, জামানত ছাড়ার চেষ্টা,
  // খাতা অক্ষত। বন্ধ অবস্থাতেও চলে; settled বাতিল নয়।
  async cancelAuction(actor, slug, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.#auction(actor, slug);
    if (rec.sellerId === actor.actorId) fail("SELF_REVIEW", 403);
    if (rec.status === "cancelled")
      return { ...this.#auctionView(actor, rec),
        alreadyCancelled: true };
    if (["withdrawn", "settled"].includes(rec.status))
      fail("INVALID_STATE", 409);
    rec.status = "cancelled"; rec.processingStatus = "cancelled";
    rec.outcome = { winnerId: null, winnerBidId: null,
      finalAmountMinor: null, settlementStatus: "cancelled",
      paymentRef: null, paymentIdempotencyKey: null,
      defaultedWinnerIds: rec.outcome?.defaultedWinnerIds ?? [] };
    rec.transferStatus = "cancelled";
    rec.revision++;
    this.#audit(actor, "auction.cancelled", rec.slug);
    for (const bid of rec.bids.values()) {
      bid.status = "void";
      await this.#escrowRelease(rec, bid);
    }
    return { ...this.#auctionView(actor, rec),
      alreadyCancelled: false };
  }

  // ---- বিজয়ীর পরিশোধ: paymentPort নিশ্চিত না করলে paid নয় ----
  async payWinner(actor, slug, body = {}) {
    this.#actor(actor);
    this.#body(body, ["idempotencyKey"]);
    this.#writable();
    const rec = this.#auction(actor, slug);
    // বিজয়ী ছাড়া সবার কাছে NOT_FOUND (পরিচয় ফাঁস নয়)।
    if (!rec.outcome || rec.outcome.winnerId !== actor.actorId)
      fail("NOT_FOUND", 404);
    if (!ID_RE.test(body.idempotencyKey ?? "")) fail("VALIDATION");
    if (rec.status === "settled"
      && rec.outcome.paymentIdempotencyKey === body.idempotencyKey)
      return { ...this.#auctionView(actor, rec), alreadyPaid: true };
    if (rec.status !== "closed"
      || !String(rec.outcome.settlementStatus).startsWith("pending"))
      fail("INVALID_STATE", 409);
    const winnerBid = rec.bids.get(rec.outcome.winnerBidId);
    // পরের বিজয়ীর জামানত আটক না থাকলে আগে আটকের চেষ্টা;
    // না হলে পরিশোধ এগোয় না, pending-ই থাকে।
    if (winnerBid && winnerBid.depositStatus !== "held") {
      const held = await this.#escrowHold(rec, winnerBid);
      if (!held.ok) {
        rec.outcome.settlementStatus = "pending_deposit";
        this.#audit(actor, "auction.payment_pending", rec.slug,
          "pending");
        return { ...this.#auctionView(actor, rec),
          alreadyPaid: false };
      }
    }
    rec.outcome.paymentIdempotencyKey = body.idempotencyKey;
    rec.outcome.settlementStatus = "pending_payment";
    rec.revision++;
    if (!this.paymentPortBound()) {
      rec.outcome.settlementStatus = "pending_port_unbound";
      this.#audit(actor, "auction.payment_pending", rec.slug,
        "pending");
      return { ...this.#auctionView(actor, rec), alreadyPaid: false };
    }
    const amountMinor = rec.outcome.finalAmountMinor;
    const verdict = await this.#callPort(this.paymentPort,
      { tenantId: rec.tenantId, auctionSlug: rec.slug,
        winnerId: actor.actorId, purpose: "auction_settlement",
        amountMinor, currency: rec.currency,
        idempotencyKey: body.idempotencyKey },
      (r) => {
        if (!r || r.paid !== true)
          return { ok: false, reason: "port_declined" };
        if ((r.auctionSlug !== undefined && r.auctionSlug !== rec.slug)
          || (r.winnerId !== undefined && r.winnerId !== actor.actorId)
          || r.amountMinor !== amountMinor
          || r.currency !== rec.currency
          || typeof r.paymentRef !== "string"
          || r.paymentRef.trim().length < 3)
          return { ok: false, reason: "port_mismatch" };
        return { ok: true, ref: r.paymentRef.slice(0, 255) };
      });
    if (!verdict.ok) {
      rec.outcome.settlementStatus = `pending_${verdict.reason}`;
      this.#audit(actor, "auction.payment_pending", rec.slug,
        "pending");
      return { ...this.#auctionView(actor, rec), alreadyPaid: false };
    }
    rec.outcome.paymentRef = verdict.ref;
    rec.outcome.settlementStatus = "paid";
    rec.status = "settled"; rec.processingStatus = "settled";
    rec.transferStatus = "pending_handover";
    this.#audit(actor, "auction.settled", rec.slug);
    // বিজয়ীর জামানত ছাড়ার চেষ্টা; না হলে release_pending।
    if (winnerBid) await this.#escrowRelease(rec, winnerBid);
    return { ...this.#auctionView(actor, rec), alreadyPaid: false };
  }
  // বিজয়ী খেলাপি: শুধু payment পোর্ট অস্বীকার করলেই মডারেটর
  // পরের সর্বোচ্চ স্বতন্ত্র দরদাতাকে দিতে পারে। পোর্ট অসংযুক্ত
  // থাকলে বিজয়ীকে দোষ দেওয়া যায় না।
  async markWinnerDefault(actor, slug, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.#auction(actor, slug);
    if (rec.sellerId === actor.actorId) fail("SELF_REVIEW", 403);
    if (rec.status !== "closed" || !rec.outcome?.winnerId
      || rec.outcome.settlementStatus !== "pending_port_declined")
      fail("INVALID_STATE", 409);
    const defaultedId = rec.outcome.winnerId;
    const defaultedBid = rec.bids.get(rec.outcome.winnerBidId);
    if (defaultedBid) defaultedBid.status = "lost";
    rec.outcome.defaultedWinnerIds.push(defaultedId);
    // পরের পথ: খেলাপি ছাড়া সর্বোচ্চ সক্রিয় দর, স্বতন্ত্র দরদাতা।
    const next = this.#activeBids(rec)
      .filter((b) => b.bidderId !== defaultedId
        && !rec.outcome.defaultedWinnerIds.includes(b.bidderId))
      .sort((x, y) => y.amountMinor - x.amountMinor
        || x.seq - y.seq)[0] ?? null;
    if (!next) {
      rec.outcome = { ...rec.outcome, winnerId: null,
        winnerBidId: null, finalAmountMinor: null,
        settlementStatus: "winner_defaulted_no_next",
        paymentRef: null, paymentIdempotencyKey: null };
      rec.transferStatus = "winner_defaulted";
    } else {
      next.status = "won";
      rec.outcome = { ...rec.outcome, winnerId: next.bidderId,
        winnerBidId: next.bidId,
        finalAmountMinor: next.amountMinor,
        settlementStatus: "pending_payment",
        paymentRef: null, paymentIdempotencyKey: null };
      rec.transferStatus = "pending_payment";
    }
    rec.revision++;
    this.#audit(actor, "auction.winner_defaulted", rec.slug,
      next ? "next_offered" : "no_next");
    // খেলাপির জামানত ছাড়ার চেষ্টা (জরিমানা দাবি নয়: escrow
    // চুক্তির বাইরে টাকা আটকে রাখা হয় না); পরের বিজয়ীর
    // জামানত আবার আটকের চেষ্টা, না হলে payWinner-এ pending।
    if (defaultedBid) await this.#escrowRelease(rec, defaultedBid);
    if (next && next.depositStatus !== "held") {
      const held = await this.#escrowHold(rec, next);
      if (!held.ok)
        rec.outcome.settlementStatus = "pending_deposit";
    }
    return this.#auctionView(actor, rec);
  }
  // প্রাপ্তি-ঘোষণা বিজয়ীর; হস্তান্তর যাচাই হয় না। বন্ধ
  // অবস্থাতেও চলে।
  confirmHandover(actor, slug, body = {}) {
    this.#actor(actor);
    this.#body(body, ["receiptAttested"]);
    const rec = this.#auction(actor, slug);
    if (!rec.outcome || rec.outcome.winnerId !== actor.actorId)
      fail("NOT_FOUND", 404);
    if (body.receiptAttested !== true)
      fail("ATTESTATION_REQUIRED", 422);
    if (rec.status !== "settled") fail("INVALID_STATE", 409);
    if (rec.transferStatus === "winner_confirmed_receipt")
      return { ...this.#auctionView(actor, rec),
        alreadyConfirmed: true };
    rec.transferStatus = "winner_confirmed_receipt";
    rec.revision++;
    this.#audit(actor, "auction.handover_confirmed", rec.slug);
    return { ...this.#auctionView(actor, rec),
      alreadyConfirmed: false };
  }

  // ---- বিরোধ: কারসাজি/ভুয়া আইটেম, মডারেটর পর্যালোচনা ----
  #disputeView(actor, rec, dispute) {
    return { disputeId: dispute.disputeId, auctionSlug: rec.slug,
      reasonKind: dispute.reasonKind,
      note: this.#isModerator(actor) ? dispute.note : null,
      reporterId: this.#isModerator(actor)
        ? dispute.reporterId : null,
      reviewStatus: dispute.reviewStatus,
      revision: dispute.revision, auditChain: false };
  }
  disputeAuction(actor, slug, body = {}) {
    this.#actor(actor);
    this.#body(body, ["reasonKind", "note"]);
    this.#writable();
    const rec = this.#auction(actor, slug);
    if (!this.#canView(actor, rec)) fail("NOT_FOUND", 404);
    if (!DISPUTE_REASONS.includes(body.reasonKind))
      fail("VALIDATION");
    const note = this.#plain(body.note, 3, 1000);
    for (const other of rec.disputes.values())
      if (other.reporterId === actor.actorId
        && other.reviewStatus === "open")
        return { ...this.#disputeView(actor, rec, other),
          alreadyReported: true };
    if (rec.disputes.size >= this.maxDisputesPerAuction)
      fail("LIMIT_REACHED", 409);
    const dispute = { disputeId: `d-${++this.disputeSeq}`,
      seq: ++this.seq, reporterId: actor.actorId,
      reasonKind: body.reasonKind, note,
      reviewStatus: "open", revision: 1 };
    rec.disputes.set(dispute.disputeId, dispute);
    this.#audit(actor, "auction.disputed", rec.slug);
    return { ...this.#disputeView(actor, rec, dispute),
      alreadyReported: false };
  }
  listDisputes(actor, slug) {
    this.#role(actor, "tenant_admin", "editor");
    const rec = this.#auction(actor, slug);
    const disputes = [...rec.disputes.values()]
      .map((d) => this.#disputeView(actor, rec, d));
    return { auctionSlug: rec.slug, disputes,
      total: disputes.length, auditChain: false };
  }
  // পর্যালোচনা নিরাপত্তার পথ: বন্ধ অবস্থাতেও চলে। uphold হলে
  // নিলাম বাতিল (settled ছাড়া) ও জামানত ছাড়ার চেষ্টা;
  // dismiss হলে অবস্থা অপরিবর্তিত।
  async reviewDispute(actor, slug, disputeId, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["decision", "reason"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    if (!["uphold", "dismiss"].includes(body.decision))
      fail("VALIDATION");
    const rec = this.#auction(actor, slug);
    if (rec.sellerId === actor.actorId) fail("SELF_REVIEW", 403);
    const dispute = typeof disputeId === "string"
      ? rec.disputes.get(disputeId) : undefined;
    if (!dispute) fail("NOT_FOUND", 404);
    if (dispute.reviewStatus !== "open") fail("INVALID_STATE", 409);
    dispute.reviewStatus = body.decision === "uphold"
      ? "upheld" : "dismissed";
    dispute.revision++;
    this.#audit(actor, "auction.dispute_reviewed", rec.slug,
      body.decision);
    if (body.decision === "uphold"
      && !["settled", "withdrawn", "cancelled"]
        .includes(rec.status)) {
      rec.status = "cancelled"; rec.processingStatus = "cancelled";
      rec.outcome = { winnerId: null, winnerBidId: null,
        finalAmountMinor: null, settlementStatus: "cancelled",
        paymentRef: null, paymentIdempotencyKey: null,
        defaultedWinnerIds: rec.outcome?.defaultedWinnerIds ?? [] };
      rec.transferStatus = "cancelled";
      rec.revision++;
      for (const bid of rec.bids.values()) {
        bid.status = "void";
        await this.#escrowRelease(rec, bid);
      }
    }
    return { ...this.#disputeView(actor, rec, dispute),
      auctionStatus: rec.status };
  }

  async screenData(actor, slug = null) {
    this.#actor(actor);
    const list = this.listAuctions(actor);
    const auction = slug ? this.getAuction(actor, slug)
      : (list.auctions[0]
        ? this.getAuction(actor, list.auctions[0].slug) : null);
    const bids = auction ? this.listBids(actor, auction.slug).bids
      : [];
    return { role: actor.role, actorId: actor.actorId,
      auctions: list.auctions, auction, bids,
      myBids: this.myBids(actor).bids,
      categories: list.categories,
      writesFrozen: this.#frozen(),
      moderationPortBound: this.moderationPortBound(),
      escrowPortBound: this.escrowPortBound(),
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
    const own = [...this.auctions.values()]
      .filter((a) => a.tenantId === actor.tenantId);
    const byStatus = {};
    for (const s of AUCTION_STATES) byStatus[s] = 0;
    const byKind = {};
    for (const k of ITEM_KINDS) byKind[k] = 0;
    for (const a of own) { byStatus[a.status]++; byKind[a.itemKind]++; }
    const bids = own.flatMap((a) => [...a.bids.values()]);
    return { auctions: own.length, byStatus, byKind,
      openAuctions: byStatus.open,
      pendingModerationAuctions: byStatus.pending_moderation,
      activeBids: bids.filter((b) =>
        ["leading", "outbid", "won", "lost"]
          .includes(b.status)).length,
      pendingEscrowBids: bids.filter((b) =>
        b.status === "pending_escrow").length,
      depositsHeld: bids.filter((b) =>
        b.depositStatus === "held").length,
      depositsReleasePending: bids.filter((b) =>
        b.depositStatus === "release_pending").length,
      // paid শুধু payment পোর্ট-নিশ্চিত settled; আয় গোনা হয় না।
      paidSettlements: byStatus.settled,
      pendingSettlements: own.filter((a) =>
        String(a.outcome?.settlementStatus ?? "")
          .startsWith("pending")).length,
      openDisputes: own.flatMap((a) => [...a.disputes.values()])
        .filter((d) => d.reviewStatus === "open").length,
      moderationPortBound: this.moderationPortBound(),
      escrowPortBound: this.escrowPortBound(),
      paymentPortBound: this.paymentPortBound(),
      writesFrozen: this.#frozen(), auditChain: false,
      customers: 0, revenue: 0, pilot: 0 };
  }
}
