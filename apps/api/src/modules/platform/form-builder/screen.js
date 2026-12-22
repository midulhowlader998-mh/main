// ধাপ ৮৭৩ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই দেখায়। একটিমাত্র
// বাংলা|EN নিয়ন্ত্রণ, মোবাইল-প্রথম কার্ড। জমা pending ও বিজ্ঞপ্তি
// not_sent থাকলে সেই সৎ অবস্থা পর্দায় স্পষ্ট; সংবেদনশীল সংগ্রহের
// সীমাও লেখা। বানানো জমা-সংখ্যা পর্দায় নেই।
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const LABELS = {
  headline: { bn: "ফর্ম নির্মাতা", en: "Form builder" },
  draft: { bn: "খসড়া — প্রকাশ হয়নি", en: "Draft — not published" },
  published: { bn: "প্রকাশিত", en: "Published" },
  archived: { bn: "প্রত্যাহার করা", en: "Archived" },
  open: { bn: "জমা খোলা", en: "Submissions open" },
  closed: { bn: "জমা বন্ধ", en: "Submissions closed" },
  empty: { bn: "এখনো কোনো ফর্ম নেই।", en: "No forms yet." },
  sensitiveLimit: { bn: "পাসওয়ার্ড, টোকেন, কার্ড বা শিশুর ব্যক্তিগত তথ্য সংগ্রহের ফর্ম বানানো যাবে না।", en: "Forms collecting passwords, tokens, card data or a child's personal information cannot be created." },
  submissionPortUnbound: { bn: "জমা সংরক্ষণ সংযুক্ত নয়; জমা pending থাকবে, সংরক্ষিত বলে দেখানো হবে না।", en: "Submission storage is not connected; submissions stay pending and are not shown as stored." },
  notificationPortUnbound: { bn: "বিজ্ঞপ্তি সংযুক্ত নয়; বিজ্ঞপ্তি not_sent থাকবে, পাঠানো বলে দেখানো হবে না।", en: "Notifications are not connected; they stay not_sent and are not shown as sent." },
  filePortUnbound: { bn: "ফাইল যাচাই সংযুক্ত নয়; ফাইলসহ জমা গ্রহণ হবে না।", en: "File validation is not connected; submissions with files will not be accepted." },
  frozen: { bn: "নতুন ফর্ম, বদল, প্রকাশ ও জমা বন্ধ; প্রত্যাহার চলবে।", en: "New forms, changes, publishing and submissions are disabled; revoking still works." },
  required: { bn: "বাধ্যতামূলক", en: "Required" },
  optional: { bn: "ঐচ্ছিক", en: "Optional" },
  personal: { bn: "ব্যক্তিগত তথ্য — উদ্দেশ্যসহ", en: "Personal data — with stated purpose" },
  sensitive: { bn: "সংবেদনশীল — সীমিত ভূমিকা দেখবে", en: "Sensitive — limited roles only" },
  standard: { bn: "সাধারণ তথ্য", en: "Standard data" },
  conditional: { bn: "শর্তে দেখানো হয়", en: "Shown conditionally" },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const toggle = (loc) => ({ options: ["bn", "en"], selected: loc, count: 1 });

export function formBuilderScreen(data, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const form = data?.form ?? null;
  const card = (f) => ({
    slug: f.slug,
    title: escapeHtml(loc === "en" ? f.titleEn : f.titleBn),
    titleBn: f.titleBn, titleEn: f.titleEn,
    status: f.status,
    statusLabel: pick(LABELS[f.status] ?? LABELS.draft, loc),
    submissionsOpen: f.submissionsOpen,
    submissionsLabel: pick(
      f.submissionsOpen && f.status === "published"
        ? LABELS.open : LABELS.closed, loc),
    fieldCount: f.fieldCount,
    personalFieldCount: f.personalFieldCount,
    sensitiveFieldCount: f.sensitiveFieldCount,
    submissionCounts: f.submissionCounts ?? null,
    selected: form?.slug === f.slug,
  });
  return {
    state: form ? "results" : "empty",
    locale: loc, languageToggle: toggle(loc),
    headline: pick(LABELS.headline, loc),
    headlines: { bn: LABELS.headline.bn, en: LABELS.headline.en },
    role: data?.role ?? "member",
    emptyLabel: form ? null : pick(LABELS.empty, loc),
    sensitiveLimitLabel: pick(LABELS.sensitiveLimit, loc),
    formCards: (data?.forms ?? []).map(card),
    title: form ? escapeHtml(loc === "en"
      ? form.titleEn : form.titleBn) : null,
    description: form ? escapeHtml((loc === "en"
      ? form.descriptionEn : form.descriptionBn) ?? "") || null : null,
    successMessage: form ? escapeHtml(loc === "en"
      ? form.successMessageEn : form.successMessageBn) : null,
    status: form?.status ?? null,
    statusLabel: form
      ? pick(LABELS[form.status] ?? LABELS.draft, loc) : null,
    submissionsOpen: form?.submissionsOpen ?? false,
    fieldCards: (form?.fields ?? []).map((f) => ({
      fieldKey: f.fieldKey, type: f.type,
      title: escapeHtml(loc === "en" ? f.labelEn : f.labelBn),
      required: f.required,
      requiredLabel: pick(f.required
        ? LABELS.required : LABELS.optional, loc),
      classification: f.classification,
      sensitive: f.sensitive,
      classificationLabel: pick(f.sensitive ? LABELS.sensitive
        : f.classification === "personal" ? LABELS.personal
        : LABELS.standard, loc),
      purpose: escapeHtml((loc === "en"
        ? f.purposeEn : f.purposeBn) ?? "") || null,
      conditional: Boolean(f.visibility),
      conditionLabel: f.visibility
        ? pick(LABELS.conditional, loc) : null,
      optionCards: (f.options ?? []).map((o) => ({
        value: o.value,
        title: escapeHtml(loc === "en" ? o.labelEn : o.labelBn),
      })),
    })),
    submissionCounts: form?.submissionCounts ?? null,
    canEdit: form?.canEdit ?? false,
    canPublish: form?.canPublish ?? false,
    canArchive: form?.canArchive ?? false,
    canSubmit: form?.canSubmit ?? false,
    canViewSubmissions: form?.canViewSubmissions ?? false,
    submissionPortBound: data?.submissionPortBound ?? false,
    submissionPortLabel: data?.submissionPortBound
      ? null : pick(LABELS.submissionPortUnbound, loc),
    notificationPortBound: data?.notificationPortBound ?? false,
    notificationPortLabel: data?.notificationPortBound
      ? null : pick(LABELS.notificationPortUnbound, loc),
    filePortBound: data?.filePortBound ?? false,
    filePortLabel: data?.filePortBound
      ? null : pick(LABELS.filePortUnbound, loc),
    writesFrozen: data?.writesFrozen ?? false,
    frozenLabel: data?.writesFrozen ? pick(LABELS.frozen, loc) : null,
    auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44,
    live: false,
  };
}

export function formBuilderErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    state: "error", locale: loc, code, formCards: [],
    fieldCards: [], languageToggle: toggle(loc),
    auditChain: false, layout: "mobile_first_cards",
    minTouchTargetPx: 44, live: false,
  };
}
