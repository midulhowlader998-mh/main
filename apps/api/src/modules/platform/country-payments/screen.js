// ধাপ ৭৮৩ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই। মাধ্যম চালু
// থাকলেও provider অসংযুক্ত হলে "ব্যবহারযোগ্য নয়" সৎ লেখা;
// paid শুধু confirmed চেষ্টায়। একটিমাত্র ভাষা-বদল, মোবাইল-প্রথম।
import { errorMessages } from "./errors.js";
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const L = {
  headline: { bn: "দেশভিত্তিক পেমেন্ট", en: "Country payments" },
  empty: { bn: "এখনো কোনো দেশের পেমেন্ট মাধ্যম বসানো হয়নি।",
    en: "No country payment method is configured yet." },
  providerUnbound: { bn: "পেমেন্ট প্রদানকারী এখনো যুক্ত নয়; কোনো মাধ্যমেই এখন টাকা দেওয়া যাবে না, কিছুই পরিশোধিত হয়নি।",
    en: "No payment provider is connected yet; nothing can be paid through any method and nothing has been paid." },
  licenceUnbound: { bn: "লাইসেন্স যাচাই এখনো যুক্ত নয়; নতুন মাধ্যম চালু করা যাবে না।",
    en: "Licence verification is not connected yet; no new method can be enabled." },
  usable: { bn: "ব্যবহারযোগ্য", en: "Usable" },
  notUsable: { bn: "ব্যবহারযোগ্য নয়", en: "Not usable" },
  enabled: { bn: "চালু", en: "Enabled" },
  disabled: { bn: "বন্ধ", en: "Disabled" },
  minorAllowed: { bn: "অপ্রাপ্তবয়স্ক চলবে (সীমাসহ)",
    en: "Minors allowed (with a cap)" },
  minorNotAllowed: { bn: "অপ্রাপ্তবয়স্ক চলবে না",
    en: "Minors not allowed" },
  paid: { bn: "পরিশোধিত (প্রদানকারী নিশ্চিত)",
    en: "Paid (provider confirmed)" },
  notPaid: { bn: "পরিশোধিত নয়", en: "Not paid" },
  methodType: {
    card: { bn: "কার্ড", en: "Card" },
    mobile_money: { bn: "মোবাইল মানি", en: "Mobile money" },
    bank_transfer: { bn: "ব্যাংক স্থানান্তর", en: "Bank transfer" },
    wallet: { bn: "ওয়ালেট", en: "Wallet" },
    cash_voucher: { bn: "নগদ ভাউচার", en: "Cash voucher" } },
  kyc: { none: { bn: "KYC লাগবে না", en: "No KYC required" },
    basic: { bn: "মৌলিক KYC লাগবে", en: "Basic KYC required" },
    full: { bn: "পূর্ণ KYC লাগবে", en: "Full KYC required" } },
  state: {
    unavailable: { bn: "পাওয়া যাচ্ছে না", en: "Unavailable" },
    initiated_pending: { bn: "শুরু হয়েছে, অপেক্ষমাণ",
      en: "Initiated, pending" },
    provider_failed: { bn: "প্রদানকারী ব্যর্থ",
      en: "Provider failed" },
    pending_verification: { bn: "যাচাই বাকি",
      en: "Pending verification" },
    confirmed: { bn: "নিশ্চিত", en: "Confirmed" } },
  reason: {
    module_disabled: { bn: "নতুন পেমেন্ট বন্ধ আছে",
      en: "New payments are disabled" },
    method_disabled: { bn: "মাধ্যম বন্ধ", en: "Method disabled" },
    currency_mismatch: { bn: "মুদ্রা মেলে না",
      en: "Currency mismatch" },
    amount_below_minimum: { bn: "পরিমাণ সর্বনিম্নের নিচে",
      en: "Amount below minimum" },
    amount_above_maximum: { bn: "পরিমাণ সর্বোচ্চের ওপরে",
      en: "Amount above maximum" },
    licence_unknown: { bn: "লাইসেন্স যাচাই হয়নি",
      en: "Licence not verified" },
    licence_not_active: { bn: "লাইসেন্স সক্রিয় নয়",
      en: "Licence not active" },
    kyc_unknown: { bn: "KYC যাচাই হয়নি", en: "KYC not verified" },
    kyc_insufficient: { bn: "KYC স্তর যথেষ্ট নয়",
      en: "KYC level insufficient" },
    age_unknown: { bn: "বয়স যাচাই হয়নি", en: "Age not verified" },
    below_min_age: { bn: "ন্যূনতম বয়সের নিচে",
      en: "Below minimum age" },
    minor_not_allowed: { bn: "অপ্রাপ্তবয়স্কের জন্য নয়",
      en: "Not allowed for minors" },
    minor_amount_exceeded: { bn: "অপ্রাপ্তবয়স্কের সীমা ছাড়িয়েছে",
      en: "Minor amount cap exceeded" },
    guardian_consent_required: { bn: "অভিভাবকের সম্মতি লাগবে",
      en: "Guardian consent required" },
    provider_unbound: { bn: "প্রদানকারী যুক্ত নয়",
      en: "Provider not connected" },
    provider_echo_mismatch: { bn: "প্রদানকারীর প্রমাণ মেলে না",
      en: "Provider evidence does not match" },
    provider_failed: { bn: "প্রদানকারী ব্যর্থ",
      en: "Provider failed" },
    provider_response_invalid: { bn: "প্রদানকারীর উত্তর ঠিক নয়",
      en: "Provider response invalid" } },
};
const pick = (e, loc) => (loc === "en" ? e.en : e.bn);
export function countryPaymentsScreen({ methods = [], attempts = [],
  providerBound = false, licenceBound = false } = {},
  locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    locale: loc, layout: "mobile-first",
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    headline: pick(L.headline, loc),
    headlines: { bn: L.headline.bn, en: L.headline.en },
    emptyLabel: methods.length ? null : pick(L.empty, loc),
    providerBound, licenceBound,
    providerLabel: providerBound ? null : pick(L.providerUnbound, loc),
    licenceLabel: licenceBound ? null : pick(L.licenceUnbound, loc),
    rows: methods.map((m) => ({
      countryCode: m.countryCode, methodKey: m.methodKey,
      nameLabel: escapeHtml(m.name),
      methodTypeLabel: pick(L.methodType[m.methodType], loc),
      currency: m.currency,
      minAmountMinor: m.minAmountMinor,
      maxAmountMinor: m.maxAmountMinor,
      enabled: m.enabled,
      enabledLabel: pick(m.enabled ? L.enabled : L.disabled, loc),
      usable: m.usable,
      usableLabel: pick(m.usable ? L.usable : L.notUsable, loc),
      kycLabel: pick(L.kyc[m.kycLevelRequired], loc),
      minorLabel: pick(m.minorAllowed
        ? L.minorAllowed : L.minorNotAllowed, loc),
      minorMaxAmountMinor: m.minorMaxAmountMinor,
      version: m.version,
    })),
    attemptRows: attempts.map((x) => ({
      attemptRef: x.attemptRef, countryCode: x.countryCode,
      methodKey: x.methodKey, amountMinor: x.amountMinor,
      currency: x.currency, state: x.state,
      stateLabel: pick(L.state[x.state], loc),
      paid: x.paid,
      paidLabel: pick(x.paid ? L.paid : L.notPaid, loc),
      reasonLabels: (x.reasons ?? []).map((r) =>
        L.reason[r] ? pick(L.reason[r], loc) : r),
    })),
    methods, attempts,
  };
}
export function countryPaymentsErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const messages = errorMessages(code);
  return { locale: loc, layout: "mobile-first",
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    state: "error", code, message: pick(messages, loc), messages };
}
