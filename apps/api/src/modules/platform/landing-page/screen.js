// ধাপ ৮৯৮ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই দেখায়। একটিমাত্র
// বাংলা|EN নিয়ন্ত্রণ, মোবাইল-প্রথম কার্ড। publish_pending-কে
// প্রকাশিত বলে দেখানো হয় না; lead পাঠানো না হলে not_sent স্পষ্ট;
// প্রতিবেদনে কাঁচা গণনা মাত্র, রূপান্তর-হার বানিয়ে দেখানো হয় না।
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const LABELS = {
  headline: { bn: "ল্যান্ডিং পৃষ্ঠা", en: "Landing page" },
  draft: { bn: "খসড়া", en: "Draft" },
  publish_pending: { bn: "প্রকাশ বাকি — এখনো প্রকাশিত নয়", en: "Publish pending — not published yet" },
  published: { bn: "প্রকাশিত", en: "Published" },
  withdrawn: { bn: "প্রত্যাহার করা", en: "Withdrawn" },
  in_review: { bn: "পর্যালোচনায়", en: "In review" },
  changes_requested: { bn: "পরিবর্তন চাওয়া হয়েছে", en: "Changes requested" },
  empty: { bn: "এখনো কোনো ল্যান্ডিং পৃষ্ঠা নেই।", en: "No landing pages yet." },
  general: { bn: "সাধারণ দর্শক", en: "General audience" },
  teen: { bn: "কিশোর সুরক্ষা শ্রেণি", en: "Teen safety class" },
  child_directed: { bn: "শিশু-নির্দেশিত সুরক্ষা শ্রেণি — তথ্য-সংগ্রহ ও ঘটনা-মাপা বন্ধ", en: "Child-directed safety class — no lead collection or event tracking" },
  adult_only: { bn: "শুধু প্রাপ্তবয়স্ক", en: "Adults only" },
  publishPortUnbound: { bn: "প্রকাশ-ব্যবস্থা সংযুক্ত নয়; প্রকাশ বাকি (pending) থাকবে, প্রকাশিত বলা যাবে না।", en: "Publishing is not connected; pages stay publish-pending and must not be called published." },
  leadPortUnbound: { bn: "আগ্রহীর জমা পাঠানোর ব্যবস্থা সংযুক্ত নয়; জমা এখানেই থাকবে, পাঠানো হয়নি (not_sent) বলে দেখানো হবে।", en: "Lead delivery is not connected; submissions stay here and are shown as not sent." },
  entitlementPortUnbound: { bn: "অধিকার-যাচাই সংযুক্ত নয়; সীমাবদ্ধ পৃষ্ঠার বিষয়বস্তু আটকে (pending) থাকবে।", en: "Entitlement checking is not connected; restricted page content stays withheld (pending)." },
  frozen: { bn: "নতুন পৃষ্ঠা, প্রকাশ, ঘটনা ও তথ্য-সংগ্রহ বন্ধ; প্রত্যাহার ও কড়া করা চলবে।", en: "New pages, publishing, events and lead collection are disabled; withdrawing and tightening still work." },
  unpublishedChanges: { bn: "খসড়ায় অপ্রকাশিত বদল আছে; দর্শক আগের প্রকাশিত রূপই দেখছেন।", en: "The draft has unpublished changes; viewers still see the earlier published version." },
  mobilePreview: { bn: "মোবাইল-পূর্বদর্শন", en: "Mobile preview" },
  consent: { bn: "তথ্য দেওয়ার আগে উদ্দেশ্য পড়ুন; সম্মতি ছাড়া তথ্য নেওয়া হয় না। পাসওয়ার্ড বা কার্ডের তথ্য কখনো চাওয়া হয় না।", en: "Read the purpose before giving details; nothing is taken without consent. Passwords or card details are never asked for." },
  reportNote: { bn: "প্রতিবেদনে শুধু আসল ঘটনার গণনা; রূপান্তর-হার বানানো হয় না। গ্রাহক ০, আয় ০, পাইলট ০।", en: "The report shows raw recorded counts only; no conversion rate is invented. Customers 0, revenue 0, pilot 0." },
  views: { bn: "দেখা", en: "Views" },
  ctaClicks: { bn: "আহ্বানে যাওয়া", en: "CTA clicks" },
  leads: { bn: "আগ্রহীর জমা", en: "Lead submissions" },
  leadsNotSent: { bn: "পাঠানো হয়নি", en: "Not sent" },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const toggle = (loc) => ({ options: ["bn", "en"], selected: loc, count: 1 });

export function landingPageScreen(data, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const page = data?.page ?? null;
  const report = data?.report ?? null;
  return {
    state: page ? "results" : "empty",
    locale: loc, languageToggle: toggle(loc),
    headline: pick(LABELS.headline, loc),
    headlines: { bn: LABELS.headline.bn, en: LABELS.headline.en },
    role: data?.role ?? "viewer",
    emptyLabel: page ? null : pick(LABELS.empty, loc),
    pageCards: (data?.pages ?? []).map((p) => ({
      slug: p.slug,
      title: escapeHtml(loc === "en" ? p.titleEn : p.titleBn),
      titleBn: p.titleBn, titleEn: p.titleEn,
      status: p.status,
      statusLabel: pick(LABELS[p.status] ?? LABELS.draft, loc),
      reviewStatus: p.reviewStatus,
      audienceClass: p.audienceClass,
      audienceLabel: pick(LABELS[p.audienceClass] ?? LABELS.general, loc),
      accessClass: p.accessClass,
      leadCollection: p.leadCollection,
      currentVersion: p.currentVersion,
      publishedVersion: p.publishedVersion,
      pendingVersion: p.pendingVersion,
      hasUnpublishedChanges: p.hasUnpublishedChanges,
      selected: page?.slug === p.slug,
    })),
    title: page ? escapeHtml(loc === "en"
      ? page.titleEn : page.titleBn) : null,
    slug: page?.slug ?? null,
    status: page?.status ?? null,
    statusLabel: page
      ? pick(LABELS[page.status] ?? LABELS.draft, loc) : null,
    reviewStatus: page?.reviewStatus ?? null,
    reviewLabel: page && page.reviewStatus !== "none"
      ? pick(LABELS[page.reviewStatus], loc) : null,
    audienceClass: page?.audienceClass ?? null,
    audienceLabel: page
      ? pick(LABELS[page.audienceClass] ?? LABELS.general, loc) : null,
    accessClass: page?.accessClass ?? null,
    offer: page ? escapeHtml(loc === "en"
      ? page.offerEn : page.offerBn) : null,
    leadCollection: page?.leadCollection ?? false,
    leadPurpose: page?.leadCollection ? escapeHtml(loc === "en"
      ? page.leadPurposeEn : page.leadPurposeBn) : null,
    consentLabel: page?.leadCollection
      ? pick(LABELS.consent, loc) : null,
    ctaKind: page?.ctaKind ?? null,
    claimCards: (page?.claims ?? []).map((c) => ({
      claimId: c.claimId,
      text: escapeHtml(loc === "en" ? c.textEn : c.textBn),
      sourceKind: c.sourceKind, sourceRef: c.sourceRef,
    })),
    variantCards: (page?.variants ?? []).map((v) => ({
      variantId: v.variantId,
      headline: escapeHtml(loc === "en"
        ? v.headlineEn : v.headlineBn),
      message: escapeHtml(loc === "en" ? v.messageEn : v.messageBn),
      ctaLabel: escapeHtml(loc === "en"
        ? v.ctaLabelEn : v.ctaLabelBn),
    })),
    currentVersion: page?.currentVersion ?? null,
    publishedVersion: page?.publishedVersion ?? null,
    pendingVersion: page?.pendingVersion ?? null,
    unpublishedChangesLabel: page?.hasUnpublishedChanges
      ? pick(LABELS.unpublishedChanges, loc) : null,
    mobilePreviewLabel: pick(LABELS.mobilePreview, loc),
    report: report ? {
      counts: report.counts,
      countLabels: {
        views: pick(LABELS.views, loc),
        ctaClicks: pick(LABELS.ctaClicks, loc),
        leads: pick(LABELS.leads, loc),
        leadsNotSent: pick(LABELS.leadsNotSent, loc),
      },
      byVariant: report.byVariant,
      conversionRate: null,
      note: pick(LABELS.reportNote, loc),
    } : null,
    publishPortBound: data?.publishPortBound ?? false,
    publishPortLabel: data?.publishPortBound
      ? null : pick(LABELS.publishPortUnbound, loc),
    leadPortBound: data?.leadPortBound ?? false,
    leadPortLabel: data?.leadPortBound
      ? null : pick(LABELS.leadPortUnbound, loc),
    entitlementPortBound: data?.entitlementPortBound ?? false,
    entitlementPortLabel: data?.entitlementPortBound
      ? null : pick(LABELS.entitlementPortUnbound, loc),
    writesFrozen: data?.writesFrozen ?? false,
    frozenLabel: data?.writesFrozen ? pick(LABELS.frozen, loc) : null,
    auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44,
    live: false,
  };
}

export function landingPageErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    state: "error", locale: loc, code, pageCards: [],
    claimCards: [], variantCards: [],
    languageToggle: toggle(loc), auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44, live: false,
  };
}
