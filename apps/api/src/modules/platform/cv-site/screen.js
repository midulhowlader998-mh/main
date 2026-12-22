// ধাপ ৯১৩ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই দেখায়। একটিমাত্র
// বাংলা|EN নিয়ন্ত্রণ, মোবাইল-প্রথম কার্ড। publish_pending-কে
// প্রকাশিত বলে দেখানো হয় না; সব দাবি স্ব-ঘোষিত ও যাচাইহীন বলে
// স্পষ্ট লেবেল থাকে, যোগাযোগের আসল মান পর্দা-মডেলে আসে না
// (শুধু মালিকের প্রকাশ-পছন্দের লেবেল), দর্শক-সংখ্যা বানানো হয় না।
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const LABELS = {
  headline: { bn: "সিভি সাইট", en: "CV site" },
  draft: { bn: "খসড়া — জনসমক্ষে নয়", en: "Draft — not public" },
  publish_pending: { bn: "প্রকাশ বাকি — এখনো প্রকাশিত নয়", en: "Publish pending — not published yet" },
  published: { bn: "প্রকাশিত", en: "Published" },
  withdrawn: { bn: "প্রত্যাহার করা — পৃষ্ঠা ও PDF বন্ধ", en: "Withdrawn — page and PDF are off" },
  empty: { bn: "এখনো কোনো সিভি নেই।", en: "No CV yet." },
  emptyEntries: { bn: "এখনো কোনো আইটেম নেই; খালি সিভি প্রকাশ করা যাবে না।", en: "No entries yet; an empty CV cannot be published." },
  unverified: { bn: "সব তথ্য মালিকের নিজের দাবি, প্ল্যাটফর্ম যাচাই করেনি; প্রমাণের লিংক বা সনদের উল্লেখও প্রত্যয়ন নয়।", en: "Everything here is the owner's own claim and is not verified by the platform; an evidence link or certificate mention is not a certification." },
  ageUnverified: { bn: "প্রাপ্তবয়স্ক ঘোষণা স্ব-ঘোষণা মাত্র, বয়স যাচাই করা হয়নি; শিশুর সিভি এখানে নয়।", en: "The adult declaration is self-declared only and age is not verified; child CVs are not allowed here." },
  contactHidden: { bn: "যোগাযোগের তথ্য লুকানো আছে; প্রকাশ মালিকের নিয়ন্ত্রণে।", en: "Contact details are hidden; exposure is under the owner's control." },
  contactEmployers: { bn: "যোগাযোগের তথ্য শুধু নিয়োগকর্তা দর্শকের কাছে দেখা যাবে, মালিকের পছন্দে।", en: "Contact details are shown only to employer viewers, by the owner's choice." },
  contactPublic: { bn: "যোগাযোগের তথ্য প্রকাশ্যে দেখা যাবে, মালিকের পছন্দে; যেকোনো সময় লুকানো যায়।", en: "Contact details are shown publicly, by the owner's choice; they can be hidden at any time." },
  publishPortUnbound: { bn: "প্রকাশ-ব্যবস্থা সংযুক্ত নয়; প্রকাশ বাকি (pending) থাকবে, প্রকাশিত বলা যাবে না।", en: "Publishing is not connected; CVs stay publish-pending and must not be called published." },
  exportPortUnbound: { bn: "PDF তৈরির ব্যবস্থা সংযুক্ত নয়; রপ্তানি বাকি (pending) থাকবে, ভুয়া ফাইল দেওয়া হবে না।", en: "PDF generation is not connected; exports stay pending and no fake file is given." },
  frozen: { bn: "নতুন সিভি, সম্পাদনা, প্রকাশ ও রপ্তানি বন্ধ; প্রত্যাহার ও যোগাযোগ লুকানো চলবে।", en: "New CVs, editing, publishing and export are disabled; withdrawal and hiding contact details still work." },
  unpublishedChanges: { bn: "খসড়ায় অপ্রকাশিত বদল আছে; দর্শক আগের প্রকাশিত রূপই দেখছেন।", en: "The draft has unpublished changes; viewers still see the earlier published version." },
  education: { bn: "শিক্ষা", en: "Education" },
  experience: { bn: "অভিজ্ঞতা", en: "Experience" },
  project: { bn: "কাজের নমুনা", en: "Work sample" },
  language: { bn: "ভাষা", en: "Language" },
  certificate_claim: { bn: "সনদের দাবি (যাচাইহীন)", en: "Certificate claim (unverified)" },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const toggle = (loc) => ({ options: ["bn", "en"], selected: loc, count: 1 });
const contactLabel = (v, loc) => pick(
  v === "public" ? LABELS.contactPublic
    : v === "employers" ? LABELS.contactEmployers
      : LABELS.contactHidden, loc);

export function cvSiteScreen(data, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const profile = data?.profile ?? null;
  const entries = profile?.entries ?? [];
  const skills = profile?.skills ?? [];
  return {
    state: profile ? "results" : "empty",
    locale: loc, languageToggle: toggle(loc),
    headline: pick(LABELS.headline, loc),
    headlines: { bn: LABELS.headline.bn, en: LABELS.headline.en },
    role: data?.role ?? "viewer",
    emptyLabel: profile ? null : pick(LABELS.empty, loc),
    cvCards: (data?.cards ?? []).map((c) => ({
      slug: c.slug,
      title: escapeHtml(loc === "en"
        ? (c.headlineEn ?? c.slug) : (c.headlineBn ?? c.slug)),
      status: c.status ?? "published",
      statusLabel: pick(LABELS[c.status] ?? LABELS.published, loc),
      claimStatus: c.claimStatus ?? "self_declared_unverified",
      selected: profile?.slug === c.slug,
    })),
    title: profile ? escapeHtml(loc === "en"
      ? profile.headlineEn : profile.headlineBn) : null,
    slug: profile?.slug ?? null,
    status: profile?.status ?? (profile ? "published" : null),
    statusLabel: profile
      ? pick(LABELS[profile.status] ?? LABELS.published, loc) : null,
    summary: profile ? escapeHtml(loc === "en"
      ? profile.summaryEn : profile.summaryBn) : null,
    unverifiedLabel: profile ? pick(LABELS.unverified, loc) : null,
    ageUnverifiedLabel: profile
      ? pick(LABELS.ageUnverified, loc) : null,
    contactVisibility: profile?.contactVisibility ?? null,
    contactLabel: profile
      ? contactLabel(profile.contactVisibility, loc) : null,
    unpublishedChangesLabel: profile?.hasUnpublishedChanges
      ? pick(LABELS.unpublishedChanges, loc) : null,
    emptyEntriesLabel: profile && entries.length === 0
      ? pick(LABELS.emptyEntries, loc) : null,
    entryCards: entries.map((e, i) => ({
      position: i + 1, entryId: e.entryId, entryKind: e.entryKind,
      kindLabel: pick(LABELS[e.entryKind] ?? LABELS.experience, loc),
      title: escapeHtml(loc === "en" ? e.titleEn : e.titleBn),
      organization: escapeHtml(loc === "en"
        ? (e.organizationEn ?? "") : (e.organizationBn ?? "")),
      startLabel: e.startLabel, endLabel: e.endLabel,
      claimStatus: e.claimStatus,
    })),
    skillCards: skills.map((s, i) => ({
      position: i + 1, skillId: s.skillId,
      name: escapeHtml(loc === "en" ? s.skillNameEn : s.skillNameBn),
      levelLabel: s.levelLabel,
      hasEvidenceLink: Boolean(s.evidenceUrl),
      claimStatus: s.claimStatus,
    })),
    exportCards: (profile?.exports ?? []).map((e) => ({
      exportId: e.exportId, format: e.format, status: e.status,
      generatedFromRevision: e.generatedFromRevision,
    })),
    publishPortBound: data?.publishPortBound ?? false,
    publishPortLabel: data?.publishPortBound
      ? null : pick(LABELS.publishPortUnbound, loc),
    exportPortBound: data?.exportPortBound ?? false,
    exportPortLabel: data?.exportPortBound
      ? null : pick(LABELS.exportPortUnbound, loc),
    writesFrozen: data?.writesFrozen ?? false,
    frozenLabel: data?.writesFrozen ? pick(LABELS.frozen, loc) : null,
    auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44,
    live: false,
  };
}

export function cvSiteErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    state: "error", locale: loc, code, cvCards: [], entryCards: [],
    skillCards: [], languageToggle: toggle(loc), auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44, live: false,
  };
}
