// ধাপ ৯২৩ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই দেখায়। একটিমাত্র
// বাংলা|EN নিয়ন্ত্রণ, মোবাইল-প্রথম কার্ড, শ্রেণি গাছের স্তরসহ,
// যাচাই স্তরের সৎ চিহ্ন (অযাচাইকৃতও স্পষ্ট)। রেটিং/তারা নেই,
// বানানো তালিকা নেই; খালি অবস্থা সৎভাবে। যোগাযোগের তথ্য খোঁজার
// কার্ডে আসে না।
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const LABELS = {
  headline: { bn: "সাধারণ ডিরেক্টরি", en: "General directory" },
  notEndorsement: { bn: "তালিকাভুক্তি মানেই প্ল্যাটফর্মের সুপারিশ নয়।", en: "Being listed is not a platform endorsement." },
  empty: { bn: "এখনো কোনো শ্রেণি নেই।", en: "No categories yet." },
  emptyListings: { bn: "এখনো কোনো প্রকাশিত আইটেম নেই।", en: "No published listings yet." },
  digital_service: { bn: "ডিজিটাল সেবা", en: "Digital service" },
  online_institution: { bn: "অনলাইন প্রতিষ্ঠান", en: "Online institution" },
  professional: { bn: "পেশাজীবী", en: "Professional" },
  physical_business: { bn: "শারীরিক ব্যবসা/দোকান", en: "Physical business/shop" },
  unverified: { bn: "অযাচাইকৃত", en: "Unverified" },
  domain_verified: { bn: "ডোমেইন যাচাইকৃত", en: "Domain verified" },
  identity_verified: { bn: "পরিচয় যাচাইকৃত", en: "Identity verified" },
  dead: { bn: "ওয়েবসাইট লিংক মৃত বলে নিশ্চিত", en: "Website link confirmed dead" },
  portUnbound: { bn: "যাচাই-ব্যবস্থা সংযুক্ত নয়; সব আইটেম অযাচাইকৃত হিসেবে থাকবে।", en: "Verification is not connected; listings stay unverified." },
  frozen: { bn: "নতুন শ্রেণি, আইটেম, দাবি ও সংশোধন বন্ধ; প্রত্যাহার চলবে।", en: "New categories, listings, claims and corrections are disabled; withdrawing still works." },
  publishedCount: { bn: "প্রকাশিত আইটেম", en: "Published listings" },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const toggle = (loc) => ({ options: ["bn", "en"], selected: loc, count: 1 });

export function directoryScreen(data, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const categories = data?.categories ?? [];
  const listings = data?.listings ?? [];
  return {
    state: categories.length ? "results" : "empty",
    locale: loc, languageToggle: toggle(loc),
    headline: pick(LABELS.headline, loc),
    headlines: { bn: LABELS.headline.bn, en: LABELS.headline.en },
    notEndorsementLabel: pick(LABELS.notEndorsement, loc),
    role: data?.role ?? "viewer",
    emptyLabel: categories.length ? null : pick(LABELS.empty, loc),
    emptyListingsLabel: listings.length
      ? null : pick(LABELS.emptyListings, loc),
    categoryCards: categories.map((c) => ({
      slug: c.slug, parentSlug: c.parentSlug, depth: c.depth,
      title: escapeHtml(loc === "en" ? c.nameEn : c.nameBn),
      titleBn: c.nameBn, titleEn: c.nameEn,
      status: c.status, publishedListingCount: c.publishedListingCount,
      publishedCountLabel: pick(LABELS.publishedCount, loc),
    })),
    listingCards: listings.map((l) => ({
      slug: l.slug, categorySlug: l.categorySlug, kind: l.kind,
      kindLabel: pick(LABELS[l.kind] ?? LABELS.digital_service, loc),
      title: escapeHtml(loc === "en" ? l.titleEn : l.titleBn),
      titleBn: l.titleBn, titleEn: l.titleEn,
      summary: escapeHtml(loc === "en" ? l.summaryEn : l.summaryBn),
      websiteUrl: l.websiteUrl,
      verificationLevel: l.verificationLevel,
      verificationLabel: pick(
        LABELS[l.verificationLevel] ?? LABELS.unverified, loc),
      linkState: l.linkState,
      linkLabel: l.linkState === "dead" ? pick(LABELS.dead, loc) : null,
    })),
    verificationPortBound: data?.verificationPortBound ?? false,
    verificationPortLabel: data?.verificationPortBound
      ? null : pick(LABELS.portUnbound, loc),
    writesFrozen: data?.writesFrozen ?? false,
    frozenLabel: data?.writesFrozen ? pick(LABELS.frozen, loc) : null,
    auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44,
    live: false,
  };
}

export function directoryErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    state: "error", locale: loc, code, categoryCards: [],
    listingCards: [], languageToggle: toggle(loc), auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44, live: false,
  };
}
