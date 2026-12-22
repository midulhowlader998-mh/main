// ধাপ ৯৫৮ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই দেখায়। একটিমাত্র
// বাংলা|EN নিয়ন্ত্রণ, মোবাইল-প্রথম কার্ড। যাচাইহীন প্রতিষ্ঠানকে
// যাচাইকৃত, pending অনুদানকে পৌঁছেছে বা মোটে যোগ হয়েছে বলে
// দেখানো হয় না; প্রকাশিত মোট শুধু নিশ্চিত খতিয়ানের যোগফল।
// গোপন দাতার নাম পর্দায় নেই, ভুয়া দাতা/পরিমাণও নয়।
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const LABELS = {
  headline: { bn: "অলাভজনক অনুদান", en: "Nonprofit donations" },
  pending_verification: { bn: "যাচাইয়ের অপেক্ষায় — অনুদান নেওয়া যাবে না", en: "Awaiting verification — cannot accept donations" },
  verified: { bn: "যাচাইকৃত প্রতিষ্ঠান", en: "Verified organisation" },
  rejected: { bn: "যাচাইয়ে প্রত্যাখ্যাত", en: "Rejected in verification" },
  suspended: { bn: "স্থগিত — অনুদান বন্ধ", en: "Suspended — donations closed" },
  withdrawn: { bn: "প্রত্যাহার করা", en: "Withdrawn" },
  draft: { bn: "খসড়া — প্রকাশ্য নয়", en: "Draft — not public" },
  published: { bn: "প্রকাশিত — অনুদান চলছে", en: "Published — accepting donations" },
  goal_reached: { bn: "লক্ষ্য পূরণ — অনুদান বন্ধ", en: "Goal reached — donations closed" },
  closed: { bn: "বন্ধ — প্রতিবেদন দেখুন", en: "Closed — see the report" },
  empty: { bn: "এখনো কোনো যাচাইকৃত প্রতিষ্ঠান নেই।", en: "No verified organisations yet." },
  emptyCampaigns: { bn: "এখনো কোনো প্রকাশিত উদ্দেশ্য নেই।", en: "No published campaigns yet." },
  goal: { bn: "লক্ষ্য", en: "Goal" },
  confirmedTotal: { bn: "নিশ্চিত অনুদানের মোট (খতিয়ান থেকে)", en: "Confirmed donation total (from the ledger)" },
  pendingNotCounted: { bn: "অপেক্ষমাণ অনুদান মোটে যোগ হয়নি", en: "Pending donations are not counted in the total" },
  anonymous: { bn: "নাম গোপন রাখা যায়; গোপন দাতার নাম কোথাও দেখানো হয় না।", en: "You may stay anonymous; an anonymous donor's name is never shown." },
  settlement: { bn: "অর্থ প্রতিষ্ঠানের হিসাবে পৌঁছানো এখনো প্রমাণিত নয় (settlement বাকি)।", en: "Delivery of funds to the organisation's account is not yet proven (settlement pending)." },
  reportUnverified: { bn: "অর্থ-ব্যবহারের প্রতিবেদন প্রতিষ্ঠানের দাবি; স্বাধীন যাচাই হয়নি।", en: "Fund-use reports are the organisation's claim; not independently verified." },
  child_directed: { bn: "শিশু সুরক্ষা: শিশুর তথ্য/ছবি প্রকাশ নয়, শিশুর সঙ্গে সরাসরি যোগাযোগ নেই।", en: "Child safety: no child's details/photo published, no direct contact with a child." },
  verificationPortUnbound: { bn: "যাচাই ব্যবস্থা সংযুক্ত নয়; প্রতিষ্ঠান যাচাইয়ের অপেক্ষায় থাকবে, অনুদান নিতে পারবে না।", en: "Verification is not connected; organisations stay pending and cannot accept donations." },
  paymentPortUnbound: { bn: "পেমেন্ট ব্যবস্থা সংযুক্ত নয়; অনুদান pending থাকবে, পৌঁছেছে বলে দেখানো হবে না।", en: "Payment is not connected; donations stay pending and are never shown as delivered." },
  frozen: { bn: "নতুন প্রতিষ্ঠান, উদ্দেশ্য, অনুদান ও প্রতিবেদন বন্ধ; প্রত্যাহার ও স্থগিত চলবে।", en: "New organisations, campaigns, donations and reports are disabled; withdrawing and suspending still work." },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const toggle = (loc) => ({ options: ["bn", "en"], selected: loc, count: 1 });
const money = (minor, currency) =>
  `${currency} ${(minor / 100).toFixed(2)}`;

export function nonprofitDonationScreen(data, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const org = data?.org ?? null;
  const campaign = data?.campaign ?? null;
  const orgCard = (o) => ({
    slug: o.slug, seq: o.seq,
    name: escapeHtml(loc === "en" ? o.nameEn : o.nameBn),
    nameBn: o.nameBn, nameEn: o.nameEn,
    mission: escapeHtml(loc === "en" ? o.missionEn : o.missionBn),
    causeCategory: o.causeCategory,
    audienceClass: o.audienceClass,
    audienceLabel: o.audienceClass === "child_directed"
      ? pick(LABELS.child_directed, loc) : null,
    status: o.status,
    statusLabel: pick(LABELS[o.status] ?? LABELS.pending_verification, loc),
    verified: o.verified === true,
    publicVisible: o.publicVisible === true,
    selected: org?.slug === o.slug,
  });
  const campaignCard = (c) => ({
    slug: c.slug, seq: c.seq, orgSlug: c.orgSlug,
    title: escapeHtml(loc === "en" ? c.titleEn : c.titleBn),
    titleBn: c.titleBn, titleEn: c.titleEn,
    purpose: escapeHtml(loc === "en" ? c.purposeEn : c.purposeBn),
    status: c.status,
    statusLabel: pick(LABELS[c.status] ?? LABELS.draft, loc),
    goalAmountMinor: c.goalAmountMinor, currency: c.currency,
    goalLabel: `${pick(LABELS.goal, loc)}: `
      + money(c.goalAmountMinor, c.currency),
    confirmedTotalMinor: c.confirmedTotalMinor,
    confirmedTotalLabel: `${pick(LABELS.confirmedTotal, loc)}: `
      + money(c.confirmedTotalMinor, c.currency),
    confirmedDonationCount: c.confirmedDonationCount,
    pendingLabel: pick(LABELS.pendingNotCounted, loc),
    acceptingDonations: c.acceptingDonations === true,
    publicVisible: c.publicVisible === true,
    fundsDelivered: false,
    settlementLabel: pick(LABELS.settlement, loc),
    audienceClass: c.audienceClass,
    audienceLabel: c.audienceClass === "child_directed"
      ? pick(LABELS.child_directed, loc) : null,
    selected: campaign?.slug === c.slug,
  });
  const orgCards = (data?.orgs ?? []).map(orgCard);
  const campaignCards = (data?.campaigns ?? []).map(campaignCard);
  return {
    state: orgCards.length || campaignCards.length
      ? "results" : "empty",
    locale: loc, languageToggle: toggle(loc),
    headline: pick(LABELS.headline, loc),
    headlines: { bn: LABELS.headline.bn, en: LABELS.headline.en },
    role: data?.role ?? "member",
    emptyLabel: orgCards.length ? null : pick(LABELS.empty, loc),
    emptyCampaignsLabel: campaignCards.length
      ? null : pick(LABELS.emptyCampaigns, loc),
    orgCards, campaignCards,
    org: org ? orgCard(org) : null,
    campaign: campaign ? campaignCard(campaign) : null,
    reports: (data?.reports ?? []).map((r) => ({
      slug: r.slug, campaignSlug: r.campaignSlug,
      title: escapeHtml(loc === "en" ? r.titleEn : r.titleBn),
      body: escapeHtml(loc === "en" ? r.bodyEn : r.bodyBn),
      amountUsedMinor: r.amountUsedMinor, currency: r.currency,
      status: r.status, fundUseVerified: false,
      fundUseLabel: pick(LABELS.reportUnverified, loc),
    })),
    anonymousLabel: pick(LABELS.anonymous, loc),
    settlementLabel: pick(LABELS.settlement, loc),
    verificationPortBound: data?.verificationPortBound ?? false,
    verificationPortLabel: data?.verificationPortBound
      ? null : pick(LABELS.verificationPortUnbound, loc),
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
export function nonprofitDonationErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    state: "error", locale: loc, code, orgCards: [],
    campaignCards: [], languageToggle: toggle(loc),
    auditChain: false, layout: "mobile_first_cards",
    minTouchTargetPx: 44, live: false,
  };
}
