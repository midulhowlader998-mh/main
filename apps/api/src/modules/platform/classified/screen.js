// ধাপ ৯২৮ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই দেখায়। একটিমাত্র
// বাংলা|EN নিয়ন্ত্রণ, মোবাইল-প্রথম কার্ড। pending বিজ্ঞাপনকে
// প্রকাশিত বলে দেখানো হয় না, featured শুধু paid-নিশ্চিত হলেই,
// দর্শক-সংখ্যা/বিক্রির সংখ্যা পর্দায় নেই। শারীরিক ও ডিজিটাল
// দুই ধরনের বিজ্ঞাপনই একই তালিকায়, ধরনের লেবেলসহ।
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const LABELS = {
  headline: { bn: "ক্লাসিফাইড বিজ্ঞাপন", en: "Classified ads" },
  draft: { bn: "খসড়া — ক্রেতা দেখে না", en: "Draft — buyers cannot see it" },
  pending_moderation: { bn: "পর্যালোচনার অপেক্ষায় — এখনো প্রকাশিত নয়", en: "Awaiting review — not published yet" },
  published: { bn: "প্রকাশিত", en: "Published" },
  expired: { bn: "মেয়াদ শেষ — তালিকায় নেই, নবায়ন করা যায়", en: "Expired — not listed, can be renewed" },
  rejected: { bn: "পর্যালোচনায় প্রত্যাখ্যাত", en: "Rejected in review" },
  suspended: { bn: "স্থগিত — তালিকায় নেই", en: "Suspended — not listed" },
  withdrawn: { bn: "প্রত্যাহার করা", en: "Withdrawn" },
  closed: { bn: "বন্ধ (মালিকের ঘোষণা, বিক্রি যাচাই হয়নি)", en: "Closed (owner-reported, sale not verified)" },
  physical: { bn: "শারীরিক পণ্য", en: "Physical item" },
  digital: { bn: "ডিজিটাল পণ্য", en: "Digital item" },
  service: { bn: "সেবা", en: "Service" },
  job: { bn: "কাজ", en: "Job" },
  free: { bn: "বিনামূল্যে", en: "Free" },
  negotiable: { bn: "আলোচনা সাপেক্ষে", en: "Negotiable" },
  new: { bn: "নতুন", en: "New" },
  used: { bn: "ব্যবহৃত", en: "Used" },
  refurbished: { bn: "সংস্কার করা", en: "Refurbished" },
  featured: { bn: "Featured (পেমেন্ট নিশ্চিত)", en: "Featured (payment confirmed)" },
  featuredPending: { bn: "Featured পেমেন্ট বাকি — এখনো featured নয়", en: "Featured payment pending — not featured yet" },
  empty: { bn: "এখনো কোনো বিজ্ঞাপন নেই।", en: "No ads yet." },
  child_directed: { bn: "শিশু সুরক্ষা শ্রেণি — যোগাযোগ শুধু অভিভাবকের সঙ্গে", en: "Child safety class — guardian contact only" },
  moderationPortUnbound: { bn: "প্রকাশ-পর্যালোচনা ব্যবস্থা সংযুক্ত নয়; বিজ্ঞাপন pending থাকবে, প্রকাশিত হবে না।", en: "Publish review is not connected; ads stay pending and will not be published." },
  paymentPortUnbound: { bn: "পেমেন্ট ব্যবস্থা সংযুক্ত নয়; featured pending থাকবে, paid বলে দেখানো হবে না।", en: "Payment is not connected; featuring stays pending and is never shown as paid." },
  frozen: { bn: "নতুন বিজ্ঞাপন, প্রকাশ, বার্তা ও featured বন্ধ; প্রত্যাহার, স্থগিত ও রিপোর্ট-পর্যালোচনা চলবে।", en: "New ads, publishing, messages and featuring are disabled; withdrawing, suspending and report review still work." },
  messageHint: { bn: "যোগাযোগ শুধু প্ল্যাটফর্মের বার্তায়; বাইরে অগ্রিম টাকা পাঠাবেন না।", en: "Contact only via platform messages; never send advance payment outside." },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const toggle = (loc) => ({ options: ["bn", "en"], selected: loc, count: 1 });
const priceLabel = (a, loc) => a.priceKind === "free"
  ? pick(LABELS.free, loc)
  : `${a.currency} ${(a.amountMinor / 100).toFixed(2)}`
    + (a.priceKind === "negotiable"
      ? ` (${pick(LABELS.negotiable, loc)})` : "");

export function classifiedScreen(data, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const ad = data?.ad ?? null;
  const card = (a) => ({
    slug: a.slug, seq: a.seq,
    title: escapeHtml(loc === "en" ? a.titleEn : a.titleBn),
    titleBn: a.titleBn, titleEn: a.titleEn,
    status: a.status,
    statusLabel: pick(LABELS[a.status] ?? LABELS.draft, loc),
    listingKind: a.listingKind,
    kindLabel: pick(LABELS[a.listingKind] ?? LABELS.physical, loc),
    categorySlug: a.categorySlug,
    categoryName: loc === "en" ? a.categoryNameEn : a.categoryNameBn,
    audienceClass: a.audienceClass,
    audienceLabel: a.audienceClass === "child_directed"
      ? pick(LABELS.child_directed, loc) : null,
    priceKind: a.priceKind, amountMinor: a.amountMinor,
    currency: a.currency, priceLabel: priceLabel(a, loc),
    condition: a.condition,
    conditionLabel: a.condition
      ? pick(LABELS[a.condition] ?? LABELS.used, loc) : null,
    deliveryKind: a.deliveryKind, windowLabel: a.windowLabel,
    area: loc === "en" ? a.areaEn : a.areaBn,
    // featured শুধু paid-নিশ্চিত; pending হলে সৎ লেবেল।
    featured: a.featured === true, paid: a.paid === true,
    featuredLabel: a.featured
      ? pick(LABELS.featured, loc)
      : (String(a.featuredStatus ?? "").startsWith("pending")
        ? pick(LABELS.featuredPending, loc) : null),
    publicVisible: a.publicVisible === true,
    contactMode: a.contactMode,
    selected: ad?.slug === a.slug,
  });
  return {
    state: ad ? "results" : "empty",
    locale: loc, languageToggle: toggle(loc),
    headline: pick(LABELS.headline, loc),
    headlines: { bn: LABELS.headline.bn, en: LABELS.headline.en },
    role: data?.role ?? "member",
    emptyLabel: ad ? null : pick(LABELS.empty, loc),
    categories: (data?.categories ?? []).map((c) => ({
      slug: c.slug, kinds: c.kinds,
      name: loc === "en" ? c.nameEn : c.nameBn,
      nameBn: c.nameBn, nameEn: c.nameEn,
    })),
    adCards: (data?.ads ?? []).map(card),
    title: ad ? escapeHtml(loc === "en" ? ad.titleEn : ad.titleBn) : null,
    slug: ad?.slug ?? null,
    status: ad?.status ?? null,
    statusLabel: ad ? pick(LABELS[ad.status] ?? LABELS.draft, loc) : null,
    description: ad ? escapeHtml(loc === "en"
      ? ad.descriptionEn : ad.descriptionBn) : null,
    priceLabel: ad ? priceLabel(ad, loc) : null,
    messageHint: pick(LABELS.messageHint, loc),
    moderationPortBound: data?.moderationPortBound ?? false,
    moderationPortLabel: data?.moderationPortBound
      ? null : pick(LABELS.moderationPortUnbound, loc),
    paymentPortBound: data?.paymentPortBound ?? false,
    paymentPortLabel: data?.paymentPortBound
      ? null : pick(LABELS.paymentPortUnbound, loc),
    writesFrozen: data?.writesFrozen ?? false,
    frozenLabel: data?.writesFrozen ? pick(LABELS.frozen, loc) : null,
    auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44,
    live: false,
  };
}
export function classifiedErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    state: "error", locale: loc, code, adCards: [],
    languageToggle: toggle(loc), auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44, live: false,
  };
}
