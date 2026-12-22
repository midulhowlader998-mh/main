// ধাপ ৯৫৬–৯৬০ অলাভজনক অনুদান মূল প্রবাহ। স্মৃতিভিত্তিক রেফারেন্স
// সেবা: উৎপাদনে Map-এর জায়গায় টেবিল বসবে, অবস্থা-যন্ত্র ও
// অনুমতির নিয়মই চুক্তি।
// সৎ সীমা: verificationPort অসংযুক্ত/অস্বীকার/ব্যর্থ/অমিল হলে
// প্রতিষ্ঠান pending_verification থাকে, উদ্দেশ্য প্রকাশ বা অনুদান
// গ্রহণ হয় না — ভুয়া যাচাই বানানো হয় না। paymentPort অসংযুক্ত
// হলে অনুদান pending_payment, paid:false, রসিদ নম্বর নেই, মোটে
// যোগ হয় না — অনুদান পৌঁছেছে বলে দাবি কোথাও নয়। পোর্ট নিশ্চিত
// করলেও settlement (প্রতিষ্ঠানের হিসাবে পৌঁছানো) এখানে প্রমাণিত
// নয়: fundsDelivered সবসময় false, settlementStatus pending।
// প্রকাশিত মোট শুধু খতিয়ানের নিশ্চিত অনুদানের যোগফল; ভুয়া দাতা,
// ভুয়া পরিমাণ, দাতা-সংখ্যা বা জনপ্রিয়তার ক্ষেত্রই নেই। গোপন
// দাতার পরিচয় প্রতিষ্ঠান/মডারেটরসহ কারও উত্তরে যায় না। অন্য
// ভাড়াটের বা অপ্রকাশিত তথ্য সব পথে NOT_FOUND। তারিখ/সময়
// কোথাও নেই; ক্রম শুধু seq দিয়ে।
import { createHash } from "node:crypto";
import { fail } from "./errors.js";

// ভূমিকা শুধু ভাড়াটে-সদস্যপদ থেকে। কর্মী ভূমিকা (staff/
// super_admin/qa/verifier ইত্যাদি) staffGrant থাকলেও denied।
// প্রতিষ্ঠান প্রশাসক = প্রতিষ্ঠানের মালিক সদস্য, যাচাইকারী =
// editor/tenant_admin (নিজের প্রতিষ্ঠান নয়), দাতা/অতিথি দর্শক =
// যেকোনো সদস্য; লগইন-ছাড়া প্রকাশ্য পৃষ্ঠা যৌথ সার্ভারের কাজ,
// এখানে দাবি নয়।
export const NONPROFIT_ROLES = Object.freeze([
  "tenant_admin", "editor", "member",
]);
export const CAUSE_CATEGORIES = Object.freeze([
  "education", "health", "food", "disaster_relief", "environment",
  "child_welfare", "elderly_care", "disability_support",
  "community", "animal_welfare",
]);
export const ORG_STATES = Object.freeze([
  "pending_verification", "verified", "rejected", "suspended",
  "withdrawn",
]);
export const CAMPAIGN_STATES = Object.freeze([
  "draft", "published", "goal_reached", "closed", "withdrawn",
  "suspended",
]);
export const DONATION_STATES = Object.freeze([
  "pending_payment", "confirmed", "withdrawn",
]);
export const REPORT_STATES = Object.freeze([
  "draft", "published", "withdrawn",
]);
export const VISIBILITY_PREFS = Object.freeze([
  "public_name", "anonymous",
]);
export const AUDIENCE_CLASSES = Object.freeze([
  "general", "child_directed",
]);
export const CURRENCIES = Object.freeze(["BDT", "USD", "EUR", "GBP"]);
// নিষিদ্ধ উদ্দেশ্য: নাম/বিবরণ/উদ্দেশ্য/প্রতিবেদনে আটকায়।
// শব্দ-ছাঁকনি প্রমাণ নয় (ঘোষিত) — আসল দরজা verificationPort;
// পোর্ট অসংযুক্ত থাকলে কিছুই অনুদান নিতে পারে না।
const PROHIBITED_TERMS = [
  "personal account", "personal benefit", "my own pocket",
  "gambling fund", "betting fund", "weapon purchase",
  "drug purchase", "child sexual", "csam", "terror fund",
  "extremist fund", "fake certificate", "guaranteed profit",
  "investment return", "double your money",
  "ব্যক্তিগত হিসাবে", "ব্যক্তিগত লাভে", "জুয়ার জন্য",
  "অস্ত্র কেনা", "মাদক কেনা", "ভুয়া সার্টিফিকেট",
  "লাভের গ্যারান্টি", "টাকা দ্বিগুণ",
];
const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "role", "staffGrant", "isAdmin", "superAdmin", "status", "state",
  "ownerId", "donorId", "createdBy", "verifiedBy", "verificationStatus",
  "verificationRef", "paymentRef", "receiptNo", "receipt_no",
  "paid", "confirmed", "fundsDelivered", "settlementStatus",
  "totalRaised", "raisedMinor", "confirmedTotalMinor", "donorCount",
  "donationCount", "goalReached", "views", "viewCount", "likes",
  "popularity", "score", "ranking", "auditChain", "writesEnabled",
  "killSwitch", "verificationPortBound", "paymentPortBound",
  "revision", "seq", "contentDigest", "fundUseVerified",
  "amountLabel", "goalLabel", "priceLabel",
  // ব্যক্তিগত হিসাব ও সরাসরি যোগাযোগ কখনো গ্রহণ বা প্রকাশ নয়।
  "phone", "phoneNumber", "email", "whatsapp", "telegram",
  "contactInfo", "address", "exactAddress", "bkashNumber",
  "nagadNumber", "paymentNumber", "bankAccount", "accountNumber",
  "cardNumber", "payoutAccount",
  // শিশুর তথ্য কখনো নয়।
  "childName", "childAge", "childPhoto", "schoolName",
  "publishedAt", "createdAt", "updatedAt", "donatedAt"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SLUG_RE = /^[a-z][a-z0-9-]{2,127}$/;
