// ধাপ ৮০৬–৮১০ মূল্য পরীক্ষা সেবা-স্তর। একটিমাত্র নিয়ম-জায়গা।
//
// মূল সিদ্ধান্ত (লিখিত):
// - উদ্দেশ্য পরিমাপ, অনুমান নয়: কোন মূল্য আসল ক্রেতা দিতে রাজি তা
//   শুধু আসল সম্পন্ন (settled) পেমেন্ট থেকে, ফেরত বাদ দিয়ে জানা
//   যাবে। ক্লিক, মূল্য দেখা, আগ্রহ বা মৌখিক সম্মতি সাফল্য নয় এবং
//   সাফল্যের সংজ্ঞা সার্ভার-নির্ধারিত, দেহে বদলানো যায় না।
// - সৎ অবস্থা: গ্রাহক ০, আয় ০। এটি কাঠামো ও পরীক্ষা-নকশা; আসল
//   বিক্রি বা আয়ের দাবি কোথাও নেই। payment port অসংযুক্ত/ব্যর্থ/
//   অমিল হলে পেমেন্ট pending, paid কখনো নয়।
// - একই ক্রেতা একই পরীক্ষায় সবসময় একই মূল্য দেখবেন: বণ্টন স্থির
//   হ্যাশে (ভাড়াটে+পরীক্ষা+ক্রেতা) এবং প্রথম বণ্টন লিখে রাখা হয়;
//   যন্ত্র বদলালেও বিকল্প বদলায় না। ক্রেতা নিজের বিকল্প বেছে নিতে
//   বা অন্যের মূল্য/ফল জানতে পারেন না।
// - দেখানো মূল্য ও চার্জের মূল্য একই উৎস: সংরক্ষিত বিকল্প। উদ্ধৃতি
//   HMAC-স্বাক্ষরিত টোকেনে বাঁধা; দেহে মূল্য/হার/ছাড় বসানো যায় না,
//   টোকেন বদলালে QUOTE_INVALID। সাধারণ মূল্যতালিকা বদল বা ছাড়ের
//   প্রচার এই মডিউলের বাইরে।
// - অর্থ ক্ষুদ্রতম এককের (minor) পূর্ণসংখ্যায়, মুদ্রা কোডসহ; ভাসমান
//   দশমিক নয়। বিকল্প ২–৪টি, প্রতিটি মূল্য আলাদা ও ধনাত্মক, সর্বোচ্চ
//   ও সর্বনিম্ন মূল্যের অনুপাত ৩-এর বেশি নয় (শোষণ-রোধ), ওজন
//   (weightBps) যোগ ১০০০০, প্রতিটি অন্তত ৫০০।
// - শিশুদের লক্ষ্য করে মূল্য পরীক্ষা নয়: দর্শক শুধু
//   adult_18_plus, আর বণ্টনে হোস্ট অধিবেশনের প্রাপ্তবয়স্ক-প্রমাণ
//   (adultAttested) লাগে; দেহ থেকে বয়স বসানো যায় না।
// - ভূমিকা tenant membership (হোস্ট অধিবেশন) থেকে, দেহ থেকে নয়।
//   pricing_ops ও finance_observer-এর জন্য staff/finance grant port
//   বাঁধা না থাকলে বা যাচাই না মিললে denied (FORBIDDEN)।
//   finance_observer শুধু পড়েন। সিদ্ধান্তদাতা সৃষ্টিকারী হতে পারেন
//   না (স্বতন্ত্র সিদ্ধান্ত)। অন্য ভাড়াটের রেকর্ড NOT_FOUND।
// - kill-switch/writes বন্ধে নতুন পরীক্ষা তৈরি, শুরু, বণ্টন ও
//   checkout বন্ধ; প্রত্যাহার, পাঠ, ফেরত-যাচাই ও সিদ্ধান্তে বন্ধ
//   করা চলবে। অডিট append-only, auditChain: false ঘোষিত। সময়-
//   ভিত্তিক ক্ষেত্র নেই, ক্রম শুধু seq দিয়ে।
import { createHash, createHmac, randomBytes, timingSafeEqual }
  from "node:crypto";
import { fail } from "./errors.js";

export const PRICING_TEST_ROLES = Object.freeze(
  ["member", "pricing_ops", "finance_observer", "super_admin"]);
export const EXPERIMENT_STATUSES = Object.freeze(
  ["draft", "running", "decided", "withdrawn"]);
export const DECISION_OUTCOMES = Object.freeze(
  ["adopt_variant", "keep_current", "inconclusive", "stop_no_adoption"]);
export const EVENT_KINDS = Object.freeze(
  ["viewed", "checkout_started", "abandoned"]);
