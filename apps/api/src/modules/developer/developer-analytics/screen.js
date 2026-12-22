// ধাপ ৬৬৮ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই। unavailable হলে
// সংখ্যা নয়, লুকানো (suppressed) হলে লুকানোই; ভুয়া গ্রাফ নেই —
// দণ্ড শুধু আসল মান থেকে, মান না থাকলে দণ্ডই নেই।
// একটিমাত্র ভাষা-বদল, মোবাইল-প্রথম, সৎ খালি অবস্থা।
import { errorMessages } from "./errors.js";
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const L = {
  headline: { bn: "ডেভেলপার বিশ্লেষণ", en: "Developer analytics" },
  sources: {
    usage: { bn: "ব্যবহার", en: "Usage" },
    install: { bn: "ইনস্টল", en: "Installs" },
    revenue: { bn: "আয়", en: "Revenue" },
  },
  states: {
    ready: { bn: "খাতা থেকে গোনা", en: "Counted from the ledger" },
    empty: { bn: "এই পরিসরে কোনো ভুক্তি নেই", en: "No entries in this range" },
    unavailable: { bn: "উৎস যুক্ত নয়, সংখ্যা পাওয়া যাচ্ছে না",
      en: "Source not connected; no numbers available" },
    suppressed: { bn: "ছোট দল বলে লুকানো", en: "Hidden: small group" },
  },
  empty: { bn: "এখনো কোনো বিশ্লেষণ-ভুক্তি নেই।",
    en: "No analytics entries yet." },
  definition: { bn: "প্রতিটি সংখ্যা খাতা-ভুক্তি গুনে পাওয়া; অনুমান বা বানানো বৃদ্ধি নেই।",
    en: "Every number is counted from ledger entries; no estimates or invented growth." },
  smallGroup: { bn: "৫ জনের কম বিষয়ের ঘর গোপনীয়তার জন্য লুকানো হয়।",
    en: "Cells with fewer than 5 subjects are hidden for privacy." },
  exportLabel: { bn: "সারাংশ রপ্তানি করুন", en: "Export summary" },
  syncLabel: { bn: "উৎস থেকে হালনাগাদ করুন", en: "Sync from source" },
  rangeLabel: { bn: "তারিখের পরিসর", en: "Date range" },
};
const pick = (e, loc) => (loc === "en" ? e.en : e.bn);
export function analyticsCard(source, loc) {
  const series = source.series ?? null;
  const max = series
    ? Math.max(0, ...series.map((d) => d.eventCount ?? 0)) : 0;
  return {
    source: source.source,
    title: pick(L.sources[source.source] ?? L.sources.usage, loc),
    state: source.state,
    stateLabel: pick(L.states[source.state] ?? L.states.empty, loc),
    sourceBound: source.sourceBound === true,
    // unavailable/suppressed হলে সংখ্যা null-ই থাকে, শূন্য নয়।
    eventCount: source.eventCount ?? null,
    distinctSubjects: source.distinctSubjects ?? null,
    byMetric: source.byMetric ?? null,
    revenueByCurrency: source.revenueByCurrency ?? null,
    canSync: source.sourceBound === true,
    syncLabel: source.sourceBound === true ? pick(L.syncLabel, loc) : null,
    // দণ্ড শুধু দেখানো মান থেকে; লুকানো/অনুপলব্ধ দিনে দণ্ড নেই।
    bars: series ? series.map((d) => ({ day: d.day, state: d.state,
      value: d.eventCount ?? null,
      heightPercent: d.eventCount == null || max === 0 ? null
        : Math.round((d.eventCount / max) * 100) })) : null,
  };
}
export function analyticsScreen(overview, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const cards = (overview?.sources ?? []).map((s) => analyticsCard(s, loc));
  const anyData = cards.some((c) => c.state === "ready");
  return {
    locale: loc, layout: "mobile-first",
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    headline: pick(L.headline, loc),
    headlines: { bn: L.headline.bn, en: L.headline.en },
    range: overview?.range ?? null,
    rangeLabel: pick(L.rangeLabel, loc),
    appSlug: overview?.appSlug ? escapeHtml(overview.appSlug) : null,
    emptyLabel: anyData ? null : pick(L.empty, loc),
    definitionLabel: pick(L.definition, loc),
    smallGroupLabel: pick(L.smallGroup, loc),
    smallGroupK: overview?.smallGroupK ?? 5,
    exportLabel: pick(L.exportLabel, loc),
    cards,
  };
}
export function analyticsErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const messages = errorMessages(code);
  return { locale: loc, layout: "mobile-first",
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    state: "error", code, message: pick(messages, loc), messages };
}
