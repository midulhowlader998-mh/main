// ধাপ ৭৮১–৭৮৫ দেশভিত্তিক পেমেন্ট সেবা-স্তর। একটিমাত্র
// নিয়ম-জায়গা: পর্দা ও পথ সবাই এই চুক্তি মানে। বিদ্যমান
// payments/developer মডিউল শুধু পড়া হয়েছে, ছোঁয়া হয়নি।
//
// মূল নিয়ম (লিখিত, সবার কাছে একই):
// - মাধ্যম ঘোষণামূলক (declarative), দেশ ধরে আলাদা: দেশ, মাধ্যমের
//   ধরন, প্রদানকারী-পরিচয়, লাইসেন্স-পরিচয়, মুদ্রা, সর্বনিম্ন/
//   সর্বোচ্চ পরিমাণ (পূর্ণসংখ্যা minor), কর (bps), চালান লাগবে
//   কিনা, ফেরত চলবে কিনা, KYC স্তর, ন্যূনতম বয়স ও অপ্রাপ্তবয়স্ক
//   বিধিনিষেধ। এক দেশের config অন্য দেশে চলবে না।
// - চালু করার দরজা লাইসেন্স: licence port দিয়ে যাচাই না হলে
//   (port অসংযুক্ত, ব্যর্থ বা echo অমিল) মাধ্যম চালুই হয় না —
//   যে দেশে আইনি প্রস্তুতি নেই সেখানে পেমেন্ট চালু নিষিদ্ধ।
//   দেহে `licenceVerified` জাতীয় দাবি পাঠানোই যায় না।
// - পাওয়া-যাওয়া (availability) প্রতিবার নতুন করে যাচাই: মাধ্যম
//   চালু, মুদ্রা ও সীমা, লাইসেন্স আবার, KYC স্তর (kyc port থেকে),
//   বয়স/অভিভাবক-সম্মতি (age port থেকে) ও provider port যুক্ত
//   কিনা। কোনো port অসংযুক্ত/অমিল হলে সৎ কারণসহ unavailable —
//   অনুমানে available বা paid কখনো নয়।
// - অপ্রাপ্তবয়স্ক বিধিনিষেধ: minorAllowed না হলে অপ্রাপ্তবয়স্ক
//   পারবেন না; হলেও অপ্রাপ্তবয়স্ক-সর্বোচ্চ সীমা ও (ঘোষণা থাকলে)
//   অভিভাবক-সম্মতি লাগবে। বয়স অজানা হলে সীমা-থাকা মাধ্যমে
//   unavailable (age_unknown), প্রাপ্তবয়স্ক ধরে নেওয়া হয় না।
// - provider port অসংযুক্ত থাকলে চেষ্টা সৎ `unavailable`,
//   paid=false। provider-এর সাফল্য-দাবি শুধু providerChargeRef ও
//   পরিমাণ/মুদ্রার হুবহু echo মিললে `confirmed` (paid=true);
//   echo ছাড়া বা অমিল হলে `pending_verification`, paid=false।
//   ব্রাউজার/দেহের দাবিতে কখনো paid নয়।
// - গোপন তথ্য এখানে নেই: providerRef/licenceRef শুধু অস্বচ্ছ
//   পরিচয়; secret/apiKey জাতীয় ক্ষেত্র পাঠানোই যায় না।
// - সময়-ভিত্তিক কিছু নেই: ক্রম বোঝাতে শুধু ক্রম-সংখ্যা (seq)।
import { randomBytes } from "node:crypto";
import { fail } from "./errors.js";

export const COUNTRY_PAYMENT_ROLES = Object.freeze([
  "buyer", "student", "parent", "institution_admin",
  "payments_manager", "super_admin"]);
export const MANAGER_ROLES = Object.freeze(
  ["payments_manager", "super_admin"]);
export const METHOD_TYPES = Object.freeze([
  "card", "mobile_money", "bank_transfer", "wallet",
  "cash_voucher"]);