export const SUCCESS_DEFINITION = "settled_payment_minus_refunds";
export const AUDIENCE = "adult_18_plus";
export const MAX_PRICE_MINOR = 1_000_000_000_000;
const CURRENCIES = Object.freeze({ BDT: 2, USD: 2, EUR: 2, GBP: 2,
  INR: 2, JPY: 0, KWD: 3 });
export const SUPPORTED_CURRENCIES = Object.freeze(Object.keys(CURRENCIES));
// দেহে কখনো নয়: পরিচয়/ভূমিকা/বয়স হোস্ট থেকে; মূল্য, হার, সাফল্য,
// অবস্থা ও ফল সার্ভার-নির্ধারিত। (পরীক্ষা তৈরিতে বিকল্পের মূল্য
// অপসের নকশা-ইনপুট, সেটি variants-এর ভিতরে যাচাই হয়।)
const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "subjectId", "subject_id", "role", "isAdmin", "superAdmin", "verified",
  "isAdult", "adultAttested", "age", "birthDate", "status", "paid",
  "settled", "success", "successDefinition", "conversionBps", "revenue",
  "revenueMinor", "netMinor", "grossMinor", "refundedMinor", "amountMinor",
  "priceMinor", "price", "rate", "discountBps", "discountRate",
  "assignedVariant", "variantKey", "bucket", "auditChain", "customers",
  "pilot", "proven", "providerRef"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const KEY_RE = /^[a-z][a-z0-9_-]{0,31}$/;

const cleanText = (v, max, min = 1) => {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t.length >= min && t.length <= max
    && !/[<>\u0000-\u001f]/.test(t) ? t : null;
};
const BN_DIGITS = "০১২৩৪৫৬৭৮৯";
export const toBnDigits = (s) =>
  String(s).replace(/[0-9]/g, (d) => BN_DIGITS[Number(d)]);
// minor পূর্ণসংখ্যা থেকে প্রদর্শন; ভাসমান দশমিক ছাড়া।
export function formatPriceMinor(priceMinor, currency, locale = "bn") {
  if (!Number.isSafeInteger(priceMinor) || !(currency in CURRENCIES))
    fail("VALIDATION");
  const exp = CURRENCIES[currency];
  const digits = String(Math.abs(priceMinor)).padStart(exp + 1, "0");
  const major = exp ? digits.slice(0, -exp) : digits;
  const frac = exp ? `.${digits.slice(-exp)}` : "";
  const grouped = new Intl.NumberFormat(locale === "en" ? "en-US" : "bn-BD",
    { useGrouping: true }).format(BigInt(major));
  const body = `${grouped}${locale === "en" ? frac : toBnDigits(frac)}`;
  return `${priceMinor < 0 ? "-" : ""}${body} ${currency}`;
}
export const priceLabels = (priceMinor, currency) => ({
  bn: formatPriceMinor(priceMinor, currency, "bn"),
  en: formatPriceMinor(priceMinor, currency, "en") });
// স্থির বণ্টন: একই (ভাড়াটে, পরীক্ষা, ক্রেতা) সবসময় একই বালতি।
export function assignmentBucket(tenantId, experimentRef, subjectId) {
  const h = createHash("sha256")
    .update(`${tenantId}\n${experimentRef}\n${subjectId}`).digest("hex");
  return Number(BigInt(`0x${h.slice(0, 12)}`) % 10000n);
}

