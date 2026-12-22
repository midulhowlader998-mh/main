// ধাপ ৭৭৮ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই। হার অজানা হলে
// unknown সৎভাবে দেখায়, বানানো হার বা রূপান্তরিত পরিমাণ নয়।
// একটিমাত্র ভাষা-বদল, মোবাইল-প্রথম, সৎ খালি অবস্থা।
import { errorMessages } from "./errors.js";
import { formatMoney } from "./service.js";
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const L = {
  headline: { bn: "মুদ্রা", en: "Currency" },
  empty: { bn: "কোনো রূপান্তর-উদ্ধৃতি এখনো হয়নি।", en: "No conversion quote yet." },
  unknownRate: { bn: "বিনিময়-হার জানা নেই; রূপান্তর করা হয়নি।", en: "Exchange rate unknown; no conversion was made." },
  quoteOnly: { bn: "এটি শুধু উদ্ধৃতি, পরিশোধযোগ্য মূল্য নয়।", en: "This is a quote only, not a payable price." },
  enabled: { bn: "চালু", en: "Enabled" },
  disabled: { bn: "বন্ধ", en: "Disabled" },
  isDefault: { bn: "মূল মুদ্রা", en: "Default currency" },
  minorDigits: { bn: "ক্ষুদ্রতম এককের দশমিক-ঘর", en: "Minor-unit decimal digits" },
  sample: { bn: "নমুনা প্রদর্শন", en: "Sample format" },
  rounding: { bn: "গোলকরণ", en: "Rounding" },
};
const pick = (e, loc) => (loc === "en" ? e.en : e.bn);
export function currencyScreen({ summary = null, quote = null } = {},
  locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const currencies = summary?.currencies ?? [];
  const shownQuote = quote ?? summary?.lastQuote ?? null;
  return {
    locale: loc, layout: "mobile-first",
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    headline: pick(L.headline, loc),
    headlines: { bn: L.headline.bn, en: L.headline.en },
    emptyLabel: shownQuote ? null : pick(L.empty, loc),
    ratePortBound: summary?.ratePortBound ?? false,
    quoteOnlyLabel: pick(L.quoteOnly, loc),
    rows: currencies.map((c) => ({
      code: c.code, symbol: escapeHtml(c.symbol),
      name: loc === "en" ? c.nameEn : c.nameBn,
      names: { bn: c.nameBn, en: c.nameEn },
      exponent: c.exponent,
      minorDigitsLabel: pick(L.minorDigits, loc),
      enabled: c.enabled,
      enabledLabel: pick(c.enabled ? L.enabled : L.disabled, loc),
      isDefault: c.isDefault,
      defaultLabel: c.isDefault ? pick(L.isDefault, loc) : null,
      // নমুনা: ১২৩৪৫৬ minor-এর প্রদর্শন, লেবেলে নমুনা লেখা আছে।
      sampleLabel: pick(L.sample, loc),
      sample: formatMoney({ amountMinor: 123456, currency: c.code }, loc),
      samples: { bn: formatMoney({ amountMinor: 123456, currency: c.code }, "bn"),
        en: formatMoney({ amountMinor: 123456, currency: c.code }, "en") },
    })),
    quote: shownQuote ? {
      ...shownQuote,
      knownLabel: shownQuote.known ? null : pick(L.unknownRate, loc),
      roundingLabel: pick(L.rounding, loc),
      fromLabel: shownQuote.labels.from[loc],
      toLabel: shownQuote.known ? shownQuote.labels.to[loc] : null,
    } : null,
    summary,
  };
}
export function currencyErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const messages = errorMessages(code);
  return { locale: loc, layout: "mobile-first",
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    state: "error", code, message: pick(messages, loc), messages };
}