export const KYC_LEVELS = Object.freeze(["none", "basic", "full"]);
export const ATTEMPT_STATES = Object.freeze([
  "unavailable", "initiated_pending", "provider_failed",
  "pending_verification", "confirmed"]);
export const UNAVAILABLE_REASONS = Object.freeze([
  "module_disabled", "method_disabled", "currency_mismatch",
  "amount_below_minimum", "amount_above_maximum",
  "licence_unknown", "licence_not_active",
  "kyc_unknown", "kyc_insufficient",
  "age_unknown", "below_min_age", "minor_not_allowed",
  "minor_amount_exceeded", "guardian_consent_required",
  "provider_unbound"]);
const KYC_RANK = { none: 0, basic: 1, full: 2 };
const MAX_MINOR = 1_000_000_000_000;
const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "role", "isAdmin", "superAdmin", "paid", "status", "state",
  "available", "verified", "licenceVerified", "licenseVerified",
  "kycLevel", "kycVerified", "ageYears", "age", "isMinor", "minor",
  "guardianConsent", "providerChargeRef", "providerRefEcho",
  "secret", "apiKey", "api_key", "password", "token", "cardNumber",
  "accountNumber", "version", "attemptRef", "countryCode"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const KEY_RE = /^[a-z][a-z0-9-]{1,63}$/;
const COUNTRY_RE = /^[A-Z]{2}$/;
const CURRENCY_RE = /^[A-Z]{3}$/;

const cleanText = (v, max, min = 1) => {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t.length >= min && t.length <= max && !/[<>\u0000-\u001f]/.test(t)
    ? t : null;
};
const cleanRef = (v) =>
  typeof v === "string" && ID_RE.test(v) ? v : null;
const isMinorAmount = (v, min = 0) =>
  Number.isSafeInteger(v) && v >= min && v <= MAX_MINOR;

