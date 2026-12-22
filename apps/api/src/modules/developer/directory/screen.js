// ধাপ ৫৮৩ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই। ভুয়া সংখ্যা/তারকা
// নেই; অধিকার pending হলে pending-ই দেখায়। একটিমাত্র ভাষা-বদল,
// মোবাইল-প্রথম, সৎ খালি অবস্থা।
import { errorMessages } from "./errors.js";
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const L = {
  headline: { bn: "ডিরেক্টরি", en: "Directory" },
  empty: { bn: "এখনো কোনো অনুমোদিত তালিকা নেই।", en: "No approved listings yet." },
  noMatch: { bn: "এই খোঁজে কিছু পাওয়া যায়নি।", en: "Nothing matched this search." },
  free: { bn: "বিনামূল্যে", en: "Free" },
  paid: { bn: "মূল্যসহ", en: "Paid" },
  owned: { bn: "আপনার অধিকারে আছে", en: "You own this" },
  notOwned: { bn: "কেনা হয়নি", en: "Not purchased" },
  pending: { bn: "অধিকার যাচাই অপেক্ষমাণ", en: "Ownership check pending" },
  signIn: { bn: "অধিকার দেখতে প্রবেশ করুন", en: "Sign in to see ownership" },
  ratingUnavailable: { bn: "রেটিং এখনো পাওয়া যাচ্ছে না", en: "Ratings are not available yet" },
  ratingEmpty: { bn: "এখনো কোনো পর্যালোচনা নেই", en: "No reviews yet" },
  report: { bn: "রিপোর্ট করুন", en: "Report listing" },
  kinds: { theme: { bn: "থিম", en: "Theme" }, plugin: { bn: "প্লাগইন", en: "Plugin" },
    app: { bn: "অ্যাপ", en: "App" } },
};
const pick = (e, loc) => (loc === "en" ? e.en : e.bn);
const priceLabel = (price, loc) => price.type === "free" ? pick(L.free, loc)
  : `${pick(L.paid, loc)} · ${(price.amountMinor / 100).toFixed(2)} ${price.currency}`;
const entitlementLabel = (state, loc) => pick(
  { free: L.free, owned: L.owned, not_owned: L.notOwned,
    pending: L.pending, sign_in: L.signIn }[state] ?? L.pending, loc);
const ratingLabel = (rating, loc) => {
  if (!rating || rating.state === "unavailable") return pick(L.ratingUnavailable, loc);
  if (rating.state === "empty") return pick(L.ratingEmpty, loc);
  return loc === "en" ? `${rating.average} (${rating.count} reviews)`
    : `${rating.average} (${rating.count}টি পর্যালোচনা)`;
};
export const directoryCard = (l, loc) => ({
  slug: l.slug, url: l.url, kind: l.kind,
  kindLabel: pick(L.kinds[l.kind] ?? L.kinds.app, loc),
  title: escapeHtml(loc === "en" ? l.titleEn : l.titleBn),
  titleBn: l.titleBn, titleEn: l.titleEn,
  summary: escapeHtml(loc === "en" ? l.summaryEn : l.summaryBn),
  categories: [...l.categories], tags: [...l.tags], version: l.version,
  priceLabel: priceLabel(l.price, loc), price: { ...l.price },
  entitlementState: l.entitlement.state,
  entitlementLabel: entitlementLabel(l.entitlement.state, loc),
  ratingLabel: ratingLabel(l.rating, loc), rating: l.rating,
  developer: { slug: l.developer.slug, url: l.developer.url,
    displayName: escapeHtml(l.developer.displayName) },
  canReport: true, reportLabel: pick(L.report, loc),
});
export function directoryScreen({ listings = [], facets = null, total = null,
  searched = false } = {}, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const count = total ?? listings.length;
  return {
    locale: loc, layout: "mobile-first",
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    headline: pick(L.headline, loc), headlines: { bn: L.headline.bn, en: L.headline.en },
    total: count,
    emptyLabel: listings.length ? null
      : pick(searched ? L.noMatch : L.empty, loc),
    facets, cards: listings.map((l) => directoryCard(l, loc)),
  };
}
export function directoryDetailScreen(listing, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return { locale: loc, layout: "mobile-first",
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    headline: pick(L.headline, loc), card: directoryCard(listing, loc),
    compatibility: listing.compatibility, media: [...listing.media],
    history: listing.history ?? [] };
}
export function directoryErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const messages = errorMessages(code);
  return { locale: loc, layout: "mobile-first",
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    state: "error", code, message: pick(messages, loc), messages };
}
