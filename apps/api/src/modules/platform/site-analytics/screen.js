// ধাপ ৯৯৩ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই দেখায়। একটিমাত্র
// বাংলা|EN নিয়ন্ত্রণ, মোবাইল-প্রথম কার্ড, সৎ খালি/অজানা/suppressed
// অবস্থা। সংগ্রহ অসংযুক্ত হলে সংখ্যার জায়গায় অজানা লেখা, শূন্য নয়।
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const LABELS = {
  headline: { bn: "সাইট বিশ্লেষণ", en: "Site analytics" },
  empty: { bn: "এখনো কোনো সাইট নেই; মালিকানা যাচাই ছাড়া সাইট বসে না।", en: "No sites yet; a site is not seated without ownership verification." },
  summary: { bn: "বিশ্লেষণ সারসংক্ষেপ", en: "Analytics summary" },
  pages: { bn: "পৃষ্ঠা অনুযায়ী হিসাব", en: "Views by page" },
  goals: { bn: "লক্ষ্য হিসাব", en: "Goal counts" },
  views: { bn: "পৃষ্ঠা দেখা", en: "Page views" },
  visitors: { bn: "দর্শক", en: "Visitors" },
  unavailable: { bn: "সংগ্রহের আসল উৎস সংযুক্ত নয়; সংখ্যা অজানা, বানানো হয় না।", en: "The real collection source is not connected; numbers are unknown, never invented." },
  emptyData: { bn: "এখনো কোনো ঘটনা জমা হয়নি; সৎ শূন্য।", en: "No events collected yet; an honest zero." },
  suppressed: { bn: "ছোট দল বলে সংখ্যা লুকানো (কমপক্ষে ৫ দর্শক লাগে)।", en: "Hidden for a small group (at least 5 visitors required)." },
  consentNote: { bn: "সম্মতি ছাড়া অনুসরণ হয় না; প্রত্যাহারে সংগ্রহ বন্ধ হয়।", en: "No tracking without consent; withdrawal stops collection." },
  frozen: { bn: "নতুন সংগ্রহ ও সেটিং বন্ধ; প্রত্যাহার ও মুছে ফেলা চলবে।", en: "New collection and settings are disabled; withdrawal and deletion still work." },
  exportNote: { bn: "রপ্তানিতে শুধু সমষ্টি থাকে; ব্যক্তিগত পরিচয় কখনো নয়।", en: "Exports contain aggregates only; never personal identity." },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const toggle = (loc) => ({ options: ["bn", "en"], selected: loc, count: 1 });
const cellText = (cell, loc) => !cell ? null
  : cell.suppressed ? pick(LABELS.suppressed, loc)
  : cell.views === null ? pick(LABELS.unavailable, loc) : null;

export function siteAnalyticsScreen(data, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const site = data?.site ?? null;
  const summary = data?.summary ?? null;
  const perms = site?.myPermissions ?? [];
  return {
    state: site ? "results" : "empty",
    locale: loc, languageToggle: toggle(loc),
    headline: pick(LABELS.headline, loc),
    headlines: { bn: LABELS.headline.bn, en: LABELS.headline.en },
    emptyLabel: site ? null : pick(LABELS.empty, loc),
    siteCards: (data?.sites ?? []).map((s) => ({
      siteId: s.siteId,
      title: escapeHtml(loc === "en" ? s.nameEn : s.nameBn),
      titleBn: s.nameBn, titleEn: s.nameEn,
      myRole: s.myRole, dataStatus: s.dataStatus,
      selected: site?.siteId === s.siteId,
    })),
    title: site ? escapeHtml(loc === "en" ? site.nameEn : site.nameBn)
      : null,
    myRole: site?.myRole ?? null,
    summaryLabel: pick(LABELS.summary, loc),
    dataStatus: summary?.dataStatus ?? site?.dataStatus ?? null,
    viewsLabel: pick(LABELS.views, loc),
    visitorsLabel: pick(LABELS.visitors, loc),
    views: summary?.views ?? null,
    visitors: summary?.visitors ?? null,
    suppressed: summary?.suppressed ?? false,
    summaryNote: !summary ? null
      : summary.dataStatus === "unavailable"
        ? pick(LABELS.unavailable, loc)
        : summary.dataStatus === "empty"
          ? pick(LABELS.emptyData, loc)
          : cellText(summary, loc),
    pagesLabel: pick(LABELS.pages, loc),
    pageCards: (data?.pages ?? []).map((p) => ({
      pageRef: p.pageRef, views: p.views, visitors: p.visitors,
      suppressed: p.suppressed, note: cellText(p, loc),
    })),
    goalsLabel: pick(LABELS.goals, loc),
    goalCards: (data?.goals ?? []).map((g) => ({
      goalId: g.goalId,
      title: escapeHtml(loc === "en" ? g.nameEn : g.nameBn),
      eventKind: g.eventKind, completions: g.completions,
      suppressed: g.suppressed,
      note: g.suppressed ? pick(LABELS.suppressed, loc) : null,
    })),
    consentNote: pick(LABELS.consentNote, loc),
    exportNote: pick(LABELS.exportNote, loc),
    canExport: perms.includes("export.create"),
    canManageGoals: perms.includes("goals.manage"),
    canErase: perms.includes("data.erase"),
    collectionPortBound: data?.collectionPortBound ?? false,
    writesFrozen: data?.writesFrozen ?? false,
    frozenLabel: data?.writesFrozen ? pick(LABELS.frozen, loc) : null,
    auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44,
    live: false,
  };
}
export function siteAnalyticsErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    state: "error", locale: loc, code, siteCards: [],
    pageCards: [], goalCards: [], languageToggle: toggle(loc),
    auditChain: false, layout: "mobile_first_cards",
    minTouchTargetPx: 44, live: false,
  };
}
