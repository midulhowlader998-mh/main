// ধাপ ৮৬৩ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই দেখায়। একটিমাত্র
// বাংলা|EN নিয়ন্ত্রণ, মোবাইল-প্রথম কার্ড, গাছের স্তরসহ পদ, নিশ্চিত
// ও অজানা বাঁধার গণনা আলাদা। পোর্ট অসংযুক্ত থাকলে সেই সৎ অবস্থা
// পর্দায় স্পষ্ট; খালি শ্রেণিতে বানানো সংখ্যা নয়, সৎ খালি লেখা।
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const LABELS = {
  headline: { bn: "শ্রেণি ও ট্যাগ", en: "Categories and tags" },
  hierarchical: { bn: "শ্রেণি (গাছ-আকার)", en: "Category (tree)" },
  flat: { bn: "ট্যাগ (সমতল)", en: "Tag (flat)" },
  active: { bn: "সক্রিয়", en: "Active" },
  withdrawn: { bn: "প্রত্যাহার করা", en: "Withdrawn" },
  empty: { bn: "এখনো কোনো শ্রেণি নেই।", en: "No taxonomies yet." },
  emptyTerms: { bn: "এই শ্রেণিতে এখনো কোনো পদ নেই।", en: "This taxonomy has no terms yet." },
  confirmed: { bn: "নিশ্চিত বাঁধা বিষয়বস্তু", en: "Confirmed assigned entries" },
  unknown: { bn: "অজানা — বিষয়বস্তু নিশ্চিত নয়", en: "Unknown — entry not confirmed" },
  indexed: { bn: "খোঁজ-সূচিতে নিশ্চিত", en: "Confirmed in the search index" },
  indexUnknown: { bn: "সূচির অবস্থা অজানা", en: "Index state unknown" },
  contentPortUnbound: { bn: "বিষয়বস্তু-যাচাই সংযুক্ত নয়; বাঁধা বিষয়বস্তু অজানা হিসেবে থাকবে।", en: "Entry verification is not connected; assignments stay unknown." },
  indexPortUnbound: { bn: "খোঁজ-সূচি সংযুক্ত নয়; সূচির অবস্থা অজানা।", en: "The search index is not connected; index state is unknown." },
  frozen: { bn: "নতুন শ্রেণি, পদ ও বাঁধা বন্ধ; প্রত্যাহার ও বাঁধা খোলা চলবে।", en: "New taxonomies, terms and assignments are disabled; withdrawing and unassigning still work." },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const toggle = (loc) => ({ options: ["bn", "en"], selected: loc, count: 1 });

export function taxonomyScreen(data, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const selected = data?.selected ?? null;
  return {
    state: selected ? "results" : "empty",
    locale: loc, languageToggle: toggle(loc),
    headline: pick(LABELS.headline, loc),
    headlines: { bn: LABELS.headline.bn, en: LABELS.headline.en },
    role: data?.role ?? "viewer",
    emptyLabel: selected ? null : pick(LABELS.empty, loc),
    taxonomyCards: (data?.taxonomies ?? []).map((t) => ({
      key: t.key, kind: t.kind,
      kindLabel: pick(LABELS[t.kind] ?? LABELS.flat, loc),
      title: escapeHtml(loc === "en" ? t.nameEn : t.nameBn),
      titleBn: t.nameBn, titleEn: t.nameEn,
      status: t.status,
      statusLabel: pick(LABELS[t.status] ?? LABELS.active, loc),
      termCount: t.termCount, maxDepth: t.maxDepth,
      indexState: t.indexState,
      indexLabel: pick(t.indexState === "indexed"
        ? LABELS.indexed : LABELS.indexUnknown, loc),
      selected: selected?.key === t.key,
    })),
    title: selected ? escapeHtml(loc === "en"
      ? selected.nameEn : selected.nameBn) : null,
    emptyTermsLabel: selected && selected.terms.length === 0
      ? pick(LABELS.emptyTerms, loc) : null,
    termCards: (selected?.terms ?? []).map((t) => ({
      slug: t.slug, parentSlug: t.parentSlug, depth: t.depth,
      title: escapeHtml(loc === "en" ? t.nameEn : t.nameBn),
      titleBn: t.nameBn, titleEn: t.nameEn,
      status: t.status,
      statusLabel: pick(LABELS[t.status] ?? LABELS.active, loc),
      mergedInto: t.mergedInto, aliases: t.aliases,
      confirmedEntryCount: t.confirmedEntryCount,
      confirmedLabel: pick(LABELS.confirmed, loc),
      unknownEntryCount: t.unknownEntryCount,
      unknownLabel: t.unknownEntryCount === null
        ? null : pick(LABELS.unknown, loc),
    })),
    contentPortBound: data?.contentPortBound ?? false,
    contentPortLabel: data?.contentPortBound
      ? null : pick(LABELS.contentPortUnbound, loc),
    indexPortBound: data?.indexPortBound ?? false,
    indexPortLabel: data?.indexPortBound
      ? null : pick(LABELS.indexPortUnbound, loc),
    writesFrozen: data?.writesFrozen ?? false,
    frozenLabel: data?.writesFrozen ? pick(LABELS.frozen, loc) : null,
    auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44,
    live: false,
  };
}

export function taxonomyErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    state: "error", locale: loc, code, taxonomyCards: [],
    termCards: [], languageToggle: toggle(loc), auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44, live: false,
  };
}
