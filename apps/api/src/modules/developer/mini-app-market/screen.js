// ধাপ ৬১৩ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই। ভুয়া সংখ্যা/তারকা
// নেই; অধিকার pending, রেটিং unavailable ও ইনস্টল unavailable হলে
// ঠিক তেমনই দেখায় — "ইনস্টল হয়েছে" শুধু আসল রেকর্ড থাকলে।
// একটিমাত্র ভাষা-বদল, মোবাইল-প্রথম, সৎ খালি অবস্থা।
import { errorMessages } from "./errors.js";
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const L = {
  headline: { bn: "মিনি-অ্যাপ বাজার", en: "Mini-app market" },
  empty: { bn: "এখনো কোনো অনুমোদিত মিনি-অ্যাপ নেই।", en: "No approved mini-apps yet." },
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
  ageRatings: {
    everyone: { bn: "সবার জন্য", en: "For everyone" },
    teen: { bn: "১৩ বছর বা তার বেশি", en: "Age 13 and up" },
    adult: { bn: "১৮ বছর বা তার বেশি", en: "Age 18 and up" } },
  installStates: {
    installed: { bn: "ইনস্টল করা আছে", en: "Installed" },
    ready: { bn: "অনুমতি দেখে ইনস্টল করুন", en: "Review permissions and install" },
    unavailable: { bn: "ইনস্টল এখনো চালু হয়নি", en: "Install is not available yet" },
    entitlement_pending: { bn: "অধিকার যাচাই অপেক্ষমাণ, ইনস্টল হয়নি", en: "Ownership check pending; not installed" },
    not_owned: { bn: "কেনা হয়নি, ইনস্টল হয়নি", en: "Not purchased; not installed" },
    sign_in: { bn: "ইনস্টল করতে প্রবেশ করুন", en: "Sign in to install" } },
  consentHeadline: { bn: "ইনস্টলের আগে অনুমতি দেখুন", en: "Review permissions before installing" },
  sensitiveWarning: { bn: "সংবেদনশীল অনুমতি চাওয়া হয়েছে — ভালো করে পড়ুন।", en: "Sensitive permissions are requested — read carefully." },
  noPermissions: { bn: "কোনো বিশেষ অনুমতি চাওয়া হয়নি।", en: "No special permissions requested." },
  consentLabel: { bn: "উপরের অনুমতিগুলোতে সম্মতি দিচ্ছি", en: "I consent to the permissions above" },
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
const permissionView = (p, loc) => ({ code: p.code, risk: p.risk,
  sensitive: p.sensitive, label: escapeHtml(loc === "en" ? p.labelEn : p.labelBn),
  labelBn: p.labelBn, labelEn: p.labelEn });
export const miniAppCard = (l, loc) => ({
  slug: l.slug, url: l.url,
  title: escapeHtml(loc === "en" ? l.titleEn : l.titleBn),
  titleBn: l.titleBn, titleEn: l.titleEn,
  summary: escapeHtml(loc === "en" ? l.summaryEn : l.summaryBn),
  categories: [...l.categories], tags: [...l.tags], version: l.version,
  ageRating: l.ageRating,
  ageLabel: pick(L.ageRatings[l.ageRating] ?? L.ageRatings.everyone, loc),
  permissions: l.permissions.map((p) => permissionView(p, loc)),
  priceLabel: priceLabel(l.price, loc), price: { ...l.price },
  entitlementState: l.entitlement.state,
  entitlementLabel: entitlementLabel(l.entitlement.state, loc),
  ratingLabel: ratingLabel(l.rating, loc), rating: l.rating,
  installState: l.installState,
  installLabel: pick(L.installStates[l.installState] ?? L.installStates.unavailable, loc),
  developer: { slug: l.developer.slug, url: l.developer.url,
    displayName: escapeHtml(l.developer.displayName) },
  canReport: true, reportLabel: pick(L.report, loc),
});
export function miniAppMarketScreen({ listings = [], facets = null, total = null,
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
    facets, cards: listings.map((l) => miniAppCard(l, loc)),
  };
}
export function miniAppDetailScreen(listing, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return { locale: loc, layout: "mobile-first",
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    headline: pick(L.headline, loc), card: miniAppCard(listing, loc),
    media: [...listing.media], history: listing.history ?? [] };
}
export function miniAppConsentScreen(summary, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return { locale: loc, layout: "mobile-first",
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    headline: pick(L.consentHeadline, loc),
    slug: summary.slug, url: summary.url,
    title: escapeHtml(loc === "en" ? summary.titleEn : summary.titleBn),
    ageRating: summary.ageRating,
    ageLabel: pick(L.ageRatings[summary.ageRating] ?? L.ageRatings.everyone, loc),
    priceLabel: priceLabel(summary.price, loc), price: { ...summary.price },
    entitlementLabel: entitlementLabel(summary.entitlement.state, loc),
    installState: summary.installState,
    installLabel: pick(
      L.installStates[summary.installState] ?? L.installStates.unavailable, loc),
    permissions: summary.permissions.map((p) => permissionView(p, loc)),
    emptyPermissionsLabel: summary.permissions.length
      ? null : pick(L.noPermissions, loc),
    sensitiveWarning: summary.sensitivePermissions.length
      ? pick(L.sensitiveWarning, loc) : null,
    consentRequired: true, consentLabel: pick(L.consentLabel, loc),
    consentChecked: false };
}
export function miniAppMarketErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const messages = errorMessages(code);
  return { locale: loc, layout: "mobile-first",
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    state: "error", code, message: pick(messages, loc), messages };
}
