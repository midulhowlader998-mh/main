// Screen model (step 508): renders exactly what the server returned.
// One language control (bn|en), mobile-first cards, honest empty state,
// sponsored results in their own labelled block, ranking explanation
// available per card, no invented counts or popularity badges.
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const LABELS = {
  searchBox: { bn: "খুঁজুন", en: "Search" },
  results: { bn: "ফলাফল", en: "Results" },
  sponsored: { bn: "অর্থায়িত ফলাফল", en: "Sponsored results" },
  empty: { bn: "কিছু পাওয়া যায়নি। বানান বদলে বা কম শব্দে আবার চেষ্টা করুন।",
    en: "Nothing was found. Try a different spelling or fewer words." },
  emptyQuery: { bn: "খোঁজার শব্দ লিখুন।", en: "Type something to search." },
  noTerms: { bn: "এই লেখায় খোঁজার মতো শব্দ নেই।", en: "There is no searchable word in that text." },
  lagging: { bn: "সূচি হালনাগাদ হচ্ছে, ফলাফল অসম্পূর্ণ হতে পারে।",
    en: "The index is updating; results may be incomplete." },
  didYouMean: { bn: "আপনি কি বোঝাতে চেয়েছেন", en: "Did you mean" },
  why: { bn: "কেন এই ক্রমে", en: "Why this order" },
  paidInfluence: { bn: "অর্থ দিয়ে এই ক্রম বদলায়নি", en: "Payment did not change this order" },
  types: {
    course: { bn: "কোর্স", en: "Courses" }, book: { bn: "বই", en: "Books" },
    institution: { bn: "প্রতিষ্ঠান", en: "Institutions" }, theme: { bn: "থিম", en: "Themes" },
    plugin: { bn: "প্লাগইন", en: "Plugins" }, service: { bn: "সেবা", en: "Services" },
    content: { bn: "বিষয়বস্তু", en: "Content" },
  },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
function card(r, locale) {
  const title = locale === "en" ? (r.titleEn ?? r.titleBn) : (r.titleBn ?? r.titleEn);
  return { id: r.id, slug: r.slug, type: r.type,
    typeLabel: pick(LABELS.types[r.type] ?? LABELS.types.content, locale),
    title: escapeHtml(title), titleBn: r.titleBn, titleEn: r.titleEn,
    sponsoredLabel: r.sponsored ? escapeHtml(locale === "en" ? r.sponsored.labelEn : r.sponsored.labelBn) : null,
    advertiserId: r.sponsored?.advertiserId ?? null,
    explanation: { label: pick(LABELS.why, locale),
      paidInfluence: r.explanation.paidInfluence,
      paidInfluenceLabel: r.sponsored
        ? (locale === "en" ? "Sponsored — separate from the organic order" : "অর্থায়িত — জৈব ক্রম থেকে আলাদা")
        : pick(LABELS.paidInfluence, locale),
      matches: r.explanation.matches, phraseMatch: r.explanation.phraseMatch,
      verifiedRatingCount: r.explanation.verifiedRatingCount } };
}
export function searchQualityScreen(result, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const total = result?.total ?? 0;
  const state = result?.emptyState === "empty_query" ? "empty_query"
    : result?.emptyState === "no_searchable_terms" ? "no_terms"
    : total > 0 ? "results" : "empty";
  const headline = state === "results" ? LABELS.results
    : state === "empty_query" ? LABELS.emptyQuery
    : state === "no_terms" ? LABELS.noTerms : LABELS.empty;
  const facetCounts = new Map((result?.facets?.type ?? []).map((f) => [f.value, f.count]));
  return {
    state, locale: loc,
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    headline: pick(headline, loc), headlines: { bn: headline.bn, en: headline.en },
    searchBox: { label: pick(LABELS.searchBox, loc) },
    total,
    typeFilters: Object.entries(LABELS.types).map(([type, e]) => ({
      type, label: pick(e, loc), count: facetCounts.get(type) ?? 0 })),
    cards: (result?.results ?? []).map((r) => card(r, loc)),
    sponsoredBlock: (result?.sponsored ?? []).length ? {
      label: pick(LABELS.sponsored, loc),
      cards: result.sponsored.map((r) => card(r, loc)),
    } : null,
    didYouMean: (result?.corrections ?? []).length ? {
      label: pick(LABELS.didYouMean, loc),
      terms: result.corrections.flatMap((c) => c.to.map((t) => t.term)),
    } : null,
    laggingNotice: result?.indexState?.lagging
      ? { label: pick(LABELS.lagging, loc), pendingJobs: result.indexState.pendingJobs } : null,
    layout: "mobile_first_cards", minTouchTargetPx: 44,
  };
}
export function searchQualityErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return { state: "error", locale: loc, code, total: 0, cards: [], sponsoredBlock: null,
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    layout: "mobile_first_cards", minTouchTargetPx: 44 };
}
