// ধাপ ৭৭৬–৭৮০ মুদ্রা সেবা-স্তর। একটিমাত্র নিয়ম-জায়গা: পর্দা ও পথ
// সবাই এই চুক্তি মানে। অন্য কোনো মডিউল ছোঁয়া হয়নি।
//
// মূল সিদ্ধান্ত (লিখিত):
// - অর্থ সবসময় ক্ষুদ্রতম এককের (minor) পূর্ণসংখ্যায়, মুদ্রা কোডসহ।
//   ভাসমান দশমিক কখনো নয়; হিসাব BigInt-এ, ফল নিরাপদ পূর্ণসংখ্যার
//   বাইরে গেলে OVERFLOW বলে থামে, কেটে ছোট করা হয় না।
// - মুদ্রা নিবন্ধন (registry) কোডে স্থির: কোড, minor দশমিক-ঘর
//   (exponent: JPY ০, BDT/USD ২, KWD ৩), প্রতীক, বাংলা/ইংরেজি নাম।
//   ভাড়াটে নিজে মুদ্রা বানাতে বা exponent বদলাতে পারেন না; শুধু
//   কোনগুলো চালু ও কোনটি মূল (default) তা বেছে দেন।
// - বিনিময়-হার শুধু exchange-rate port থেকে, ভগ্নাংশ নয় — যুক্তিসংগত
//   সংখ্যা (rateNumerator/rateDenominator: ১ major from = num/den
//   major to) ও উৎস-পরিচয়সহ। port অসংযুক্ত/ব্যর্থ/অমিল হলে ফল সৎ
//   unknown: rate null, convertedMinor null — ভুয়া হার কখনো নয়,
//   দেহে হার পাঠানোই যায় না। একই মুদ্রায় রূপান্তর পরিচয় (১/১),
//   সেটি গাণিতিক সত্য, বানানো হার নয়, উৎস "identity" লেখা থাকে।
// - রূপান্তর/শতাংশ/ভাগে গোলকরণের নিয়ম অনুরোধে স্পষ্ট বাধ্যতামূলক
//   (half_up, half_even, floor, ceil, truncate); ফলে নিয়ম, হুবহু
//   অবশিষ্ট (remainder) ও গোল হয়েছে কিনা থাকে। রূপান্তর শুধু
//   উদ্ধৃতি (quoteOnly): এটি মূল্য বা পরিশোধযোগ্য পরিমাণ নয়, তাই
//   মুদ্রা বদলে কম মূল্যে সেবা নেওয়ার পথ এখানে নেই।
// - ভিন্ন মুদ্রার যোগ/বিয়োগ আটকায় (CURRENCY_MISMATCH)। ভাগে
//   allocate-এ অংশগুলোর যোগ হুবহু মূল পরিমাণ, অবশিষ্ট প্রথম
//   অংশগুলোতে এক এক করে — নিয়ম ফলেই লেখা থাকে।
// - সময়-ভিত্তিক কিছু নেই: ক্রম বোঝাতে শুধু seq, তারিখ/সময় ক্ষেত্র
//   নেই। অডিট append-only, auditChain: false সৎভাবে ঘোষিত।
import { randomBytes } from "node:crypto";
import { fail } from "./errors.js";

export const CURRENCY_ROLES = Object.freeze(
  ["member", "tenant_admin", "finance_manager", "super_admin"]);
export const ROUNDING_MODES = Object.freeze(
  ["half_up", "half_even", "floor", "ceil", "truncate"]);
export const CALCULATE_OPERATIONS = Object.freeze(
  ["add", "subtract", "percent", "divide", "allocate"]);
export const MAX_MINOR = 1_000_000_000_000_000; // ১০^১৫ minor
const MAX_RATE_PART = 1_000_000_000_000;
const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "role", "isAdmin", "superAdmin", "verified", "rate", "exchangeRate",
  "rateNumerator", "rateDenominator", "sourceRef", "convertedMinor",
  "convertedAmount", "priceMinor", "payableMinor", "exponent",
  "minorDigits", "symbol", "known", "quoteOnly", "status"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const CODE_RE = /^[A-Z]{3}$/;

