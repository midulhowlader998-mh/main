// ধাপ ৯৩৩ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই দেখায়। একটিমাত্র
// বাংলা|EN নিয়ন্ত্রণ, মোবাইল-প্রথম কার্ড। unverified প্রমাণকে
// যাচাইকৃত বলে দেখানো হয় না, moderation_pending প্রকাশিত নয়,
// অর্থের বিনিময়ে রিভিউয়ের ঘোষণা পর্দায় স্পষ্ট, রিভিউ শূন্য হলে
// গড়ের জায়গায় সৎ "এখনো রিভিউ নেই" — ভুয়া রেটিং নয়।
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const LABELS = {
  headline: { bn: "রিভিউ ও তুলনা", en: "Reviews and comparison" },
  active: { bn: "সক্রিয়", en: "Active" },
  withdrawn: { bn: "প্রত্যাহার করা — রিভিউ থেকে গেছে", en: "Withdrawn — reviews retained" },
  pending_moderation: { bn: "মডারেশনের অপেক্ষায় — দৃশ্যমান নয়", en: "Awaiting moderation — not visible" },
  moderation_pending: { bn: "মডারেশন যাচাই বাকি — দৃশ্যমান নয়", en: "Moderation check pending — not visible" },
  published: { bn: "প্রকাশিত রিভিউ", en: "Published review" },
  under_review: { bn: "জানানোর পর পর্যালোচনায় — আড়ালে", en: "Under review after a report — hidden" },
  rejected: { bn: "প্রত্যাখ্যাত রিভিউ", en: "Rejected review" },
  removed: { bn: "অপসারিত রিভিউ", en: "Removed review" },
  verified: { bn: "ক্রয়/ব্যবহার যাচাইকৃত", en: "Purchase/usage verified" },
  unverified: { bn: "প্রমাণের দাবি আছে, যাচাই হয়নি", en: "Proof claimed, not verified" },
  not_claimed: { bn: "প্রমাণের দাবি নেই", en: "No proof claimed" },
  incentivized: { bn: "ঘোষিত: অর্থ/সুবিধার বিনিময়ে লেখা রিভিউ", en: "Disclosed: review written for money or benefit" },
  noReviews: { bn: "এখনো কোনো প্রকাশিত রিভিউ নেই; গড় রেটিং নেই।", en: "No published reviews yet; there is no average rating." },
  empty: { bn: "এখনো কোনো পণ্য/সেবা নেই।", en: "No items yet." },
  general: { bn: "সাধারণ দর্শক", en: "General audience" },
  teen: { bn: "কিশোর সুরক্ষা শ্রেণি", en: "Teen safety class" },
  child_directed: { bn: "শিশু-নির্দেশিত সুরক্ষা শ্রেণি — রিভিউ নেই", en: "Child-directed safety class — no reviews" },
  adult_only: { bn: "শুধু প্রাপ্তবয়স্ক", en: "Adults only" },
  purchasePortUnbound: { bn: "ক্রয়-যাচাই সংযুক্ত নয়; প্রমাণের দাবি unverified থাকবে, যাচাইকৃত বলা যাবে না।", en: "Purchase verification is not connected; proof claims stay unverified and must not be called verified." },
  moderationPortUnbound: { bn: "মডারেশন যাচাই সংযুক্ত নয়; অনুমোদিত রিভিউও যাচাই বাকি (pending) থাকবে, দৃশ্যমান নয়।", en: "Moderation checking is not connected; approved reviews stay moderation-pending and not visible." },
  entitlementPortUnbound: { bn: "অধিকার-যাচাই সংযুক্ত নয়; প্রাপ্তবয়স্ক শ্রেণির পণ্য আটকে (pending) থাকবে।", en: "Entitlement checking is not connected; adult-only items stay withheld (pending)." },
  frozen: { bn: "নতুন রিভিউ, ভোট ও তুলনা বন্ধ; প্রত্যাহার, জানানো ও অপসারণ চলবে।", en: "New reviews, votes and comparisons are disabled; withdrawing, reporting and removal still work." },
  withheld: { bn: "বিবরণ আটকানো — অধিকার যাচাই বাকি", en: "Details withheld — entitlement check pending" },
  reviewsDisabled: { bn: "শিশু-নির্দেশিত পণ্যে রিভিউ ও ভোট বন্ধ।", en: "Reviews and votes are disabled for child-directed items." },
  missingFeature: { bn: "তথ্য নেই", en: "Not stated" },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const toggle = (loc) => ({ options: ["bn", "en"], selected: loc, count: 1 });

export function reviewCompareScreen(data, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const item = data?.item ?? null;
  const comparison = data?.comparison ?? null;
  return {
    state: item ? "results" : "empty",
    locale: loc, languageToggle: toggle(loc),
    headline: pick(LABELS.headline, loc),
    headlines: { bn: LABELS.headline.bn, en: LABELS.headline.en },
    role: data?.role ?? "member",
    emptyLabel: item ? null : pick(LABELS.empty, loc),
    // কালানুক্রমিক ক্রম সার্ভার থেকেই আসে; ভোটে সাজানো নয়।
    itemCards: (data?.items ?? []).map((i) => ({
      itemId: i.itemId, seq: i.seq, category: i.category,
      title: i.bodyWithheld ? null
        : escapeHtml(loc === "en" ? i.titleEn : i.titleBn),
      titleBn: i.titleBn, titleEn: i.titleEn,
      status: i.status,
      statusLabel: pick(LABELS[i.status] ?? LABELS.active, loc),
      audienceClass: i.audienceClass,
      audienceLabel: pick(LABELS[i.audienceClass] ?? LABELS.general, loc),
      reviewsEnabled: i.reviewsEnabled,
      reviewsDisabledLabel: i.reviewsEnabled
        ? null : pick(LABELS.reviewsDisabled, loc),
      bodyWithheld: i.bodyWithheld,
      withheldLabel: i.bodyWithheld ? pick(LABELS.withheld, loc) : null,
      publishedReviewCount: i.ratingSummary?.publishedReviewCount ?? null,
      // রিভিউ শূন্য হলে গড় null-ই থাকে, ০ দেখানো হয় না।
      averageRating: i.ratingSummary?.averageRating ?? null,
      noReviewsLabel: i.ratingSummary
        && i.ratingSummary.publishedReviewCount === 0
        ? pick(LABELS.noReviews, loc) : null,
      selected: item?.itemId === i.itemId,
    })),
    title: item && !item.bodyWithheld
      ? escapeHtml(loc === "en" ? item.titleEn : item.titleBn) : null,
    itemId: item?.itemId ?? null,
    reviewCards: (data?.reviews ?? []).map((r) => ({
      reviewId: r.reviewId, seq: r.seq, rating: r.rating,
      status: r.status,
      statusLabel: pick(LABELS[r.status] ?? LABELS.pending_moderation, loc),
      body: escapeHtml(r.body),
      visible: r.visible,
      proofStatus: r.proofStatus,
      proofLabel: pick(LABELS[r.proofStatus] ?? LABELS.not_claimed, loc),
      incentivized: r.incentivized,
      incentivizedLabel: r.incentivized
        ? pick(LABELS.incentivized, loc) : null,
      disclosure: r.incentivized
        ? escapeHtml(loc === "en" ? r.disclosureEn : r.disclosureBn)
        : null,
      helpfulCount: r.helpfulCount,
      notHelpfulCount: r.notHelpfulCount,
      replyBody: r.reply?.visible ? escapeHtml(r.reply.body) : null,
      replyStatus: r.reply?.status ?? null,
    })),
    comparison: comparison ? {
      comparisonId: comparison.comparisonId,
      title: escapeHtml(loc === "en"
        ? comparison.titleEn : comparison.titleBn),
      category: comparison.category,
      columns: comparison.columns.map((c) => ({
        itemId: c.itemId, status: c.status,
        title: c.bodyWithheld ? null
          : escapeHtml(loc === "en" ? c.titleEn : c.titleBn),
        bodyWithheld: c.bodyWithheld,
        publishedReviewCount:
          c.ratingSummary?.publishedReviewCount ?? null,
        averageRating: c.ratingSummary?.averageRating ?? null,
      })),
      rows: comparison.rows.map((row) => ({ key: row.key,
        values: row.values.map((v) => v === null
          ? pick(LABELS.missingFeature, loc)
          : escapeHtml(loc === "en" ? v.valueEn : v.valueBn)) })),
    } : null,
    purchasePortBound: data?.purchasePortBound ?? false,
    purchasePortLabel: data?.purchasePortBound
      ? null : pick(LABELS.purchasePortUnbound, loc),
    moderationPortBound: data?.moderationPortBound ?? false,
    moderationPortLabel: data?.moderationPortBound
      ? null : pick(LABELS.moderationPortUnbound, loc),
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

export function reviewCompareErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    state: "error", locale: loc, code, itemCards: [],
    reviewCards: [], comparison: null,
    languageToggle: toggle(loc), auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44, live: false,
  };
}