export class PricingTestService {
  // staffGrantPort: pricing_ops/finance_observer অনুমতির উৎস।
  // paymentPort: charge ও refund_check যাচাইয়ের উৎস।
  // quoteSecret: উদ্ধৃতি-টোকেনের HMAC চাবি (কমপক্ষে ১৬ অক্ষর)।
  // কোনোটিই অসংযুক্ত থাকলে ভুয়া সাফল্য নয়: grant denied, পেমেন্ট
  // pending, টোকেন ছাড়া checkout হয় না।
  constructor({ writesEnabled = true, killSwitch = null,
    staffGrantPort = null, paymentPort = null, quoteSecret = null,
    maxAuditRows = 5000 } = {}) {
    this.writesEnabled = writesEnabled;
    this.killSwitch = killSwitch;
    this.staffGrantPort = staffGrantPort;
    this.paymentPort = paymentPort;
    this.quoteSecret = typeof quoteSecret === "string"
      && quoteSecret.length >= 16 ? quoteSecret : null;
    this.maxAuditRows = maxAuditRows;
    this.experiments = new Map(); // ref -> record
    this.assignments = new Map(); // expRef:subjectId -> record
    this.events = [];             // append-only
    this.payments = new Map();    // ref -> record
    this.decisions = new Map();   // expRef -> record
    this.audit = []; this.auditDropped = 0;
    this.seq = 0; this.inFlight = new Set();
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !PRICING_TEST_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
    return { tenantId: actor.tenantId, actorId: actor.actorId,
      role: actor.role, adultAttested: actor.adultAttested === true };
  }
  #body(body) {
    if (!body || typeof body !== "object" || Array.isArray(body))
      fail("VALIDATION");
    for (const f of FORBIDDEN_BODY) if (f in body) fail("FORBIDDEN_FIELD");
    return body;
  }
  #frozen() {
    if (!this.writesEnabled) return true;
    if (this.killSwitch) {
      try { return this.killSwitch.isEnabled("pricing_test") === false; }
      catch { return true; }
    }
    return false;
  }
  #audit(tenantId, actorId, action, targetRef, outcome) {
    this.audit.push({ seq: ++this.seq, tenantId, actorId, action,
      targetRef, outcome });
    if (this.audit.length > this.maxAuditRows) {
      this.audit.splice(0, this.audit.length - this.maxAuditRows);
      this.auditDropped += 1;
    }
  }
  #ref(prefix) { return prefix + randomBytes(9).toString("base64url"); }
  // staff/finance grant: port বাঁধা নয় বা যাচাই অমিল = denied।
  async #requireStaff(a, roles) {
    if (a.role === "super_admin" && roles.includes("super_admin")) return;
    if (!roles.includes(a.role)) fail("FORBIDDEN", 403);
    if (typeof this.staffGrantPort !== "function") fail("FORBIDDEN", 403);
    let g;
    try {
      g = await this.staffGrantPort({ tenantId: a.tenantId,
        actorId: a.actorId, role: a.role, scope: "pricing_test" });
    } catch { fail("FORBIDDEN", 403); }
    if (!g || g.verified !== true || g.tenantId !== a.tenantId
      || g.actorId !== a.actorId || g.role !== a.role
      || (g.scope != null && g.scope !== "pricing_test"))
      fail("FORBIDDEN", 403);
  }
  #experiment(a, ref) {
    const e = typeof ref === "string" ? this.experiments.get(ref) : null;
    if (!e || e.tenantId !== a.tenantId) fail("NOT_FOUND", 404);
    return e;
  }
  #variantOf(e, key) { return e.variants.find((v) => v.key === key); }
  #staffView(e) {
    return { experimentRef: e.ref, packageRef: e.packageRef,
      hypothesis: { bn: e.hypothesisBn, en: e.hypothesisEn },
      currency: e.currency, audience: e.audience,
      successDefinition: e.successDefinition, status: e.status,
      maxAssignments: e.maxAssignments, version: e.version,
      createdBy: e.createdBy,
      variants: e.variants.map((v) => ({ key: v.key,
        label: { bn: v.labelBn, en: v.labelEn },
        priceMinor: v.priceMinor, weightBps: v.weightBps,
        priceLabels: priceLabels(v.priceMinor, e.currency) })),
      decision: this.decisions.get(e.ref)
        ? this.#decisionView(this.decisions.get(e.ref)) : null,
      withdrawReason: e.withdrawReason };
  }
  #decisionView(d) {
    return { outcome: d.outcome, chosenVariantKey: d.chosenVariantKey,
      rationale: { bn: d.rationaleBn, en: d.rationaleEn },
      decidedBy: d.decidedBy, evidence: d.evidence };
  }
  #assignmentOf(e, subjectId) {
    return this.assignments.get(`${e.ref}:${subjectId}`) ?? null;
  }
  #quoteToken(e, asg) {
    if (!this.quoteSecret) return null;
    const v = this.#variantOf(e, asg.variantKey);
    const payload = Buffer.from(JSON.stringify({
      t: e.tenantId, e: e.ref, a: asg.ref, s: asg.subjectId,
      v: v.key, p: v.priceMinor, c: e.currency })).toString("base64url");
    const sig = createHmac("sha256", this.quoteSecret)
      .update(payload).digest("base64url");
    return `${payload}.${sig}`;
  }
  #verifyQuote(e, asg, token) {
    if (!this.quoteSecret || typeof token !== "string")
      fail("QUOTE_INVALID", 422);
    const [payload, sig, extra] = token.split(".");
    if (!payload || !sig || extra !== undefined) fail("QUOTE_INVALID", 422);
    const expected = createHmac("sha256", this.quoteSecret)
      .update(payload).digest("base64url");
    const a = Buffer.from(sig), b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b))
      fail("QUOTE_INVALID", 422);
    let data;
    try { data = JSON.parse(Buffer.from(payload, "base64url").toString()); }
    catch { fail("QUOTE_INVALID", 422); }
    const v = this.#variantOf(e, asg.variantKey);
    if (data.t !== e.tenantId || data.e !== e.ref || data.a !== asg.ref
      || data.s !== asg.subjectId || data.v !== v.key
      || data.p !== v.priceMinor || data.c !== e.currency)
      fail("QUOTE_INVALID", 422);
    return v;
  }
  #buyerView(e, asg) {
    const v = this.#variantOf(e, asg.variantKey);
    return { experimentRef: e.ref, packageRef: e.packageRef,
      status: e.status, currency: e.currency,
      variantKey: v.key, priceMinor: v.priceMinor,
      priceLabels: priceLabels(v.priceMinor, e.currency),
      quoteToken: this.#quoteToken(e, asg),
      quoteTokenBound: this.quoteSecret != null,
      disclosure: {
        bn: "এটি একটি মূল্য পরীক্ষা; আপনার জন্য নির্ধারিত মূল্যই এখানে দেখানো হয়েছে এবং চার্জও এই মূল্যেই হবে।",
        en: "This is a pricing test; the price assigned to you is shown here and is the price that would be charged." },
      successDefinition: e.successDefinition };
  }

  // ---- পরীক্ষা তৈরি (খসড়া) ----
  async createExperiment(actor, body = {}) {
    const a = this.#actor(actor); this.#body(body);
    await this.#requireStaff(a, ["pricing_ops", "super_admin"]);
    if (this.#frozen()) fail("MODULE_DISABLED", 503);
    if (body.audience != null && body.audience !== AUDIENCE)
      fail("ADULT_ONLY", 422);
    const packageRef = cleanText(body.packageRef, 128);
    const hypothesisBn = cleanText(body.hypothesisBn, 1000, 10);
    const hypothesisEn = cleanText(body.hypothesisEn, 1000, 10);
    if (!packageRef || !ID_RE.test(packageRef)
      || !hypothesisBn || !hypothesisEn) fail("VALIDATION");
    if (!(body.currency in CURRENCIES)) fail("VALIDATION");
    if (!Number.isSafeInteger(body.maxAssignments)
      || body.maxAssignments < 2 || body.maxAssignments > 100000)
      fail("VALIDATION");
    const raw = body.variants;
    if (!Array.isArray(raw) || raw.length < 2 || raw.length > 4)
      fail("VALIDATION");
    const variants = raw.map((v) => {
      if (!v || typeof v !== "object" || Array.isArray(v)) fail("VALIDATION");
      for (const k of Object.keys(v))
        if (!["key", "labelBn", "labelEn", "priceMinor", "weightBps"]
          .includes(k)) fail("FORBIDDEN_FIELD");
      const labelBn = cleanText(v.labelBn, 200);
      const labelEn = cleanText(v.labelEn, 200);
      if (!KEY_RE.test(v.key ?? "") || !labelBn || !labelEn
        || !Number.isSafeInteger(v.priceMinor)
        || v.priceMinor < 1 || v.priceMinor > MAX_PRICE_MINOR
        || !Number.isSafeInteger(v.weightBps)
        || v.weightBps < 500 || v.weightBps > 9500) fail("VALIDATION");
      return { key: v.key, labelBn, labelEn,
        priceMinor: v.priceMinor, weightBps: v.weightBps };
    });
    if (new Set(variants.map((v) => v.key)).size !== variants.length
      || new Set(variants.map((v) => v.priceMinor)).size !== variants.length
      || variants.reduce((s, v) => s + v.weightBps, 0) !== 10000)
      fail("VALIDATION");
    const prices = variants.map((v) => v.priceMinor);
    if (Math.max(...prices) > Math.min(...prices) * 3) fail("VALIDATION");
    const idem = body.idempotencyKey == null ? null
      : cleanText(body.idempotencyKey, 128);
    if (body.idempotencyKey != null && !idem) fail("VALIDATION");
    if (idem) {
      const dup = [...this.experiments.values()].find((e) =>
        e.tenantId === a.tenantId && e.createdBy === a.actorId
        && e.idempotencyKey === idem);
      if (dup) {
        if (dup.packageRef !== packageRef || dup.currency !== body.currency)
          fail("IDEMPOTENCY_CONFLICT", 409);
        return { ...this.#staffView(dup), duplicate: true };
      }
    }
    const e = { ref: this.#ref("pex_"), tenantId: a.tenantId, packageRef,
      hypothesisBn, hypothesisEn, currency: body.currency,
      audience: AUDIENCE, successDefinition: SUCCESS_DEFINITION,
      variants, maxAssignments: body.maxAssignments, status: "draft",
      version: 1, createdBy: a.actorId, idempotencyKey: idem,
      withdrawReason: null, createdSeq: ++this.seq };
    this.experiments.set(e.ref, e);
    this.#audit(a.tenantId, a.actorId, "experiment.create", e.ref, "draft");
    return { ...this.#staffView(e), duplicate: false };
  }
  async listExperiments(actor) {
    const a = this.#actor(actor);
    await this.#requireStaff(a,
      ["pricing_ops", "finance_observer", "super_admin"]);
    const rows = [...this.experiments.values()]
      .filter((e) => e.tenantId === a.tenantId)
      .sort((x, y) => y.createdSeq - x.createdSeq);
    return { experiments: rows.map((e) => this.#staffView(e)),
      total: rows.length,
      runningCount: rows.filter((e) => e.status === "running").length };
  }
  async getExperiment(actor, ref) {
    const a = this.#actor(actor);
    const e = this.#experiment(a, ref);
    if (a.role === "member") {
      const asg = this.#assignmentOf(e, a.actorId);
      if (!asg) fail("NOT_FOUND", 404); // অন্যের মূল্য/বিকল্প ফাঁস নয়
      return { mine: this.#buyerView(e, asg) };
    }
    await this.#requireStaff(a,
      ["pricing_ops", "finance_observer", "super_admin"]);
    return { experiment: this.#staffView(e) };
  }
  #expectedVersion(e, body) {
    if (!Number.isSafeInteger(body.expectedVersion)
      || body.expectedVersion < 1) fail("VALIDATION");
    if (body.expectedVersion !== e.version) fail("VERSION_CONFLICT", 409);
  }
  async startExperiment(actor, ref, body = {}) {
    const a = this.#actor(actor); this.#body(body);
    await this.#requireStaff(a, ["pricing_ops", "super_admin"]);
    const e = this.#experiment(a, ref);
    this.#expectedVersion(e, body);
    if (e.status !== "draft") fail("INVALID_STATE", 409);
    if (this.#frozen()) fail("MODULE_DISABLED", 503);
    const overlap = [...this.experiments.values()].some((x) =>
      x.tenantId === a.tenantId && x.ref !== e.ref
      && x.packageRef === e.packageRef && x.status === "running");
    if (overlap) fail("EXPERIMENT_OVERLAP", 409);
    e.status = "running"; e.version += 1;
    this.#audit(a.tenantId, a.actorId, "experiment.start", e.ref, "running");
    return { experiment: this.#staffView(e) };
  }
  // প্রত্যাহার নিরাপত্তার পথ: kill-switch থাকলেও চলবে।
  async withdrawExperiment(actor, ref, body = {}) {
    const a = this.#actor(actor); this.#body(body);
    await this.#requireStaff(a, ["pricing_ops", "super_admin"]);
    const e = this.#experiment(a, ref);
    this.#expectedVersion(e, body);
    const reason = cleanText(body.reason, 500);
    if (!reason) fail("VALIDATION");
    if (e.status === "decided" || e.status === "withdrawn")
      fail("INVALID_STATE", 409);
    e.status = "withdrawn"; e.withdrawReason = reason; e.version += 1;
    this.#audit(a.tenantId, a.actorId, "experiment.withdraw", e.ref,
      "withdrawn");
    return { experiment: this.#staffView(e) };
  }

  // ---- ক্রেতার বণ্টন ও মূল্য-উদ্ধৃতি ----
  async quote(actor, ref, body = {}) {
    const a = this.#actor(actor); this.#body(body);
    if (a.role !== "member") fail("FORBIDDEN", 403);
    const e = this.#experiment(a, ref);
    if (!a.adultAttested) fail("ADULT_ONLY", 403);
    let asg = this.#assignmentOf(e, a.actorId);
    if (!asg) {
      if (e.status !== "running") fail("INVALID_STATE", 409);
      if (this.#frozen()) fail("MODULE_DISABLED", 503);
      const count = [...this.assignments.values()]
        .filter((x) => x.experimentRef === e.ref).length;
      if (count >= e.maxAssignments) fail("EXPERIMENT_FULL", 409);
      const bucket = assignmentBucket(a.tenantId, e.ref, a.actorId);
      let acc = 0, chosen = e.variants[e.variants.length - 1];
      for (const v of e.variants) {
        acc += v.weightBps;
        if (bucket < acc) { chosen = v; break; }
      }
      asg = { ref: this.#ref("pas_"), tenantId: a.tenantId,
        experimentRef: e.ref, subjectId: a.actorId,
        variantKey: chosen.key, bucket, createdSeq: ++this.seq };
      this.assignments.set(`${e.ref}:${a.actorId}`, asg);
      this.#audit(a.tenantId, a.actorId, "assignment.create", e.ref,
        chosen.key);
    }
    return { quote: this.#buyerView(e, asg) };
  }
  async myQuote(actor, ref) {
    const a = this.#actor(actor);
    if (a.role !== "member") fail("FORBIDDEN", 403);
    const e = this.#experiment(a, ref);
    const asg = this.#assignmentOf(e, a.actorId);
    if (!asg) fail("NOT_FOUND", 404);
    return { quote: this.#buyerView(e, asg) };
  }
  // ঘটনা শুধু দেখা/শুরু/ছেড়ে-যাওয়া; কেনা বা ফেরত দেহে লেখা যায় না।
  async recordEvent(actor, ref, body = {}) {
    const a = this.#actor(actor); this.#body(body);
    if (a.role !== "member") fail("FORBIDDEN", 403);
    const e = this.#experiment(a, ref);
    const asg = this.#assignmentOf(e, a.actorId);
    if (!asg) fail("NOT_FOUND", 404);
    if (!EVENT_KINDS.includes(body.kind)) fail("VALIDATION");
    const idem = cleanText(body.idempotencyKey, 128);
    if (!idem) fail("VALIDATION");
    const dup = this.events.find((x) => x.experimentRef === e.ref
      && x.subjectId === a.actorId && x.idempotencyKey === idem);
    if (dup) {
      if (dup.kind !== body.kind) fail("IDEMPOTENCY_CONFLICT", 409);
      return { event: { kind: dup.kind, variantKey: dup.variantKey },
        duplicate: true };
    }
    // বন্ধ/প্রত্যাহার করা পরীক্ষায় নতুন ঘটনা ফল বদলাতে পারবে না।
    if (e.status !== "running") fail("INVALID_STATE", 409);
    if (body.kind === "abandoned") {
      const settled = [...this.payments.values()].some((p) =>
        p.assignmentRef === asg.ref && p.status === "settled"
        && p.refundedMinor < p.amountMinor);
      if (settled) fail("INVALID_STATE", 409);
    }
    const ev = { seq: ++this.seq, tenantId: a.tenantId,
      experimentRef: e.ref, assignmentRef: asg.ref,
      subjectId: a.actorId, variantKey: asg.variantKey, kind: body.kind,
      idempotencyKey: idem };
    this.events.push(ev);
    return { event: { kind: ev.kind, variantKey: ev.variantKey },
      duplicate: false };
  }

  // ---- checkout: মূল্য সার্ভার থেকে, পেমেন্ট port-প্রমাণে ----
  #paymentView(p) {
    return { paymentRef: p.ref, experimentRef: p.experimentRef,
      variantKey: p.variantKey, amountMinor: p.amountMinor,
      currency: p.currency,
      priceLabels: priceLabels(p.amountMinor, p.currency),
      status: p.status, paid: p.status === "settled",
      pendingReason: p.pendingReason, refundedMinor: p.refundedMinor,
      netMinor: p.status === "settled"
        ? p.amountMinor - p.refundedMinor : 0 };
  }
  async checkout(actor, ref, body = {}) {
    const a = this.#actor(actor); this.#body(body);
    if (a.role !== "member") fail("FORBIDDEN", 403);
    const e = this.#experiment(a, ref);
    const asg = this.#assignmentOf(e, a.actorId);
    if (!asg) fail("NOT_FOUND", 404);
    const variant = this.#verifyQuote(e, asg, body.quoteToken);
    const idem = cleanText(body.idempotencyKey, 128);
    if (!idem) fail("VALIDATION");
    const dup = [...this.payments.values()].find((p) =>
      p.assignmentRef === asg.ref && p.idempotencyKey === idem);
    if (dup) return { payment: this.#paymentView(dup), duplicate: true };
    if (e.status !== "running") fail("INVALID_STATE", 409);
    if (this.#frozen()) fail("MODULE_DISABLED", 503);
    const flightKey = `${asg.ref}:${idem}`;
    if (this.inFlight.has(flightKey)) fail("IDEMPOTENCY_CONFLICT", 409);
    this.inFlight.add(flightKey);
    try {
      const p = { ref: this.#ref("ppay_"), tenantId: a.tenantId,
        experimentRef: e.ref, assignmentRef: asg.ref,
        subjectId: a.actorId, variantKey: variant.key,
        amountMinor: variant.priceMinor, currency: e.currency,
        status: "pending", pendingReason: "port_unbound",
        providerRef: null, refundedMinor: 0, idempotencyKey: idem,
        createdSeq: ++this.seq };
      this.payments.set(p.ref, p);
      if (typeof this.paymentPort === "function") {
        let r = null;
        try {
          r = await this.paymentPort({ kind: "charge",
            tenantId: a.tenantId, experimentRef: e.ref,
            paymentRef: p.ref, amountMinor: p.amountMinor,
            currency: p.currency });
        } catch { p.pendingReason = "port_failed"; }
        if (r) {
          const providerRef = cleanText(r.providerRef, 128);
          if (r.verified === true && r.status === "settled"
            && r.amountMinor === p.amountMinor
            && r.currency === p.currency
            && (r.tenantId == null || r.tenantId === a.tenantId)
            && providerRef) {
            p.status = "settled"; p.pendingReason = null;
            p.providerRef = providerRef;
          } else if (r.verified === true && r.status === "failed") {
            p.status = "failed"; p.pendingReason = null;
            p.providerRef = providerRef;
          } else p.pendingReason = "port_mismatch";
        }
      }
      this.#audit(a.tenantId, a.actorId, "payment.checkout", e.ref,
        p.status === "settled" ? "settled"
          : `${p.status}:${p.pendingReason ?? "verified"}`);
      return { payment: this.#paymentView(p), duplicate: false };
    } finally { this.inFlight.delete(flightKey); }
  }
  // ফেরত শুধু port-যাচাইয়ে; অসংযুক্ত হলে ফেরত গণনায় আসে না।
  async verifyRefund(actor, paymentRef, body = {}) {
    const a = this.#actor(actor); this.#body(body);
    await this.#requireStaff(a, ["pricing_ops", "super_admin"]);
    const p = typeof paymentRef === "string"
      ? this.payments.get(paymentRef) : null;
    if (!p || p.tenantId !== a.tenantId) fail("NOT_FOUND", 404);
    if (p.status !== "settled") fail("PAYMENT_NOT_SETTLED", 409);
    if (typeof this.paymentPort !== "function")
      return { payment: this.#paymentView(p), refundVerified: false,
        pendingReason: "port_unbound" };
    let r = null;
    try {
      r = await this.paymentPort({ kind: "refund_check",
        tenantId: a.tenantId, experimentRef: p.experimentRef,
        paymentRef: p.ref, providerRef: p.providerRef,
        amountMinor: p.amountMinor, currency: p.currency });
    } catch {
      return { payment: this.#paymentView(p), refundVerified: false,
        pendingReason: "port_failed" };
    }
    const providerRef = cleanText(r?.providerRef, 128);
    if (!r || r.verified !== true || providerRef !== p.providerRef
      || !Number.isSafeInteger(r.refundedMinor)
      || r.refundedMinor < p.refundedMinor
      || r.refundedMinor > p.amountMinor)
      return { payment: this.#paymentView(p), refundVerified: false,
        pendingReason: "port_mismatch" };
    p.refundedMinor = r.refundedMinor;
    this.#audit(a.tenantId, a.actorId, "payment.refund_verify",
      p.experimentRef, `refunded-${p.refundedMinor}`);
    return { payment: this.#paymentView(p), refundVerified: true,
      pendingReason: null };
  }

  // ---- ফল: গণনা সার্ভারে, সাফল্য শুধু settled − ফেরত ----
  #results(e) {
    const rows = e.variants.map((v) => {
      const asgs = [...this.assignments.values()].filter((x) =>
        x.experimentRef === e.ref && x.variantKey === v.key);
      const evs = this.events.filter((x) =>
        x.experimentRef === e.ref && x.variantKey === v.key);
      const pays = [...this.payments.values()].filter((p) =>
        p.experimentRef === e.ref && p.variantKey === v.key);
      const settled = pays.filter((p) => p.status === "settled");
      const gross = settled.reduce((s, p) => s + p.amountMinor, 0);
      const refunded = settled.reduce((s, p) => s + p.refundedMinor, 0);
      const netPayments = settled.filter(
        (p) => p.refundedMinor < p.amountMinor).length;
      const unique = (kind) => new Set(evs.filter((x) => x.kind === kind)
        .map((x) => x.subjectId)).size;
      return { variantKey: v.key, priceMinor: v.priceMinor,
        priceLabels: priceLabels(v.priceMinor, e.currency),
        assigned: asgs.length, viewed: unique("viewed"),
        checkoutStarted: unique("checkout_started"),
        abandoned: unique("abandoned"),
        pendingPayments: pays.filter((p) => p.status === "pending").length,
        failedPayments: pays.filter((p) => p.status === "failed").length,
        settledPayments: settled.length, netPayments,
        grossSettledMinor: gross, refundedMinor: refunded,
        netMinor: gross - refunded,
        conversionBps: asgs.length
          ? Math.floor(netPayments * 10000 / asgs.length) : null };
    });
    return { experimentRef: e.ref, status: e.status, currency: e.currency,
      successDefinition: e.successDefinition, variants: rows,
      totals: {
        assigned: rows.reduce((s, r) => s + r.assigned, 0),
        settledPayments: rows.reduce((s, r) => s + r.settledPayments, 0),
        netPayments: rows.reduce((s, r) => s + r.netPayments, 0),
        netMinor: rows.reduce((s, r) => s + r.netMinor, 0),
        pendingPayments: rows.reduce((s, r) => s + r.pendingPayments, 0) },
      proven: rows.some((r) => r.netPayments > 0 && r.netMinor > 0),
      customers: 0, revenue: 0, pilot: 0 };
  }
  async results(actor, ref) {
    const a = this.#actor(actor);
    await this.#requireStaff(a,
      ["pricing_ops", "finance_observer", "super_admin"]);
    return { results: this.#results(this.#experiment(a, ref)) };
  }
  // সিদ্ধান্ত লিখে পরীক্ষা বন্ধ; গ্রহণে আসল নিট পেমেন্টের প্রমাণ লাগে।
  async decide(actor, ref, body = {}) {
    const a = this.#actor(actor); this.#body(body);
    await this.#requireStaff(a, ["pricing_ops", "super_admin"]);
    const e = this.#experiment(a, ref);
    this.#expectedVersion(e, body);
    if (e.status !== "running") fail("INVALID_STATE", 409);
    if (a.actorId === e.createdBy) fail("FORBIDDEN", 403);
    if (!DECISION_OUTCOMES.includes(body.outcome)) fail("VALIDATION");
    const rationaleBn = cleanText(body.rationaleBn, 1000, 10);
    const rationaleEn = cleanText(body.rationaleEn, 1000, 10);
    if (!rationaleBn || !rationaleEn) fail("VALIDATION");
    const res = this.#results(e);
    let chosenVariantKey = null;
    if (body.outcome === "adopt_variant") {
      chosenVariantKey = body.chosenVariantKey;
      const row = res.variants.find((r) => r.variantKey === chosenVariantKey);
      if (!row) fail("VALIDATION");
      if (row.netPayments < 1 || row.netMinor <= 0)
        fail("DECISION_NOT_PROVEN", 422);
    } else if (body.chosenVariantKey != null) fail("VALIDATION");
    const d = { experimentRef: e.ref, outcome: body.outcome,
      chosenVariantKey, rationaleBn, rationaleEn, decidedBy: a.actorId,
      evidence: { assigned: res.totals.assigned,
        settledPayments: res.totals.settledPayments,
        netPayments: res.totals.netPayments,
        netMinor: res.totals.netMinor,
        pendingPayments: res.totals.pendingPayments,
        proven: res.proven },
      createdSeq: ++this.seq };
    this.decisions.set(e.ref, d);
    e.status = "decided"; e.version += 1;
    this.#audit(a.tenantId, a.actorId, "experiment.decide", e.ref,
      body.outcome);
    return { experiment: this.#staffView(e), results: res };
  }
  async summary(actor) {
    const a = this.#actor(actor);
    await this.#requireStaff(a,
      ["pricing_ops", "finance_observer", "super_admin"]);
    const rows = [...this.experiments.values()]
      .filter((e) => e.tenantId === a.tenantId);
    return { experiments: rows.map((e) => this.#staffView(e)),
      total: rows.length,
      runningCount: rows.filter((e) => e.status === "running").length,
      writesFrozen: this.#frozen(),
      paymentPortBound: typeof this.paymentPort === "function",
      staffGrantPortBound: typeof this.staffGrantPort === "function",
      quoteSecretBound: this.quoteSecret != null,
      successDefinition: SUCCESS_DEFINITION, audience: AUDIENCE,
      customers: 0, revenue: 0, pilot: 0 };
  }
  async auditTrail(actor) {
    const a = this.#actor(actor);
    await this.#requireStaff(a, ["finance_observer", "super_admin"]);
    const rows = this.audit.filter((r) => r.tenantId === a.tenantId);
    return { audit: rows, total: rows.length, dropped: this.auditDropped,
      auditChain: false };
  }
  async stats(actor) {
    const a = this.#actor(actor);
    if (a.role !== "super_admin") fail("FORBIDDEN", 403);
    const rows = [...this.experiments.values()]
      .filter((e) => e.tenantId === a.tenantId);
    const pays = [...this.payments.values()]
      .filter((p) => p.tenantId === a.tenantId);
    return { tenantId: a.tenantId, experiments: rows.length,
      running: rows.filter((e) => e.status === "running").length,
      decided: rows.filter((e) => e.status === "decided").length,
      withdrawn: rows.filter((e) => e.status === "withdrawn").length,
      assignments: [...this.assignments.values()]
        .filter((x) => x.tenantId === a.tenantId).length,
      pendingPayments: pays.filter((p) => p.status === "pending").length,
      settledPayments: pays.filter((p) => p.status === "settled").length,
      paymentPortBound: typeof this.paymentPort === "function",
      customers: 0, revenue: 0, pilot: 0 };
  }
}
