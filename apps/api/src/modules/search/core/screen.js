// Screen model (step 138): search box, type filter, results, honest
// empty state with suggestions, lagging-index warning, error state.
// The screen renders exactly what the server returned; it never invents
// results or completeness. bn+en labels both carried, text label (never
// colour-only), touch target >= 44px.
const LABELS = {
  searchBox: { bn: "খুঁজুন", en: "Search" },
  results: { bn: "ফলাফল", en: "Results" },
  empty: { bn: "কিছু পাওয়া যায়নি", en: "No results found" },
  emptyQuery: { bn: "খোঁজার শব্দ লিখুন", en: "Type something to search" },
  lagging: { bn: "সূচি হালনাগাদ হচ্ছে, ফলাফল অসম্পূর্ণ হতে পারে",
    en: "The index is updating; results may be incomplete" },
  didYouMean: { bn: "আপনি কি বোঝাতে চেয়েছেন", en: "Did you mean" },
  error: { bn: "অনুসন্ধান করা যায়নি", en: "Search could not be completed" },
  types: {
    content: { bn: "বিষয়বস্তু", en: "Content" },
    course: { bn: "কোর্স", en: "Courses" },
    document: { bn: "নথি", en: "Documents" },
    person: { bn: "মানুষ", en: "People" },
  },
};

const pick = (entry, locale) => (locale === "en" ? entry.en : entry.bn);

export function screenForSearch(result, locale = "bn") {
  const total = result?.total ?? 0;
  const lagging = Boolean(result?.indexState?.lagging);
  const state = result?.emptyQuery ? "empty_query"
    : total > 0 ? (lagging ? "stale_results" : "results")
    : (lagging ? "stale_empty" : "empty");
  const headline = state === "empty_query" ? LABELS.emptyQuery
    : total > 0 ? LABELS.results : LABELS.empty;
  const facetCounts = new Map(
    (result?.facets?.type ?? []).map((f) => [f.value, f.count]));
  return {
    state,
    tone: state.startsWith("stale") ? "warning" : total > 0 ? "neutral" : "warning",
    label: pick(headline, locale),
    labels: { bn: headline.bn, en: headline.en },
    searchBox: { label: pick(LABELS.searchBox, locale),
      labels: { bn: LABELS.searchBox.bn, en: LABELS.searchBox.en } },
    typeFilters: Object.entries(LABELS.types).map(([type, entry]) => ({
      type, label: pick(entry, locale), labels: { bn: entry.bn, en: entry.en },
      count: facetCounts.get(type) ?? 0,
      selected: result?.type === type,
    })),
    total,
    lagging,
    laggingNotice: lagging
      ? { label: pick(LABELS.lagging, locale),
          labels: { bn: LABELS.lagging.bn, en: LABELS.lagging.en } }
      : null,
    suggestions: (result?.suggestions ?? []).map((s) => s.term),
    didYouMean: (result?.corrections ?? []).length
      ? { label: pick(LABELS.didYouMean, locale),
          labels: { bn: LABELS.didYouMean.bn, en: LABELS.didYouMean.en },
          terms: result.corrections.flatMap((c) => c.to) }
      : null,
    minTouchTargetPx: 44,
  };
}

export function screenForError(code, locale = "bn") {
  return {
    state: "error",
    tone: "danger",
    label: pick(LABELS.error, locale),
    labels: { bn: LABELS.error.bn, en: LABELS.error.en },
    code,
    typeFilters: Object.entries(LABELS.types).map(([type, entry]) => ({
      type, label: pick(entry, locale), labels: { bn: entry.bn, en: entry.en },
      count: 0, selected: false,
    })),
    total: 0, lagging: false, laggingNotice: null,
    suggestions: [], didYouMean: null, minTouchTargetPx: 44,
  };
}
