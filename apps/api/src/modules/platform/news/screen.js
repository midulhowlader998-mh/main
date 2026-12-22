// ধাপ ৮৮৮ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই দেখায়। একটিমাত্র
// বাংলা|EN নিয়ন্ত্রণ, মোবাইল-প্রথম কার্ড। publish_pending-কে
// প্রকাশিত বলে দেখানো হয় না; সংশোধনী মূল খবরের সঙ্গে দৃশ্যমান;
// পাঠক-সংখ্যা মাপা হয় না বলে সেই সৎ লেবেল থাকে, বানানো সংখ্যা নয়।
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const LABELS = {
  headline: { bn: "সংবাদ", en: "News" },
  active: { bn: "চলতি বিভাগ", en: "Active section" },
  retired: { bn: "বন্ধ বিভাগ — নতুন খবর নয়, পুরোনো অক্ষত", en: "Retired section — no new articles, existing kept" },
  withdrawn: { bn: "প্রত্যাহার করা", en: "Withdrawn" },
  draft: { bn: "খসড়া", en: "Draft" },
  in_review: { bn: "সূত্র যাচাই ও পর্যালোচনায়", en: "In source verification and review" },
  changes_requested: { bn: "পরিবর্তন চাওয়া হয়েছে", en: "Changes requested" },
  approved: { bn: "অনুমোদিত — এখনো প্রকাশিত নয়", en: "Approved — not published yet" },
  publish_pending: { bn: "প্রকাশ বাকি — এখনো প্রকাশিত নয়", en: "Publish pending — not published yet" },
  published: { bn: "প্রকাশিত", en: "Published" },
  empty: { bn: "এখনো কোনো বিভাগ বা খবর নেই।", en: "No sections or articles yet." },
  general: { bn: "সাধারণ পাঠক", en: "General readers" },
  teen: { bn: "কিশোর সুরক্ষা শ্রেণি", en: "Teen safety class" },
  child_directed: { bn: "শিশু-নির্দেশিত সুরক্ষা শ্রেণি", en: "Child-directed safety class" },
  adult_only: { bn: "শুধু প্রাপ্তবয়স্ক", en: "Adults only" },
  sensitive: { bn: "সংবেদনশীল — দুটি যাচাই করা সূত্র আবশ্যিক", en: "Sensitive — two verified sources required" },
  publishPortUnbound: { bn: "প্রকাশ-ব্যবস্থা সংযুক্ত নয়; অনুমোদিত খবর প্রকাশ বাকি (pending) থাকবে, প্রকাশিত বলা যাবে না।", en: "Publishing is not connected; approved articles stay publish-pending and must not be called published." },
  frozen: { bn: "নতুন খবর, যাচাই, অনুমোদন ও প্রকাশ বন্ধ; সংশোধনী ও প্রত্যাহার চলবে।", en: "New articles, verification, approval and publishing are disabled; corrections and withdrawal still work." },
  readerCount: { bn: "পাঠক-সংখ্যা মাপা হয় না; কোনো সংখ্যা দেখানো হয় না।", en: "Reader counts are not measured; no number is shown." },
  correction: { bn: "সংশোধনী", en: "Correction" },
  sources: { bn: "সূত্র", en: "Sources" },
  verified: { bn: "যাচাই করা", en: "Verified" },
  unverified: { bn: "যাচাই বাকি", en: "Not yet verified" },
  disputed: { bn: "বিতর্কিত সূত্র", en: "Disputed source" },
  bodyWithheld: { bn: "মূল খবর আটকানো — বয়স-যাচাই সংযুক্ত নয়", en: "Body withheld — age verification is not connected" },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const toggle = (loc) => ({ options: ["bn", "en"], selected: loc, count: 1 });

export function newsScreen(data, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const selected = data?.selected ?? null;
  const articleCard = (a) => ({
    articleId: a.articleId, sectionKey: a.sectionKey,
    status: a.status,
    statusLabel: pick(LABELS[a.status] ?? LABELS.draft, loc),
    headline: escapeHtml(loc === "en"
      ? (a.headlineEn ?? a.headlineBn) : (a.headlineBn ?? a.headlineEn)),
    headlineBn: a.headlineBn, headlineEn: a.headlineEn,
    audienceClass: a.audienceClass,
    audienceLabel: pick(LABELS[a.audienceClass] ?? LABELS.general, loc),
    sensitivity: a.sensitivity,
    sensitivityLabel: a.sensitivity === "sensitive"
      ? pick(LABELS.sensitive, loc) : null,
    origin: a.origin,
    sourcesTotal: a.sourcesTotal, sourcesVerified: a.sourcesVerified,
    correctionCount: a.correctionCount,
    publicationStatus: a.publicationStatus,
    publicVisible: a.publicVisible,
    bodyWithheld: a.bodyWithheld,
    selected: selected?.articleId === a.articleId,
  });
  return {
    state: (data?.sections?.length || data?.articles?.length)
      ? "results" : "empty",
    locale: loc, languageToggle: toggle(loc),
    headline: pick(LABELS.headline, loc),
    headlines: { bn: LABELS.headline.bn, en: LABELS.headline.en },
    role: data?.role ?? "member",
    emptyLabel: (data?.sections?.length || data?.articles?.length)
      ? null : pick(LABELS.empty, loc),
    sectionCards: (data?.sections ?? []).map((s) => ({
      sectionKey: s.sectionKey, status: s.status,
      statusLabel: pick(LABELS[s.status] ?? LABELS.active, loc),
      title: escapeHtml(loc === "en" ? s.titleEn : s.titleBn),
      titleBn: s.titleBn, titleEn: s.titleEn,
      articleCount: s.articleCount,
      selected: data?.section?.sectionKey === s.sectionKey,
    })),
    articleCards: (data?.articles ?? []).map(articleCard),
    selected: selected ? {
      ...articleCard(selected),
      summary: escapeHtml(loc === "en"
        ? (selected.summaryEn ?? "") : (selected.summaryBn ?? "")),
      body: selected.bodyWithheld ? null : escapeHtml(loc === "en"
        ? (selected.bodyEn ?? "") : (selected.bodyBn ?? "")),
      bodyWithheldLabel: selected.bodyWithheld
        ? pick(LABELS.bodyWithheld, loc) : null,
      sourcesLabel: pick(LABELS.sources, loc),
      sourceCards: (selected.sources ?? []).map((s) => ({
        sourceKey: s.sourceKey, kind: s.kind,
        label: escapeHtml(loc === "en" ? s.labelEn : s.labelBn),
        verification: s.verification,
        verificationLabel: pick(
          LABELS[s.verification] ?? LABELS.unverified, loc),
      })),
      correctionLabel: pick(LABELS.correction, loc),
      // সংশোধনী মূল খবরের সঙ্গেই দৃশ্যমান, লুকানো নয়।
      corrections: (selected.corrections ?? []).map((c) => ({
        seq: c.seq,
        text: escapeHtml(loc === "en" ? c.correctionEn : c.correctionBn),
        correctionBn: c.correctionBn, correctionEn: c.correctionEn,
        correctedByRole: c.correctedByRole,
      })),
    } : null,
    publishPortBound: data?.publishPortBound ?? false,
    publishPortLabel: data?.publishPortBound
      ? null : pick(LABELS.publishPortUnbound, loc),
    writesFrozen: data?.writesFrozen ?? false,
    frozenLabel: data?.writesFrozen ? pick(LABELS.frozen, loc) : null,
    readerCount: null, readerCountStatus: "not_measured",
    readerCountLabel: pick(LABELS.readerCount, loc),
    auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44,
    live: false,
  };
}

export function newsErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    state: "error", locale: loc, code, sectionCards: [],
    articleCards: [], selected: null,
    languageToggle: toggle(loc), auditChain: false,
    readerCount: null, readerCountStatus: "not_measured",
    layout: "mobile_first_cards", minTouchTargetPx: 44, live: false,
  };
}