// নিবন্ধন: exponent ISO-ধাঁচের ক্ষুদ্রতম এককের দশমিক-ঘর।
export const CURRENCY_REGISTRY = Object.freeze([
  { code: "BDT", exponent: 2, symbol: "৳", nameBn: "বাংলাদেশি টাকা", nameEn: "Bangladeshi taka" },
  { code: "USD", exponent: 2, symbol: "$", nameBn: "মার্কিন ডলার", nameEn: "US dollar" },
  { code: "EUR", exponent: 2, symbol: "€", nameBn: "ইউরো", nameEn: "Euro" },
  { code: "GBP", exponent: 2, symbol: "£", nameBn: "ব্রিটিশ পাউন্ড", nameEn: "British pound" },
  { code: "INR", exponent: 2, symbol: "₹", nameBn: "ভারতীয় রুপি", nameEn: "Indian rupee" },
  { code: "PKR", exponent: 2, symbol: "Rs", nameBn: "পাকিস্তানি রুপি", nameEn: "Pakistani rupee" },
  { code: "NPR", exponent: 2, symbol: "Rs", nameBn: "নেপালি রুপি", nameEn: "Nepalese rupee" },
  { code: "LKR", exponent: 2, symbol: "Rs", nameBn: "শ্রীলঙ্কান রুপি", nameEn: "Sri Lankan rupee" },
  { code: "AED", exponent: 2, symbol: "د.إ", nameBn: "সংযুক্ত আরব আমিরাতের দিরহাম", nameEn: "UAE dirham" },
  { code: "SAR", exponent: 2, symbol: "ر.س", nameBn: "সৌদি রিয়াল", nameEn: "Saudi riyal" },
  { code: "QAR", exponent: 2, symbol: "ر.ق", nameBn: "কাতারি রিয়াল", nameEn: "Qatari riyal" },
  { code: "MYR", exponent: 2, symbol: "RM", nameBn: "মালয়েশীয় রিঙ্গিত", nameEn: "Malaysian ringgit" },
  { code: "SGD", exponent: 2, symbol: "S$", nameBn: "সিঙ্গাপুর ডলার", nameEn: "Singapore dollar" },
  { code: "AUD", exponent: 2, symbol: "A$", nameBn: "অস্ট্রেলীয় ডলার", nameEn: "Australian dollar" },
  { code: "CAD", exponent: 2, symbol: "C$", nameBn: "কানাডীয় ডলার", nameEn: "Canadian dollar" },
  { code: "CNY", exponent: 2, symbol: "¥", nameBn: "চীনা ইউয়ান", nameEn: "Chinese yuan" },
  { code: "JPY", exponent: 0, symbol: "¥", nameBn: "জাপানি ইয়েন", nameEn: "Japanese yen" },
  { code: "KRW", exponent: 0, symbol: "₩", nameBn: "দক্ষিণ কোরীয় ওন", nameEn: "South Korean won" },
  { code: "KWD", exponent: 3, symbol: "KWD", nameBn: "কুয়েতি দিনার", nameEn: "Kuwaiti dinar" },
  { code: "BHD", exponent: 3, symbol: "BHD", nameBn: "বাহরাইনি দিনার", nameEn: "Bahraini dinar" },
  { code: "OMR", exponent: 3, symbol: "OMR", nameBn: "ওমানি রিয়াল", nameEn: "Omani rial" },
].map((c) => Object.freeze(c)));
const REGISTRY = new Map(CURRENCY_REGISTRY.map((c) => [c.code, c]));

const cleanText = (v, max, min = 1) => {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t.length >= min && t.length <= max && !/[<>\u0000-\u001f]/.test(t) ? t : null;
};
export const isMinorAmount = (v) =>
  Number.isSafeInteger(v) && Math.abs(v) <= MAX_MINOR;
const toSafe = (big) => {
  if (big > BigInt(MAX_MINOR) || big < -BigInt(MAX_MINOR))
    fail("AMOUNT_OVERFLOW", 422);
  return Number(big);
};