export class CountryPaymentsService {
  // providerPort / licencePort / kycPort / agePort অসংযুক্ত থাকলে
  // যথাক্রমে unavailable, চালু-নিষেধ, kyc_unknown, age_unknown —
  // ভুয়া available/paid কখনো নয়।
  constructor({ writesEnabled = true, providerPort = null,
    licencePort = null, kycPort = null, agePort = null,
    maxAuditRows = 5000 } = {}) {
    this.writesEnabled = writesEnabled;
    this.providerPort = providerPort;
    this.licencePort = licencePort;
    this.kycPort = kycPort;
    this.agePort = agePort;
    this.maxAuditRows = maxAuditRows;
    this.configs = new Map();   // tenant|country|methodKey -> config
    this.attempts = new Map();  // attemptRef -> attempt
    this.idem = new Map();      // tenant|actor|key -> {fingerprint, ref}
    this.audit = []; this.auditDropped = 0;
    this.seq = 0;
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !COUNTRY_PAYMENT_ROLES.includes(actor.role))
      fail("FORBIDDEN", 403);
    return { tenantId: actor.tenantId, actorId: actor.actorId,
      role: actor.role };
  }
  #body(body) {
    if (!body || typeof body !== "object" || Array.isArray(body))
      fail("VALIDATION");
    for (const f of FORBIDDEN_BODY) if (f in body) fail("FORBIDDEN_FIELD");
    return body;
  }
  #manager(a) {
    if (!MANAGER_ROLES.includes(a.role)) fail("FORBIDDEN", 403);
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
  #key(tenantId, countryCode, methodKey) {
    return `${tenantId}|${countryCode}|${methodKey}`;
  }
  #config(a, countryCode, methodKey) {
    const c = typeof countryCode === "string"
      && typeof methodKey === "string"
      ? this.configs.get(this.#key(a.tenantId, countryCode, methodKey))
      : null;
    if (!c) fail("NOT_FOUND", 404);
    return c;
  }
  #configView(c) {
    return { countryCode: c.countryCode, methodKey: c.methodKey,
      name: c.name, methodType: c.methodType,
      providerRef: c.providerRef, licenceRef: c.licenceRef,
      currency: c.currency, minAmountMinor: c.minAmountMinor,
      maxAmountMinor: c.maxAmountMinor, taxBps: c.taxBps,
      invoiceRequired: c.invoiceRequired,
      refundSupported: c.refundSupported,
      kycLevelRequired: c.kycLevelRequired, minAge: c.minAge,
      majorityAge: c.majorityAge, minorAllowed: c.minorAllowed,
      minorMaxAmountMinor: c.minorMaxAmountMinor,
      guardianConsentRequiredForMinor:
        c.guardianConsentRequiredForMinor,
      enabled: c.enabled, version: c.version,
      providerBound: typeof this.providerPort === "function",
      licenceBound: typeof this.licencePort === "function",
      // চালু থাকলেও provider অসংযুক্ত হলে ব্যবহারযোগ্য নয় — সৎ।
      usable: c.enabled
        && typeof this.providerPort === "function" };
  }
  #attemptView(x) {
    return { attemptRef: x.ref, countryCode: x.countryCode,
      methodKey: x.methodKey, amountMinor: x.amountMinor,
      currency: x.currency, state: x.state, paid: x.paid,
      reasons: [...x.reasons],
      providerChargeRef: x.providerChargeRef,
      payerId: x.payerId, createdSeq: x.createdSeq };
  }

  // ---- লাইসেন্স দরজা: echo হুবহু মিললেই যাচাইকৃত ----
  async #licenceState(a, c) {
    if (typeof this.licencePort !== "function") return "unknown";
    let echo;
    try {
      echo = await this.licencePort({ tenantId: a.tenantId,
        countryCode: c.countryCode, providerRef: c.providerRef,
        licenceRef: c.licenceRef });
    } catch { return "unknown"; }
    const ok = echo && typeof echo === "object"
      && echo.verified === true && echo.status === "active"
      && echo.countryCode === c.countryCode
      && echo.providerRef === c.providerRef
      && echo.licenceRef === c.licenceRef
      && (echo.tenantId == null || echo.tenantId === a.tenantId);
    return ok ? "active" : "not_active";
  }

  // ---- config: ঘোষণামূলক, সংস্করণসহ, শুধু ব্যবস্থাপক ----
  async upsertConfig(actor, countryCode, methodKey, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#manager(a);
    if (typeof countryCode !== "string" || !COUNTRY_RE.test(countryCode)
      || typeof methodKey !== "string" || !KEY_RE.test(methodKey))
      fail("VALIDATION");
    const name = cleanText(body.name, 200);
    const providerRef = cleanRef(body.providerRef);
    const licenceRef = cleanRef(body.licenceRef);
    const reason = cleanText(body.reason, 500);
    const minorMax = body.minorMaxAmountMinor ?? null;
    const valid = name && providerRef && licenceRef && reason
      && METHOD_TYPES.includes(body.methodType)
      && typeof body.currency === "string"
      && CURRENCY_RE.test(body.currency)
      && isMinorAmount(body.minAmountMinor, 1)
      && isMinorAmount(body.maxAmountMinor, 1)
      && body.maxAmountMinor >= body.minAmountMinor
      && Number.isSafeInteger(body.taxBps)
      && body.taxBps >= 0 && body.taxBps <= 10000
      && typeof body.invoiceRequired === "boolean"
      && typeof body.refundSupported === "boolean"
      && KYC_LEVELS.includes(body.kycLevelRequired)
      && Number.isSafeInteger(body.minAge)
      && body.minAge >= 0 && body.minAge <= 25
      && Number.isSafeInteger(body.majorityAge)
      && body.majorityAge >= 16 && body.majorityAge <= 21
      && typeof body.minorAllowed === "boolean"
      && typeof body.guardianConsentRequiredForMinor === "boolean"
      && typeof body.enabled === "boolean"
      // অপ্রাপ্তবয়স্ক চললে তার সীমা বাধ্যতামূলক ও মূল সীমার ভিতরে;
      // না চললে সীমা থাকাই যাবে না (দ্ব্যর্থতা নয়)।
      && (body.minorAllowed
        ? isMinorAmount(minorMax, 1)
          && minorMax >= body.minAmountMinor
          && minorMax <= body.maxAmountMinor
          && body.minAge < body.majorityAge
        : minorMax === null);
    if (!valid) fail("VALIDATION");
    const existing = this.configs.get(
      this.#key(a.tenantId, countryCode, methodKey));
    if (existing) {
      if (body.expectedVersion !== existing.version)
        fail("VERSION_CONFLICT", 409,
          { currentVersion: existing.version });
    } else if (body.expectedVersion != null
      && body.expectedVersion !== 0) {
      fail("VERSION_CONFLICT", 409, { currentVersion: 0 });
    }
    if (!this.writesEnabled) {
      // kill-switch-এ শুধু নিরাপত্তা-কাজ: চালু মাধ্যম বন্ধ করা।
      const safe = existing && existing.enabled && !body.enabled;
      if (!safe) fail("MODULE_DISABLED", 503);
    }
    const draft = { tenantId: a.tenantId, countryCode, methodKey,
      name, methodType: body.methodType, providerRef, licenceRef,
      currency: body.currency, minAmountMinor: body.minAmountMinor,
      maxAmountMinor: body.maxAmountMinor, taxBps: body.taxBps,
      invoiceRequired: body.invoiceRequired,
      refundSupported: body.refundSupported,
      kycLevelRequired: body.kycLevelRequired, minAge: body.minAge,
      majorityAge: body.majorityAge, minorAllowed: body.minorAllowed,
      minorMaxAmountMinor: minorMax,
      guardianConsentRequiredForMinor:
        body.guardianConsentRequiredForMinor,
      enabled: body.enabled, version: (existing?.version ?? 0) + 1 };
    if (body.enabled) {
      // চালুর দরজা: লাইসেন্স যাচাই ছাড়া চালু হয় না, config-ও
      // বদলায় না — অর্ধেক-চালু অবস্থা থাকে না।
      if (typeof this.licencePort !== "function")
        fail("LICENCE_PORT_UNBOUND", 503);
      const state = await this.#licenceState(a, draft);
      if (state !== "active") fail("LICENCE_NOT_VERIFIED", 409);
    }
    this.configs.set(this.#key(a.tenantId, countryCode, methodKey),
      draft);
    this.#audit(a.tenantId, a.actorId,
      existing ? "config.update" : "config.create",
      `${countryCode}/${methodKey}`,
      `version-${draft.version}${body.enabled ? "-enabled" : "-disabled"}`);
    return { config: this.#configView(draft), created: !existing };
  }
  listMethods(actor, query = {}) {
    const a = this.#actor(actor);
    if (query.country != null && query.country !== ""
      && !COUNTRY_RE.test(query.country)) fail("VALIDATION");
    let rows = [...this.configs.values()]
      .filter((c) => c.tenantId === a.tenantId);
    if (query.country)
      rows = rows.filter((c) => c.countryCode === query.country);
    rows.sort((x, y) => `${x.countryCode}/${x.methodKey}`
      .localeCompare(`${y.countryCode}/${y.methodKey}`));
    return { methods: rows.map((c) => this.#configView(c)),
      total: rows.length,
      enabled: rows.filter((c) => c.enabled).length,
      usable: rows.filter((c) => c.enabled
        && typeof this.providerPort === "function").length,
      providerBound: typeof this.providerPort === "function",
      licenceBound: typeof this.licencePort === "function" };
  }
  configDetail(actor, countryCode, methodKey) {
    const a = this.#actor(actor);
    return { config: this.#configView(
      this.#config(a, countryCode, methodKey)) };
  }

  // ---- KYC ও বয়স: শুধু port থেকে, দেহ থেকে কখনো নয় ----
  async #kycLevel(a, c) {
    if (typeof this.kycPort !== "function") return null;
    let echo;
    try {
      echo = await this.kycPort({ tenantId: a.tenantId,
        actorId: a.actorId, countryCode: c.countryCode });
    } catch { return null; }
    const ok = echo && typeof echo === "object"
      && echo.verified === true && KYC_LEVELS.includes(echo.level)
      && (echo.actorId == null || echo.actorId === a.actorId)
      && (echo.countryCode == null
        || echo.countryCode === c.countryCode)
      && (echo.tenantId == null || echo.tenantId === a.tenantId);
    return ok ? echo.level : null;
  }
  async #ageState(a, c) {
    if (typeof this.agePort !== "function") return null;
    let echo;
    try {
      echo = await this.agePort({ tenantId: a.tenantId,
        actorId: a.actorId, countryCode: c.countryCode });
    } catch { return null; }
    const ok = echo && typeof echo === "object"
      && echo.verified === true
      && Number.isSafeInteger(echo.ageYears)
      && echo.ageYears >= 0 && echo.ageYears <= 130
      && (echo.guardianConsent == null
        || typeof echo.guardianConsent === "boolean")
      && (echo.actorId == null || echo.actorId === a.actorId)
      && (echo.tenantId == null || echo.tenantId === a.tenantId);
    return ok ? { ageYears: echo.ageYears,
      guardianConsent: echo.guardianConsent === true } : null;
  }

  // ---- পাওয়া-যাওয়া: সব দরজা একসঙ্গে, কারণসহ ----
  async evaluateAvailability(actor, body = {}) {
    const a = this.#actor(actor); this.#body(body);
    const c = this.#config(a, body.country, body.methodKey);
    if (!isMinorAmount(body.amountMinor, 1)
      || typeof body.currency !== "string"
      || !CURRENCY_RE.test(body.currency)) fail("VALIDATION");
    const reasons = [];
    if (!this.writesEnabled) reasons.push("module_disabled");
    if (!c.enabled) reasons.push("method_disabled");
    if (body.currency !== c.currency) reasons.push("currency_mismatch");
    if (body.amountMinor < c.minAmountMinor)
      reasons.push("amount_below_minimum");
    if (body.amountMinor > c.maxAmountMinor)
      reasons.push("amount_above_maximum");
    let licence = "not_checked";
    if (c.enabled) {
      licence = await this.#licenceState(a, c);
      if (licence === "unknown") reasons.push("licence_unknown");
      else if (licence !== "active") reasons.push("licence_not_active");
    }
    let kyc = "not_required";
    if (KYC_RANK[c.kycLevelRequired] > 0) {
      const level = await this.#kycLevel(a, c);
      if (level == null) { kyc = "unknown"; reasons.push("kyc_unknown"); }
      else if (KYC_RANK[level] < KYC_RANK[c.kycLevelRequired]) {
        kyc = level; reasons.push("kyc_insufficient");
      } else kyc = level;
    }
    let age = "not_required";
    const ageGated = c.minAge > 0 || !c.minorAllowed
      || c.guardianConsentRequiredForMinor;
    if (ageGated) {
      const state = await this.#ageState(a, c);
      if (!state) { age = "unknown"; reasons.push("age_unknown"); }
      else {
        const minor = state.ageYears < c.majorityAge;
        age = minor ? "minor" : "adult";
        if (state.ageYears < c.minAge) reasons.push("below_min_age");
        if (minor && !c.minorAllowed) reasons.push("minor_not_allowed");
        if (minor && c.minorAllowed
          && body.amountMinor > c.minorMaxAmountMinor)
          reasons.push("minor_amount_exceeded");
        if (minor && c.guardianConsentRequiredForMinor
          && !state.guardianConsent)
          reasons.push("guardian_consent_required");
      }
    }
    if (typeof this.providerPort !== "function")
      reasons.push("provider_unbound");
    const available = reasons.length === 0;
    this.#audit(a.tenantId, a.actorId, "availability.evaluate",
      `${c.countryCode}/${c.methodKey}`,
      available ? "available" : reasons.join(","));
    return { available, reasons, config: this.#configView(c),
      amountMinor: body.amountMinor, currency: body.currency,
      checks: { licence, kyc, age,
        providerBound: typeof this.providerPort === "function" },
      paid: false };
  }

  // ---- চেষ্টা: provider প্রমাণ ছাড়া paid নয় ----
  async initiate(actor, body = {}) {
    const a = this.#actor(actor); this.#body(body);
    const c = this.#config(a, body.country, body.methodKey);
    if (!isMinorAmount(body.amountMinor, 1)
      || typeof body.currency !== "string"
      || !CURRENCY_RE.test(body.currency)) fail("VALIDATION");
    const idem = body.idempotencyKey == null ? null
      : cleanText(body.idempotencyKey, 128);
    if (body.idempotencyKey != null && !idem) fail("VALIDATION");
    const fingerprint = `${c.countryCode}|${c.methodKey}`
      + `|${body.amountMinor}|${body.currency}`;
    if (idem) {
      const dup = this.idem.get(`${a.tenantId}|${a.actorId}|${idem}`);
      if (dup) {
        if (dup.fingerprint !== fingerprint)
          fail("INVALID_STATE", 409);
        return { attempt: this.#attemptView(
          this.attempts.get(dup.ref)), duplicate: true };
      }
    }
    if (!this.writesEnabled) fail("MODULE_DISABLED", 503);
    const verdict = await this.evaluateAvailability(a, body);
    const attempt = { ref: this.#ref("cpa_"), tenantId: a.tenantId,
      payerId: a.actorId, countryCode: c.countryCode,
      methodKey: c.methodKey, amountMinor: body.amountMinor,
      currency: body.currency, state: "unavailable", paid: false,
      reasons: [...verdict.reasons], providerChargeRef: null,
      createdSeq: ++this.seq };
    this.attempts.set(attempt.ref, attempt);
    if (idem) this.idem.set(`${a.tenantId}|${a.actorId}|${idem}`,
      { fingerprint, ref: attempt.ref });
    if (!verdict.available) {
      this.#audit(a.tenantId, a.actorId, "attempt.initiate",
        attempt.ref, `unavailable:${attempt.reasons.join(",")}`);
      return { attempt: this.#attemptView(attempt), duplicate: false };
    }
    let echo = null;
    try {
      echo = await this.providerPort({ tenantId: a.tenantId,
        attemptRef: attempt.ref, countryCode: c.countryCode,
        methodKey: c.methodKey, providerRef: c.providerRef,
        amountMinor: body.amountMinor, currency: body.currency,
        payerId: a.actorId });
    } catch { echo = null; }
    const chargeRef = cleanRef(echo?.providerChargeRef);
    const echoExact = echo && echo.amountMinor === body.amountMinor
      && echo.currency === body.currency
      && (echo.attemptRef == null || echo.attemptRef === attempt.ref)
      && (echo.countryCode == null
        || echo.countryCode === c.countryCode);
    if (echo?.status === "succeeded" && chargeRef && echoExact) {
      attempt.state = "confirmed"; attempt.paid = true;
      attempt.providerChargeRef = chargeRef; attempt.reasons = [];
    } else if (echo?.status === "succeeded") {
      // সাফল্য-দাবি আছে, প্রমাণ মেলে না: paid নয়, যাচাই বাকি।
      attempt.state = "pending_verification";
      attempt.reasons = ["provider_echo_mismatch"];
      if (chargeRef) attempt.providerChargeRef = chargeRef;
    } else if ((echo?.status === "pending"
        || echo?.status === "requires_action") && chargeRef) {
      attempt.state = "initiated_pending";
      attempt.providerChargeRef = chargeRef; attempt.reasons = [];
    } else if (echo?.status === "failed") {
      attempt.state = "provider_failed";
      attempt.reasons = ["provider_failed"];
      if (chargeRef) attempt.providerChargeRef = chargeRef;
    } else {
      attempt.state = "pending_verification";
      attempt.reasons = ["provider_response_invalid"];
    }
    this.#audit(a.tenantId, a.actorId, "attempt.initiate",
      attempt.ref, attempt.state);
    return { attempt: this.#attemptView(attempt), duplicate: false };
  }
  #attempt(a, attemptRef) {
    const x = this.attempts.get(attemptRef);
    const own = x && x.tenantId === a.tenantId
      && (x.payerId === a.actorId || MANAGER_ROLES.includes(a.role));
    if (!own) {
      this.#audit(a.tenantId, a.actorId, "attempt.read",
        typeof attemptRef === "string" ? attemptRef : null, "denied");
      fail("NOT_FOUND", 404);
    }
    return x;
  }
  listAttempts(actor, query = {}) {
    const a = this.#actor(actor);
    if (query.state != null && query.state !== ""
      && !ATTEMPT_STATES.includes(query.state)) fail("VALIDATION");
    let rows = [...this.attempts.values()].filter((x) =>
      x.tenantId === a.tenantId
      && (x.payerId === a.actorId || MANAGER_ROLES.includes(a.role)));
    if (query.state) rows = rows.filter((x) => x.state === query.state);
    rows.sort((x, y) => y.createdSeq - x.createdSeq);
    return { attempts: rows.map((x) => this.#attemptView(x)),
      total: rows.length,
      paid: rows.filter((x) => x.paid).length };
  }
  attemptDetail(actor, attemptRef) {
    const a = this.#actor(actor);
    return { attempt: this.#attemptView(this.#attempt(a, attemptRef)) };
  }
  summary(actor) {
    const a = this.#actor(actor);
    const configs = [...this.configs.values()]
      .filter((c) => c.tenantId === a.tenantId);
    const attempts = [...this.attempts.values()]
      .filter((x) => x.tenantId === a.tenantId
        && (x.payerId === a.actorId
          || MANAGER_ROLES.includes(a.role)));
    const count = (v) =>
      attempts.filter((x) => x.state === v).length;
    return { methods: configs.length,
      enabledMethods: configs.filter((c) => c.enabled).length,
      countries: new Set(configs.map((c) => c.countryCode)).size,
      attempts: attempts.length,
      unavailable: count("unavailable"),
      initiatedPending: count("initiated_pending"),
      providerFailed: count("provider_failed"),
      pendingVerification: count("pending_verification"),
      confirmed: count("confirmed"),
      paid: attempts.filter((x) => x.paid).length,
      providerBound: typeof this.providerPort === "function",
      licenceBound: typeof this.licencePort === "function",
      kycBound: typeof this.kycPort === "function",
      ageBound: typeof this.agePort === "function" };
  }
  auditTrail(actor) {
    const a = this.#actor(actor); this.#manager(a);
    const rows = this.audit.filter((r) => r.tenantId === a.tenantId);
    return { audit: rows, total: rows.length,
      dropped: this.auditDropped, auditChain: false };
  }
  stats(actor) {
    const a = this.#actor(actor);
    if (a.role !== "super_admin") fail("FORBIDDEN", 403);
    const mine = (r) => r.tenantId === a.tenantId;
    return { tenantId: a.tenantId,
      methods: [...this.configs.values()].filter(mine).length,
      attempts: [...this.attempts.values()].filter(mine).length,
      paid: [...this.attempts.values()]
        .filter((x) => mine(x) && x.paid).length,
      providerBound: typeof this.providerPort === "function",
      licenceBound: typeof this.licencePort === "function",
      customers: 0, revenue: 0, pilot: 0 };
  }
}
