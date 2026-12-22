// ধাপ ৮২৮ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই দেখায়। একটিমাত্র
// বাংলা|EN নিয়ন্ত্রণ, মোবাইল-প্রথম কার্ড, সৎ অপ্রকাশিত/খালি অবস্থা,
// আইনি পরামর্শ নয় সতর্কবার্তা সবসময়। শিশু পর্দায় সম্মতি-বোতাম নেই।
import { DISCLAIMER } from "./catalog.js";
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const LABELS = {
  headline: { bn: "গোপনীয়তা", en: "Privacy" },
  notPublished: { bn: "এখনো কোনো প্রকাশিত গোপনীয়তা বিজ্ঞপ্তি নেই; সম্মতি নেওয়া হচ্ছে না।", en: "No privacy notice is published yet; consent is not being taken." },
  published: { bn: "প্রকাশিত বিজ্ঞপ্তি", en: "Published notice" },
  emptyPurposes: { bn: "এখনো কোনো সক্রিয় উদ্দেশ্য নেই।", en: "There are no active purposes yet." },
  emptyRequests: { bn: "আপনার কোনো তথ্য-অনুরোধ নেই।", en: "You have no data requests." },
  optional: { bn: "ঐচ্ছিক — সম্মতি ছাড়া নেওয়া হবে না", en: "Optional — not collected without consent" },
  declaredBasis: { bn: "ঘোষিত ভিত্তি (এখানে প্রমাণিত নয়)", en: "Declared basis (not proven here)" },
  granted: { bn: "সম্মতি দেওয়া আছে", en: "Consent granted" },
  withdrawn: { bn: "সম্মতি প্রত্যাহার করা; ভবিষ্যৎ ব্যবহার বন্ধ", en: "Consent withdrawn; future use stopped" },
  notGranted: { bn: "সম্মতি দেওয়া নেই", en: "Consent not granted" },
  reconsent: { bn: "নতুন বিজ্ঞপ্তিতে আবার সম্মতি লাগবে", en: "Consent is needed again for the new notice" },
  grant: { bn: "স্পষ্টভাবে সম্মতি দিচ্ছি", en: "I explicitly consent" },
  withdraw: { bn: "সম্মতি প্রত্যাহার", en: "Withdraw consent" },
  child: { bn: "শিশু হিসাবে ঐচ্ছিক সম্মতি দেওয়া যায় না; প্রত্যাহার সবসময় করা যায়।", en: "Optional consent cannot be given from a child account; withdrawal is always possible." },
  noTimePromise: { bn: "অনুরোধ পূরণের সময়সীমার প্রতিশ্রুতি দেওয়া হয় না।", en: "No timeframe is promised for fulfilling requests." },
  legalHold: { bn: "প্রত্যাহার আইনি বাধ্যবাধকতার নথি মোছে না।", en: "Withdrawal does not erase records kept under a legal obligation." },
  frozen: { bn: "নতুন লেখা বন্ধ আছে; সম্মতি-প্রত্যাহার ও অনুরোধ-প্রত্যাহার চলবে।", en: "New writes are disabled; consent and request withdrawal still work." },
  identityUnverified: { bn: "পরিচয় যাচাই বাকি/অজানা", en: "Identity verification pending/unknown" },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const toggle = (loc) => ({ options: ["bn", "en"], selected: loc, count: 1 });
const consentLabel = (state, loc) => pick(
  state === "granted_current" ? LABELS.granted
    : state === "withdrawn" ? LABELS.withdrawn
    : state === "reconsent_required" ? LABELS.reconsent
    : LABELS.notGranted, loc);

export function privacyScreen(data, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const notice = data?.notice ?? null;
  const staff = ["privacy_ops", "module_owner", "super_admin"]
    .includes(data?.role);
  const child = data?.childAccount === true;
  const purposeCards = (data?.purposes ?? []).map((p) => ({
    key: p.key, status: p.status,
    purpose: escapeHtml(loc === "en" ? p.purposeEn : p.purposeBn),
    purposeBn: p.purposeBn, purposeEn: p.purposeEn,
    dataCategories: p.dataCategories, optional: p.optional,
    optionalLabel: p.optional ? pick(LABELS.optional, loc)
      : pick(LABELS.declaredBasis, loc),
    basisDeclared: p.basisDeclared, legalBasisProven: false,
    childAllowed: p.childAllowed, retentionClass: p.retentionClass,
    dataSale: false,
    consentState: p.consent?.state ?? null,
    consentLabel: p.consent ? consentLabel(p.consent.state, loc) : null,
    canGrant: !staff && !child && !data?.writesFrozen
      && p.status === "active" && p.basisDeclared === "consent"
      && Boolean(notice)
      && p.consent?.state !== "granted_current",
    canWithdraw: !staff && p.basisDeclared === "consent"
      && p.consent?.state !== "withdrawn",
    grantLabel: pick(LABELS.grant, loc),
    withdrawLabel: pick(LABELS.withdraw, loc),
  }));
  const requestCard = (r) => ({
    id: r.id, type: r.type, status: r.status,
    identityVerification: r.identityVerification,
    identityLabel: r.identityVerification === "verified_by_port"
      ? null : pick(LABELS.identityUnverified, loc),
    fulfilmentStatus: r.fulfilment?.status ?? "not_done",
    timePromise: false,
    canWithdraw: !staff
      && !["fulfilled", "rejected", "withdrawn"].includes(r.status),
  });
  return {
    state: notice ? "results" : "empty",
    locale: loc, languageToggle: toggle(loc),
    headline: pick(LABELS.headline, loc),
    headlines: { bn: LABELS.headline.bn, en: LABELS.headline.en },
    disclaimer: pick(DISCLAIMER, loc), disclaimers: { ...DISCLAIMER },
    legalAdvice: false, lawyerReviewProven: false,
    guardianConsentProven: false, role: data?.role ?? "member",
    childAccount: child,
    childLabel: child ? pick(LABELS.child, loc) : null,
    emptyLabel: notice ? null : pick(LABELS.notPublished, loc),
    noticeVersion: notice?.version ?? null,
    noticeLabel: notice ? pick(LABELS.published, loc) : null,
    title: notice ? escapeHtml(loc === "en"
      ? notice.content.titleEn : notice.content.titleBn) : null,
    summary: notice ? escapeHtml(loc === "en"
      ? notice.content.summaryEn : notice.content.summaryBn) : null,
    sectionCards: notice ? notice.content.sections.map((s, i) => ({
      index: i,
      heading: escapeHtml(loc === "en" ? s.headingEn : s.headingBn),
      body: escapeHtml(loc === "en" ? s.bodyEn : s.bodyBn),
    })) : [],
    purposeCards,
    purposesEmptyLabel: purposeCards.length ? null
      : pick(LABELS.emptyPurposes, loc),
    requestCards: (data?.myRequests ?? []).map(requestCard),
    requestsEmptyLabel: (data?.myRequests ?? []).length || staff
      ? null : pick(LABELS.emptyRequests, loc),
    queueCards: staff ? (data?.queue ?? []).map(requestCard) : [],
    noTimePromiseLabel: pick(LABELS.noTimePromise, loc),
    legalHoldLabel: pick(LABELS.legalHold, loc),
    writesFrozen: data?.writesFrozen ?? false,
    frozenLabel: data?.writesFrozen ? pick(LABELS.frozen, loc) : null,
    layout: "mobile_first_cards", minTouchTargetPx: 44, live: false,
  };
}
export function privacyErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return { state: "error", locale: loc, code, purposeCards: [],
    sectionCards: [], requestCards: [], queueCards: [],
    disclaimer: pick(DISCLAIMER, loc), legalAdvice: false,
    languageToggle: toggle(loc), layout: "mobile_first_cards",
    minTouchTargetPx: 44, live: false };
}