export function currencyOf(code) {
  if (typeof code !== "string" || !CODE_RE.test(code)) fail("VALIDATION");
  const c = REGISTRY.get(code);
  if (!c) fail("UNKNOWN_CURRENCY", 422);
  return c;
}
export function money(amountMinor, currency) {
  currencyOf(currency);
  if (!isMinorAmount(amountMinor)) fail("VALIDATION");
  return Object.freeze({ amountMinor, currency });
}
const asMoney = (m) => {
  if (!m || typeof m !== "object" || Array.isArray(m)) fail("VALIDATION");
  return money(m.amountMinor, m.currency);
};
function sameCurrency(a, b) {
  if (a.currency !== b.currency) fail("CURRENCY_MISMATCH", 422);
}
export function addMoney(a, b) {
  const x = asMoney(a), y = asMoney(b); sameCurrency(x, y);
  return money(toSafe(BigInt(x.amountMinor) + BigInt(y.amountMinor)), x.currency);
}
export function subtractMoney(a, b) {
  const x = asMoney(a), y = asMoney(b); sameCurrency(x, y);
  return money(toSafe(BigInt(x.amountMinor) - BigInt(y.amountMinor)), x.currency);
}

// যুক্তিসংগত ভগ্নাংশ num/den (den > ০) গোল করা; অবশিষ্ট হুবহু ফেরে।
export function roundRational(numerator, denominator, rounding) {
  if (!ROUNDING_MODES.includes(rounding)) fail("ROUNDING_REQUIRED");
  const num = BigInt(numerator), den = BigInt(denominator);
  if (den <= 0n) fail("VALIDATION");
  const q = num / den;               // BigInt ভাগ truncate (শূন্যের দিকে)
  const r = num % den;               // চিহ্ন num-এর
  let rounded = q;
  if (r !== 0n) {
    const sign = num < 0n ? -1n : 1n;
    const twice = (r < 0n ? -r : r) * 2n;
    if (rounding === "floor" && num < 0n) rounded = q - 1n;
    else if (rounding === "ceil" && num > 0n) rounded = q + 1n;
    else if (rounding === "half_up" && twice >= den) rounded = q + sign;
    else if (rounding === "half_even"
      && (twice > den || (twice === den && q % 2n !== 0n)))
      rounded = q + sign;
    // truncate: q-ই থাকে
  }
  return { value: toSafe(rounded), rounding,
    remainderNumerator: Number(num - rounded * den),
    remainderDenominator: Number(den),
    roundingApplied: r !== 0n };
}
export function percentMoney(m, bps, rounding) {
  const x = asMoney(m);
  if (!Number.isSafeInteger(bps) || bps < 0 || bps > 1_000_000)
    fail("VALIDATION");
  const r = roundRational(BigInt(x.amountMinor) * BigInt(bps), 10000n, rounding);
  return { ...money(r.value, x.currency), bps, rounding,
    remainderNumerator: r.remainderNumerator,
    remainderDenominator: r.remainderDenominator,
    roundingApplied: r.roundingApplied };
}
export function divideMoney(m, divisor, rounding) {
  const x = asMoney(m);
  if (!Number.isSafeInteger(divisor) || divisor < 1 || divisor > 1_000_000)
    fail("VALIDATION");
  const r = roundRational(BigInt(x.amountMinor), BigInt(divisor), rounding);
  return { ...money(r.value, x.currency), divisor, rounding,
    remainderNumerator: r.remainderNumerator,
    remainderDenominator: r.remainderDenominator,
    roundingApplied: r.roundingApplied };
}
export function allocateMoney(m, parts) {
  const x = asMoney(m);
  if (!Number.isSafeInteger(parts) || parts < 1 || parts > 10000)
    fail("VALIDATION");
  const total = BigInt(x.amountMinor), n = BigInt(parts);
  const base = total / n;            // truncate; অবশিষ্ট চিহ্নসহ
  let rest = total - base * n;
  const step = rest > 0n ? 1n : -1n;
  const shares = [];
  for (let i = 0; i < parts; i++) {
    let share = base;
    if (rest !== 0n) { share += step; rest -= step; }
    shares.push(money(Number(share), x.currency));
  }
  return { currency: x.currency, parts, shares,
    remainderRule: "first_parts_get_one_extra_minor_unit",
    totalMinor: x.amountMinor };
}

