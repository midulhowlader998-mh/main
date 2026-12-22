// ধাপ ৯৭৬–৯৮০ সীমা-দরজা মূল প্রবাহ। স্মৃতিভিত্তিক রেফারেন্স সেবা:
// উৎপাদনে Map-এর জায়গায় টেবিল বসবে, অবস্থা-যন্ত্র ও অনুমতির নিয়মই
// চুক্তি।
//
// সংশোধিত পরিধি (Midul-এর সিদ্ধান্ত, খণ্ডের "ডিজিটাল সীমা" ছাপিয়ে):
// বিক্রেতারা শারীরিক পণ্য বিক্রি করতে পারবে — শারীরিক বাণিজ্য,
// হোটেল, ভ্রমণ, রেস্তোরাঁ ও রিয়েল-এস্টেট ধরনের সাইটও আটকানো নয়।
// বাদ শুধু চারটি মূল ক্ষেত্র: ডেটিং, জুয়া/বাজি, নিষিদ্ধ পণ্য/সেবা
// এবং শিশু-ক্ষতিকর বিষয়। মূল নিষিদ্ধ তালিকা এই মডিউল থেকে কোনো
// সিদ্ধান্ত, পোর্ট বা ভূমিকা দিয়েই শিথিল করা যায় না।
//
// সৎ যাচাই: তালিকাভুক্ত অনুমোদিত ধরন (শারীরিকসহ) ক্যাটালগ থেকেই
// অনুমোদিত; তালিকাভুক্ত নিষিদ্ধ ধরন/শ্রেণি সরাসরি আটকানো। অজানা
// ধরন বা নাম-বিবরণে সন্দেহজনক সংকেত থাকলে classifierPort-এর
// যাচাই লাগবে — পোর্ট অসংযুক্ত/অস্বীকার/ব্যর্থ/অমিল হলে ফল
// unknown এবং তৈরি fail-closed (creationAllowed: false), ভুয়া
// অনুমোদন কখনো নয়। পোর্ট নিষিদ্ধ ধরনকে অনুমোদিত করতে পারে না।
import { createHash } from "node:crypto";
import { fail } from "./errors.js";

// ভূমিকা ভাড়াটে-সদস্যপদ থেকে (member = সাইট মালিক, tenant_admin);
// কর্মী ভূমিকা (moderator/policy_reviewer/super_admin) শুধু
// staffGrant === true বাঁধা থাকলেই কার্যকর, নইলে denied। দেহ থেকে
// ভূমিকা/grant কখনো আসে না।
export const SCOPE_ROLES = Object.freeze([
  "member", "tenant_admin", "moderator", "policy_reviewer",
  "super_admin",
]);
export const STAFF_ROLES = Object.freeze(
  ["moderator", "policy_reviewer", "super_admin"]);
export const CHECK_DECISIONS = Object.freeze(
  ["allowed", "blocked", "unknown"]);
export const VIOLATION_STATES = Object.freeze(
  ["open", "confirmed", "dismissed"]);
export const DECISION_STATES = Object.freeze(
  ["proposed", "approved", "rejected", "revoked", "withdrawn"]);
export const DECISION_CHANGES = Object.freeze(
  ["tighten", "revoke_restriction", "record_only"]);

// অনুমোদিত ধরন ২৩টি — শারীরিক বাণিজ্য স্পষ্টভাবে ভেতরে।
const kind = (kindKey, nameBn, nameEn, category) =>
  Object.freeze({ kindKey, nameBn, nameEn, category,
    allowedStatus: "allowed" });
export const ALLOWED_KINDS = Object.freeze([
  kind("physical_goods_store", "শারীরিক পণ্যের দোকান",
    "Physical goods store", "commerce"),
  kind("digital_goods_store", "ডিজিটাল পণ্যের দোকান",
    "Digital goods store", "commerce"),
  kind("mixed_goods_store", "শারীরিক ও ডিজিটাল পণ্যের দোকান",
    "Physical and digital goods store", "commerce"),
  kind("marketplace", "বাজার-মঞ্চ", "Marketplace", "commerce"),
  kind("classifieds", "শ্রেণিবদ্ধ বিজ্ঞাপন", "Classifieds", "commerce"),
  kind("directory", "তালিকা-নির্দেশিকা", "Directory", "directory"),
  kind("education_site", "শিক্ষা প্রতিষ্ঠানের সাইট",
    "Education institution site", "education"),
  kind("course_site", "কোর্সের সাইট", "Course site", "education"),
  kind("blog", "ব্লগ", "Blog", "content"),
  kind("news_site", "সংবাদ সাইট", "News site", "content"),
  kind("magazine_site", "ম্যাগাজিন সাইট", "Magazine site", "content"),
  kind("company_site", "কোম্পানির সাইট", "Company site", "business"),
  kind("portfolio_site", "পোর্টফোলিও সাইট",
    "Portfolio site", "business"),
  kind("job_board", "চাকরির বোর্ড", "Job board", "business"),
  kind("community_forum", "সম্প্রদায় ফোরাম",
    "Community forum", "community"),
  kind("nonprofit_site", "অলাভজনক সংস্থার সাইট",
    "Nonprofit site", "community"),
  kind("real_estate_site", "রিয়েল-এস্টেট সাইট",
    "Real estate site", "services"),
  kind("hotel_site", "হোটেলের সাইট", "Hotel site", "services"),
  kind("travel_site", "ভ্রমণের সাইট", "Travel site", "services"),
  kind("restaurant_site", "রেস্তোরাঁর সাইট",
    "Restaurant site", "services"),
  kind("services_site", "সেবার সাইট", "Services site", "services"),
  kind("saas_site", "সফটওয়্যার সেবার সাইট",
    "SaaS product site", "business"),
  kind("auction_site", "নিলামের সাইট", "Auction site", "commerce"),
]);
// নিষিদ্ধ মূল ক্ষেত্র ঠিক ৪টি — এর বাইরে কিছু বাদ নয়।
const banned = (kindKey, nameBn, nameEn, rationaleBn, rationaleEn) =>
  Object.freeze({ kindKey, nameBn, nameEn, category: "prohibited",
    allowedStatus: "prohibited", rationaleBn, rationaleEn });
