// Consent screen model (step 608): renders exactly what the server
// returned. Every capability gets a plain-language bn/en explanation,
// its declared purpose, risk tier and grant state before the owner
// decides; granted rows carry a revoke control. One language control
// (bn|en), mobile-first cards, no invented counts.
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
export const CAPABILITY_LABELS = Object.freeze({
  "profile.read.basic": { bn: "আপনার নাম ও ছবি দেখতে পারবে", en: "Can see your name and photo" },
  "content.read": { bn: "বিষয়বস্তু পড়তে পারবে", en: "Can read content" },
  "media.read": { bn: "মিডিয়া দেখতে পারবে", en: "Can view media" },
  "ui.render": { bn: "পর্দায় নিজের অংশ দেখাতে পারবে", en: "Can show its own section on screen" },
  "storage.kv": { bn: "নিজের আলাদা জায়গায় তথ্য রাখতে পারবে", en: "Can store data in its own isolated space" },
  "media.upload": { bn: "মিডিয়া আপলোড করতে পারবে", en: "Can upload media" },
  "analytics.read.aggregate": { bn: "সমষ্টিগত পরিসংখ্যান পড়তে পারবে", en: "Can read aggregate analytics" },
  "location.read.coarse": { bn: "মোটামুটি এলাকা জানতে পারবে", en: "Can know your approximate area" },
  "share.create": { bn: "শেয়ার করার লিংক বানাতে পারবে", en: "Can create share links" },
  "payment.request": { bn: "পেমেন্টের অনুরোধ পাঠাতে পারবে; টাকা কাটতে আপনার নিশ্চিতকরণ লাগবে", en: "Can request a payment; charging always needs your confirmation" },
  "profile.read.contact": { bn: "আপনার ইমেইল ও ফোন নম্বর দেখতে পারবে", en: "Can see your email and phone number" },
  "content.write.draft": { bn: "খসড়া বিষয়বস্তু লিখতে পারবে", en: "Can write draft content" },
  "notify.send": { bn: "আপনাকে বিজ্ঞপ্তি পাঠাতে পারবে", en: "Can send you notifications" },
  "location.read.precise": { bn: "আপনার সঠিক অবস্থান জানতে পারবে", en: "Can know your precise location" },
  "friends.read.list": { bn: "আপনার বন্ধুদের তালিকা দেখতে পারবে", en: "Can see your friends list" },
});
const LABELS = {
  headline: { bn: "মিনি-অ্যাপ অনুমতি", en: "Mini-app permissions" },
  empty: { bn: "এই মিনি-অ্যাপ কোনো অনুমতি চায়নি।", en: "This mini-app has not asked for any permission." },
  consentNote: { bn: "একটি একটি করে অনুমতি দিন; যেটি দেবেন না সেটি মিনি-অ্যাপ পাবে না। দেওয়া অনুমতি যেকোনো সময় ফিরিয়ে নেওয়া যায় এবং পরের ডাক থেকেই তা বন্ধ হয়।", en: "Grant one permission at a time; anything you do not grant stays out of reach. You can revoke any grant at any time and it stops from the next call." },
  neverNote: { bn: "ডেটাবেস, নেটওয়ার্ক, ফাইল, গোপন তথ্য, সরাসরি পেমেন্ট, অন্য ব্যবহারকারীর তথ্য ও শিশুর তথ্যে এই মিনি-অ্যাপ কখনো প্রবেশ পায় না।", en: "This mini-app never gets access to the database, network, files, secrets, direct payments, other users' data or child data." },
  reconsent: { bn: "নতুন সংস্করণে ক্ষমতা বেড়েছে। আবার সম্মতি না দিলে মিনি-অ্যাপ চলবে না।", en: "The new version expanded capabilities. The mini-app stays blocked until you consent again." },
  risk: {
    low: { bn: "নিম্ন ঝুঁকি", en: "Low risk" },
    medium: { bn: "মাঝারি ঝুঁকি", en: "Medium risk" },
    high: { bn: "উচ্চ ঝুঁকি — বাড়তি নিশ্চিতকরণ লাগবে", en: "High risk — extra confirmation required" },
  },
  granted: { bn: "অনুমতি দেওয়া আছে", en: "Granted" },
  notGranted: { bn: "অনুমতি দেওয়া নেই", en: "Not granted" },
  grant: { bn: "অনুমতি দিন", en: "Grant" },
  revoke: { bn: "ফিরিয়ে নিন", en: "Revoke" },
  purpose: { bn: "উদ্দেশ্য", en: "Purpose" },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
export function miniAppConsentScreen(result, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const rows = result?.permissions ?? [];
  const inst = result?.installation ?? null;
  return {
    state: rows.length ? "results" : "empty",
    locale: loc,
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    headline: pick(LABELS.headline, loc),
    headlines: { bn: LABELS.headline.bn, en: LABELS.headline.en },
    miniAppSlug: result?.miniApp?.slug ?? null,
    version: result?.miniApp?.version ?? null,
    installationState: inst?.state ?? null,
    reconsentNotice: inst?.state === "needs_reconsent" ? pick(LABELS.reconsent, loc) : null,
    consentNote: pick(LABELS.consentNote, loc),
    consentNotes: { bn: LABELS.consentNote.bn, en: LABELS.consentNote.en },
    neverNote: pick(LABELS.neverNote, loc),
    neverNotes: { bn: LABELS.neverNote.bn, en: LABELS.neverNote.en },
    emptyLabel: rows.length ? null : pick(LABELS.empty, loc),
    total: result?.total ?? rows.length,
    grantedTotal: rows.filter((r) => r.granted).length,
    cards: rows.map((r) => ({
      capability: r.capability,
      label: pick(CAPABILITY_LABELS[r.capability] ?? { bn: r.capability, en: r.capability }, loc),
      labelBn: CAPABILITY_LABELS[r.capability]?.bn ?? r.capability,
      labelEn: CAPABILITY_LABELS[r.capability]?.en ?? r.capability,
      purposeLabel: pick(LABELS.purpose, loc),
      purpose: escapeHtml(loc === "en" ? (r.purposeEn ?? r.purposeBn ?? "") : (r.purposeBn ?? r.purposeEn ?? "")),
      purposeBn: r.purposeBn, purposeEn: r.purposeEn,
      risk: r.risk,
      riskLabel: pick(LABELS.risk[r.risk] ?? LABELS.risk.low, loc),
      granted: r.granted,
      grantedLabel: pick(r.granted ? LABELS.granted : LABELS.notGranted, loc),
      needsExtraConfirmation: r.needsExtraConfirmation === true,
      grantLabel: r.granted ? null : pick(LABELS.grant, loc),
      revokeLabel: r.canRevoke ? pick(LABELS.revoke, loc) : null,
    })),
    layout: "mobile_first_cards", minTouchTargetPx: 44,
  };
}
export function miniAppPermissionErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return { state: "error", locale: loc, code, total: 0, cards: [],
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    layout: "mobile_first_cards", minTouchTargetPx: 44 };
}
