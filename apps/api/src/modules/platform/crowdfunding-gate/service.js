// ধাপ ৯৮১–৯৮৫ ক্রাউডফান্ডিং আইনি দরজা মূল প্রবাহ। স্মৃতিভিত্তিক
// রেফারেন্স সেবা: উৎপাদনে Map-এর জায়গায় টেবিল বসবে,
// অবস্থা-যন্ত্র ও অনুমতির নিয়মই চুক্তি।
// সৎ সীমা: এই মডিউল আইনি পরামর্শ দেয় না (legalAdvice:false) এবং
// আইনসম্মত/লাইসেন্সপ্রাপ্ত বলে দাবি করে না
// (lawfulnessClaimed:false)। legalVerificationPort অসংযুক্ত/
// অস্বীকার/ব্যর্থ/অমিল হলে পর্যালোচনা pending_legal_verification
// থাকে, উপসংহার বসে না। paymentPort অসংযুক্ত/ব্যর্থ/অমিল হলে
// অর্থ ধরে রাখা ও ফেরতের প্রস্তুতি pending_payment_readiness থাকে।
// এই মডিউলে অর্থ নেওয়ার কোনো পথই নেই: পরিমাণের ক্ষেত্র নেই,
// fundsCollected/fundsMoved সবসময় false, আগ্রহ মানেই অর্থ নয় এবং
// বিপণন-সম্মতি কখনো নেওয়া হয় না। দরজা খোলা কার্যকর হয় শুধু
// যখন খোলার সিদ্ধান্তের ভিত্তি-সারসংক্ষেপ (basisDigest) বর্তমান
// ভিত্তির সঙ্গে হুবহু মেলে; পর্যালোচনা/শর্ত/প্রমাণ বদলালেই দরজা
// নিজে থেকে বন্ধ। অন্য ভাড়াটের বা অপ্রকাশ্য রেকর্ড NOT_FOUND।
// তারিখ/সময় কোথাও নেই; ক্রম শুধু seq দিয়ে, প্রমাণ মেয়াদোত্তীর্ণ
// হয় পর্যালোচকের expired চিহ্নে।
import { createHash } from "node:crypto";
import { fail } from "./errors.js";

// ভূমিকা শুধু ভাড়াটে-সদস্যপদ থেকে: tenant_admin পর্যালোচনা জমা ও
// সিদ্ধান্ত, editor আইনি পর্যালোচক/শর্ত-যাচাইকারী, member আগ্রহী
// ব্যবহারকারী/দর্শক। কর্মী ভূমিকা staffGrant থাকলেও denied।
export const CROWDFUNDING_GATE_ROLES = Object.freeze([
  "tenant_admin", "editor", "member",
]);
export const REVIEW_STATES = Object.freeze([
  "pending_legal_verification", "verified", "rejected",
  "suspended", "withdrawn",
]);
export const CONCLUSION_CODES = Object.freeze([
  "permitted", "permitted_with_conditions", "not_permitted",
]);
export const PAYMENT_READINESS_STATES = Object.freeze([
  "pending_payment_readiness", "ready", "not_ready",
]);
export const CONDITION_STATES = Object.freeze([
  "pending", "unmet", "met", "expired",
]);
export const DECISIONS = Object.freeze(["open", "closed"]);
// শর্তের স্থির তালিকা: তৈরি/মোছা যায় না। derived শর্ত হাতে
// পূরণ করা যায় না — আইনি/পেমেন্ট পোর্টের ফল থেকেই আসে।
export const GATE_CONDITIONS = Object.freeze([
  { key: "legal_review_completed", derived: "legal",
    bn: "আইনি পর্যালোচনা সম্পূর্ণ ও যাচাই পোর্টে নিশ্চিত",
    en: "Legal review completed and confirmed by the verification port" },
  { key: "licence_permission_confirmed", derived: "legal",
    bn: "এই এলাকার জন্য অনুমতি/লাইসেন্সের শর্ত নিশ্চিত",
    en: "Permission/licence conditions confirmed for this jurisdiction" },
  { key: "escrow_holding_ready", derived: "payment",
    bn: "অর্থ ধরে রাখা ও ফেরতের পেমেন্ট ব্যবস্থা প্রস্তুত",
    en: "Escrow holding and refund payment arrangement ready" },
  { key: "refund_rules_published", derived: null,
    bn: "অর্থ ধরে রাখা ও ফেরতের নিয়ম প্রকাশিত (বাংলা ও ইংরেজি)",
    en: "Escrow and refund rules published (Bangla and English)" },
  { key: "identity_kyc_aml_ready", derived: null,
    bn: "পরিচয় যাচাই ও অর্থ-পাচার প্রতিরোধের প্রক্রিয়া প্রস্তুত",
    en: "Identity verification and anti-money-laundering process ready" },
  { key: "fee_tax_disclosure_ready", derived: null,
    bn: "ফি ও করের প্রকাশনা প্রস্তুত",
    en: "Fee and tax disclosure ready" },
  { key: "complaint_dispute_ready", derived: null,
    bn: "অভিযোগ ও বিরোধ নিষ্পত্তির প্রক্রিয়া প্রস্তুত",
    en: "Complaint and dispute process ready" },
  { key: "privacy_consent_ready", derived: null,
    bn: "গোপনীয়তা ও সম্মতির প্রক্রিয়া প্রস্তুত",
    en: "Privacy and consent process ready" },
]);
const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "userId", "user_id", "role", "staffGrant", "isAdmin", "superAdmin",
  "status", "state", "gateState", "gateOpen", "open", "conclusion",
  "conclusionCode", "verificationRef", "verificationStatus",
  "paymentRef", "paymentStatus", "legalAdvice", "lawful",
  "lawfulnessClaimed", "licensed", "licenceNo", "licenseNo",
  "amount", "amountMinor", "donationAmount", "pledgeAmount",
  "currency", "paid", "fundsCollected", "fundsMoved",
  "moneyCollectionEnabled", "crowdfundingLaunched", "basisDigest",
  "contentDigest", "decidedBy", "checkedBy", "createdBy",
  "marketingConsent", "marketing", "exportable", "auditChain",
  "writesEnabled", "killSwitch", "legalPortBound", "paymentPortBound",
  "revision", "seq", "interestCount", "views", "popularity",
  "phone", "phoneNumber", "email", "whatsapp", "telegram",
  "contactInfo", "address", "bkashNumber", "nagadNumber",
  "bankAccount", "accountNumber", "cardNumber", "payoutAccount",
  "createdAt", "updatedAt", "decidedAt", "expiresAt", "expiryDate"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SLUG_RE = /^[a-z][a-z0-9-]{2,127}$/;