// ---- প্রদর্শন: ভাসমান দশমিক ছাড়া, BigInt + দলবদ্ধকরণ ----
// bn: বাংলা অঙ্ক, লাখ-দল (১২,৩৪,৫৬৭), প্রতীক পরে। en: হাজার-দল
// (1,234,567), প্রতীক আগে। ঋণাত্মকে "-" সবার আগে।
const BN_DIGITS = "০১২৩৪৫৬৭৮৯";
const toBnDigits = (s) => s.replace(/[0-9]/g, (d) => BN_DIGITS[Number(d)]);
export function formatMoney(m, locale = "bn") {
  const x = asMoney(m);
  const c = currencyOf(x.currency);
  const loc = locale === "en" ? "en" : "bn";
  const negative = x.amountMinor < 0;
  const abs = BigInt(Math.abs(x.amountMinor));
  const scale = 10n ** BigInt(c.exponent);
  const major = c.exponent === 0 ? abs : abs / scale;
  const minorPart = c.exponent === 0 ? 0n : abs % scale;
  const grouped = new Intl.NumberFormat(loc === "bn" ? "bn-BD" : "en-US",
    { useGrouping: true }).format(major);
  let number = grouped;
  if (c.exponent > 0) {
    const frac = String(minorPart).padStart(c.exponent, "0");
    number += `.${loc === "bn" ? toBnDigits(frac) : frac}`;
  }
  const symbolGap = c.symbol.length > 2 ? " " : "";
  const body = loc === "bn"
    ? `${number}${symbolGap}${c.symbol}`
    : `${c.symbol}${symbolGap}${number}`;
  return `${negative ? "-" : ""}${body}`;
}
export const formatBoth = (m) => ({
  bn: formatMoney(m, "bn"), en: formatMoney(m, "en") });

// লেখা থেকে minor: অতিরিক্ত দশমিক-ঘর নীরবে গোল হয় না, প্রত্যাখ্যান।
export function parseMoney(text, currency) {
  const c = currencyOf(currency);
  if (typeof text !== "string") fail("VALIDATION");
  let t = text.trim().replace(/[০-৯]/g,
    (d) => String(BN_DIGITS.indexOf(d)));
  const m = t.match(/^(-?)(\d{1,18})(?:\.(\d+))?$/);
  if (!m) fail("VALIDATION");
  const frac = m[3] ?? "";
  if (frac.length > c.exponent) fail("VALIDATION");
  const scale = 10n ** BigInt(c.exponent);
  let minor = BigInt(m[2]) * scale
    + (frac ? BigInt(frac.padEnd(c.exponent, "0")) : 0n);
  if (m[1] === "-") minor = -minor;
  return money(toSafe(minor), c.code);
}

