// ধাপ ৫৯৮ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই। ভুয়া আয়/paid নেই;
// pending প্রত্যাহার ও pending পেআউট ঠিক যেমন আছে তেমনই দেখায়।
// একটিমাত্র ভাষা-বদল, মোবাইল-প্রথম, সৎ খালি অবস্থা।
import { errorMessages } from "./errors.js";
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const L = {
  headline: { bn: "রাজস্ব ভাগ", en: "Revenue share" },
  empty: { bn: "এখনো কোনো যাচাইকৃত বিক্রির আয় নেই।", en: "No verified sales earnings yet." },
  noRule: { bn: "ভাগের নিয়ম এখনো অনুমোদিত হয়নি।", en: "No revenue share rule is approved yet." },
  gross: { bn: "মোট বিক্রি", en: "Gross sales" },
  paymentCost: { bn: "পেমেন্ট খরচ", en: "Payment cost" },
  tax: { bn: "কর", en: "Tax" },
  net: { bn: "নিট ভিত্তি", en: "Net base" },
  developerShare: { bn: "আপনার অংশ", en: "Your share" },
  platformShare: { bn: "প্ল্যাটফর্মের অংশ", en: "Platform share" },
  pendingClawback: { bn: "অপেক্ষমাণ ফেরত-প্রত্যাহার", en: "Pending refund clawback" },
  paidOut: { bn: "পাঠানো হয়েছে", en: "Paid out" },
  pendingPayout: { bn: "অপেক্ষমাণ পেআউট", en: "Pending payout" },
  available: { bn: "তোলার যোগ্য জমা", en: "Available balance" },
  sales: { bn: "বিক্রির সংখ্যা", en: "Sales" },
};
const pick = (e, loc) => (loc === "en" ? e.en : e.bn);
export const amountLabel = (minor, currency) =>
  `${(minor / 100).toFixed(2)} ${escapeHtml(currency)}`;
const ROWS = [
  ["gross", "grossMinor"], ["paymentCost", "paymentCostMinor"],
  ["tax", "taxMinor"], ["net", "netMinor"],
  ["developerShare", "developerShareMinor"],
  ["platformShare", "platformShareMinor"],
  ["pendingClawback", "pendingClawbackDeveloperMinor"],
  ["paidOut", "paidOutMinor"], ["pendingPayout", "pendingPayoutMinor"],
  ["available", "availableMinor"],
];
export function revenueShareScreen({ statement = null, rule = null } = {},
  locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const empty = !statement || statement.entryCount === 0;
  return {
    locale: loc, layout: "mobile-first",
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    headline: pick(L.headline, loc),
    headlines: { bn: L.headline.bn, en: L.headline.en },
    ruleLabel: rule
      ? (loc === "en"
        ? `Developer ${rule.developerPercent}% · Platform ${rule.platformPercent}%`
        : `ডেভেলপার ${rule.developerPercent}% · প্ল্যাটফর্ম ${rule.platformPercent}%`)
      : pick(L.noRule, loc),
    rule,
    emptyLabel: empty ? pick(L.empty, loc) : null,
    saleCount: statement?.saleCount ?? 0,
    saleCountLabel: pick(L.sales, loc),
    currency: statement?.currency ?? null,
    rows: statement ? ROWS.map(([labelKey, field]) => ({
      key: field, label: pick(L[labelKey], loc),
      amountMinor: statement[field],
      amountLabel: amountLabel(statement[field], statement.currency),
    })) : [],
    statement,
  };
}
export function revenueShareErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const messages = errorMessages(code);
  return { locale: loc, layout: "mobile-first",
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    state: "error", code, message: pick(messages, loc), messages };
}