const REF_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{2,127}$/;
const MARKUP_RE = /<[^>]*>|javascript:|on\w+\s*=|https?:\/\/|www\./i;
const SECRET_RE = /(password\s*[:=]|passwd\s*[:=]|api[_-]?key\s*[:=]|bearer\s+[A-Za-z0-9]|private[_-]?key|-----BEGIN|token\s*[:=])/i;
const CONTACT_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}|(?:\+?\d[\s-]?){10,}/;
// নিষিদ্ধ দাবি: শব্দ-ছাঁকনি প্রমাণ নয় (ঘোষিত) — আসল দরজা পোর্ট।
const PROHIBITED_CLAIMS = [
  "guaranteed profit", "guaranteed return", "no risk",
  "risk free", "fully licensed", "legally approved",
  "lawful guaranteed", "double your money",
  "লাভের গ্যারান্টি", "ঝুঁকি নেই", "আইনসম্মত নিশ্চিত",
  "লাইসেন্সপ্রাপ্ত নিশ্চিত", "টাকা দ্বিগুণ",
];
const isText = (v, min, max) =>
  typeof v === "string" && v.trim().length >= min && v.length <= max
  && !/[\u0000-\u001f]/.test(v);
const digest = (v) => createHash("sha256")
  .update(JSON.stringify(v)).digest("hex");
const normalize = (v) => String(v ?? "").toLowerCase()
  .replaceAll("0", "o").replaceAll("1", "i").replaceAll("3", "e")
  .replaceAll("4", "a").replaceAll("5", "s").replaceAll("7", "t")
  .replace(/[^a-z0-9\u0980-\u09ff]+/g, "");
const hasTerm = (text, terms) => {
  const flat = normalize(text);
  return terms.some((t) => flat.includes(normalize(t)));
};

