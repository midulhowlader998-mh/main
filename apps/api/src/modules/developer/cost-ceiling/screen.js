// ধাপ ৬৩৮ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই। ছাদ, নিষ্পত্ত,
// ধরে-রাখা, বাকি ও সতর্কতা; provider অসংযুক্ত হলে সৎ লেখা থাকে,
// ভুয়া খরচ/বিলিং নয়। একটিমাত্র ভাষা-বদল, মোবাইল-প্রথম।
import { errorMessages } from "./errors.js";
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const L = {
  headline: { bn: "খরচের ছাদ", en: "Cost ceiling" },
  empty: { bn: "এখনো কোনো খরচের ছাদ বসানো হয়নি; ছাদ ছাড়া ডাক শুরু হবে না।",
    en: "No cost cap is configured yet; calls will not start without one." },
  noSpend: { bn: "এখনো কোনো নিষ্পত্ত খরচ নেই।", en: "No settled spend yet." },
  providerUnbound: { bn: "সরবরাহকারীর ব্যবহার-প্রমাণ এখনো যুক্ত নয়; খরচ লেখা হচ্ছে না।",
    en: "Provider usage proof is not connected yet; no spend is being recorded." },
  cap: { bn: "ছাদ", en: "Cap" },
  settled: { bn: "নিষ্পত্ত খরচ", en: "Settled spend" },
  reserved: { bn: "ধরে-রাখা", en: "Reserved" },
  remaining: { bn: "বাকি", en: "Remaining" },
  alert: { bn: "সতর্কতা", en: "Alert" },
  noAlert: { bn: "সতর্কতা নেই", en: "No alert" },
  scopes: { tenant: { bn: "ভাড়াটে", en: "Tenant" },
    api_key: { bn: "API চাবি", en: "API key" },
    model: { bn: "মডেল", en: "Model" } },
};
const pick = (e, loc) => (loc === "en" ? e.en : e.bn);
export const amountLabel = (minor, currency) =>
  `${(minor / 100).toFixed(2)} ${escapeHtml(currency)}`;
export function costCeilingScreen({ caps = [], providerBound = false } = {},
  locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    locale: loc, layout: "mobile-first",
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    headline: pick(L.headline, loc),
    headlines: { bn: L.headline.bn, en: L.headline.en },
    emptyLabel: caps.length ? null : pick(L.empty, loc),
    providerBound,
    providerLabel: providerBound ? null : pick(L.providerUnbound, loc),
    rows: caps.map((c) => ({
      scopeType: c.scopeType, scopeRef: c.scopeRef, currency: c.currency,
      scopeLabel: `${pick(L.scopes[c.scopeType], loc)} · ${escapeHtml(c.scopeRef)}`,
      capMinor: c.capMinor, settledMinor: c.settledMinor,
      reservedMinor: c.reservedMinor, committedMinor: c.committedMinor,
      remainingMinor: c.remainingMinor, overCapMinor: c.overCapMinor,
      percentBps: c.percentBps, alertState: c.alertState,
      noSpendLabel: c.settledMinor === 0 ? pick(L.noSpend, loc) : null,
      alertLabel: c.alertState == null ? pick(L.noAlert, loc)
        : `${pick(L.alert, loc)} ${c.alertState}%`,
      amounts: [
        ["cap", c.capMinor], ["settled", c.settledMinor],
        ["reserved", c.reservedMinor], ["remaining", c.remainingMinor],
      ].map(([key, minor]) => ({ key, label: pick(L[key], loc),
        amountMinor: minor, amountLabel: amountLabel(minor, c.currency) })),
    })),
    caps,
  };
}
export function costCeilingErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const messages = errorMessages(code);
  return { locale: loc, layout: "mobile-first",
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    state: "error", code, message: pick(messages, loc), messages };
}