const MARKUP_RE = /<[^>]*>|javascript:|on\w+\s*=|https?:\/\/|www\./i;
const SECRET_RE = /(password\s*[:=]|passwd\s*[:=]|api[_-]?key\s*[:=]|bearer\s+[A-Za-z0-9]|private[_-]?key|-----BEGIN|token\s*[:=])/i;
const CONTACT_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}|(?:\+?\d[\s-]?){10,}/;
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

export class NonprofitDonationService {
  // verificationPort: async ({tenantId, orgSlug, registrationLabel,
  // contentDigest}) => {decision:"verified"|"rejected",
  // verificationRef, orgSlug, contentDigest} — যাচাইয়ের একমাত্র পথ।
  // paymentPort: async ({tenantId, campaignSlug, donationId,
  // purpose:"donation", amountMinor, currency, idempotencyKey}) =>
  // {paid:true, paymentRef, donationId, amountMinor, currency} —
  // paid-এর একমাত্র পথ। কোনো settlement পোর্ট নেই, তাই অর্থ
  // প্রতিষ্ঠানে পৌঁছেছে বলে দাবি হয় না।
  constructor({ writesEnabled = true, killSwitch = null,
    verificationPort = null, paymentPort = null,
    portTimeoutMs = 5000, maxOrgsPerOwner = 5,
    maxCampaignsPerOrg = 20, maxDonationsPerCampaign = 10000,
    maxReportsPerOrg = 200, maxAuditRows = 5000,
    minDonationMinor = 100, maxDonationMinor = 10000000000 } = {}) {
    this.writesEnabled = writesEnabled;
    this.killSwitch = killSwitch;
    this.verificationPort = verificationPort;
    this.paymentPort = paymentPort;
    this.portTimeoutMs = portTimeoutMs;
    this.maxOrgsPerOwner = maxOrgsPerOwner;
    this.maxCampaignsPerOrg = maxCampaignsPerOrg;
    this.maxDonationsPerCampaign = maxDonationsPerCampaign;
    this.maxReportsPerOrg = maxReportsPerOrg;
    this.maxAuditRows = maxAuditRows;
    this.minDonationMinor = minDonationMinor;
    this.maxDonationMinor = maxDonationMinor;
    this.orgs = new Map(); // `${tenantId}\0${slug}` -> record
    this.campaigns = new Map(); // `${tenantId}\0${slug}` -> record
    this.donations = new Map(); // donationId -> record
    this.audit = []; this.auditDropped = 0; this.seq = 0;
    this.donationSeq = 0; this.receiptSeq = 0;
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !NONPROFIT_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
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
        return this.killSwitch.isEnabled("nonprofit-donation") === false;
      } catch { return true; }
    }
    return false;
  }
  #writable() { if (this.#frozen()) fail("MODULE_DISABLED", 503); }
  isFrozen() { return this.#frozen(); }
  verificationPortBound() {
    return typeof this.verificationPort === "function";
  }
  paymentPortBound() { return typeof this.paymentPort === "function"; }
  #audit(actor, action, targetId, outcome = "ok") {
    // অডিটে শুধু কাজ ও লক্ষ্য-চাবি; দাতা/পরিমাণ/লেখার মান নয়।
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
  #org(actor, slug) {
    const rec = typeof slug === "string"
      ? this.orgs.get(`${actor.tenantId}\0${slug}`) : undefined;
    if (!rec) fail("NOT_FOUND", 404);
    return rec;
  }
  #ownOrg(actor, slug) {
    const rec = this.#org(actor, slug);
    if (rec.ownerId !== actor.actorId) fail("NOT_FOUND", 404);
    return rec;
  }
  #campaign(actor, slug) {
    const rec = typeof slug === "string"
      ? this.campaigns.get(`${actor.tenantId}\0${slug}`) : undefined;
    if (!rec) fail("NOT_FOUND", 404);
    return rec;
  }
  #orgOf(actor, campaign) {
    return this.orgs.get(`${actor.tenantId}\0${campaign.orgSlug}`);
  }
  #campaignPublic(actor, campaign) {
    const org = this.#orgOf(actor, campaign);
    return org?.status === "verified"
      && ["published", "goal_reached", "closed"].includes(campaign.status);
  }
  #visibleCampaign(actor, slug) {
    const rec = this.#campaign(actor, slug);
    const org = this.#orgOf(actor, rec);
    if (org?.ownerId === actor.actorId || this.#isModerator(actor))
      return rec;
    if (!this.#campaignPublic(actor, rec)) fail("NOT_FOUND", 404);
    return rec;
  }
  // খতিয়ান: মোট শুধু নিশ্চিত অনুদান থেকে, pending কখনো নয়।
  #ledger(campaign) {
    let confirmedTotalMinor = 0, pendingTotalMinor = 0;
    let confirmedCount = 0, pendingCount = 0;
    for (const d of campaign.donations.values()) {
      if (d.status === "confirmed") {
        confirmedTotalMinor += d.amountMinor; confirmedCount++;
      } else if (d.status === "pending_payment") {
        pendingTotalMinor += d.amountMinor; pendingCount++;
      }
    }
    return { confirmedTotalMinor, pendingTotalMinor,
      confirmedCount, pendingCount };
  }
  #safeguarding(body, existing, audienceClass) {
    let noteBn = existing?.safeguardingNoteBn ?? null;
    let noteEn = existing?.safeguardingNoteEn ?? null;
    if (body.safeguardingNoteBn !== undefined)
      noteBn = body.safeguardingNoteBn === null
        ? null : this.#plain(body.safeguardingNoteBn, 10, 500);
    if (body.safeguardingNoteEn !== undefined)
      noteEn = body.safeguardingNoteEn === null
        ? null : this.#plain(body.safeguardingNoteEn, 10, 500);
    if (audienceClass === "child_directed" && (!noteBn || !noteEn))
      fail("CHILD_SAFETY", 422);
    return { safeguardingNoteBn: noteBn, safeguardingNoteEn: noteEn };
  }
  #orgDefinition(body, existing = null) {
    const pick = (f, fallback) => body[f] !== undefined
      ? body[f] : (existing?.[f] ?? fallback);
    const causeCategory = pick("causeCategory", null);
    if (!CAUSE_CATEGORIES.includes(causeCategory)) fail("VALIDATION");
    // শিশু-কল্যাণ সবসময় শিশু-নির্দেশিত; শ্রেণি বদলে এড়ানো নয়।
    const audienceClass = causeCategory === "child_welfare"
      ? "child_directed" : pick("audienceClass", "general");
    if (!AUDIENCE_CLASSES.includes(audienceClass)) fail("VALIDATION");
    if (causeCategory === "child_welfare"
      && body.audienceClass !== undefined
      && body.audienceClass !== "child_directed")
      fail("CHILD_SAFETY", 422);
    const registrationLabel = this.#plain(
      pick("registrationLabel", null), 3, 120);
    // নিবন্ধন লেবেল মাত্র; নথির নম্বর/হিসাব নম্বর গ্রহণ নয়।
    if (/\d{8,}/.test(registrationLabel.replace(/[\s-]/g, "")))
      fail("CONTACT_NOT_ALLOWED", 422);
    return {
      nameBn: this.#plain(pick("nameBn", null), 2, 120),
      nameEn: this.#plain(pick("nameEn", null), 2, 120),
      missionBn: this.#plain(pick("missionBn", null), 10, 1000),
      missionEn: this.#plain(pick("missionEn", null), 10, 1000),
      registrationLabel, causeCategory, audienceClass,
      ...this.#safeguarding(body, existing, audienceClass),
    };
  }
  #orgView(actor, rec) {
    const privileged = rec.ownerId === actor.actorId
      || this.#isModerator(actor);
    return {
      slug: rec.slug, seq: rec.seq,
      nameBn: rec.nameBn, nameEn: rec.nameEn,
      missionBn: rec.missionBn, missionEn: rec.missionEn,
      // নিবন্ধন লেবেল শুধু মালিক/যাচাইকারী দেখে।
      registrationLabel: privileged ? rec.registrationLabel : null,
      causeCategory: rec.causeCategory,
      audienceClass: rec.audienceClass,
      safeguardingNoteBn: rec.safeguardingNoteBn,
      safeguardingNoteEn: rec.safeguardingNoteEn,
      status: rec.status,
      verificationStatus: rec.status,
      verified: rec.status === "verified",
      processingStatus: rec.processingStatus,
      publicVisible: rec.status === "verified",
      owner: rec.ownerId === actor.actorId,
      revision: rec.revision,
      verificationPortBound: this.verificationPortBound(),
      paymentPortBound: this.paymentPortBound(),
      auditChain: false,
    };
  }
  #campaignView(actor, rec) {
    const org = this.#orgOf(actor, rec);
    const ledger = this.#ledger(rec);
    const privileged = org?.ownerId === actor.actorId
      || this.#isModerator(actor);
    return {
      slug: rec.slug, seq: rec.seq, orgSlug: rec.orgSlug,
      titleBn: rec.titleBn, titleEn: rec.titleEn,
      purposeBn: rec.purposeBn, purposeEn: rec.purposeEn,
      goalAmountMinor: rec.goalAmountMinor, currency: rec.currency,
      audienceClass: rec.audienceClass,
      safeguardingNoteBn: rec.safeguardingNoteBn,
      safeguardingNoteEn: rec.safeguardingNoteEn,
      status: rec.status,
      publicVisible: this.#campaignPublic(actor, rec),
      acceptingDonations: rec.status === "published"
        && org?.status === "verified" && !this.#frozen(),
      // প্রকাশিত মোট = খতিয়ানের নিশ্চিত যোগফল মাত্র।
      confirmedTotalMinor: ledger.confirmedTotalMinor,
      confirmedDonationCount: ledger.confirmedCount,
      // pending শুধু মালিক/যাচাইকারী দেখে; প্রকাশ্য মোটে নয়।
      pendingTotalMinor: privileged ? ledger.pendingTotalMinor : null,
      pendingDonationCount: privileged ? ledger.pendingCount : null,
      goalReached: ledger.confirmedTotalMinor >= rec.goalAmountMinor,
      fundsDelivered: false,
      settlementStatus: "pending_settlement",
      owner: org?.ownerId === actor.actorId,
      revision: rec.revision, auditChain: false,
    };
  }
  #donationView(actor, rec) {
    const own = rec.donorId === actor.actorId;
    return {
      donationId: rec.donationId, seq: rec.seq,
      campaignSlug: rec.campaignSlug, orgSlug: rec.orgSlug,
      amountMinor: rec.amountMinor, currency: rec.currency,
      status: rec.status, processingStatus: rec.processingStatus,
      paid: rec.status === "confirmed",
      // রসিদ শুধু নিশ্চিত অনুদানে; pending-এ রসিদ বলে কিছু নেই।
      receiptNo: rec.status === "confirmed" ? rec.receiptNo : null,
      visibilityPref: rec.visibilityPref,
      // গোপন দাতার নাম কোথাও সংরক্ষিতই নয়; প্রকাশ্য নাম শুধু
      // নিশ্চিত অনুদানে দেখা যায়।
      displayName: rec.visibilityPref === "public_name"
        && rec.status === "confirmed" ? rec.displayName : null,
      donor: own,
      fundsDelivered: false,
      settlementStatus: "pending_settlement",
      auditChain: false,
    };
  }
  #reportView(actor, rec) {
    return {
      slug: rec.slug, seq: rec.seq, orgSlug: rec.orgSlug,
      campaignSlug: rec.campaignSlug,
      titleBn: rec.titleBn, titleEn: rec.titleEn,
      bodyBn: rec.bodyBn, bodyEn: rec.bodyEn,
      amountUsedMinor: rec.amountUsedMinor, currency: rec.currency,
      status: rec.status, published: rec.status === "published",
      // প্রতিবেদন প্রতিষ্ঠানের দাবি; অর্থ-ব্যবহার যাচাই হয়নি।
      fundUseVerified: false,
      revision: rec.revision, auditChain: false,
    };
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
    } finally { clearTimeout(timer); }
  }

  createOrg(actor, body) {
    this.#actor(actor); this.#writable();
    this.#body(body, ["slug", "nameBn", "nameEn", "missionBn",
      "missionEn", "registrationLabel", "causeCategory",
      "audienceClass", "safeguardingNoteBn", "safeguardingNoteEn",
      "attestsNonprofitPurpose", "attestsNoPersonalBenefit",
      "attestsRegistrationTruthful"]);
    if (!SLUG_RE.test(body.slug ?? "")) fail("VALIDATION");
    if (body.attestsNonprofitPurpose !== true
      || body.attestsNoPersonalBenefit !== true
      || body.attestsRegistrationTruthful !== true)
      fail("ATTESTATION_REQUIRED", 422);
    const definition = this.#orgDefinition(body);
    const key = `${actor.tenantId}\0${body.slug}`;
    const existing = this.orgs.get(key);
    if (existing) {
      // একই মালিকের একই জমা দ্বৈত নয়; অন্যের slug নেওয়া নয়।
      if (existing.ownerId !== actor.actorId) fail("SLUG_EXISTS", 409);
      return this.#orgView(actor, existing);
    }
    const own = [...this.orgs.values()].filter((o) =>
      o.tenantId === actor.tenantId && o.ownerId === actor.actorId
      && o.status !== "withdrawn").length;
    if (own >= this.maxOrgsPerOwner) fail("LIMIT_REACHED", 409);
    const rec = { tenantId: actor.tenantId, slug: body.slug,
      seq: ++this.seq, ownerId: actor.actorId, ...definition,
      status: "pending_verification",
      processingStatus: "pending_verification",
      verificationRef: null, revision: 1,
      contentDigest: digest(definition) };
    this.orgs.set(key, rec);
    this.#audit(actor, "org.create", rec.slug);
    return this.#orgView(actor, rec);
  }
  updateOrg(actor, slug, body) {
    this.#actor(actor); this.#writable();
    this.#body(body, ["nameBn", "nameEn", "missionBn", "missionEn",
      "registrationLabel", "causeCategory", "audienceClass",
      "safeguardingNoteBn", "safeguardingNoteEn", "expectedRevision"]);
    const rec = this.#ownOrg(actor, slug);
    if (["withdrawn", "suspended"].includes(rec.status))
      fail("INVALID_STATE", 409);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    Object.assign(rec, this.#orgDefinition(body, rec));
    // বদলানো পরিচিতি পুরোনো যাচাইয়ের প্রমাণ নয়: আবার যাচাই।
    rec.status = "pending_verification";
    rec.processingStatus = "pending_verification";
    rec.verificationRef = null;
    rec.contentDigest = digest(this.#orgDefinition({}, rec));
    rec.revision++;
    this.#audit(actor, "org.update", rec.slug);
    return this.#orgView(actor, rec);
  }
  async submitOrgVerification(actor, slug, body = {}) {
    this.#actor(actor); this.#writable();
    this.#body(body, []);
    const rec = this.#ownOrg(actor, slug);
    if (rec.status === "verified") return this.#orgView(actor, rec);
    if (["withdrawn", "suspended"].includes(rec.status))
      fail("INVALID_STATE", 409);
    if (!this.verificationPortBound()) {
      rec.processingStatus = "pending_port_unbound";
      this.#audit(actor, "org.verify", rec.slug, "pending");
      return this.#orgView(actor, rec);
    }
    let result;
    try {
      result = await this.#callPort(this.verificationPort, {
        tenantId: actor.tenantId, orgSlug: rec.slug,
        registrationLabel: rec.registrationLabel,
        contentDigest: rec.contentDigest });
    } catch {
      rec.processingStatus = "pending_port_error";
      this.#audit(actor, "org.verify", rec.slug, "pending");
      return this.#orgView(actor, rec);
    }
    if (result?.orgSlug !== rec.slug
      || result?.contentDigest !== rec.contentDigest
      || !["verified", "rejected"].includes(result?.decision)
      || (result.decision === "verified"
        && !isText(result.verificationRef, 1, 200))) {
      rec.processingStatus = "pending_port_mismatch";
      this.#audit(actor, "org.verify", rec.slug, "pending");
      return this.#orgView(actor, rec);
    }
    if (result.decision === "rejected") {
      rec.status = "rejected"; rec.processingStatus = "rejected";
      rec.verificationRef = null;
    } else {
      rec.status = "verified"; rec.processingStatus = "verified";
      rec.verificationRef = result.verificationRef;
    }
    rec.revision++;
    this.#audit(actor, "org.verify", rec.slug, rec.status);
    return this.#orgView(actor, rec);
  }
  suspendOrg(actor, slug, body = {}) {
    // কিল-সুইচেও চলে: নিরাপত্তার পথ বন্ধ নয়।
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["reason"]);
    const rec = this.#org(actor, slug);
    if (rec.ownerId === actor.actorId) fail("SELF_REVIEW", 422);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED", 422);
    if (["withdrawn", "suspended"].includes(rec.status))
      fail("INVALID_STATE", 409);
    rec.status = "suspended"; rec.processingStatus = "suspended";
    rec.revision++;
    this.#audit(actor, "org.suspend", rec.slug);
    return this.#orgView(actor, rec);
  }
  reinstateOrg(actor, slug, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["reason"]);
    const rec = this.#org(actor, slug);
    if (rec.ownerId === actor.actorId) fail("SELF_REVIEW", 422);
    if (rec.status !== "suspended") fail("INVALID_STATE", 409);
    // স্থগিত-মুক্তি মানেই যাচাই নয়: আবার যাচাইয়ের অপেক্ষা।
    rec.status = "pending_verification";
    rec.processingStatus = "pending_verification";
    rec.verificationRef = null; rec.revision++;
    this.#audit(actor, "org.reinstate", rec.slug);
    return this.#orgView(actor, rec);
  }
  withdrawOrg(actor, slug, body = {}) {
    // কিল-সুইচেও প্রত্যাহার চলে; মোছার পদ্ধতি নেই।
    this.#actor(actor);
    this.#body(body, []);
    const rec = this.#ownOrg(actor, slug);
    if (rec.status === "withdrawn") return this.#orgView(actor, rec);
    rec.status = "withdrawn"; rec.processingStatus = "withdrawn";
    rec.revision++;
    this.#audit(actor, "org.withdraw", rec.slug);
    return this.#orgView(actor, rec);
  }
  getOrg(actor, slug) {
    this.#actor(actor);
    const rec = this.#org(actor, slug);
    if (rec.ownerId !== actor.actorId && !this.#isModerator(actor)
      && rec.status !== "verified") fail("NOT_FOUND", 404);
    const campaigns = [...this.campaigns.values()]
      .filter((c) => c.tenantId === actor.tenantId
        && c.orgSlug === rec.slug
        && (rec.ownerId === actor.actorId || this.#isModerator(actor)
          || this.#campaignPublic(actor, c)))
      .sort((a, b) => b.seq - a.seq)
      .map((c) => this.#campaignView(actor, c));
    const reports = [...(rec.reports?.values() ?? [])]
      .filter((r) => rec.ownerId === actor.actorId
        || this.#isModerator(actor) || r.status === "published")
      .sort((a, b) => b.seq - a.seq)
      .map((r) => this.#reportView(actor, r));
    return { org: this.#orgView(actor, rec), campaigns, reports,
      auditChain: false };
  }
  listOrgs(actor) {
    this.#actor(actor);
    const orgs = [...this.orgs.values()]
      .filter((o) => o.tenantId === actor.tenantId
        && (o.status === "verified" || o.ownerId === actor.actorId
          || this.#isModerator(actor)))
      .sort((a, b) => b.seq - a.seq)
      .map((o) => this.#orgView(actor, o));
    return { orgs, total: orgs.length, auditChain: false };
  }

  #campaignDefinition(body, org, existing = null) {
    const pick = (f, fallback) => body[f] !== undefined
      ? body[f] : (existing?.[f] ?? fallback);
    const goalAmountMinor = pick("goalAmountMinor", null);
    const currency = pick("currency", null);
    if (!Number.isSafeInteger(goalAmountMinor) || goalAmountMinor < 1
      || !CURRENCIES.includes(currency)) fail("AMOUNT_INVALID", 422);
    const audienceClass = org.audienceClass === "child_directed"
      ? "child_directed" : pick("audienceClass", org.audienceClass);
    if (!AUDIENCE_CLASSES.includes(audienceClass)) fail("VALIDATION");
    if (org.audienceClass === "child_directed"
      && body.audienceClass !== undefined
      && body.audienceClass !== "child_directed")
      fail("CHILD_SAFETY", 422);
    const safeguarding = this.#safeguarding(
      body.safeguardingNoteBn === undefined
        && body.safeguardingNoteEn === undefined
        ? { safeguardingNoteBn: org.safeguardingNoteBn,
            safeguardingNoteEn: org.safeguardingNoteEn } : body,
      existing, audienceClass);
    return {
      titleBn: this.#plain(pick("titleBn", null), 3, 160),
      titleEn: this.#plain(pick("titleEn", null), 3, 160),
      purposeBn: this.#plain(pick("purposeBn", null), 10, 1500),
      purposeEn: this.#plain(pick("purposeEn", null), 10, 1500),
      goalAmountMinor, currency, audienceClass, ...safeguarding,
    };
  }
  createCampaign(actor, orgSlug, body) {
    this.#actor(actor); this.#writable();
    this.#body(body, ["slug", "titleBn", "titleEn", "purposeBn",
      "purposeEn", "goalAmountMinor", "currency", "audienceClass",
      "safeguardingNoteBn", "safeguardingNoteEn"]);
    const org = this.#ownOrg(actor, orgSlug);
    if (["withdrawn", "suspended", "rejected"].includes(org.status))
      fail("INVALID_STATE", 409);
    if (!SLUG_RE.test(body.slug ?? "")) fail("VALIDATION");
    const definition = this.#campaignDefinition(body, org);
    const key = `${actor.tenantId}\0${body.slug}`;
    const existing = this.campaigns.get(key);
    if (existing) {
      const existingOrg = this.#orgOf(actor, existing);
      if (existingOrg?.ownerId !== actor.actorId)
        fail("SLUG_EXISTS", 409);
      return this.#campaignView(actor, existing);
    }
    const count = [...this.campaigns.values()].filter((c) =>
      c.tenantId === actor.tenantId && c.orgSlug === org.slug
      && c.status !== "withdrawn").length;
    if (count >= this.maxCampaignsPerOrg) fail("LIMIT_REACHED", 409);
    const rec = { tenantId: actor.tenantId, slug: body.slug,
      seq: ++this.seq, orgSlug: org.slug, ...definition,
      status: "draft", revision: 1, donations: new Map() };
    this.campaigns.set(key, rec);
    this.#audit(actor, "campaign.create", rec.slug);
    return this.#campaignView(actor, rec);
  }
  updateCampaign(actor, slug, body) {
    this.#actor(actor); this.#writable();
    this.#body(body, ["titleBn", "titleEn", "purposeBn", "purposeEn",
      "goalAmountMinor", "currency", "audienceClass",
      "safeguardingNoteBn", "safeguardingNoteEn", "expectedRevision"]);
    const rec = this.#campaign(actor, slug);
    const org = this.#orgOf(actor, rec);
    if (org?.ownerId !== actor.actorId) fail("NOT_FOUND", 404);
    if (["withdrawn", "suspended", "closed"].includes(rec.status))
      fail("INVALID_STATE", 409);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    const definition = this.#campaignDefinition(body, org, rec);
    // নিশ্চিত অনুদানের নিচে লক্ষ্য নামানো বা মুদ্রা বদলানো নয়।
    const ledger = this.#ledger(rec);
    if (ledger.confirmedCount > 0
      && (definition.currency !== rec.currency
        || definition.goalAmountMinor < ledger.confirmedTotalMinor))
      fail("AMOUNT_INVALID", 422);
    Object.assign(rec, definition);
    // প্রকাশিত উদ্দেশ্য বদলালে আবার খসড়া; পুরোনো রূপের
    // অনুদান-সম্মতি নতুন রূপে টানা হয় না।
    if (rec.status === "published" || rec.status === "goal_reached")
      rec.status = "draft";
    rec.revision++;
    this.#audit(actor, "campaign.update", rec.slug);
    return this.#campaignView(actor, rec);
  }
  publishCampaign(actor, slug, body = {}) {
    this.#actor(actor); this.#writable();
    this.#body(body, []);
    const rec = this.#campaign(actor, slug);
    const org = this.#orgOf(actor, rec);
    if (org?.ownerId !== actor.actorId) fail("NOT_FOUND", 404);
    if (org.status !== "verified") fail("ORG_NOT_VERIFIED", 422);
    if (rec.status === "published")
      return this.#campaignView(actor, rec);
    if (rec.status !== "draft") fail("INVALID_STATE", 409);
    // আগের বন্ধ/লক্ষ্য-পূরণ উদ্দেশ্যের প্রতিবেদন ছাড়া নতুন নয়।
    const unreported = [...this.campaigns.values()].filter((c) =>
      c.tenantId === actor.tenantId && c.orgSlug === org.slug
      && c.slug !== rec.slug
      && ["closed", "goal_reached"].includes(c.status)
      && ![...(org.reports?.values() ?? [])].some((r) =>
        r.campaignSlug === c.slug && r.status === "published"));
    if (unreported.length > 0) fail("REPORT_REQUIRED", 422);
    rec.status = "published"; rec.revision++;
    this.#audit(actor, "campaign.publish", rec.slug);
    return this.#campaignView(actor, rec);
  }
  closeCampaign(actor, slug, body = {}) {
    this.#actor(actor);
    this.#body(body, []);
    const rec = this.#campaign(actor, slug);
    const org = this.#orgOf(actor, rec);
    if (org?.ownerId !== actor.actorId) fail("NOT_FOUND", 404);
    if (["withdrawn", "suspended", "closed"].includes(rec.status))
      fail("INVALID_STATE", 409);
    rec.status = "closed"; rec.revision++;
    this.#audit(actor, "campaign.close", rec.slug);
    return this.#campaignView(actor, rec);
  }
  withdrawCampaign(actor, slug, body = {}) {
    // কিল-সুইচেও প্রত্যাহার চলে।
    this.#actor(actor);
    this.#body(body, []);
    const rec = this.#campaign(actor, slug);
    const org = this.#orgOf(actor, rec);
    if (org?.ownerId !== actor.actorId) fail("NOT_FOUND", 404);
    if (rec.status === "withdrawn")
      return this.#campaignView(actor, rec);
    rec.status = "withdrawn"; rec.revision++;
    this.#audit(actor, "campaign.withdraw", rec.slug);
    return this.#campaignView(actor, rec);
  }
  suspendCampaign(actor, slug, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["reason"]);
    const rec = this.#campaign(actor, slug);
    const org = this.#orgOf(actor, rec);
    if (org?.ownerId === actor.actorId) fail("SELF_REVIEW", 422);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED", 422);
    if (["withdrawn", "suspended"].includes(rec.status))
      fail("INVALID_STATE", 409);
    rec.status = "suspended"; rec.revision++;
    this.#audit(actor, "campaign.suspend", rec.slug);
    return this.#campaignView(actor, rec);
  }
  getCampaign(actor, slug) {
    this.#actor(actor);
    const rec = this.#visibleCampaign(actor, slug);
    // প্রকাশ্য দাতা-তালিকা: শুধু নিশ্চিত + নাম-প্রকাশে সম্মত।
    const publicDonors = [...rec.donations.values()]
      .filter((d) => d.status === "confirmed"
        && d.visibilityPref === "public_name")
      .sort((a, b) => a.seq - b.seq)
      .map((d) => ({ displayName: d.displayName,
        amountMinor: d.amountMinor, currency: d.currency }));
    return { campaign: this.#campaignView(actor, rec),
      publicDonors, auditChain: false };
  }
  listCampaigns(actor, { orgSlug = null } = {}) {
    this.#actor(actor);
    const campaigns = [...this.campaigns.values()]
      .filter((c) => c.tenantId === actor.tenantId
        && (orgSlug === null || c.orgSlug === orgSlug))
      .filter((c) => {
        const org = this.#orgOf(actor, c);
        return org?.ownerId === actor.actorId
          || this.#isModerator(actor)
          || this.#campaignPublic(actor, c);
      })
      .sort((a, b) => b.seq - a.seq)
      .map((c) => this.#campaignView(actor, c));
    return { campaigns, total: campaigns.length, auditChain: false };
  }

  async donate(actor, campaignSlug, body) {
    this.#actor(actor); this.#writable();
    this.#body(body, ["amountMinor", "currency", "visibilityPref",
      "displayName", "idempotencyKey", "donorAttestsAdult"]);
    const campaign = this.#visibleCampaign(actor, campaignSlug);
    const org = this.#orgOf(actor, campaign);
    if (org?.ownerId === actor.actorId) fail("SELF_DONATION", 422);
    if (org?.status !== "verified") fail("ORG_NOT_VERIFIED", 422);
    if (campaign.status === "goal_reached") fail("GOAL_REACHED", 409);
    if (campaign.status !== "published") fail("NOT_FOUND", 404);
    if (body.donorAttestsAdult !== true)
      fail("ATTESTATION_REQUIRED", 422);
    if (!VISIBILITY_PREFS.includes(body.visibilityPref))
      fail("VALIDATION");
    if (!ID_RE.test(body.idempotencyKey ?? "")) fail("VALIDATION");
    let displayName = null;
    if (body.visibilityPref === "public_name") {
      displayName = this.#plain(body.displayName, 2, 80);
    } else if (body.displayName !== undefined
      && body.displayName !== null) {
      // গোপন পছন্দে নাম সংরক্ষণই হয় না।
      fail("VALIDATION");
    }
    if (!Number.isSafeInteger(body.amountMinor)
      || body.amountMinor < this.minDonationMinor
      || body.amountMinor > this.maxDonationMinor
      || body.currency !== campaign.currency)
      fail("AMOUNT_INVALID", 422);
    // দ্বৈত জমা: একই দাতা+চাবি একই রেকর্ড; পোর্ট আবার ডাকা নয়।
    for (const d of campaign.donations.values()) {
      if (d.donorId === actor.actorId
        && d.idempotencyKey === body.idempotencyKey
        && d.status !== "withdrawn") {
        if (d.amountMinor !== body.amountMinor
          || d.currency !== body.currency)
          fail("IDEMPOTENCY_CONFLICT", 409);
        return this.#donationView(actor, d);
      }
    }
    if (campaign.donations.size >= this.maxDonationsPerCampaign)
      fail("LIMIT_REACHED", 409);
    const ledger = this.#ledger(campaign);
    const reserved = ledger.confirmedTotalMinor
      + ledger.pendingTotalMinor;
    if (reserved >= campaign.goalAmountMinor) fail("GOAL_REACHED", 409);
    if (reserved + body.amountMinor > campaign.goalAmountMinor)
      fail("AMOUNT_EXCEEDS_GOAL", 422);
    const rec = { donationId: `don-${++this.donationSeq}`,
      seq: ++this.seq, tenantId: actor.tenantId,
      campaignSlug: campaign.slug, orgSlug: org.slug,
      donorId: actor.actorId, amountMinor: body.amountMinor,
      currency: body.currency, visibilityPref: body.visibilityPref,
      displayName, idempotencyKey: body.idempotencyKey,
      status: "pending_payment",
      processingStatus: "pending_payment",
      paymentRef: null, receiptNo: null };
    campaign.donations.set(rec.donationId, rec);
    this.donations.set(rec.donationId, rec);
    if (!this.paymentPortBound()) {
      rec.processingStatus = "pending_port_unbound";
      this.#audit(actor, "donation.create", rec.donationId, "pending");
      return this.#donationView(actor, rec);
    }
    let result;
    try {
      result = await this.#callPort(this.paymentPort, {
        tenantId: actor.tenantId, campaignSlug: campaign.slug,
        donationId: rec.donationId, purpose: "donation",
        amountMinor: rec.amountMinor, currency: rec.currency,
        idempotencyKey: rec.idempotencyKey });
    } catch {
      rec.processingStatus = "pending_port_error";
      this.#audit(actor, "donation.create", rec.donationId, "pending");
      return this.#donationView(actor, rec);
    }
    if (result?.paid !== true
      || result?.donationId !== rec.donationId
      || result?.amountMinor !== rec.amountMinor
      || result?.currency !== rec.currency
      || !isText(result.paymentRef, 1, 200)) {
      rec.processingStatus = "pending_port_mismatch";
      this.#audit(actor, "donation.create", rec.donationId, "pending");
      return this.#donationView(actor, rec);
    }
    rec.status = "confirmed"; rec.processingStatus = "confirmed";
    rec.paymentRef = result.paymentRef;
    rec.receiptNo = `RCPT-${++this.receiptSeq}`;
    if (this.#ledger(campaign).confirmedTotalMinor
      >= campaign.goalAmountMinor
      && campaign.status === "published") {
      campaign.status = "goal_reached"; campaign.revision++;
    }
    this.#audit(actor, "donation.create", rec.donationId, "confirmed");
    return this.#donationView(actor, rec);
  }
  withdrawDonation(actor, donationId, body = {}) {
    // কিল-সুইচেও pending অনুদান প্রত্যাহার চলে; নিশ্চিত অনুদান
    // ফেরতের পথ এখানে নেই বলে দাবিও নেই।
    this.#actor(actor);
    this.#body(body, []);
    const rec = this.donations.get(donationId);
    if (!rec || rec.tenantId !== actor.tenantId
      || rec.donorId !== actor.actorId) fail("NOT_FOUND", 404);
    if (rec.status === "withdrawn")
      return this.#donationView(actor, rec);
    if (rec.status !== "pending_payment")
      fail("INVALID_STATE", 409);
    rec.status = "withdrawn"; rec.processingStatus = "withdrawn";
    this.#audit(actor, "donation.withdraw", rec.donationId);
    return this.#donationView(actor, rec);
  }
  getReceipt(actor, donationId) {
    this.#actor(actor);
    const rec = this.donations.get(donationId);
    // রসিদ শুধু দাতার; প্রতিষ্ঠান/মডারেটরও অন্যের রসিদ পায় না।
    if (!rec || rec.tenantId !== actor.tenantId
      || rec.donorId !== actor.actorId) fail("NOT_FOUND", 404);
    return { receipt: this.#donationView(actor, rec),
      auditChain: false };
  }
  listDonations(actor, campaignSlug) {
    this.#actor(actor);
    const campaign = this.#visibleCampaign(actor, campaignSlug);
    const org = this.#orgOf(actor, campaign);
    const privileged = org?.ownerId === actor.actorId
      || this.#isModerator(actor);
    const donations = [...campaign.donations.values()]
      .filter((d) => privileged || d.donorId === actor.actorId)
      .sort((a, b) => a.seq - b.seq)
      .map((d) => this.#donationView(actor, d));
    return { donations, total: donations.length, auditChain: false };
  }

  createReport(actor, orgSlug, body) {
    this.#actor(actor); this.#writable();
    this.#body(body, ["slug", "titleBn", "titleEn", "bodyBn",
      "bodyEn", "campaignSlug", "amountUsedMinor", "currency"]);
    const org = this.#ownOrg(actor, orgSlug);
    if (["withdrawn", "suspended"].includes(org.status))
      fail("INVALID_STATE", 409);
    if (!SLUG_RE.test(body.slug ?? "")) fail("VALIDATION");
    org.reports ??= new Map();
    const existing = org.reports.get(body.slug);
    if (existing) return this.#reportView(actor, existing);
    if (org.reports.size >= this.maxReportsPerOrg)
      fail("LIMIT_REACHED", 409);
    let campaign = null;
    if (body.campaignSlug !== undefined && body.campaignSlug !== null) {
      campaign = this.campaigns.get(
        `${actor.tenantId}\0${body.campaignSlug}`);
      if (!campaign || campaign.orgSlug !== org.slug)
        fail("NOT_FOUND", 404);
    }
    let amountUsedMinor = null, currency = null;
    if (body.amountUsedMinor !== undefined
      && body.amountUsedMinor !== null) {
      if (!campaign || !Number.isSafeInteger(body.amountUsedMinor)
        || body.amountUsedMinor < 0
        || body.currency !== campaign.currency)
        fail("AMOUNT_INVALID", 422);
      // খতিয়ানের নিশ্চিত মোটের বেশি ব্যবহারের দাবি নয়।
      if (body.amountUsedMinor
        > this.#ledger(campaign).confirmedTotalMinor)
        fail("REPORT_EXCEEDS_LEDGER", 422);
      amountUsedMinor = body.amountUsedMinor;
      currency = body.currency;
    }
    const rec = { slug: body.slug, seq: ++this.seq,
      tenantId: actor.tenantId, orgSlug: org.slug,
      campaignSlug: campaign?.slug ?? null,
      titleBn: this.#plain(body.titleBn, 3, 160),
      titleEn: this.#plain(body.titleEn, 3, 160),
      bodyBn: this.#plain(body.bodyBn, 10, 3000),
      bodyEn: this.#plain(body.bodyEn, 10, 3000),
      amountUsedMinor, currency,
      status: "draft", revision: 1 };
    org.reports.set(rec.slug, rec);
    this.#audit(actor, "report.create", rec.slug);
    return this.#reportView(actor, rec);
  }
  #report(actor, orgSlug, reportSlug, { own = false } = {}) {
    const org = own ? this.#ownOrg(actor, orgSlug)
      : this.#org(actor, orgSlug);
    const rec = org.reports?.get(reportSlug);
    if (!rec) fail("NOT_FOUND", 404);
    if (!own && rec.status !== "published"
      && org.ownerId !== actor.actorId && !this.#isModerator(actor))
      fail("NOT_FOUND", 404);
    return { org, rec };
  }
  publishReport(actor, orgSlug, reportSlug, body = {}) {
    this.#actor(actor); this.#writable();
    this.#body(body, []);
    const { org, rec } = this.#report(actor, orgSlug, reportSlug,
      { own: true });
    if (org.status !== "verified") fail("ORG_NOT_VERIFIED", 422);
    if (rec.status === "published")
      return this.#reportView(actor, rec);
    if (rec.status !== "draft") fail("INVALID_STATE", 409);
    rec.status = "published"; rec.revision++;
    this.#audit(actor, "report.publish", rec.slug);
    return this.#reportView(actor, rec);
  }
  withdrawReport(actor, orgSlug, reportSlug, body = {}) {
    this.#actor(actor);
    this.#body(body, []);
    const { rec } = this.#report(actor, orgSlug, reportSlug,
      { own: true });
    if (rec.status === "withdrawn")
      return this.#reportView(actor, rec);
    rec.status = "withdrawn"; rec.revision++;
    this.#audit(actor, "report.withdraw", rec.slug);
    return this.#reportView(actor, rec);
  }
  listReports(actor, orgSlug) {
    this.#actor(actor);
    const org = this.#org(actor, orgSlug);
    if (org.ownerId !== actor.actorId && !this.#isModerator(actor)
      && org.status !== "verified") fail("NOT_FOUND", 404);
    const reports = [...(org.reports?.values() ?? [])]
      .filter((r) => org.ownerId === actor.actorId
        || this.#isModerator(actor) || r.status === "published")
      .sort((a, b) => b.seq - a.seq)
      .map((r) => this.#reportView(actor, r));
    return { reports, total: reports.length, auditChain: false };
  }

  screenData(actor, orgSlug = null, campaignSlug = null) {
    this.#actor(actor);
    const orgs = this.listOrgs(actor).orgs;
    const campaigns = this.listCampaigns(actor,
      { orgSlug }).campaigns;
    let org = null, campaign = null, reports = [];
    if (orgSlug) {
      const found = this.getOrg(actor, orgSlug);
      org = found.org; reports = found.reports;
    }
    if (campaignSlug)
      campaign = this.getCampaign(actor, campaignSlug).campaign;
    return { role: actor.role, orgs, campaigns, org, campaign,
      reports, writesFrozen: this.#frozen(),
      verificationPortBound: this.verificationPortBound(),
      paymentPortBound: this.paymentPortBound(),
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
    this.#role(actor, "tenant_admin");
    const orgs = [...this.orgs.values()]
      .filter((o) => o.tenantId === actor.tenantId);
    const campaigns = [...this.campaigns.values()]
      .filter((c) => c.tenantId === actor.tenantId);
    const byOrgStatus = {}, byCampaignStatus = {};
    for (const s of ORG_STATES) byOrgStatus[s] = 0;
    for (const s of CAMPAIGN_STATES) byCampaignStatus[s] = 0;
    for (const o of orgs) byOrgStatus[o.status]++;
    for (const c of campaigns) byCampaignStatus[c.status]++;
    const confirmedByCurrency = {};
    let confirmedDonations = 0, pendingDonations = 0;
    let anonymousConfirmed = 0;
    for (const c of campaigns) {
      for (const d of c.donations.values()) {
        if (d.status === "confirmed") {
          confirmedDonations++;
          confirmedByCurrency[d.currency] =
            (confirmedByCurrency[d.currency] ?? 0) + d.amountMinor;
          if (d.visibilityPref === "anonymous")
            anonymousConfirmed++;
        } else if (d.status === "pending_payment") {
          pendingDonations++;
        }
      }
    }
    const reports = orgs.flatMap((o) =>
      [...(o.reports?.values() ?? [])]);
    return { orgs: orgs.length, byOrgStatus,
      verifiedOrgs: byOrgStatus.verified,
      campaigns: campaigns.length, byCampaignStatus,
      publishedCampaigns: byCampaignStatus.published,
      confirmedDonations, pendingDonations, anonymousConfirmed,
      confirmedDonationMinorByCurrency: confirmedByCurrency,
      publishedReports: reports.filter((r) =>
        r.status === "published").length,
      // settlement প্রমাণিত নয়; পৌঁছানো অর্থের দাবি ০।
      fundsDelivered: 0, settlementStatus: "pending_settlement",
      verificationPortBound: this.verificationPortBound(),
      paymentPortBound: this.paymentPortBound(),
      writesFrozen: this.#frozen(), auditChain: false,
      customers: 0, revenue: 0, pilot: 0 };
  }
}
