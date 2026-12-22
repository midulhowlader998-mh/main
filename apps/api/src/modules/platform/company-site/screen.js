// ধাপ ৯০৩ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই দেখায়। একটিমাত্র
// বাংলা|EN নিয়ন্ত্রণ, মোবাইল-প্রথম কার্ড। publish_pending-কে
// প্রকাশিত বলে দেখানো হয় না; পোর্ট অসংযুক্ত থাকলে সেই সৎ অবস্থা,
// সম্মতি/প্রমাণের অবস্থা ও খালি অংশ পর্দায় স্পষ্ট থাকে।
// গ্রাহক-সংখ্যা বানিয়ে দেখানো হয় না — এমন ক্ষেত্রই নেই।
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const LABELS = {
  headline: { bn: "কোম্পানি সাইট", en: "Company site" },
  draft: { bn: "খসড়া", en: "Draft" },
  in_review: { bn: "পর্যালোচনায়", en: "In review" },
  publish_pending: { bn: "প্রকাশ বাকি — এখনো প্রকাশিত নয়", en: "Publish pending — not published yet" },
  published: { bn: "প্রকাশিত", en: "Published" },
  withdrawn: { bn: "প্রত্যাহার করা", en: "Withdrawn" },
  changes_requested: { bn: "পরিবর্তন চাওয়া হয়েছে", en: "Changes requested" },
  empty: { bn: "এখনো কোনো কোম্পানি সাইট নেই।", en: "No company site yet." },
  emptyServices: { bn: "এখনো কোনো সেবা নেই; প্রকাশ্য সেবা ছাড়া প্রকাশ করা যাবে না।", en: "No services yet; publishing needs a public service." },
  emptyTeam: { bn: "এখনো দলের কেউ যোগ হয়নি।", en: "No team members yet." },
  consentYes: { bn: "প্রকাশ-সম্মতি আছে", en: "Publication consent recorded" },
  consentNo: { bn: "প্রকাশ-সম্মতি নেই — প্রকাশ্য নয়", en: "No publication consent — not public" },
  evidenceYes: { bn: "প্রমাণের সূত্র আছে", en: "Evidence reference recorded" },
  evidenceNo: { bn: "প্রমাণের সূত্র নেই — প্রকাশ্য দাবি নয়", en: "No evidence reference — not a public claim" },
  publishPortUnbound: { bn: "প্রকাশ-ব্যবস্থা সংযুক্ত নয়; প্রকাশ বাকি (pending) থাকবে, প্রকাশিত বলা যাবে না।", en: "Publishing is not connected; the site stays publish-pending and must not be called published." },
  domainPortUnbound: { bn: "Domain-সংযোগ সংযুক্ত নয়; domain যুক্ত বলে দাবি করা যাবে না, প্রকাশ বাকি থাকবে।", en: "Domain binding is not connected; no domain may be claimed and publishing stays pending." },
  storagePortUnbound: { bn: "লোগো/ছবির ভান্ডার-যাচাই সংযুক্ত নয়; প্রকাশ বাকি (pending) থাকবে।", en: "Logo/image storage checking is not connected; publishing stays pending." },
  contactPortUnbound: { bn: "যোগাযোগ-বিজ্ঞপ্তি সংযুক্ত নয়; বার্তা ইনবক্সে জমা হবে, বিজ্ঞপ্তি বাকি (pending) থাকবে।", en: "Contact notification is not connected; messages are stored in the inbox and notification stays pending." },
  frozen: { bn: "নতুন সাইট, সম্পাদনা ও প্রকাশ বন্ধ; প্রত্যাহার ও পরিবর্তন-চাওয়া চলবে।", en: "New sites, edits and publishing are disabled; withdrawing and requesting changes still work." },
  unpublishedChanges: { bn: "খসড়ায় অপ্রকাশিত বদল আছে; দর্শক আগের প্রকাশিত রূপই দেখছেন।", en: "The draft has unpublished changes; visitors still see the earlier published version." },
  mobilePreview: { bn: "মোবাইল-পূর্বদর্শন", en: "Mobile preview" },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const toggle = (loc) => ({ options: ["bn", "en"], selected: loc, count: 1 });

export function companySiteScreen(data, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const site = data?.site ?? null;
  const name = (o, bn, en) => escapeHtml(loc === "en" ? o[en] : o[bn]);
  return {
    state: site ? "results" : "empty",
    locale: loc, languageToggle: toggle(loc),
    headline: pick(LABELS.headline, loc),
    headlines: { bn: LABELS.headline.bn, en: LABELS.headline.en },
    role: data?.role ?? "viewer",
    emptyLabel: site ? null : pick(LABELS.empty, loc),
    siteCards: (data?.sites ?? []).map((s) => ({
      slug: s.slug,
      title: name(s.profile, "displayNameBn", "displayNameEn"),
      titleBn: s.profile.displayNameBn,
      titleEn: s.profile.displayNameEn,
      status: s.status,
      statusLabel: pick(LABELS[s.status] ?? LABELS.draft, loc),
      reviewStatus: s.reviewStatus,
      revision: s.revision,
      publishedRevision: s.publishedRevision,
      pendingRevision: s.pendingRevision,
      hasUnpublishedChanges: s.hasUnpublishedChanges,
      selected: site?.slug === s.slug,
    })),
    title: site ? name(site.profile, "displayNameBn", "displayNameEn") : null,
    tagline: site ? name(site.profile, "taglineBn", "taglineEn") : null,
    about: site ? name(site.profile, "aboutBn", "aboutEn") : null,
    slug: site?.slug ?? null,
    status: site?.status ?? null,
    statusLabel: site
      ? pick(LABELS[site.status] ?? LABELS.draft, loc) : null,
    reviewStatus: site?.reviewStatus ?? null,
    reviewLabel: site && site.reviewStatus !== "none"
      ? pick(LABELS[site.reviewStatus] ?? LABELS.in_review, loc) : null,
    revision: site?.revision ?? null,
    publishedRevision: site?.publishedRevision ?? null,
    pendingRevision: site?.pendingRevision ?? null,
    unpublishedChangesLabel: site?.hasUnpublishedChanges
      ? pick(LABELS.unpublishedChanges, loc) : null,
    emptyServicesLabel: site && site.services.length === 0
      ? pick(LABELS.emptyServices, loc) : null,
    emptyTeamLabel: site && site.team.length === 0
      ? pick(LABELS.emptyTeam, loc) : null,
    mobilePreviewLabel: pick(LABELS.mobilePreview, loc),
    serviceCards: (site?.services ?? []).map((s) => ({
      serviceId: s.serviceId, visibility: s.visibility,
      title: name(s, "titleBn", "titleEn"),
      summary: name(s, "summaryBn", "summaryEn"),
    })),
    teamCards: (site?.team ?? []).map((m) => ({
      memberId: m.memberId, visibility: m.visibility,
      name: name(m, "personNameBn", "personNameEn"),
      roleTitle: name(m, "roleTitleBn", "roleTitleEn"),
      consentFlag: m.consentFlag,
      consentLabel: pick(m.consentFlag
        ? LABELS.consentYes : LABELS.consentNo, loc),
    })),
    channelCards: (site?.channels ?? []).map((c) => ({
      channelId: c.channelId, channelType: c.channelType,
      isPublic: c.isPublic,
      label: name(c, "labelBn", "labelEn"),
      valueMasked: escapeHtml(c.valueMasked),
    })),
    claimCards: (site?.claims ?? []).map((c) => ({
      claimId: c.claimId, kind: c.kind, visibility: c.visibility,
      text: name(c, "textBn", "textEn"),
      hasEvidence: Boolean(c.evidenceRef),
      evidenceLabel: pick(c.evidenceRef
        ? LABELS.evidenceYes : LABELS.evidenceNo, loc),
    })),
    messageCount: site?.messageCount ?? 0,
    unreadMessageCount: site?.unreadMessageCount ?? 0,
    publishPortBound: data?.publishPortBound ?? false,
    publishPortLabel: data?.publishPortBound
      ? null : pick(LABELS.publishPortUnbound, loc),
    domainPortBound: data?.domainPortBound ?? false,
    domainPortLabel: data?.domainPortBound
      ? null : pick(LABELS.domainPortUnbound, loc),
    storagePortBound: data?.storagePortBound ?? false,
    storagePortLabel: data?.storagePortBound
      ? null : pick(LABELS.storagePortUnbound, loc),
    contactPortBound: data?.contactPortBound ?? false,
    contactPortLabel: data?.contactPortBound
      ? null : pick(LABELS.contactPortUnbound, loc),
    writesFrozen: data?.writesFrozen ?? false,
    frozenLabel: data?.writesFrozen ? pick(LABELS.frozen, loc) : null,
    auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44,
    live: false,
  };
}

export function companySiteErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    state: "error", locale: loc, code, siteCards: [],
    serviceCards: [], teamCards: [], channelCards: [], claimCards: [],
    languageToggle: toggle(loc), auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44, live: false,
  };
}
