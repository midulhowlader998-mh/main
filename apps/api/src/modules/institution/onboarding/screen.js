// Screen models (step 208): onboarding wizard + admin dashboard
// summary + public institution. Pure models rendering exactly what
// the server returned — progress/next step are server-computed,
// incomplete institutions are labelled not-published in text
// (never colour-only), EIIN verification state is explicit, bn+en
// labels both carried, touch target >= 44px, mobile-first list.
import { ONBOARDING_STEPS, STEP_LABELS } from "./catalog.js";

const L = {
  title: { bn: "প্রতিষ্ঠান অনবোর্ডিং", en: "Institution onboarding" },
  empty: { bn: "এখনো কোনো প্রতিষ্ঠান অনবোর্ডিং শুরু হয়নি",
    en: "No institution onboarding has been started yet" },
  notPublished: { bn: "প্রকাশিত নয় — অসম্পূর্ণ/অনুমোদনহীন প্রতিষ্ঠান জনসমক্ষে দেখা যায় না",
    en: "Not published — an incomplete or unapproved institution is not public" },
  published: { bn: "প্রকাশিত", en: "Published" },
  completed: { bn: "অনবোর্ডিং সম্পন্ন, প্রকাশের অনুমোদন বাকি",
    en: "Onboarding completed, publication approval pending" },
  inProgress: { bn: "অনবোর্ডিং চলছে", en: "Onboarding in progress" },
  eiinUnverified: { bn: "EIIN যাচাই হয়নি — দাবি মাত্র",
    en: "EIIN not verified — claim only" },
  eiinVerified: { bn: "EIIN যাচাইকৃত", en: "EIIN verified" },
  pendingAdmin: { bn: "প্রশাসকের গ্রহণ বাকি",
    en: "Waiting for the administrator to accept" },
  error: { bn: "অনবোর্ডিং তথ্য আনা যায়নি",
    en: "Onboarding information could not be loaded" },
  stepStatus: {
    done: { bn: "সম্পন্ন", en: "Done" },
    pending: { bn: "বাকি", en: "Pending" },
    pending_acceptance: { bn: "গ্রহণ বাকি", en: "Acceptance pending" },
  },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const both = (e) => ({ bn: e.bn, en: e.en });
const escapeHtml = (s) => String(s ?? "")
  .replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;",
    ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

export function screenForWizard(draft, locale = "bn") {
  if (!draft) return screenForEmpty(locale);
  const statusEntry = draft.publicationStatus === "published"
    ? L.published
    : draft.status === "completed" ? L.completed : L.inProgress;
  const eiin = draft.profile?.eiin
    ? (draft.profile.eiinStatus === "verified"
      ? L.eiinVerified : L.eiinUnverified) : null;
  return {
    state: draft.status,
    label: pick(L.title, locale), labels: both(L.title),
    onboardingId: draft.id,
    institutionName: draft.profile?.name ?? null,
    institutionNameBn: draft.profile?.nameBn ?? null,
    institutionNameEscaped: escapeHtml(draft.profile?.name ?? ""),
    type: draft.profile?.type ?? null,
    typeLabel: draft.profile
      ? pick(draft.profile.typeLabels, locale) : null,
    typeLabels: draft.profile ? both(draft.profile.typeLabels) : null,
    subdomain: draft.subdomain,
    statusLabel: pick(statusEntry, locale),
    statusLabels: both(statusEntry),
    isPublic: draft.isPublic === true,
    publicationWarning: draft.isPublic ? null
      : pick(L.notPublished, locale),
    publicationWarnings: draft.isPublic ? null : both(L.notPublished),
    eiinLabel: eiin ? pick(eiin, locale) : null,
    eiinLabels: eiin ? both(eiin) : null,
    pendingAdmin: Boolean(draft.pendingAdminAccountId),
    pendingAdminLabel: draft.pendingAdminAccountId
      ? pick(L.pendingAdmin, locale) : null,
    warnings: draft.warnings ?? [],
    progress: draft.progress,
    steps: ONBOARDING_STEPS.map((s) => ({
      step: s,
      label: pick(STEP_LABELS[s], locale),
      labels: both(STEP_LABELS[s]),
      status: draft.steps[s].status,
      statusLabel: pick(
        L.stepStatus[draft.steps[s].status] ?? L.stepStatus.pending,
        locale),
      isNext: draft.progress?.nextStep === s,
    })),
    structureCounts: draft.structure?.counts ?? null,
    websitePages: draft.website?.pages?.length ?? 0,
    minTouchTargetPx: 44,
  };
}
export function screenForMine(list, locale = "bn") {
  const items = list ?? [];
  return {
    state: items.length ? "list" : "empty",
    label: pick(items.length ? L.title : L.empty, locale),
    labels: both(items.length ? L.title : L.empty),
    total: items.length,
    items: items.map((d) => screenForWizard(d, locale)),
    minTouchTargetPx: 44,
  };
}
export function screenForEmpty(locale = "bn") {
  return { state: "empty", label: pick(L.empty, locale),
    labels: both(L.empty), total: 0, items: [],
    minTouchTargetPx: 44 };
}
export function screenForPublic(view, locale = "bn") {
  const verified = view.verificationStatus === "verified";
  const entry = verified ? L.eiinVerified : L.eiinUnverified;
  return {
    state: "published",
    label: pick(L.published, locale), labels: both(L.published),
    subdomain: view.subdomain, type: view.type,
    typeLabel: pick(view.typeLabels, locale),
    typeLabels: both(view.typeLabels),
    name: view.name, nameBn: view.nameBn,
    nameEscaped: escapeHtml(view.name),
    district: view.district, country: view.country,
    verificationStatus: view.verificationStatus,
    verificationLabel: pick(entry, locale),
    verificationLabels: both(entry),
    eiin: view.eiin,
    structureCounts: view.structureCounts,
    pages: view.pages,
    minTouchTargetPx: 44,
  };
}
export function screenForError(code, locale = "bn") {
  return { state: "error", tone: "danger",
    label: pick(L.error, locale), labels: both(L.error),
    errorCode: code, minTouchTargetPx: 44 };
}