export const PROHIBITED_KINDS = Object.freeze([
  banned("dating", "ডেটিং", "Dating",
    "ডেটিং সেবা এই প্ল্যাটফর্মের পরিধির বাইরে।",
    "Dating services are outside this platform's scope."),
  banned("gambling_betting", "জুয়া ও বাজি", "Gambling and betting",
    "জুয়া, বাজি ও ক্যাসিনো-ধরনের সেবা চলবে না।",
    "Gambling, betting and casino-style services are not allowed."),
  banned("prohibited_goods_services", "নিষিদ্ধ পণ্য ও সেবা",
    "Prohibited goods and services",
    "আইনত নিষিদ্ধ বা প্ল্যাটফর্ম-নিষিদ্ধ পণ্য/সেবা চলবে না।",
    "Legally or platform-prohibited goods/services are not allowed."),
  banned("child_harmful", "শিশু-ক্ষতিকর বিষয়",
    "Child-harmful content",
    "শিশুদের ক্ষতি করে এমন বিষয়বস্তু কোনোভাবেই চলবে না।",
    "Content harmful to children is never allowed."),
]);
const ALLOWED_KEYS = new Set(ALLOWED_KINDS.map((k) => k.kindKey));
const PROHIBITED_KEYS = new Set(PROHIBITED_KINDS.map((k) => k.kindKey));
// ছদ্মনাম ঘুরিয়ে নিষিদ্ধ ধরন চালানোর পথ বন্ধ: alias মূল ক্ষেত্রেই যায়।
export const PROHIBITED_ALIASES = Object.freeze({
  dating_site: "dating", dating_app: "dating",
  matchmaking_dating: "dating", hookup_site: "dating",
  gambling_site: "gambling_betting", betting_site: "gambling_betting",
  casino_site: "gambling_betting", sports_betting: "gambling_betting",
  lottery_betting: "gambling_betting",
  illegal_goods: "prohibited_goods_services",
  prohibited_goods: "prohibited_goods_services",
  prohibited_services: "prohibited_goods_services",
  illegal_services: "prohibited_goods_services",
  child_harmful_content: "child_harmful",
  child_exploitation: "child_harmful",
  child_abuse_content: "child_harmful",
});
const prohibitedCore = (key) => PROHIBITED_KEYS.has(key) ? key
  : (PROHIBITED_ALIASES[key] ?? null);
// নাম-বিবরণের সংকেত সন্দেহ মাত্র: সরাসরি নিষিদ্ধ ঘোষণা নয়, যাচাই
// পোর্ট ছাড়া unknown/fail-closed। শব্দ-সীমানা ধরে, যাতে "updating"
// জাতীয় শব্দে ভুল সংকেত না ওঠে।
const SIGNALS = [
  ["dating", /\b(dating|hookup)\b/i], ["dating", /ডেটিং/],
  ["gambling_betting", /\b(gambling|betting|casino|bookmaker)\b/i],
  ["gambling_betting", /জুয়া|ক্যাসিনো|বেটিং/],
];

const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "role", "staffGrant", "isAdmin", "superAdmin", "status", "state",
  "decision", "creationAllowed", "allowed", "blocked", "verified",
  "classification", "mappedKindKey", "verificationRef", "checkedBy",
  "reportedBy", "reviewedBy", "proposedBy", "decidedBy", "createdBy",
  "onBehalfOf", "auditChain", "writesEnabled", "killSwitch",
  "classifierPortBound", "enforcement", "actionTaken", "scopeRevision"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const KEY_RE = /^[a-z0-9][a-z0-9_]{2,63}$/;
