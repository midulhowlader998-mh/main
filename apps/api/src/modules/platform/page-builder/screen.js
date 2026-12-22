// ধাপ ৮৬৮ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই দেখায়। একটিমাত্র
// বাংলা|EN নিয়ন্ত্রণ, মোবাইল-প্রথম কার্ড। publish_pending-কে
// প্রকাশিত বলে দেখানো হয় না; পোর্ট অসংযুক্ত থাকলে সেই সৎ অবস্থা,
// মোবাইল-পূর্বদর্শন ও শিশু সুরক্ষা শ্রেণি পর্দায় স্পষ্ট থাকে।
// দর্শক-সংখ্যা বানিয়ে দেখানো হয় না — এমন ক্ষেত্রই নেই।
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const LABELS = {
  headline: { bn: "পৃষ্ঠা নির্মাতা", en: "Page builder" },
  draft: { bn: "খসড়া", en: "Draft" },
  publish_pending: { bn: "প্রকাশ বাকি — এখনো প্রকাশিত নয়", en: "Publish pending — not published yet" },
  published: { bn: "প্রকাশিত", en: "Published" },
  withdrawn: { bn: "প্রত্যাহার করা", en: "Withdrawn" },
  in_review: { bn: "পর্যালোচনায়", en: "In review" },
  changes_requested: { bn: "পরিবর্তন চাওয়া হয়েছে", en: "Changes requested" },
  empty: { bn: "এখনো কোনো পৃষ্ঠা নেই।", en: "No pages yet." },
  emptyBlocks: { bn: "এখনো কোনো খণ্ড নেই; খালি পৃষ্ঠা প্রকাশ করা যাবে না।", en: "No blocks yet; an empty page cannot be published." },
  general: { bn: "সাধারণ দর্শক", en: "General audience" },
  teen: { bn: "কিশোর সুরক্ষা শ্রেণি", en: "Teen safety class" },
  child_directed: { bn: "শিশু-নির্দেশিত সুরক্ষা শ্রেণি", en: "Child-directed safety class" },
  adult_only: { bn: "শুধু প্রাপ্তবয়স্ক", en: "Adults only" },
  publishPortUnbound: { bn: "প্রকাশ-ব্যবস্থা সংযুক্ত নয়; প্রকাশ বাকি (pending) থাকবে, প্রকাশিত বলা যাবে না।", en: "Publishing is not connected; pages stay publish-pending and must not be called published." },
  storagePortUnbound: { bn: "ছবির ভান্ডার-যাচাই সংযুক্ত নয়; ছবিসহ পৃষ্ঠার প্রকাশ বাকি (pending) থাকবে।", en: "Image storage checking is not connected; pages with images stay publish-pending." },
  entitlementPortUnbound: { bn: "অধিকার-যাচাই সংযুক্ত নয়; সীমাবদ্ধ পৃষ্ঠার খণ্ড আটকে (pending) থাকবে।", en: "Entitlement checking is not connected; restricted page blocks stay withheld (pending)." },
  frozen: { bn: "নতুন পৃষ্ঠা, খণ্ড-বদল ও প্রকাশ বন্ধ; প্রত্যাহার ও কড়া করা চলবে।", en: "New pages, block edits and publishing are disabled; withdrawing and tightening still work." },
  unpublishedChanges: { bn: "খসড়ায় অপ্রকাশিত বদল আছে; দর্শক আগের প্রকাশিত রূপই দেখছেন।", en: "The draft has unpublished changes; viewers still see the earlier published version." },
  mobilePreview: { bn: "মোবাইল-পূর্বদর্শন", en: "Mobile preview" },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const toggle = (loc) => ({ options: ["bn", "en"], selected: loc, count: 1 });
const blockText = (b, loc) => {
  if (b.type === "heading" || b.type === "paragraph"
    || b.type === "quote") return loc === "en" ? b.textEn : b.textBn;
  if (b.type === "image") return loc === "en" ? b.altEn : b.altBn;
  if (b.type === "list")
    return (loc === "en" ? b.itemsEn : b.itemsBn).join(" · ");
  if (b.type === "internal_link")
    return loc === "en" ? b.labelEn : b.labelBn;
  return "";
};

export function pageBuilderScreen(data, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const page = data?.page ?? null;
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
    currentVersion: page?.currentVersion ?? null,
    publishedVersion: page?.publishedVersion ?? null,
    pendingVersion: page?.pendingVersion ?? null,
    unpublishedChangesLabel: page?.hasUnpublishedChanges
      ? pick(LABELS.unpublishedChanges, loc) : null,
    emptyBlocksLabel: page && page.blocks.length === 0
      ? pick(LABELS.emptyBlocks, loc) : null,
    mobilePreviewLabel: pick(LABELS.mobilePreview, loc),
    blockCards: (page?.blocks ?? []).map((b, i) => ({
      position: i + 1, blockId: b.blockId, type: b.type,
      text: escapeHtml(blockText(b, loc)),
    })),
    publishPortBound: data?.publishPortBound ?? false,
    publishPortLabel: data?.publishPortBound
      ? null : pick(LABELS.publishPortUnbound, loc),
    storagePortBound: data?.storagePortBound ?? false,
    storagePortLabel: data?.storagePortBound
      ? null : pick(LABELS.storagePortUnbound, loc),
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

export function pageBuilderErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    state: "error", locale: loc, code, pageCards: [], blockCards: [],
    languageToggle: toggle(loc), auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44, live: false,
  };
}
