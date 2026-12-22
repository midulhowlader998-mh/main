// ধাপ ৯১৮ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই দেখায়। একটিমাত্র
// বাংলা|EN নিয়ন্ত্রণ, মোবাইল-প্রথম কার্ড। publish_pending-কে
// প্রকাশিত, not_sent-কে পাঠানো বলে দেখানো হয় না; পোর্ট অসংযুক্ত
// থাকলে সেই সৎ অবস্থা পর্দায় স্পষ্ট। প্রকাশ্য কার্ডে আবেদনকারী
// সংখ্যা নেই — ভুয়া সংখ্যা বানানো হয় না। আবেদনকারীর ব্যক্তিগত
// তথ্য শুধু নিজের ও সংশ্লিষ্ট নিয়োগকর্তার দৃশ্যে (সেবাই ঠিক করে)।
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const LABELS = {
  headline: { bn: "চাকরির বোর্ড", en: "Job board" },
  draft: { bn: "খসড়া", en: "Draft" },
  in_review: { bn: "পর্যালোচনায়", en: "In review" },
  publish_pending: { bn: "প্রকাশ বাকি — এখনো প্রকাশিত নয়", en: "Publish pending — not published yet" },
  published: { bn: "প্রকাশিত", en: "Published" },
  closed: { bn: "বন্ধ", en: "Closed" },
  withdrawn: { bn: "প্রত্যাহার করা", en: "Withdrawn" },
  submitted: { bn: "জমা হয়েছে", en: "Submitted" },
  shortlisted: { bn: "বাছাই তালিকায়", en: "Shortlisted" },
  rejected: { bn: "গৃহীত হয়নি", en: "Not accepted" },
  empty: { bn: "এখনো কোনো প্রকাশিত বিজ্ঞপ্তি নেই।", en: "No published postings yet." },
  emptyMine: { bn: "আপনার কোনো বিজ্ঞপ্তি নেই।", en: "You have no postings." },
  emptyApplications: { bn: "আপনার কোনো আবেদন নেই।", en: "You have no applications." },
  emptyQueue: { bn: "পর্যালোচনার সারি খালি।", en: "The review queue is empty." },
  verified: { bn: "নিয়োগকর্তা যাচাইকৃত", en: "Employer verified" },
  notVerified: { bn: "নিয়োগকর্তার যাচাই শেষ হয়নি", en: "Employer verification not complete" },
  underReview: { bn: "নিয়োগকর্তার হিসাব পর্যালোচনায়", en: "Employer account under review" },
  feeWarning: { bn: "আবেদনের জন্য ফি, জামানত বা অগ্রিম টাকা চাওয়া নিষেধ; এমন চাইলে রিপোর্ট করুন।", en: "Never pay a fee, deposit or advance to apply; report anyone who asks." },
  adultOnly: { bn: "শুধু প্রাপ্তবয়স্কদের (১৮+) কাজ", en: "Adult (18+) work only" },
  notSent: { bn: "বিজ্ঞপ্তি পাঠানো হয়নি (not_sent) — অবস্থা এখানেই দেখুন।", en: "Notification not sent — check the status here." },
  notified: { bn: "বিজ্ঞপ্তি পাঠানো হয়েছে", en: "Notification sent" },
  cvPending: { bn: "সিভি-মালিকানা যাচাই বাকি — সিভি এখনো নিয়োগকর্তার কাছে যায়নি।", en: "CV ownership check pending — the CV has not gone to the employer yet." },
  publishPortUnbound: { bn: "প্রকাশ-ব্যবস্থা সংযুক্ত নয়; প্রকাশ বাকি (pending) থাকবে, প্রকাশিত বলা যাবে না।", en: "Publishing is not connected; postings stay publish-pending and must not be called published." },
  applicationPortUnbound: { bn: "আবেদন-বিজ্ঞপ্তি সংযুক্ত নয়; আবেদন জমা হবে, বিজ্ঞপ্তি পাঠানো হবে না (not_sent)।", en: "Application notification is not connected; applications are stored and notification stays not_sent." },
  verificationPortUnbound: { bn: "নথি-যাচাই ব্যবস্থা সংযুক্ত নয়; নিয়োগকর্তা যাচাইকৃত বলে দাবি করা যাবে না।", en: "Document verification is not connected; no employer may be claimed verified." },
  cvPortUnbound: { bn: "সিভি-মালিকানা যাচাই সংযুক্ত নয়; সিভি-সূত্র নিয়োগকর্তার কাছে যাবে না।", en: "CV ownership checking is not connected; CV references will not reach employers." },
  frozen: { bn: "নতুন বিজ্ঞপ্তি, প্রকাশ ও আবেদন বন্ধ; প্রত্যাহার, বন্ধ করা ও রিপোর্ট চলবে।", en: "New postings, publishing and applications are disabled; withdrawing, closing and reporting still work." },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const toggle = (loc) => ({ options: ["bn", "en"], selected: loc, count: 1 });

export function jobBoardScreen(data, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const name = (o, bn, en) => escapeHtml(loc === "en" ? o[en] : o[bn]);
  const statusLabel = (s) =>
    pick(LABELS[s] ?? LABELS.draft, loc);
  const postingCard = (p, status) => ({
    postingId: p.postingId,
    title: name(p, "titleBn", "titleEn"),
    titleBn: p.titleBn, titleEn: p.titleEn,
    employerName: p.employerNameBn === undefined
      ? null : name(p, "employerNameBn", "employerNameEn"),
    employerVerified: p.employerVerified ?? null,
    verifiedLabel: p.employerVerified === undefined
      ? null : pick(p.employerVerified
        ? LABELS.verified : LABELS.notVerified, loc),
    skillTags: [...(p.skillTags ?? [])],
    locationLabel: name(p, "locationLabelBn", "locationLabelEn"),
    closesLabel: name(p, "closesLabelBn", "closesLabelEn"),
    employmentType: p.employmentType, workMode: p.workMode,
    minimumAgeYears: p.minimumAgeYears,
    adultOnlyLabel: pick(LABELS.adultOnly, loc),
    status, statusLabel: statusLabel(status),
  });
  const publicCards = (data?.publicPostings ?? [])
    .map((p) => postingCard(p, "published"));
  const myCards = (data?.myPostings ?? [])
    .map((p) => ({ ...postingCard(p, p.status),
      reviewStatus: p.reviewStatus, revision: p.revision,
      publishedRevision: p.publishedRevision,
      pendingRevision: p.pendingRevision,
      applicationCount: p.applicationCount }));
  const applicationCards = (data?.myApplications ?? [])
    .map((a) => ({ applicationId: a.applicationId,
      postingId: a.postingId, status: a.status,
      statusLabel: statusLabel(a.status),
      postingTitle: a.postingTitleBn === null
        ? null : escapeHtml(loc === "en"
          ? a.postingTitleEn : a.postingTitleBn),
      notificationStatus: a.notificationStatus,
      notificationLabel: pick(a.notificationStatus === "notified"
        ? LABELS.notified : LABELS.notSent, loc),
      cvCheckStatus: a.cvCheckStatus,
      cvLabel: a.cvCheckStatus === "cv_confirmed"
        ? null : pick(LABELS.cvPending, loc) }));
  const verification = data?.verification ?? null;
  return {
    state: publicCards.length || myCards.length
      || applicationCards.length ? "results" : "empty",
    locale: loc, languageToggle: toggle(loc),
    headline: pick(LABELS.headline, loc),
    headlines: { bn: LABELS.headline.bn, en: LABELS.headline.en },
    role: data?.role ?? "viewer",
    feeWarningLabel: pick(LABELS.feeWarning, loc),
    emptyLabel: publicCards.length ? null : pick(LABELS.empty, loc),
    postingCards: publicCards,
    myPostingCards: myCards,
    emptyMineLabel: data?.role === "employer" && !myCards.length
      ? pick(LABELS.emptyMine, loc) : null,
    verificationStatus: verification?.status ?? null,
    verificationLabel: verification
      ? pick(verification.status === "verified" ? LABELS.verified
        : verification.status === "under_review"
          ? LABELS.underReview : LABELS.notVerified, loc)
      : null,
    applicationCards,
    emptyApplicationsLabel: data?.role === "applicant"
      && !applicationCards.length
      ? pick(LABELS.emptyApplications, loc) : null,
    reviewQueueCards: (data?.reviewQueue ?? [])
      .map((p) => postingCard(p, p.status)),
    verificationQueueCount: (data?.verificationQueue ?? []).length,
    reportCards: (data?.reports ?? []).map((r) => ({
      reportId: r.reportId, postingId: r.postingId,
      reasonCategory: r.reasonCategory, status: r.status })),
    emptyQueueLabel: data?.role === "moderator"
      && !(data?.reviewQueue ?? []).length
      && !(data?.reports ?? []).length
      ? pick(LABELS.emptyQueue, loc) : null,
    publishPortBound: data?.publishPortBound ?? false,
    publishPortLabel: data?.publishPortBound
      ? null : pick(LABELS.publishPortUnbound, loc),
    applicationPortBound: data?.applicationPortBound ?? false,
    applicationPortLabel: data?.applicationPortBound
      ? null : pick(LABELS.applicationPortUnbound, loc),
    verificationPortBound: data?.verificationPortBound ?? false,
    verificationPortLabel: data?.verificationPortBound
      ? null : pick(LABELS.verificationPortUnbound, loc),
    cvPortBound: data?.cvPortBound ?? false,
    cvPortLabel: data?.cvPortBound
      ? null : pick(LABELS.cvPortUnbound, loc),
    writesFrozen: data?.writesFrozen ?? false,
    frozenLabel: data?.writesFrozen ? pick(LABELS.frozen, loc) : null,
    auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44,
    live: false,
  };
}

export function jobBoardErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    state: "error", locale: loc, code, postingCards: [],
    myPostingCards: [], applicationCards: [], reviewQueueCards: [],
    reportCards: [], languageToggle: toggle(loc), auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44, live: false,
  };
}