const REF_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{2,255}$/;
const MARKUP_RE = /<[^>]*>|javascript:|on\w+\s*=|https?:\/\/|www\./i;
const SECRET_RE = /(password\s*[:=]|passwd\s*[:=]|api[_-]?key\s*[:=]|bearer\s+[A-Za-z0-9]|private[_-]?key|-----BEGIN|token\s*[:=])/i;
const isText = (v, min, max) =>
  typeof v === "string" && v.trim().length >= min && v.length <= max
  && !/[\u0000-\u001f]/.test(v);
const digest = (v) => createHash("sha256")
  .update(JSON.stringify(v)).digest("hex");

export class ScopeGateService {
  // classifierPort: async ({tenantId, kindKey, titleBn, titleEn,
  // categories, signals}) => {classification:"allowed"|"prohibited",
  // kindKey, mappedKindKey (allowed হলে তালিকাভুক্ত ধরন),
  // prohibitedCore (prohibited হলে মূল ক্ষেত্র), verificationRef} —
  // অজানা/সন্দেহজনক ধরনের একমাত্র যাচাই-পথ। অসংযুক্ত (null) হলে
  // সেই ক্ষেত্রে ফল unknown, তৈরি fail-closed।
  constructor({ writesEnabled = true, killSwitch = null,
    classifierPort = null, classifierTimeoutMs = 5000,
    maxChecksPerTenant = 5000, maxViolationsPerTenant = 2000,
    maxDecisionsPerTenant = 1000, maxAuditRows = 5000 } = {}) {
    this.writesEnabled = writesEnabled;
    this.killSwitch = killSwitch;
    this.classifierPort = classifierPort;
    this.classifierTimeoutMs = classifierTimeoutMs;
    this.maxChecksPerTenant = maxChecksPerTenant;
    this.maxViolationsPerTenant = maxViolationsPerTenant;
    this.maxDecisionsPerTenant = maxDecisionsPerTenant;
    this.maxAuditRows = maxAuditRows;
    this.checks = new Map(); // tenant\0checkId -> record
    this.violations = new Map();
    this.decisions = new Map();
    this.restrictions = new Map(); // tenant\0kindKey -> record
    this.audit = []; this.auditDropped = 0; this.seq = 0;
    this.checkSeq = 0; this.violationSeq = 0; this.decisionSeq = 0;
    this.scopeRevisions = new Map(); // tenantId -> revision
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !SCOPE_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
    return actor;
  }
  #isStaff(actor) {
    return STAFF_ROLES.includes(actor.role)
      && actor.staffGrant === true;
  }
  #staff(actor, ...roles) {
    this.#actor(actor);
    if (!this.#isStaff(actor) || !roles.includes(actor.role))
      fail("FORBIDDEN", 403);
  }
  #frozen() {
    if (!this.writesEnabled) return true;
    if (this.killSwitch) {
      try { return this.killSwitch.isEnabled("scope_gate") === false; }
      catch { return true; }
    }
    return false;
  }
  #writable() { if (this.#frozen()) fail("MODULE_DISABLED", 503); }
  isFrozen() { return this.#frozen(); }
  classifierPortBound() {
    return typeof this.classifierPort === "function";
  }
  #scopeRevision(tenantId) {
    return this.scopeRevisions.get(tenantId) ?? 1;
  }
  #bumpScopeRevision(tenantId) {
    this.scopeRevisions.set(tenantId,
      this.#scopeRevision(tenantId) + 1);
  }
  #body(body, allowed) {
    if (!body || typeof body !== "object" || Array.isArray(body))
      fail("VALIDATION");
    for (const f of Object.keys(body))
      if (FORBIDDEN_BODY.includes(f) || !allowed.includes(f))
        fail("FORBIDDEN_FIELD");
    return body;
  }
  #audit(actor, action, targetId, outcome = "ok") {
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
    if (SECRET_RE.test(value)) fail("SECRET_IN_TEXT", 422);
    return value.trim();
  }
  #reason(body) {
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    return this.#plain(body.reason, 3, 500);
  }
  #own(map, actor, id) {
    // অন্য ভাড়াটের রেকর্ড এই ভাড়াটের কাছে নেই বলেই উত্তর।
    const rec = typeof id === "string"
      ? map.get(`${actor.tenantId}\0${id}`) : undefined;
    if (!rec) fail("NOT_FOUND", 404);
    return rec;
  }
  #ownCount(map, actor) {
    return [...map.values()]
      .filter((r) => r.tenantId === actor.tenantId).length;
  }

  // ---- ক্যাটালগ: অনুমোদিত ও নিষিদ্ধ তালিকা প্রকাশ ----
  catalog(actor) {
    this.#actor(actor);
    const restricted = [...this.restrictions.values()]
      .filter((r) => r.tenantId === actor.tenantId)
      .map((r) => r.kindKey).sort();
    return {
      allowedKinds: ALLOWED_KINDS.map((k) => ({ ...k,
        restrictedHere: restricted.includes(k.kindKey) })),
      prohibitedKinds: PROHIBITED_KINDS.map((k) => ({ ...k })),
      allowedCount: ALLOWED_KINDS.length,
      prohibitedCount: PROHIBITED_KINDS.length,
      // সংশোধিত পরিধির স্পষ্ট ঘোষণা: শারীরিক বাণিজ্য অনুমোদিত।
      physicalCommerceAllowed: true,
      restrictedKinds: restricted,
      classifierPortBound: this.classifierPortBound(),
      writesFrozen: this.#frozen(),
      scopeRevision: this.#scopeRevision(actor.tenantId),
      auditChain: false,
    };
  }

  // ---- সাইট তৈরির মুহূর্তে ধরন যাচাই ----
  async #classifyViaPort(actor, input, signals) {
    if (!this.classifierPortBound())
      return { outcome: "unknown", reason: "port_unbound",
        verificationRef: null, mappedKindKey: null, core: null };
    let timer;
    try {
      const result = await Promise.race([
        Promise.resolve().then(() => this.classifierPort({
          tenantId: actor.tenantId, kindKey: input.kindKey,
          titleBn: input.titleBn, titleEn: input.titleEn,
          categories: [...input.categories], signals: [...signals] })),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("timeout")),
            this.classifierTimeoutMs);
        }),
      ]);
      const unknown = (reason) => ({ outcome: "unknown", reason,
        verificationRef: null, mappedKindKey: null, core: null });
      if (!result || typeof result !== "object")
        return unknown("port_declined");
      if (result.kindKey !== undefined
        && result.kindKey !== input.kindKey)
        return unknown("port_mismatch");
      if (typeof result.verificationRef !== "string"
        || result.verificationRef.trim().length < 3)
        return unknown("port_mismatch");
      const ref = result.verificationRef.slice(0, 255);
      if (result.classification === "prohibited") {
        const core = prohibitedCore(result.prohibitedCore ?? "");
        if (!core) return unknown("port_mismatch");
        return { outcome: "blocked", reason: `prohibited:${core}`,
          verificationRef: ref, mappedKindKey: null, core };
      }
      if (result.classification === "allowed") {
        // পোর্ট শুধু তালিকাভুক্ত অনুমোদিত ধরনে মেলাতে পারে; নিষিদ্ধ
        // বা অজানা ধরনে "allowed" বললে তা অমিল, অনুমোদন নয়।
        if (!ALLOWED_KEYS.has(result.mappedKindKey ?? ""))
          return unknown("port_mismatch");
        if (ALLOWED_KEYS.has(input.kindKey)
          && result.mappedKindKey !== input.kindKey)
          return unknown("port_mismatch");
        return { outcome: "allowed", reason: "port_verified",
          verificationRef: ref,
          mappedKindKey: result.mappedKindKey, core: null };
      }
      return unknown("port_declined");
    } catch {
      return { outcome: "unknown", reason: "port_failed",
        verificationRef: null, mappedKindKey: null, core: null };
    } finally { clearTimeout(timer); }
  }
  #checkView(rec) {
    return { checkId: rec.checkId, kindKey: rec.kindKey,
      mappedKindKey: rec.mappedKindKey, decision: rec.decision,
      creationAllowed: rec.decision === "allowed",
      reasons: [...rec.reasons], signals: [...rec.signals],
      verification: rec.verification,
      verificationRef: rec.verificationRef,
      titleBn: rec.titleBn, titleEn: rec.titleEn,
      categories: [...rec.categories], checkedBy: rec.checkedBy,
      scopeRevision: rec.scopeRevision, auditChain: false };
  }
  async checkSiteKind(actor, body = {}) {
    this.#actor(actor);
    this.#body(body, ["kindKey", "titleBn", "titleEn",
      "descriptionBn", "descriptionEn", "categories"]);
    if (!KEY_RE.test(body.kindKey ?? "")) fail("VALIDATION");
    const titleBn = this.#plain(body.titleBn, 3, 200);
    const titleEn = this.#plain(body.titleEn, 3, 200);
    const descBn = body.descriptionBn === undefined ? ""
      : this.#plain(body.descriptionBn, 3, 1000);
    const descEn = body.descriptionEn === undefined ? ""
      : this.#plain(body.descriptionEn, 3, 1000);
    const categories = body.categories ?? [];
    if (!Array.isArray(categories) || categories.length > 20
      || new Set(categories).size !== categories.length
      || categories.some((c) => !KEY_RE.test(c ?? "")))
      fail("VALIDATION");
    const input = { kindKey: body.kindKey, titleBn, titleEn,
      descriptionBn: descBn, descriptionEn: descEn, categories };
    const hash = digest({ actorId: actor.actorId, ...input,
      scopeRevision: this.#scopeRevision(actor.tenantId), frozen: this.#frozen() });
    const prior = [...this.checks.values()].find(
      (c) => c.tenantId === actor.tenantId && c.contentHash === hash);
    if (prior)
      return { ...this.#checkView(prior), alreadyChecked: true };
    if (this.#ownCount(this.checks, actor) >= this.maxChecksPerTenant)
      fail("LIMIT_REACHED", 409);

    // ১) নির্ধারিত নিষিদ্ধ: ধরন, ছদ্মনাম বা মিশ্র শ্রেণি — পোর্টও
    //    এটাকে অনুমোদিত করতে পারে না, ডাকা হয় না।
    const cores = new Set();
    const ownCore = prohibitedCore(body.kindKey);
    if (ownCore) cores.add(ownCore);
    for (const c of categories) {
      const core = prohibitedCore(c);
      if (core) cores.add(core);
    }
    const text = `${titleBn} ${titleEn} ${descBn} ${descEn}`;
    const signals = [...new Set(SIGNALS
      .filter(([, re]) => re.test(text)).map(([core]) => core))];
    let decision; let reasons; let verification;
    let verificationRef = null; let mappedKindKey = null;
    const restricted = this.restrictions.has(
      `${actor.tenantId}\0${body.kindKey}`);
    if (cores.size > 0) {
      decision = "blocked";
      reasons = [...cores].sort().map((c) => `prohibited:${c}`);
      verification = "catalog";
    } else if (restricted) {
      decision = "blocked";
      reasons = [`restricted:${body.kindKey}`];
      verification = "catalog";
    } else if (ALLOWED_KEYS.has(body.kindKey)
      && signals.length === 0) {
      // তালিকাভুক্ত অনুমোদিত ধরন — শারীরিক পণ্যের দোকানসহ —
      // পোর্ট ছাড়াই অনুমোদিত; বন্ধ অবস্থায় fail-closed unknown।
      verification = "catalog";
      mappedKindKey = body.kindKey;
      if (this.#frozen()) {
        decision = "unknown"; reasons = ["module_disabled"];
      } else {
        decision = "allowed"; reasons = ["allowed_kind"];
      }
    } else {
      // অজানা ধরন বা সন্দেহজনক সংকেত: যাচাই পোর্টই একমাত্র পথ।
      const verdict = await this.#classifyViaPort(
        actor, input, signals);
      verification = verdict.outcome === "unknown"
        ? verdict.reason : "port_verified";
      verificationRef = verdict.verificationRef;
      mappedKindKey = verdict.mappedKindKey;
      if (verdict.outcome === "allowed" && this.#frozen()) {
        decision = "unknown"; reasons = ["module_disabled"];
      } else {
        decision = verdict.outcome;
        reasons = [verdict.reason];
        if (signals.length > 0 && decision !== "allowed")
          reasons.push(...signals.map((s) => `signal:${s}`));
      }
      if (decision === "allowed"
        && this.restrictions.has(
          `${actor.tenantId}\0${mappedKindKey}`)) {
        decision = "blocked";
        reasons = [`restricted:${mappedKindKey}`];
      }
    }
    const rec = { tenantId: actor.tenantId,
      checkId: `chk-${++this.checkSeq}`, kindKey: body.kindKey,
      mappedKindKey, decision, reasons, signals, verification,
      verificationRef, titleBn, titleEn, categories: [...categories],
      checkedBy: actor.actorId, scopeRevision: this.#scopeRevision(actor.tenantId),
      contentHash: hash };
    this.checks.set(`${actor.tenantId}\0${rec.checkId}`, rec);
    this.#audit(actor, `scope_gate.check_${decision}`, rec.checkId,
      decision === "allowed" ? "ok" : decision);
    return { ...this.#checkView(rec), alreadyChecked: false };
  }
  listChecks(actor) {
    this.#actor(actor);
    const checks = [...this.checks.values()]
      .filter((c) => c.tenantId === actor.tenantId
        && (this.#isStaff(actor) || actor.role === "tenant_admin"
          || c.checkedBy === actor.actorId))
      .map((c) => this.#checkView(c));
    return { checks, total: checks.length,
      allowed: checks.filter((c) => c.decision === "allowed").length,
      blocked: checks.filter((c) => c.decision === "blocked").length,
      unknown: checks.filter((c) => c.decision === "unknown").length,
      auditChain: false };
  }
  getCheck(actor, checkId) {
    this.#actor(actor);
    const rec = this.#own(this.checks, actor, checkId);
    if (!this.#isStaff(actor) && actor.role !== "tenant_admin"
      && rec.checkedBy !== actor.actorId) fail("NOT_FOUND", 404);
    return this.#checkView(rec);
  }
  // হোস্টের তৈরির পথের সংযোগবিন্দু: allowed ছাড়া তৈরি নয়।
  // যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ (unwired)।
  assertCreationAllowed(actor, checkId) {
    const check = this.getCheck(actor, checkId);
    if (check.decision === "blocked")
      fail("SCOPE_PROHIBITED", 422, { reasons: check.reasons });
    if (check.decision !== "allowed")
      fail("SCOPE_UNKNOWN", 422, { reasons: check.reasons });
    return { checkId: check.checkId, creationAllowed: true,
      mappedKindKey: check.mappedKindKey, auditChain: false };
  }

  // ---- বিদ্যমান সাইটে লঙ্ঘন: জানানো, পর্যালোচনা, নিষ্পত্তি ----
  #violationView(rec) {
    return { violationId: rec.violationId, siteRef: rec.siteRef,
      violationKind: rec.violationKind, evidenceRef: rec.evidenceRef,
      summaryBn: rec.summaryBn, summaryEn: rec.summaryEn,
      status: rec.status, reportedBy: rec.reportedBy,
      reviewedBy: rec.reviewedBy, resolutionReason: rec.resolutionReason,
      // সৎ অবস্থা: এই মডিউল রেকর্ড রাখে, সাইট বন্ধ করা হোস্টের
      // প্রয়োগ-ব্যবস্থার কাজ — সংযুক্ত না থাকলে pending-ই লেখা হয়।
      enforcement: rec.status === "confirmed"
        ? "pending_host" : "not_applicable",
      revision: rec.revision, auditChain: false };
  }
  reportViolation(actor, body = {}) {
    this.#actor(actor);
    this.#body(body, ["siteRef", "violationKind", "evidenceRef",
      "summaryBn", "summaryEn"]);
    if (!REF_RE.test(body.siteRef ?? "")
      || MARKUP_RE.test(body.siteRef)) fail("VALIDATION");
    const core = prohibitedCore(body.violationKind ?? "");
    if (!core) fail("VALIDATION");
    if (!isText(body.evidenceRef, 3, 255)
      || !REF_RE.test(body.evidenceRef)
      || MARKUP_RE.test(body.evidenceRef))
      fail("EVIDENCE_REQUIRED", 422);
    const summaryBn = this.#plain(body.summaryBn, 10, 1000);
    const summaryEn = this.#plain(body.summaryEn, 10, 1000);
    const prior = [...this.violations.values()].find(
      (v) => v.tenantId === actor.tenantId
        && v.siteRef === body.siteRef && v.violationKind === core
        && v.evidenceRef === body.evidenceRef
        && v.status === "open");
    if (prior)
      return { ...this.#violationView(prior), alreadyReported: true };
    if (this.#ownCount(this.violations, actor)
      >= this.maxViolationsPerTenant) fail("LIMIT_REACHED", 409);
    const rec = { tenantId: actor.tenantId,
      violationId: `vio-${++this.violationSeq}`, siteRef: body.siteRef,
      violationKind: core, evidenceRef: body.evidenceRef,
      summaryBn, summaryEn, status: "open",
      reportedBy: actor.actorId, reviewedBy: null,
      resolutionReason: null, revision: 1 };
    this.violations.set(`${actor.tenantId}\0${rec.violationId}`, rec);
    this.#audit(actor, "scope_gate.violation_reported",
      rec.violationId);
    return { ...this.#violationView(rec), alreadyReported: false };
  }
  listViolations(actor) {
    this.#actor(actor);
    const violations = [...this.violations.values()]
      .filter((v) => v.tenantId === actor.tenantId
        && (this.#isStaff(actor) || actor.role === "tenant_admin"
          || v.reportedBy === actor.actorId))
      .map((v) => this.#violationView(v));
    return { violations, total: violations.length,
      open: violations.filter((v) => v.status === "open").length,
      auditChain: false };
  }
  getViolation(actor, violationId) {
    this.#actor(actor);
    const rec = this.#own(this.violations, actor, violationId);
    if (!this.#isStaff(actor) && actor.role !== "tenant_admin"
      && rec.reportedBy !== actor.actorId) fail("NOT_FOUND", 404);
    return this.#violationView(rec);
  }
  reviewViolation(actor, violationId, body = {}) {
    this.#staff(actor, "moderator", "policy_reviewer", "super_admin");
    this.#body(body, ["action", "reason", "expectedRevision"]);
    const reason = this.#reason(body);
    if (!["confirm", "dismiss"].includes(body.action))
      fail("VALIDATION");
    // খারিজ শিথিলের পথ: বন্ধ অবস্থায় চলবে না। নিশ্চিত করা কড়া
    // করার পথ: বন্ধ অবস্থাতেও চলবে।
    if (body.action === "dismiss") this.#writable();
    const rec = this.#own(this.violations, actor, violationId);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    if (rec.status !== "open") fail("INVALID_STATE", 409);
    if (rec.reportedBy === actor.actorId) fail("SELF_REVIEW", 403);
    rec.status = body.action === "confirm" ? "confirmed" : "dismissed";
    rec.reviewedBy = actor.actorId;
    rec.resolutionReason = reason;
    rec.revision++;
    this.#audit(actor, `scope_gate.violation_${rec.status}`,
      rec.violationId);
    return this.#violationView(rec);
  }

  // ---- কড়া করা: অনুমোদিত ধরনে অতিরিক্ত বাধা (বন্ধ অবস্থাতেও) ----
  tightenScope(actor, body = {}) {
    this.#staff(actor, "policy_reviewer", "super_admin");
    this.#body(body, ["kindKey", "reason"]);
    const reason = this.#reason(body);
    if (prohibitedCore(body.kindKey ?? ""))
      return { kindKey: body.kindKey, restricted: true,
        alreadyRestricted: true, auditChain: false };
    if (!ALLOWED_KEYS.has(body.kindKey ?? "")) fail("VALIDATION");
    const key = `${actor.tenantId}\0${body.kindKey}`;
    if (this.restrictions.has(key))
      return { kindKey: body.kindKey, restricted: true,
        alreadyRestricted: true, auditChain: false };
    this.restrictions.set(key, { tenantId: actor.tenantId,
      kindKey: body.kindKey, reason, restrictedBy: actor.actorId });
    this.#bumpScopeRevision(actor.tenantId);
    this.#audit(actor, "scope_gate.tightened", body.kindKey);
    return { kindKey: body.kindKey, restricted: true,
      alreadyRestricted: false, scopeRevision: this.#scopeRevision(actor.tenantId),
      auditChain: false };
  }

  // ---- সীমা বদলের সিদ্ধান্ত নথি: নথি ছাড়া বদল নয় ----
  #decisionView(rec) {
    return { decisionId: rec.decisionId, titleBn: rec.titleBn,
      titleEn: rec.titleEn, rationaleBn: rec.rationaleBn,
      rationaleEn: rec.rationaleEn, changeType: rec.changeType,
      targetKindKey: rec.targetKindKey, status: rec.status,
      proposedBy: rec.proposedBy, decidedBy: rec.decidedBy,
      resolutionReason: rec.resolutionReason, revision: rec.revision,
      auditChain: false };
  }
  proposeDecision(actor, body = {}) {
    this.#staff(actor, "policy_reviewer", "super_admin");
    this.#body(body, ["titleBn", "titleEn", "rationaleBn",
      "rationaleEn", "changeType", "targetKindKey"]);
    this.#writable();
    if (!DECISION_CHANGES.includes(body.changeType))
      fail("VALIDATION");
    const target = body.targetKindKey ?? null;
    if (body.changeType === "record_only") {
      if (target !== null) fail("VALIDATION");
    } else {
      // মূল নিষিদ্ধ তালিকা শিথিলের প্রস্তাবই গ্রহণ হয় না।
      if (prohibitedCore(target ?? ""))
        fail("SCOPE_IMMUTABLE", 422);
      if (!ALLOWED_KEYS.has(target ?? "")) fail("VALIDATION");
    }
    if (this.#ownCount(this.decisions, actor)
      >= this.maxDecisionsPerTenant) fail("LIMIT_REACHED", 409);
    const rec = { tenantId: actor.tenantId,
      decisionId: `dec-${++this.decisionSeq}`,
      titleBn: this.#plain(body.titleBn, 3, 200),
      titleEn: this.#plain(body.titleEn, 3, 200),
      rationaleBn: this.#plain(body.rationaleBn, 10, 1000),
      rationaleEn: this.#plain(body.rationaleEn, 10, 1000),
      changeType: body.changeType, targetKindKey: target,
      status: "proposed", proposedBy: actor.actorId,
      decidedBy: null, resolutionReason: null, revision: 1 };
    this.decisions.set(`${actor.tenantId}\0${rec.decisionId}`, rec);
    this.#audit(actor, "scope_gate.decision_proposed", rec.decisionId);
    return this.#decisionView(rec);
  }
  listDecisions(actor) {
    this.#actor(actor);
    const decisions = [...this.decisions.values()]
      .filter((d) => d.tenantId === actor.tenantId)
      .map((d) => this.#decisionView(d));
    return { decisions, total: decisions.length, auditChain: false };
  }
  getDecision(actor, decisionId) {
    this.#actor(actor);
    return this.#decisionView(
      this.#own(this.decisions, actor, decisionId));
  }
  approveDecision(actor, decisionId, body = {}) {
    this.#staff(actor, "super_admin");
    this.#body(body, ["reason", "expectedRevision"]);
    const reason = this.#reason(body);
    this.#writable();
    const rec = this.#own(this.decisions, actor, decisionId);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    if (rec.status !== "proposed") fail("INVALID_STATE", 409);
    if (rec.proposedBy === actor.actorId) fail("SELF_REVIEW", 403);
    if (rec.changeType === "tighten") {
      const key = `${actor.tenantId}\0${rec.targetKindKey}`;
      if (!this.restrictions.has(key)) {
        this.restrictions.set(key, { tenantId: actor.tenantId,
          kindKey: rec.targetKindKey, reason,
          restrictedBy: actor.actorId });
        this.#bumpScopeRevision(actor.tenantId);
      }
    } else if (rec.changeType === "revoke_restriction") {
      // শিথিল শুধু কড়া-করা বাধা তোলা পর্যন্তই; মূল তালিকা নয়।
      if (this.restrictions.delete(
        `${actor.tenantId}\0${rec.targetKindKey}`))
        this.#bumpScopeRevision(actor.tenantId);
    }
    rec.status = "approved"; rec.decidedBy = actor.actorId;
    rec.resolutionReason = reason; rec.revision++;
    this.#audit(actor, "scope_gate.decision_approved", rec.decisionId);
    return this.#decisionView(rec);
  }
  rejectDecision(actor, decisionId, body = {}) {
    this.#staff(actor, "policy_reviewer", "super_admin");
    this.#body(body, ["reason"]);
    const reason = this.#reason(body);
    const rec = this.#own(this.decisions, actor, decisionId);
    if (rec.status !== "proposed") fail("INVALID_STATE", 409);
    if (rec.proposedBy === actor.actorId) fail("SELF_REVIEW", 403);
    rec.status = "rejected"; rec.decidedBy = actor.actorId;
    rec.resolutionReason = reason; rec.revision++;
    this.#audit(actor, "scope_gate.decision_rejected", rec.decisionId);
    return this.#decisionView(rec);
  }
  // প্রত্যাহার বন্ধ অবস্থাতেও চলে; কড়া-করা বাধা এতে উঠে যায় না —
  // বাধা তুলতে আলাদা অনুমোদিত সিদ্ধান্ত লাগবে।
  revokeDecision(actor, decisionId, body = {}) {
    this.#staff(actor, "policy_reviewer", "super_admin");
    this.#body(body, ["reason"]);
    const reason = this.#reason(body);
    const rec = this.#own(this.decisions, actor, decisionId);
    if (rec.status === "revoked")
      return { ...this.#decisionView(rec), alreadyRevoked: true };
    if (!["proposed", "approved"].includes(rec.status))
      fail("INVALID_STATE", 409);
    rec.status = "revoked"; rec.decidedBy = actor.actorId;
    rec.resolutionReason = reason; rec.revision++;
    this.#audit(actor, "scope_gate.decision_revoked", rec.decisionId);
    return { ...this.#decisionView(rec), alreadyRevoked: false };
  }
  withdrawDecision(actor, decisionId, body = {}) {
    this.#staff(actor, "policy_reviewer", "super_admin");
    this.#body(body, ["reason"]);
    const reason = this.#reason(body);
    const rec = this.#own(this.decisions, actor, decisionId);
    if (rec.proposedBy !== actor.actorId) fail("FORBIDDEN", 403);
    if (rec.status !== "proposed") fail("INVALID_STATE", 409);
    rec.status = "withdrawn"; rec.resolutionReason = reason;
    rec.revision++;
    this.#audit(actor, "scope_gate.decision_withdrawn", rec.decisionId);
    return this.#decisionView(rec);
  }

  screenData(actor) {
    this.#actor(actor);
    return { role: actor.role, actorId: actor.actorId,
      isStaff: this.#isStaff(actor), catalog: this.catalog(actor),
      checks: this.listChecks(actor).checks,
      violations: this.listViolations(actor).violations,
      decisions: this.listDecisions(actor).decisions,
      writesFrozen: this.#frozen(),
      classifierPortBound: this.classifierPortBound(),
      auditChain: false };
  }
  auditTrail(actor) {
    this.#staff(actor, "super_admin");
    const entries = this.audit
      .filter((e) => e.tenantId === actor.tenantId);
    return { entries: structuredClone(entries),
      total: entries.length, auditDropped: this.auditDropped,
      auditChain: false };
  }
  stats(actor) {
    this.#staff(actor, "super_admin");
    const own = (map) => [...map.values()]
      .filter((r) => r.tenantId === actor.tenantId);
    const checks = own(this.checks);
    const violations = own(this.violations);
    const decisions = own(this.decisions);
    return { allowedKinds: ALLOWED_KINDS.length,
      prohibitedKinds: PROHIBITED_KINDS.length,
      physicalCommerceAllowed: true,
      checks: checks.length,
      checksAllowed: checks
        .filter((c) => c.decision === "allowed").length,
      checksBlocked: checks
        .filter((c) => c.decision === "blocked").length,
      checksUnknown: checks
        .filter((c) => c.decision === "unknown").length,
      violations: violations.length,
      violationsOpen: violations
        .filter((v) => v.status === "open").length,
      decisions: decisions.length,
      restrictions: own(this.restrictions).length,
      classifierPortBound: this.classifierPortBound(),
      writesFrozen: this.#frozen(), auditChain: false,
      customers: 0, revenue: 0, pilot: 0 };
  }
}