export class CrowdfundingGateService {
  // legalVerificationPort: async ({tenantId, reviewId,
  // jurisdictionLabel, contentDigest}) => {decision:
  // "verified"|"rejected", conclusionCode, verificationRef,
  // reviewId, jurisdictionLabel, contentDigest} — যাচাইকৃত
  // উপসংহারের একমাত্র পথ; এটি আইনি পরামর্শ নয়।
  // paymentPort: async ({tenantId, reviewId, purpose:
  // "escrow_readiness", escrowDigest}) => {ready:true,
  // paymentRef, reviewId, escrowDigest} — অর্থ ধরে রাখা/ফেরতের
  // প্রস্তুতির একমাত্র পথ; এতে কোনো অর্থ নড়ে না।
  constructor({ writesEnabled = true, killSwitch = null,
    legalVerificationPort = null, paymentPort = null,
    portTimeoutMs = 5000, maxReviewsPerTenant = 50,
    maxDecisionsPerReview = 200, maxInterestPerTenant = 10000,
    maxAuditRows = 5000 } = {}) {
    this.writesEnabled = writesEnabled;
    this.killSwitch = killSwitch;
    this.legalVerificationPort = legalVerificationPort;
    this.paymentPort = paymentPort;
    this.portTimeoutMs = portTimeoutMs;
    this.maxReviewsPerTenant = maxReviewsPerTenant;
    this.maxDecisionsPerReview = maxDecisionsPerReview;
    this.maxInterestPerTenant = maxInterestPerTenant;
    this.maxAuditRows = maxAuditRows;
    this.reviews = new Map(); // `${tenantId}\0${reviewId}` -> record
    this.interests = new Map(); // interestId -> record
    this.audit = []; this.auditDropped = 0; this.seq = 0;
    this.interestSeq = 0;
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !CROWDFUNDING_GATE_ROLES.includes(actor.role))
      fail("FORBIDDEN", 403);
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
        return this.killSwitch.isEnabled("crowdfunding-gate") === false;
      } catch { return true; }
    }
    return false;
  }
  #writable() { if (this.#frozen()) fail("MODULE_DISABLED", 503); }
  isFrozen() { return this.#frozen(); }
  legalPortBound() {
    return typeof this.legalVerificationPort === "function";
  }
  paymentPortBound() { return typeof this.paymentPort === "function"; }
  #audit(actor, action, targetId, outcome = "ok") {
    // অডিটে শুধু কাজ ও লক্ষ্য-চাবি; লেখা/প্রমাণ/কারণের মান নয়।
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
    if (hasTerm(value, PROHIBITED_CLAIMS))
      fail("PROHIBITED_CLAIM", 422);
    return value.trim();
  }
  #reason(body) {
    return {
      reasonBn: this.#plain(body.reasonBn, 3, 500),
      reasonEn: this.#plain(body.reasonEn, 3, 500),
    };
  }
  #review(actor, reviewId) {
    const rec = typeof reviewId === "string"
      ? this.reviews.get(`${actor.tenantId}\0${reviewId}`) : undefined;
    if (!rec) fail("NOT_FOUND", 404);
    return rec;
  }
  #privileged(actor, rec) {
    return rec.createdBy === actor.actorId
      || actor.role === "editor" || actor.role === "tenant_admin";
  }
  #visibleReview(actor, reviewId) {
    const rec = this.#review(actor, reviewId);
    if (!this.#privileged(actor, rec)) fail("NOT_FOUND", 404);
    return rec;
  }
  #definition(body, existing = null) {
    const pick = (f) => body[f] !== undefined
      ? body[f] : existing?.[f];
    const def = {
      titleBn: this.#plain(pick("titleBn"), 3, 160),
      titleEn: this.#plain(pick("titleEn"), 3, 160),
      jurisdictionLabel: this.#plain(pick("jurisdictionLabel"), 2, 80),
      reviewerLabel: this.#plain(pick("reviewerLabel"), 2, 120),
      scopeBn: this.#plain(pick("scopeBn"), 10, 1000),
      scopeEn: this.#plain(pick("scopeEn"), 10, 1000),
      escrowRulesBn: this.#plain(pick("escrowRulesBn"), 20, 2000),
      escrowRulesEn: this.#plain(pick("escrowRulesEn"), 20, 2000),
      refundRulesBn: this.#plain(pick("refundRulesBn"), 20, 2000),
      refundRulesEn: this.#plain(pick("refundRulesEn"), 20, 2000),
      feeDisclosureBn: this.#plain(pick("feeDisclosureBn"), 10, 1000),
      feeDisclosureEn: this.#plain(pick("feeDisclosureEn"), 10, 1000),
    };
    if (/\d{8,}/.test(def.jurisdictionLabel.replace(/[\s-]/g, ""))
      || /\d{8,}/.test(def.reviewerLabel.replace(/[\s-]/g, "")))
      fail("CONTACT_NOT_ALLOWED", 422);
    return def;
  }
  #contentDigest(rec) {
    return digest([rec.reviewId, rec.titleBn, rec.titleEn,
      rec.jurisdictionLabel, rec.reviewerLabel, rec.scopeBn,
      rec.scopeEn, rec.escrowRulesBn, rec.escrowRulesEn,
      rec.refundRulesBn, rec.refundRulesEn, rec.feeDisclosureBn,
      rec.feeDisclosureEn]);
  }
  #escrowDigest(rec) {
    return digest([rec.reviewId, rec.jurisdictionLabel,
      rec.escrowRulesBn, rec.escrowRulesEn, rec.refundRulesBn,
      rec.refundRulesEn]);
  }
  #freshConditions() {
    const map = new Map();
    for (const c of GATE_CONDITIONS)
      map.set(c.key, { key: c.key, metStatus: c.derived
        ? "pending" : "unmet", evidenceRef: null, checkedBy: null,
        noteBn: null, noteEn: null, revision: 1 });
    return map;
  }
  // derived শর্তের আসল অবস্থা পোর্টের ফল থেকে; সংরক্ষিত মান নয়।
  #conditionViews(rec) {
    return GATE_CONDITIONS.map((c) => {
      const stored = rec.conditions.get(c.key);
      let metStatus = stored.metStatus;
      if (c.key === "legal_review_completed")
        metStatus = rec.status === "verified" ? "met"
          : rec.status === "rejected" ? "unmet" : "pending";
      if (c.key === "licence_permission_confirmed")
        metStatus = rec.status === "verified"
          && ["permitted", "permitted_with_conditions"]
            .includes(rec.conclusionCode) ? "met"
          : rec.status === "verified" || rec.status === "rejected"
            ? "unmet" : "pending";
      if (c.key === "escrow_holding_ready")
        metStatus = rec.paymentStatus === "ready" ? "met"
          : rec.paymentStatus === "not_ready" ? "unmet" : "pending";
      return { key: c.key, descriptionBn: c.bn, descriptionEn: c.en,
        derived: c.derived, metStatus,
        evidenceRef: c.derived ? null : stored.evidenceRef,
        noteBn: c.derived ? null : stored.noteBn,
        noteEn: c.derived ? null : stored.noteEn,
        revision: stored.revision };
    });
  }
  #basisDigest(rec) {
    return digest([this.#contentDigest(rec), rec.status,
      rec.conclusionCode, rec.verificationRef, rec.paymentStatus,
      rec.paymentRef,
      this.#conditionViews(rec).map((c) =>
        [c.key, c.metStatus, c.evidenceRef, c.revision])]);
  }
  #latestDecision(rec) {
    return rec.decisions.length
      ? rec.decisions[rec.decisions.length - 1] : null;
  }
  // দরজার কার্যকর অবস্থা: সিদ্ধান্ত একা যথেষ্ট নয়, ভিত্তি মিলতে
  // হবে। যেকোনো বদল/স্থগিত/প্রত্যাহার/বন্ধ-সুইচে বন্ধ।
  #gate(rec, jurisdictionLabel = null) {
    const reasons = [];
    if (!rec) reasons.push("no_review");
    else {
      if (jurisdictionLabel !== null
        && jurisdictionLabel !== rec.jurisdictionLabel)
        reasons.push("jurisdiction_mismatch");
      if (rec.status === "withdrawn") reasons.push("withdrawn");
      if (rec.status === "suspended") reasons.push("suspended");
      if (rec.status === "pending_legal_verification")
        reasons.push("legal_verification_pending");
      if (rec.status === "rejected") reasons.push("legal_rejected");
      if (rec.status === "verified"
        && rec.conclusionCode === "not_permitted")
        reasons.push("conclusion_not_permitted");
      if (rec.paymentStatus !== "ready")
        reasons.push("payment_readiness_pending");
      const unmet = this.#conditionViews(rec)
        .filter((c) => c.metStatus !== "met").map((c) => c.key);
      if (unmet.length) reasons.push("conditions_unmet");
      const latest = this.#latestDecision(rec);
      if (!latest || latest.decision !== "open")
        reasons.push("decision_missing_or_closed");
      else if (latest.basisDigest !== this.#basisDigest(rec))
        reasons.push("basis_changed");
    }
    if (this.#frozen()) reasons.push("module_disabled");
    const open = reasons.length === 0;
    return { gateState: open ? "open" : "closed", gateOpen: open,
      reasons,
      unmetConditions: rec ? this.#conditionViews(rec)
        .filter((c) => c.metStatus !== "met").map((c) => c.key) : [],
      // দরজা খুললেও এই মডিউল অর্থ নেয় না বা চালু করে না।
      moneyCollectionEnabled: open,
      moneyCollectionInModule: false, fundsCollected: false,
      fundsMoved: false, crowdfundingLaunched: false,
      legalAdvice: false, lawfulnessClaimed: false,
      auditChain: false };
  }
  #reviewView(actor, rec) {
    const privileged = this.#privileged(actor, rec);
    return {
      reviewId: rec.reviewId, seq: rec.seq,
      titleBn: rec.titleBn, titleEn: rec.titleEn,
      jurisdictionLabel: rec.jurisdictionLabel,
      reviewerLabel: privileged ? rec.reviewerLabel : null,
      scopeBn: rec.scopeBn, scopeEn: rec.scopeEn,
      // ফেরত/ধরে রাখার নিয়ম বন্ধ অবস্থাতেও প্রকাশ্য — লুকানো নয়।
      escrowRulesBn: rec.escrowRulesBn,
      escrowRulesEn: rec.escrowRulesEn,
      refundRulesBn: rec.refundRulesBn,
      refundRulesEn: rec.refundRulesEn,
      feeDisclosureBn: rec.feeDisclosureBn,
      feeDisclosureEn: rec.feeDisclosureEn,
      status: rec.status,
      legalVerificationStatus: rec.status,
      conclusionCode: rec.conclusionCode,
      verificationRef: privileged ? rec.verificationRef : null,
      paymentStatus: rec.paymentStatus,
      paymentReadinessStatus: rec.paymentStatus,
      paymentRef: privileged ? rec.paymentRef : null,
      owner: rec.createdBy === actor.actorId,
      revision: rec.revision,
      conditions: this.#conditionViews(rec).map((c) => privileged
        ? c : { ...c, evidenceRef: null, noteBn: null, noteEn: null }),
      decisions: rec.decisions.map((d) => ({
        seq: d.seq, decision: d.decision,
        rationaleBn: d.rationaleBn, rationaleEn: d.rationaleEn,
        reviewId: d.reviewId })),
      gate: this.#gate(rec),
      legalPortBound: this.legalPortBound(),
      paymentPortBound: this.paymentPortBound(),
      legalAdvice: false, lawfulnessClaimed: false,
      fundsCollected: false, fundsMoved: false, auditChain: false,
    };
  }
  async #callPort(port, payload) {
    if (typeof port !== "function") return null;
    try {
      return await Promise.race([
        Promise.resolve().then(() => port(payload)),
        new Promise((resolve) => {
          const t = setTimeout(() => resolve(null),
            this.portTimeoutMs);
          t.unref?.();
        }),
      ]);
    } catch { return null; }
  }

  createReview(actor, body = {}) {
    this.#role(actor, "tenant_admin"); this.#writable();
    this.#body(body, ["reviewId", "titleBn", "titleEn",
      "jurisdictionLabel", "reviewerLabel", "scopeBn", "scopeEn",
      "escrowRulesBn", "escrowRulesEn", "refundRulesBn",
      "refundRulesEn", "feeDisclosureBn", "feeDisclosureEn"]);
    if (!SLUG_RE.test(body.reviewId ?? "")) fail("VALIDATION");
    const def = this.#definition(body);
    const key = `${actor.tenantId}\0${body.reviewId}`;
    const existing = this.reviews.get(key);
    if (existing) {
      if (existing.createdBy === actor.actorId
        && this.#contentDigest(existing)
          === this.#contentDigest({ reviewId: body.reviewId, ...def }))
        return { review: this.#reviewView(actor, existing),
          duplicate: true };
      fail("REVIEW_EXISTS", 409);
    }
    const mine = [...this.reviews.values()]
      .filter((r) => r.tenantId === actor.tenantId).length;
    if (mine >= this.maxReviewsPerTenant) fail("LIMIT_REACHED", 409);
    const rec = { tenantId: actor.tenantId, reviewId: body.reviewId,
      seq: ++this.seq, createdBy: actor.actorId, ...def,
      status: "pending_legal_verification", conclusionCode: null,
      verificationRef: null,
      paymentStatus: "pending_payment_readiness", paymentRef: null,
      conditions: this.#freshConditions(), decisions: [],
      decisionKeys: new Map(), revision: 1 };
    this.reviews.set(key, rec);
    this.#audit(actor, "review.create", rec.reviewId);
    return { review: this.#reviewView(actor, rec) };
  }
  listReviews(actor) {
    this.#role(actor, "tenant_admin", "editor");
    const reviews = [...this.reviews.values()]
      .filter((r) => r.tenantId === actor.tenantId)
      .sort((a, b) => a.seq - b.seq)
      .map((r) => this.#reviewView(actor, r));
    return { reviews, total: reviews.length, legalAdvice: false,
      auditChain: false };
  }
  getReview(actor, reviewId) {
    this.#actor(actor);
    return { review: this.#reviewView(actor,
      this.#visibleReview(actor, reviewId)) };
  }
  updateReview(actor, reviewId, body = {}) {
    this.#role(actor, "tenant_admin"); this.#writable();
    this.#body(body, ["titleBn", "titleEn", "jurisdictionLabel",
      "reviewerLabel", "scopeBn", "scopeEn", "escrowRulesBn",
      "escrowRulesEn", "refundRulesBn", "refundRulesEn",
      "feeDisclosureBn", "feeDisclosureEn", "expectedRevision"]);
    const rec = this.#review(actor, reviewId);
    if (rec.createdBy !== actor.actorId) fail("NOT_FOUND", 404);
    if (["withdrawn", "suspended"].includes(rec.status))
      fail("INVALID_STATE", 409);
    if (body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    Object.assign(rec, this.#definition(body, rec));
    // যেকোনো বদলে যাচাই ও পেমেন্ট-প্রস্তুতি আবার pending, হাতে
    // চিহ্নিত শর্ত আবার unmet — পুরনো ভিত্তিতে দরজা খোলা নয়।
    rec.status = "pending_legal_verification";
    rec.conclusionCode = null; rec.verificationRef = null;
    rec.paymentStatus = "pending_payment_readiness";
    rec.paymentRef = null;
    rec.conditions = this.#freshConditions();
    rec.revision++;
    this.#audit(actor, "review.update", rec.reviewId);
    return { review: this.#reviewView(actor, rec) };
  }
  async submitLegalVerification(actor, reviewId, body = {}) {
    this.#role(actor, "tenant_admin", "editor"); this.#writable();
    this.#body(body, []);
    const rec = this.#review(actor, reviewId);
    if (rec.createdBy === actor.actorId) fail("SELF_REVIEW", 403);
    if (["withdrawn", "suspended"].includes(rec.status))
      fail("INVALID_STATE", 409);
    const contentDigest = this.#contentDigest(rec);
    const result = await this.#callPort(this.legalVerificationPort, {
      tenantId: actor.tenantId, reviewId: rec.reviewId,
      jurisdictionLabel: rec.jurisdictionLabel, contentDigest });
    // বদলে গেলে পুরনো উত্তরে যাচাই বসে না।
    if (this.#contentDigest(rec) !== contentDigest
      || ["withdrawn", "suspended"].includes(rec.status))
      fail("REVISION_CONFLICT", 409);
    const ok = result && result.reviewId === rec.reviewId
      && result.jurisdictionLabel === rec.jurisdictionLabel
      && result.contentDigest === contentDigest
      && REF_RE.test(result.verificationRef ?? "")
      && CONCLUSION_CODES.includes(result.conclusionCode)
      && ["verified", "rejected"].includes(result.decision);
    if (!ok) {
      // অসংযুক্ত/অস্বীকার/ব্যর্থ/অমিল = সৎ pending, দাবি নয়।
      rec.status = "pending_legal_verification";
      rec.conclusionCode = null; rec.verificationRef = null;
      rec.revision++;
      this.#audit(actor, "review.verify", rec.reviewId, "pending");
      return { review: this.#reviewView(actor, rec),
        legalVerificationStatus: "pending_legal_verification",
        legalAdvice: false, lawfulnessClaimed: false };
    }
    rec.status = result.decision;
    rec.conclusionCode = result.conclusionCode;
    rec.verificationRef = result.verificationRef;
    rec.revision++;
    this.#audit(actor, "review.verify", rec.reviewId, result.decision);
    return { review: this.#reviewView(actor, rec),
      legalVerificationStatus: rec.status,
      legalAdvice: false, lawfulnessClaimed: false };
  }
  async checkPaymentReadiness(actor, reviewId, body = {}) {
    this.#role(actor, "tenant_admin", "editor"); this.#writable();
    this.#body(body, []);
    const rec = this.#review(actor, reviewId);
    if (rec.createdBy === actor.actorId) fail("SELF_REVIEW", 403);
    if (["withdrawn", "suspended"].includes(rec.status))
      fail("INVALID_STATE", 409);
    const escrowDigest = this.#escrowDigest(rec);
    const result = await this.#callPort(this.paymentPort, {
      tenantId: actor.tenantId, reviewId: rec.reviewId,
      purpose: "escrow_readiness", escrowDigest });
    if (this.#escrowDigest(rec) !== escrowDigest
      || ["withdrawn", "suspended"].includes(rec.status))
      fail("REVISION_CONFLICT", 409);
    const ready = result && result.ready === true
      && result.reviewId === rec.reviewId
      && result.escrowDigest === escrowDigest
      && REF_RE.test(result.paymentRef ?? "");
    const notReady = result && result.ready === false
      && result.reviewId === rec.reviewId
      && result.escrowDigest === escrowDigest;
    if (ready) {
      rec.paymentStatus = "ready"; rec.paymentRef = result.paymentRef;
    } else if (notReady) {
      rec.paymentStatus = "not_ready"; rec.paymentRef = null;
    } else {
      // অসংযুক্ত/ব্যর্থ/অমিল = সৎ pending; অর্থ নড়েনি।
      rec.paymentStatus = "pending_payment_readiness";
      rec.paymentRef = null;
    }
    rec.revision++;
    this.#audit(actor, "review.payment_readiness", rec.reviewId,
      rec.paymentStatus);
    return { review: this.#reviewView(actor, rec),
      paymentReadinessStatus: rec.paymentStatus,
      fundsMoved: false, fundsCollected: false };
  }
  patchCondition(actor, conditionKey, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["reviewId", "metStatus", "evidenceRef",
      "noteBn", "noteEn", "expectedRevision"]);
    const rec = this.#review(actor, body.reviewId);
    const catalogue = GATE_CONDITIONS.find((c) => c.key === conditionKey);
    if (!catalogue) fail("NOT_FOUND", 404);
    if (catalogue.derived) fail("DERIVED_CONDITION", 422);
    if (rec.createdBy === actor.actorId) fail("SELF_REVIEW", 403);
    if (["withdrawn", "suspended"].includes(rec.status))
      fail("INVALID_STATE", 409);
    if (!["met", "unmet", "expired"].includes(body.metStatus))
      fail("VALIDATION");
    // পূরণ চিহ্নিত করা লেখা; unmet/expired আটকানো — বন্ধ-সুইচেও চলে।
    if (body.metStatus === "met") this.#writable();
    const stored = rec.conditions.get(conditionKey);
    if (body.expectedRevision !== stored.revision)
      fail("REVISION_CONFLICT", 409);
    if (body.metStatus === "met") {
      if (!REF_RE.test(body.evidenceRef ?? "")) fail("VALIDATION");
      stored.evidenceRef = body.evidenceRef;
      stored.noteBn = this.#plain(body.noteBn, 3, 500);
      stored.noteEn = this.#plain(body.noteEn, 3, 500);
    } else {
      stored.evidenceRef = null;
      stored.noteBn = body.noteBn === undefined ? null
        : this.#plain(body.noteBn, 3, 500);
      stored.noteEn = body.noteEn === undefined ? null
        : this.#plain(body.noteEn, 3, 500);
    }
    stored.metStatus = body.metStatus;
    stored.checkedBy = actor.actorId;
    stored.revision++;
    rec.revision++;
    this.#audit(actor, "condition.patch",
      `${rec.reviewId}:${conditionKey}`, body.metStatus);
    return { review: this.#reviewView(actor, rec),
      condition: this.#conditionViews(rec)
        .find((c) => c.key === conditionKey) };
  }
  #latestReview(actor) {
    const mine = [...this.reviews.values()]
      .filter((r) => r.tenantId === actor.tenantId)
      .sort((a, b) => a.seq - b.seq);
    return mine.length ? mine[mine.length - 1] : null;
  }
  getGate(actor, { reviewId = null, jurisdictionLabel = null } = {}) {
    this.#actor(actor);
    const rec = reviewId ? this.#review(actor, reviewId)
      : this.#latestReview(actor);
    const gate = this.#gate(rec, jurisdictionLabel);
    return {
      gate, gateState: gate.gateState, gateOpen: gate.gateOpen,
      reasons: gate.reasons, unmetConditions: gate.unmetConditions,
      // বন্ধ অবস্থায় সৎ বার্তা ও কারণ সবার জন্য প্রকাশ্য।
      closedMessageBn: gate.gateOpen ? null
        : "ক্রাউডফান্ডিং এখনো চালু নয়; আইনি পর্যালোচনা ও সব শর্ত সম্পূর্ণ না হলে অর্থ দেওয়ার কোনো পথ নেই। আগ্রহ জানানো যায়, অর্থ নয়। এটি আইনি পরামর্শ নয়।",
      closedMessageEn: gate.gateOpen ? null
        : "Crowdfunding is not launched yet; until legal review and all conditions are complete there is no way to give money. You may register interest, not money. This is not legal advice.",
      review: rec ? {
        reviewId: rec.reviewId, titleBn: rec.titleBn,
        titleEn: rec.titleEn,
        jurisdictionLabel: rec.jurisdictionLabel,
        status: rec.status, conclusionCode: rec.conclusionCode,
        paymentStatus: rec.paymentStatus,
        escrowRulesBn: rec.escrowRulesBn,
        escrowRulesEn: rec.escrowRulesEn,
        refundRulesBn: rec.refundRulesBn,
        refundRulesEn: rec.refundRulesEn,
        feeDisclosureBn: rec.feeDisclosureBn,
        feeDisclosureEn: rec.feeDisclosureEn,
        conditions: this.#conditionViews(rec).map((c) => ({
          key: c.key, descriptionBn: c.descriptionBn,
          descriptionEn: c.descriptionEn, derived: c.derived,
          metStatus: c.metStatus })),
        decisions: rec.decisions.map((d) => ({
          seq: d.seq, decision: d.decision,
          rationaleBn: d.rationaleBn, rationaleEn: d.rationaleEn })),
      } : null,
      conditions: rec ? this.#conditionViews(rec).map((c) => ({
        key: c.key, descriptionBn: c.descriptionBn,
        descriptionEn: c.descriptionEn, derived: c.derived,
        metStatus: c.metStatus }))
        : GATE_CONDITIONS.map((c) => ({ key: c.key,
          descriptionBn: c.bn, descriptionEn: c.en,
          derived: c.derived, metStatus: "pending" })),
      legalVerificationStatus: rec ? rec.status
        : "pending_legal_verification",
      paymentReadinessStatus: rec ? rec.paymentStatus
        : "pending_payment_readiness",
      legalPortBound: this.legalPortBound(),
      paymentPortBound: this.paymentPortBound(),
      moneyCollectionEnabled: gate.moneyCollectionEnabled,
      moneyCollectionInModule: false, fundsCollected: false,
      fundsMoved: false, crowdfundingLaunched: false,
      legalAdvice: false, lawfulnessClaimed: false,
      writesFrozen: this.#frozen(), auditChain: false,
    };
  }
  decide(actor, body = {}) {
    this.#actor(actor);
    this.#body(body, ["reviewId", "decision", "rationaleBn",
      "rationaleEn", "expectedRevision", "idempotencyKey"]);
    const rec = this.#review(actor, body.reviewId);
    if (!DECISIONS.includes(body.decision)) fail("VALIDATION");
    if (!ID_RE.test(body.idempotencyKey ?? "")) fail("VALIDATION");
    const rationaleBn = this.#plain(body.rationaleBn, 10, 1000);
    const rationaleEn = this.#plain(body.rationaleEn, 10, 1000);
    const prior = rec.decisionKeys.get(body.idempotencyKey);
    if (prior) {
      if (prior.decision === body.decision
        && prior.rationaleBn === rationaleBn
        && prior.rationaleEn === rationaleEn
        && prior.decidedBy === actor.actorId)
        return { decision: { seq: prior.seq,
          decision: prior.decision, reviewId: rec.reviewId,
          rationaleBn: prior.rationaleBn,
          rationaleEn: prior.rationaleEn },
          gate: this.#gate(rec), duplicate: true,
          legalAdvice: false, auditChain: false };
      fail("IDEMPOTENCY_CONFLICT", 409);
    }
    if (body.decision === "open") {
      // খোলা সবচেয়ে কঠিন পথ: প্রশাসক, জমাদাতা/শর্ত-যাচাইকারী নয়,
      // বন্ধ-সুইচে নয়, সব শর্ত পূরণ ও ভিত্তি হালনাগাদ থাকতে হবে।
      this.#role(actor, "tenant_admin"); this.#writable();
      if (rec.createdBy === actor.actorId) fail("SELF_REVIEW", 403);
      const checkers = new Set([...rec.conditions.values()]
        .map((c) => c.checkedBy).filter(Boolean));
      if (checkers.has(actor.actorId)) fail("SELF_REVIEW", 403);
      if (body.expectedRevision !== rec.revision)
        fail("REVISION_CONFLICT", 409);
      const gate = this.#gate(rec);
      const blockers = gate.reasons.filter((r) =>
        r !== "decision_missing_or_closed");
      if (blockers.length)
        fail("CONDITIONS_UNMET", 422,
          { reasons: blockers, unmetConditions: gate.unmetConditions });
    } else {
      // বন্ধের সিদ্ধান্ত আটকানো: বন্ধ-সুইচেও চলে।
      this.#role(actor, "tenant_admin", "editor");
    }
    if (rec.decisions.length >= this.maxDecisionsPerReview)
      fail("LIMIT_REACHED", 409);
    const record = { seq: ++this.seq, decision: body.decision,
      rationaleBn, rationaleEn, decidedBy: actor.actorId,
      reviewId: rec.reviewId, basisDigest: this.#basisDigest(rec) };
    rec.decisions.push(record);
    rec.decisionKeys.set(body.idempotencyKey, record);
    rec.revision++;
    this.#audit(actor, "gate.decision", rec.reviewId, body.decision);
    return { decision: { seq: record.seq, decision: record.decision,
        reviewId: rec.reviewId, rationaleBn, rationaleEn },
      gate: this.#gate(rec), legalAdvice: false,
      lawfulnessClaimed: false, fundsCollected: false,
      auditChain: false };
  }
  suspendReview(actor, reviewId, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["reasonBn", "reasonEn"]);
    const rec = this.#review(actor, reviewId);
    if (rec.createdBy === actor.actorId) fail("SELF_REVIEW", 403);
    if (["withdrawn", "suspended"].includes(rec.status))
      fail("INVALID_STATE", 409);
    this.#reason(body);
    rec.status = "suspended"; rec.revision++;
    this.#audit(actor, "review.suspend", rec.reviewId);
    return { review: this.#reviewView(actor, rec) };
  }
  reinstateReview(actor, reviewId, body = {}) {
    this.#role(actor, "tenant_admin"); this.#writable();
    this.#body(body, ["reasonBn", "reasonEn"]);
    const rec = this.#review(actor, reviewId);
    if (rec.createdBy === actor.actorId) fail("SELF_REVIEW", 403);
    if (rec.status !== "suspended") fail("INVALID_STATE", 409);
    this.#reason(body);
    // ফিরিয়ে আনলে আবার pending: পুরনো যাচাই/প্রস্তুতি ফেরে না।
    rec.status = "pending_legal_verification";
    rec.conclusionCode = null; rec.verificationRef = null;
    rec.paymentStatus = "pending_payment_readiness";
    rec.paymentRef = null; rec.revision++;
    this.#audit(actor, "review.reinstate", rec.reviewId);
    return { review: this.#reviewView(actor, rec) };
  }
  withdrawReview(actor, reviewId, body = {}) {
    this.#actor(actor);
    this.#body(body, ["reasonBn", "reasonEn"]);
    const rec = this.#review(actor, reviewId);
    if (rec.createdBy !== actor.actorId
      && actor.role !== "tenant_admin") fail("NOT_FOUND", 404);
    if (rec.status === "withdrawn") fail("INVALID_STATE", 409);
    this.#reason(body);
    rec.status = "withdrawn"; rec.revision++;
    this.#audit(actor, "review.withdraw", rec.reviewId);
    return { review: this.#reviewView(actor, rec) };
  }
  #interestView(rec) {
    return { interestId: rec.interestId, seq: rec.seq,
      jurisdictionLabel: rec.jurisdictionLabel, note: rec.note,
      consentFlag: true, consentPurpose: "gate_status_only",
      marketingConsent: false, exportable: false,
      status: rec.status, moneyTaken: false, fundsCollected: false,
      legalAdvice: false, auditChain: false };
  }
  registerInterest(actor, body = {}) {
    this.#actor(actor); this.#writable();
    this.#body(body, ["jurisdictionLabel", "note", "consentFlag",
      "consentPurpose", "attestsAdult"]);
    const jurisdictionLabel = this.#plain(body.jurisdictionLabel, 2, 80);
    if (body.consentFlag !== true || body.attestsAdult !== true
      || (body.consentPurpose !== undefined
        && body.consentPurpose !== "gate_status_only"))
      fail("CONSENT_REQUIRED", 422);
    const note = body.note === undefined || body.note === null
      ? null : this.#plain(body.note, 3, 500);
    const existing = [...this.interests.values()].find((i) =>
      i.tenantId === actor.tenantId && i.userId === actor.actorId
      && i.jurisdictionLabel === jurisdictionLabel
      && i.status === "active");
    if (existing)
      return { interest: this.#interestView(existing),
        duplicate: true };
    const active = [...this.interests.values()]
      .filter((i) => i.tenantId === actor.tenantId
        && i.status === "active").length;
    if (active >= this.maxInterestPerTenant)
      fail("LIMIT_REACHED", 409);
    const rec = { interestId: `interest-${++this.interestSeq}`,
      seq: ++this.seq, tenantId: actor.tenantId,
      userId: actor.actorId, jurisdictionLabel, note,
      status: "active" };
    this.interests.set(rec.interestId, rec);
    this.#audit(actor, "interest.register", rec.interestId);
    return { interest: this.#interestView(rec) };
  }
  getInterest(actor, interestId) {
    this.#actor(actor);
    const rec = this.interests.get(interestId);
    // আগ্রহের তালিকা কারও কাছেই প্রকাশ্য নয় — নিজেরটাই শুধু।
    if (!rec || rec.tenantId !== actor.tenantId
      || rec.userId !== actor.actorId) fail("NOT_FOUND", 404);
    return { interest: this.#interestView(rec) };
  }
  withdrawInterest(actor, interestId, body = {}) {
    this.#actor(actor);
    this.#body(body, []);
    const rec = this.interests.get(interestId);
    if (!rec || rec.tenantId !== actor.tenantId
      || rec.userId !== actor.actorId) fail("NOT_FOUND", 404);
    if (rec.status === "withdrawn") fail("INVALID_STATE", 409);
    rec.status = "withdrawn";
    this.#audit(actor, "interest.withdraw", rec.interestId);
    return { interest: this.#interestView(rec) };
  }
  screenData(actor, reviewId = null, jurisdictionLabel = null) {
    this.#actor(actor);
    const gate = this.getGate(actor, { reviewId, jurisdictionLabel });
    return { role: actor.role, gate,
      writesFrozen: this.#frozen(),
      legalPortBound: this.legalPortBound(),
      paymentPortBound: this.paymentPortBound(),
      legalAdvice: false, auditChain: false };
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
    const reviews = [...this.reviews.values()]
      .filter((r) => r.tenantId === actor.tenantId);
    const byReviewStatus = {};
    for (const s of REVIEW_STATES) byReviewStatus[s] = 0;
    for (const r of reviews) byReviewStatus[r.status]++;
    const decisions = reviews.flatMap((r) => r.decisions);
    const interests = [...this.interests.values()]
      .filter((i) => i.tenantId === actor.tenantId
        && i.status === "active");
    const latest = this.#latestReview(actor);
    return { reviews: reviews.length, byReviewStatus,
      conditions: GATE_CONDITIONS.length,
      decisions: decisions.length,
      openDecisions: decisions
        .filter((d) => d.decision === "open").length,
      // আগ্রহ শুধু সংখ্যায়; পরিচয়ের তালিকা পরিসংখ্যানেও নয়।
      activeInterest: interests.length,
      gateState: this.#gate(latest).gateState,
      legalPortBound: this.legalPortBound(),
      paymentPortBound: this.paymentPortBound(),
      writesFrozen: this.#frozen(), auditChain: false,
      legalAdvice: false, lawfulnessClaimed: false,
      fundsCollected: 0, fundsMoved: 0,
      customers: 0, revenue: 0, pilot: 0 };
  }
}