export class CurrencyService {
  // exchangeRatePort অসংযুক্ত থাকলে হার সৎ unknown; ভুয়া হার নয়।
  constructor({ writesEnabled = true, exchangeRatePort = null,
    maxAuditRows = 5000 } = {}) {
    this.writesEnabled = writesEnabled;
    this.exchangeRatePort = exchangeRatePort;
    this.maxAuditRows = maxAuditRows;
    this.settings = new Map(); // tenantId -> record
    this.quotes = new Map();   // quoteRef -> record
    this.audit = []; this.auditDropped = 0;
    this.seq = 0; this.inFlight = new Set();
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !CURRENCY_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
    return { tenantId: actor.tenantId, actorId: actor.actorId, role: actor.role };
  }
  #body(body) {
    if (!body || typeof body !== "object" || Array.isArray(body))
      fail("VALIDATION");
    for (const f of FORBIDDEN_BODY) if (f in body) fail("FORBIDDEN_FIELD");
    return body;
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
  #settingsOf(tenantId) {
    return this.settings.get(tenantId) ?? {
      tenantId, enabledCurrencies: ["BDT"], defaultCurrency: "BDT",
      version: 0, reason: null, updatedBy: null };
  }
  #settingsView(s) {
    return { enabledCurrencies: [...s.enabledCurrencies],
      defaultCurrency: s.defaultCurrency, version: s.version };
  }
  #requireEnabled(tenantId, code) {
    currencyOf(code);
    if (!this.#settingsOf(tenantId).enabledCurrencies.includes(code))
      fail("CURRENCY_NOT_ENABLED", 422);
  }

  registry(actor) {
    const a = this.#actor(actor);
    const s = this.#settingsOf(a.tenantId);
    return { currencies: CURRENCY_REGISTRY.map((c) => ({ ...c,
        minorDigits: c.exponent,
        enabled: s.enabledCurrencies.includes(c.code),
        isDefault: s.defaultCurrency === c.code })),
      total: CURRENCY_REGISTRY.length,
      settings: this.#settingsView(s) };
  }
  getSettings(actor) {
    const a = this.#actor(actor);
    return { settings: this.#settingsView(this.#settingsOf(a.tenantId)) };
  }
  updateSettings(actor, body = {}) {
    const a = this.#actor(actor); this.#body(body);
    if (a.role !== "tenant_admin" && a.role !== "super_admin")
      fail("FORBIDDEN", 403);
    const { enabledCurrencies, defaultCurrency, expectedVersion } = body;
    if (!Array.isArray(enabledCurrencies)
      || enabledCurrencies.length < 1 || enabledCurrencies.length > 21
      || new Set(enabledCurrencies).size !== enabledCurrencies.length)
      fail("VALIDATION");
    for (const code of enabledCurrencies) currencyOf(code);
    currencyOf(defaultCurrency);
    if (!enabledCurrencies.includes(defaultCurrency)) fail("VALIDATION");
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0)
      fail("VALIDATION");
    const reason = cleanText(body.reason, 500);
    if (!reason) fail("VALIDATION");
    const current = this.#settingsOf(a.tenantId);
    if (expectedVersion !== current.version) fail("VERSION_CONFLICT", 409);
    if (!this.writesEnabled) {
      // kill-switch: শুধু কড়া করা (চালু তালিকা ছোট করা) চলবে।
      const tightening = enabledCurrencies.every((c) =>
        current.enabledCurrencies.includes(c));
      if (!tightening) fail("MODULE_DISABLED", 503);
    }
    const next = { tenantId: a.tenantId,
      enabledCurrencies: [...enabledCurrencies].sort(),
      defaultCurrency, version: current.version + 1,
      reason, updatedBy: a.actorId };
    this.settings.set(a.tenantId, next);
    this.#audit(a.tenantId, a.actorId, "settings.update", null,
      `version-${next.version}`);
    return { settings: this.#settingsView(next) };
  }

  format(actor, body = {}) {
    const a = this.#actor(actor); this.#body(body);
    const m = money(body.amountMinor, body.currency);
    return { ...m, exponent: currencyOf(m.currency).exponent,
      labels: formatBoth(m) };
  }
  parse(actor, body = {}) {
    const a = this.#actor(actor); this.#body(body);
    const m = parseMoney(body.text, body.currency);
    return { ...m, labels: formatBoth(m) };
  }
  calculate(actor, body = {}) {
    const a = this.#actor(actor); this.#body(body);
    const op = body.operation;
    if (!CALCULATE_OPERATIONS.includes(op)) fail("VALIDATION");
    let result;
    if (op === "add") result = addMoney(body.left, body.right);
    else if (op === "subtract") result = subtractMoney(body.left, body.right);
    else if (op === "percent")
      result = percentMoney(body.amount, body.bps, body.rounding);
    else if (op === "divide")
      result = divideMoney(body.amount, body.divisor, body.rounding);
    else result = allocateMoney(body.amount, body.parts);
    const labelOf = (m) => formatBoth(m);
    return { operation: op, result,
      ...(result.amountMinor != null ? { labels: labelOf(result) } : {}),
      ...(op === "allocate"
        ? { shareLabels: result.shares.map(labelOf) } : {}) };
  }

  // হার শুধু port থেকে; অসংযুক্ত/অমিলে unknown, কখনো বানানো নয়।
  async #rate(a, fromCurrency, toCurrency) {
    if (fromCurrency === toCurrency)
      return { known: true, rateNumerator: 1, rateDenominator: 1,
        sourceRef: "identity" };
    if (typeof this.exchangeRatePort !== "function")
      return { known: false, rateNumerator: null, rateDenominator: null,
        sourceRef: null, unknownReason: "port_unbound" };
    let r;
    try {
      r = await this.exchangeRatePort(
        { tenantId: a.tenantId, fromCurrency, toCurrency });
    } catch {
      return { known: false, rateNumerator: null, rateDenominator: null,
        sourceRef: null, unknownReason: "port_failed" };
    }
    const sourceRef = cleanText(r?.sourceRef, 128);
    if (!r || typeof r !== "object" || r.verified !== true
      || r.fromCurrency !== fromCurrency || r.toCurrency !== toCurrency
      || (r.tenantId != null && r.tenantId !== a.tenantId)
      || !Number.isSafeInteger(r.rateNumerator)
      || !Number.isSafeInteger(r.rateDenominator)
      || r.rateNumerator < 1 || r.rateDenominator < 1
      || r.rateNumerator > MAX_RATE_PART
      || r.rateDenominator > MAX_RATE_PART || !sourceRef)
      return { known: false, rateNumerator: null, rateDenominator: null,
        sourceRef: null, unknownReason: "rate_unknown" };
    return { known: true, rateNumerator: r.rateNumerator,
      rateDenominator: r.rateDenominator, sourceRef };
  }
  async rate(actor, query = {}) {
    const a = this.#actor(actor);
    this.#requireEnabled(a.tenantId, query.fromCurrency);
    this.#requireEnabled(a.tenantId, query.toCurrency);
    const r = await this.#rate(a, query.fromCurrency, query.toCurrency);
    return { fromCurrency: query.fromCurrency,
      toCurrency: query.toCurrency, ...r,
      rate: r.known
        ? { numerator: r.rateNumerator, denominator: r.rateDenominator }
        : null,
      quoteOnly: true };
  }
  #quoteView(q) {
    return { quoteRef: q.ref, fromCurrency: q.fromCurrency,
      toCurrency: q.toCurrency, amountMinor: q.amountMinor,
      rounding: q.rounding, known: q.known,
      rate: q.known
        ? { numerator: q.rateNumerator, denominator: q.rateDenominator }
        : null,
      rateNumerator: q.rateNumerator, rateDenominator: q.rateDenominator,
      sourceRef: q.sourceRef, unknownReason: q.unknownReason,
      convertedMinor: q.convertedMinor,
      remainderNumerator: q.remainderNumerator,
      remainderDenominator: q.remainderDenominator,
      roundingApplied: q.roundingApplied, quoteOnly: true,
      labels: { from: formatBoth(money(q.amountMinor, q.fromCurrency)),
        to: q.known
          ? formatBoth(money(q.convertedMinor, q.toCurrency)) : null } };
  }
  async convert(actor, body = {}) {
    const a = this.#actor(actor); this.#body(body);
    if (!this.writesEnabled) fail("MODULE_DISABLED", 503);
    const amount = money(body.amountMinor, body.fromCurrency);
    this.#requireEnabled(a.tenantId, body.fromCurrency);
    this.#requireEnabled(a.tenantId, body.toCurrency);
    if (!ROUNDING_MODES.includes(body.rounding))
      fail("ROUNDING_REQUIRED");
    const idem = body.idempotencyKey == null ? null
      : cleanText(body.idempotencyKey, 128);
    if (body.idempotencyKey != null && !idem) fail("VALIDATION");
    if (idem) {
      const dup = [...this.quotes.values()].find((q) =>
        q.tenantId === a.tenantId && q.actorId === a.actorId
        && q.idempotencyKey === idem);
      if (dup) {
        if (dup.amountMinor !== amount.amountMinor
          || dup.fromCurrency !== body.fromCurrency
          || dup.toCurrency !== body.toCurrency
          || dup.rounding !== body.rounding)
          fail("IDEMPOTENCY_CONFLICT", 409);
        return { ...this.#quoteView(dup), duplicate: true };
      }
      if (this.inFlight.has(`${a.tenantId}:${a.actorId}:${idem}`))
        fail("IDEMPOTENCY_CONFLICT", 409);
      this.inFlight.add(`${a.tenantId}:${a.actorId}:${idem}`);
    }
    try {
      const r = await this.#rate(a, body.fromCurrency, body.toCurrency);
      let convertedMinor = null, remainderNumerator = null,
        remainderDenominator = null, roundingApplied = null;
      if (r.known) {
        const fromExp = currencyOf(body.fromCurrency).exponent;
        const toExp = currencyOf(body.toCurrency).exponent;
        const num = BigInt(amount.amountMinor)
          * BigInt(r.rateNumerator) * 10n ** BigInt(toExp);
        const den = BigInt(r.rateDenominator) * 10n ** BigInt(fromExp);
        const rounded = roundRational(num, den, body.rounding);
        convertedMinor = rounded.value;
        remainderNumerator = rounded.remainderNumerator;
        remainderDenominator = rounded.remainderDenominator;
        roundingApplied = rounded.roundingApplied;
      }
      const ref = this.#ref("fxq_");
      const q = { ref, tenantId: a.tenantId, actorId: a.actorId,
        fromCurrency: body.fromCurrency, toCurrency: body.toCurrency,
        amountMinor: amount.amountMinor, rounding: body.rounding,
        known: r.known, rateNumerator: r.rateNumerator,
        rateDenominator: r.rateDenominator, sourceRef: r.sourceRef,
        unknownReason: r.unknownReason ?? null, convertedMinor,
        remainderNumerator, remainderDenominator, roundingApplied,
        idempotencyKey: idem, createdSeq: ++this.seq };
      this.quotes.set(ref, q);
      this.#audit(a.tenantId, a.actorId, "convert.quote", ref,
        r.known ? "known" : `unknown:${q.unknownReason}`);
      return { ...this.#quoteView(q), duplicate: false };
    } finally {
      if (idem) this.inFlight.delete(`${a.tenantId}:${a.actorId}:${idem}`);
    }
  }
  listQuotes(actor) {
    const a = this.#actor(actor);
    if (a.role !== "finance_manager" && a.role !== "super_admin")
      fail("FORBIDDEN", 403);
    const rows = [...this.quotes.values()]
      .filter((q) => q.tenantId === a.tenantId)
      .sort((x, y) => y.createdSeq - x.createdSeq);
    return { quotes: rows.map((q) => this.#quoteView(q)), total: rows.length,
      knownCount: rows.filter((q) => q.known).length,
      unknownCount: rows.filter((q) => !q.known).length };
  }
  summary(actor) {
    const a = this.#actor(actor);
    const reg = this.registry(a);
    const mine = [...this.quotes.values()]
      .filter((q) => q.tenantId === a.tenantId);
    const last = mine.sort((x, y) => y.createdSeq - x.createdSeq)[0] ?? null;
    return { settings: reg.settings, currencies: reg.currencies,
      registryTotal: reg.total,
      enabledCount: reg.currencies.filter((c) => c.enabled).length,
      quoteCount: mine.length,
      unknownQuoteCount: mine.filter((q) => !q.known).length,
      ratePortBound: typeof this.exchangeRatePort === "function",
      lastQuote: last ? this.#quoteView(last) : null };
  }
  auditTrail(actor) {
    const a = this.#actor(actor);
    if (a.role !== "finance_manager" && a.role !== "super_admin")
      fail("FORBIDDEN", 403);
    const rows = this.audit.filter((r) => r.tenantId === a.tenantId);
    return { audit: rows, total: rows.length, dropped: this.auditDropped,
      auditChain: false };
  }
  stats(actor) {
    const a = this.#actor(actor);
    if (a.role !== "super_admin") fail("FORBIDDEN", 403);
    const mine = [...this.quotes.values()]
      .filter((q) => q.tenantId === a.tenantId);
    return { tenantId: a.tenantId, registryTotal: CURRENCY_REGISTRY.length,
      enabledCount: this.#settingsOf(a.tenantId).enabledCurrencies.length,
      quotes: mine.length,
      knownQuotes: mine.filter((q) => q.known).length,
      unknownQuotes: mine.filter((q) => !q.known).length,
      ratePortBound: typeof this.exchangeRatePort === "function",
      customers: 0, revenue: 0, pilot: 0 };
  }
}
