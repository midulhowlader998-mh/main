// ধাপ ৮৯৩ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই দেখায়। একটিমাত্র
// বাংলা|EN নিয়ন্ত্রণ, মোবাইল-প্রথম কার্ড। publish_pending-কে
// প্রকাশিত বলে দেখানো হয় না; সংশোধনী সংখ্যার সঙ্গে দৃশ্যমান;
// পাঠক/বিক্রির সংখ্যা মাপা হয় না বলে সেই সৎ লেবেল থাকে, বানানো
// সংখ্যা নয়। entitled সংখ্যার মূল লেখা আটকানো থাকলে সেই লেবেলও
// সৎভাবে থাকে।
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const LABELS = {
  headline: { bn: "ম্যাগাজিন", en: "Magazine" },
  draft: { bn: "খসড়া সংখ্যা", en: "Draft issue" },
  in_review: { bn: "পর্যালোচনায়", en: "In review" },
  changes_requested: { bn: "পরিবর্তন চাওয়া হয়েছে", en: "Changes requested" },
  approved: { bn: "অনুমোদিত — এখনো প্রকাশিত নয়", en: "Approved — not published yet" },
  publish_pending: { bn: "প্রকাশ বাকি — এখনো প্রকাশিত নয়", en: "Publish pending — not published yet" },
  published: { bn: "প্রকাশিত সংখ্যা", en: "Published issue" },
  archived: { bn: "সংরক্ষিত পুরোনো সংখ্যা", en: "Archived back issue" },
  withdrawn: { bn: "প্রত্যাহার করা", en: "Withdrawn" },
  empty: { bn: "এখনো কোনো সংখ্যা নেই।", en: "No issues yet." },
  general: { bn: "সাধারণ পাঠক", en: "General readers" },
  teen: { bn: "কিশোর সুরক্ষা শ্রেণি", en: "Teen safety class" },
  child_directed: { bn: "শিশু-নির্দেশিত সুরক্ষা শ্রেণি", en: "Child-directed safety class" },
  adult_only: { bn: "শুধু প্রাপ্তবয়স্ক", en: "Adults only" },
  public: { bn: "সবার জন্য", en: "Open to all" },
  members: { bn: "সদস্যদের জন্য", en: "For members" },
  entitled: { bn: "অধিকারীদের জন্য", en: "For entitled readers" },
  writer: { bn: "লেখক", en: "Writer" },
  photographer: { bn: "আলোকচিত্রী", en: "Photographer" },
  illustrator: { bn: "চিত্রশিল্পী", en: "Illustrator" },
  translator: { bn: "অনুবাদক", en: "Translator" },
  editor: { bn: "সম্পাদক", en: "Editor" },
  nameWithheld: { bn: "অপ্রাপ্তবয়স্ক অবদানকারী — নাম দেখানো হয় না", en: "Minor contributor — name withheld" },
  publishPortUnbound: { bn: "প্রকাশ-ব্যবস্থা সংযুক্ত নয়; অনুমোদিত সংখ্যা প্রকাশ বাকি (pending) থাকবে, প্রকাশিত বলা যাবে না।", en: "Publishing is not connected; approved issues stay publish-pending and must not be called published." },
  entitlementPortUnbound: { bn: "অধিকার-যাচাই সংযুক্ত নয়; সীমাবদ্ধ সংখ্যার মূল লেখা আটকে (pending) থাকবে।", en: "Entitlement checking is not connected; restricted issue bodies stay withheld (pending)." },
  frozen: { bn: "নতুন সংখ্যা, লেখা, অনুমোদন ও প্রকাশ বন্ধ; সংশোধনী ও প্রত্যাহার চলবে।", en: "New issues, articles, approval and publishing are disabled; corrections and withdrawal still work." },
  readerCount: { bn: "পাঠক বা বিক্রির সংখ্যা মাপা হয় না; কোনো সংখ্যা দেখানো হয় না।", en: "Reader and sales counts are not measured; no number is shown." },
  correction: { bn: "সংশোধনী", en: "Correction" },
  contributors: { bn: "অবদানকারী", en: "Contributors" },
  bodyWithheld: { bn: "মূল লেখা আটকানো — অধিকার যাচাই বাকি", en: "Body withheld — entitlement check pending" },
  issueNumber: { bn: "সংখ্যা", en: "Issue" },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const toggle = (loc) => ({ options: ["bn", "en"], selected: loc, count: 1 });

export function magazineScreen(data, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const selected = data?.selected ?? null;
  const issueCard = (i) => ({
    issueKey: i.issueKey, issueNumber: i.issueNumber,
    issueNumberLabel: `${pick(LABELS.issueNumber, loc)} ${i.issueNumber}`,
    status: i.status,
    statusLabel: pick(LABELS[i.status] ?? LABELS.draft, loc),
    title: escapeHtml(loc === "en" ? i.titleEn : i.titleBn),
    titleBn: i.titleBn, titleEn: i.titleEn,
    subtitle: escapeHtml(loc === "en"
      ? (i.subtitleEn ?? "") : (i.subtitleBn ?? "")),
    coverRef: i.coverRef,
    coverAlt: escapeHtml(loc === "en"
      ? (i.coverAltEn ?? "") : (i.coverAltBn ?? "")),
    audienceClass: i.audienceClass,
    audienceLabel: pick(LABELS[i.audienceClass] ?? LABELS.general, loc),
    accessClass: i.accessClass,
    accessLabel: pick(LABELS[i.accessClass] ?? LABELS.public, loc),
    articleCount: i.articleCount,
    correctionCount: i.correctionCount,
    publicationStatus: i.publicationStatus,
    publicVisible: i.publicVisible,
    selected: selected?.issueKey === i.issueKey,
  });
  return {
    state: data?.issues?.length ? "results" : "empty",
    locale: loc, languageToggle: toggle(loc),
    headline: pick(LABELS.headline, loc),
    headlines: { bn: LABELS.headline.bn, en: LABELS.headline.en },
    role: data?.role ?? "member",
    emptyLabel: data?.issues?.length
      ? null : pick(LABELS.empty, loc),
    issueCards: (data?.issues ?? []).map(issueCard),
    selected: selected ? {
      ...issueCard(selected),
      sectionCards: (selected.sections ?? []).map((s) => ({
        sectionKey: s.sectionKey, position: s.position,
        title: escapeHtml(loc === "en" ? s.titleEn : s.titleBn),
        titleBn: s.titleBn, titleEn: s.titleEn,
        articleCount: s.articleCount,
      })),
      articleCards: (selected.articles ?? []).map((a) => ({
        articleKey: a.articleKey, sectionKey: a.sectionKey,
        position: a.position,
        title: escapeHtml(loc === "en" ? a.titleEn : a.titleBn),
        titleBn: a.titleBn, titleEn: a.titleEn,
        summary: escapeHtml(loc === "en"
          ? (a.summaryEn ?? "") : (a.summaryBn ?? "")),
        body: a.bodyWithheld ? null : escapeHtml(loc === "en"
          ? (a.bodyEn ?? "") : (a.bodyBn ?? "")),
        bodyWithheld: a.bodyWithheld ?? false,
        bodyWithheldLabel: a.bodyWithheld
          ? pick(LABELS.bodyWithheld, loc) : null,
      })),
      contributorsLabel: pick(LABELS.contributors, loc),
      contributorCards: (selected.contributors ?? []).map((c) => ({
        contributorKey: c.contributorKey,
        name: c.nameWithheld
          ? pick(LABELS.nameWithheld, loc)
          : escapeHtml(loc === "en" ? c.nameEn : c.nameBn),
        nameWithheld: c.nameWithheld,
        creditRole: c.creditRole,
        creditLabel: pick(LABELS[c.creditRole] ?? LABELS.writer, loc),
        articleKey: c.articleKey,
      })),
      correctionLabel: pick(LABELS.correction, loc),
      // সংশোধনী সংখ্যার সঙ্গেই দৃশ্যমান, লুকানো নয়।
      corrections: (selected.corrections ?? []).map((c) => ({
        seq: c.seq, articleKey: c.articleKey,
        text: escapeHtml(loc === "en" ? c.correctionEn : c.correctionBn),
        correctionBn: c.correctionBn, correctionEn: c.correctionEn,
        correctedByRole: c.correctedByRole,
      })),
    } : null,
    publishPortBound: data?.publishPortBound ?? false,
    publishPortLabel: data?.publishPortBound
      ? null : pick(LABELS.publishPortUnbound, loc),
    entitlementPortBound: data?.entitlementPortBound ?? false,
    entitlementPortLabel: data?.entitlementPortBound
      ? null : pick(LABELS.entitlementPortUnbound, loc),
    writesFrozen: data?.writesFrozen ?? false,
    frozenLabel: data?.writesFrozen ? pick(LABELS.frozen, loc) : null,
    readerCount: null, readerCountStatus: "not_measured",
    salesCount: null, salesCountStatus: "not_measured",
    readerCountLabel: pick(LABELS.readerCount, loc),
    auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44,
    live: false,
  };
}

export function magazineErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    state: "error", locale: loc, code, issueCards: [],
    selected: null,
    languageToggle: toggle(loc), auditChain: false,
    readerCount: null, readerCountStatus: "not_measured",
    salesCount: null, salesCountStatus: "not_measured",
    layout: "mobile_first_cards", minTouchTargetPx: 44, live: false,
  };
}
