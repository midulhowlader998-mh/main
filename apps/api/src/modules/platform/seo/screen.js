// ধাপ ৯৬৮ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই দেখায়। একটিমাত্র
// বাংলা|EN নিয়ন্ত্রণ, মোবাইল-প্রথম কার্ড। জমা না হওয়া সাইটম্যাপকে
// সূচিভুক্ত বলা হয় না; র‍্যাংকিং/ট্রাফিকের কোনো সংখ্যা পর্দায় নেই।
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const LABELS = {
  headline: { bn: "SEO — মেটা, সাইটম্যাপ ও পরীক্ষা প্রতিবেদন", en: "SEO — meta, sitemap and audit report" },
  public: { bn: "প্রকাশ্য পৃষ্ঠা", en: "Public page" },
  private: { bn: "গোপন পৃষ্ঠা — সাইটম্যাপে নেই", en: "Private page — not in the sitemap" },
  active: { bn: "সক্রিয়", en: "Active" },
  withdrawn: { bn: "প্রত্যাহার করা — সাইটম্যাপে নেই", en: "Withdrawn — not in the sitemap" },
  metaComplete: { bn: "মেটা পূর্ণ", en: "Meta complete" },
  metaMissing: { bn: "মেটা অনুপস্থিত — সাইটম্যাপে যাবে না", en: "Meta missing — will not enter the sitemap" },
  noindex: { bn: "noindex — ইঞ্জিনে নয়", en: "noindex — kept out of engines" },
  empty: { bn: "এখনো কোনো পৃষ্ঠার মেটা নেই।", en: "No page meta yet." },
  not_submitted: { bn: "সাইটম্যাপ জমা হয়নি (not_submitted) — সূচিভুক্তির দাবি নয়", en: "Sitemap not submitted (not_submitted) — no indexing claim" },
  submitted: { bn: "সাইটম্যাপ জমা হয়েছে — সূচিভুক্তির নিশ্চয়তা নয়", en: "Sitemap submitted — indexing is not guaranteed" },
  pending: { bn: "সাইটম্যাপ জমা বাকি (pending) — সূচিভুক্তির দাবি নয়", en: "Sitemap submission pending — no indexing claim" },
  portUnbound: { bn: "জমা/সূচি ব্যবস্থা সংযুক্ত নয়; সাইটম্যাপ জমা বাকি (pending/not_submitted) থাকবে।", en: "Submission/indexing is not connected; the sitemap stays pending/not_submitted." },
  stale: { bn: "পৃষ্ঠা বদলেছে — সাইটম্যাপ আবার তৈরি করতে হবে", en: "Pages changed — rebuild the sitemap" },
  frozen: { bn: "মেটা সম্পাদনা ও সাইটম্যাপ পুনর্নির্মাণ বন্ধ; প্রত্যাহার ও noindex চলবে।", en: "Meta editing and sitemap rebuild are disabled; withdrawing and noindex still work." },
  findingsEmpty: { bn: "কোনো সমস্যা ধরা পড়েনি।", en: "No findings." },
  error: { bn: "ত্রুটি", en: "Error" },
  warning: { bn: "সতর্কতা", en: "Warning" },
  info: { bn: "তথ্য", en: "Info" },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const toggle = (loc) => ({ options: ["bn", "en"], selected: loc, count: 1 });

export function seoScreen(data, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const pages = data?.pages ?? [];
  const sitemap = data?.sitemap ?? {};
  const submission = sitemap.submissionStatus ?? "not_submitted";
  return {
    state: pages.length ? "results" : "empty",
    locale: loc, languageToggle: toggle(loc),
    headline: pick(LABELS.headline, loc),
    headlines: { bn: LABELS.headline.bn, en: LABELS.headline.en },
    role: data?.role ?? "member",
    emptyLabel: pages.length ? null : pick(LABELS.empty, loc),
    pageCards: pages.map((p) => ({
      pageRef: p.pageRef, urlPath: p.urlPath, seq: p.seq,
      title: escapeHtml(loc === "en"
        ? (p.titleEn ?? "") : (p.titleBn ?? "")),
      titleBn: p.titleBn, titleEn: p.titleEn,
      description: escapeHtml(loc === "en"
        ? (p.descriptionEn ?? "") : (p.descriptionBn ?? "")),
      visibility: p.visibility,
      visibilityLabel: pick(LABELS[p.visibility] ?? LABELS.private, loc),
      status: p.status,
      statusLabel: pick(LABELS[p.status] ?? LABELS.active, loc),
      noindex: p.noindex,
      noindexLabel: p.noindex ? pick(LABELS.noindex, loc) : null,
      metaComplete: p.metaComplete,
      metaLabel: pick(p.metaComplete
        ? LABELS.metaComplete : LABELS.metaMissing, loc),
      canonicalUrl: p.canonicalUrl,
      sitemapEligible: p.sitemapEligible,
      structuredKinds: (p.structuredData ?? [])
        .map((s) => s.schemaKind),
    })),
    sitemapEntryCount: sitemap.entryCount ?? 0,
    sitemapStale: sitemap.stale ?? false,
    staleLabel: sitemap.stale ? pick(LABELS.stale, loc) : null,
    submissionStatus: submission,
    submissionLabel: pick(submission === "submitted"
      ? LABELS.submitted
      : submission === "not_submitted"
        ? LABELS.not_submitted : LABELS.pending, loc),
    submissionPortBound: data?.submissionPortBound ?? false,
    submissionPortLabel: data?.submissionPortBound
      ? null : pick(LABELS.portUnbound, loc),
    findingCards: (data?.findings ?? []).map((f) => ({
      pageRef: f.pageRef, findingKind: f.findingKind,
      severity: f.severity,
      severityLabel: pick(LABELS[f.severity] ?? LABELS.info, loc),
      status: f.status,
    })),
    findingsEmptyLabel: (data?.findings ?? []).length
      ? null : pick(LABELS.findingsEmpty, loc),
    writesFrozen: data?.writesFrozen ?? false,
    frozenLabel: data?.writesFrozen ? pick(LABELS.frozen, loc) : null,
    auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44,
    live: false,
  };
}

export function seoErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    state: "error", locale: loc, code, pageCards: [],
    findingCards: [],
    languageToggle: toggle(loc), auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44, live: false,
  };
}
