// Screen models (step 203): applicant status screen + reviewer
// queue. Pure models rendering exactly what the server returned;
// bn+en labels, text status (never colour-only), touch target
// >= 44px. When no KYC provider is configured the screen says so
// honestly instead of implying automated verification exists.
const LABELS = {
  statusTitle: { bn: "পরিচয় যাচাইয়ের অবস্থা",
    en: "Identity verification status" },
  queueTitle: { bn: "যাচাইকারীর পর্যালোচনা-সারি",
    en: "Reviewer queue" },
  emptyQueue: { bn: "পর্যালোচনার অপেক্ষায় কোনো আবেদন নেই",
    en: "No cases are waiting for review" },
  error: { bn: "যাচাইয়ের তথ্য আনা যায়নি",
    en: "Verification information could not be loaded" },
  kycBlocked: {
    bn: "স্বয়ংক্রিয় KYC যাচাই এখনো চালু হয়নি — যাচাইকারীর সিদ্ধান্তই চূড়ান্ত",
    en: "Automated KYC is not configured yet; the reviewer decision is final" },
  resubmit: { bn: "সংশোধন করে আবার জমা দিন",
    en: "Correct and resubmit" },
  status: {
    submitted: { bn: "জমা হয়েছে — পর্যালোচনার অপেক্ষায়",
      en: "Submitted — waiting for review" },
    under_review: { bn: "পর্যালোচনা চলছে", en: "Under review" },
    approved: { bn: "পরিচয় যাচাই সম্পন্ন", en: "Identity verified" },
    rejected: { bn: "প্রত্যাখ্যাত — কারণ দেখুন",
      en: "Rejected — see the reason" },
    withdrawn: { bn: "আবেদন প্রত্যাহার হয়েছে", en: "Case withdrawn" },
    expired: { bn: "মেয়াদ শেষ — নতুন আবেদন করুন",
      en: "Expired — submit a new case" },
  },
  subject: {
    institution: { bn: "প্রতিষ্ঠান", en: "Institution" },
    teacher: { bn: "শিক্ষক", en: "Teacher" },
    student: { bn: "শিক্ষার্থী", en: "Student" },
    guardian: { bn: "অভিভাবক", en: "Guardian" },
    staff: { bn: "কর্মী", en: "Staff" },
  },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const both = (e) => ({ bn: e.bn, en: e.en });

export function screenForCase(view, locale = "bn") {
  return {
    kind: "identity-verification-status",
    title: pick(LABELS.statusTitle, locale),
    titleLabels: both(LABELS.statusTitle),
    subject: pick(LABELS.subject[view.subjectType], locale),
    status: view.status,
    statusLabel: pick(LABELS.status[view.status], locale),
    statusLabels: both(LABELS.status[view.status]),
    reason: view.lastDecision?.reason
      ? pick(view.lastDecision.reason, locale) : null,
    reasonLabels: view.lastDecision?.reason ?? null,
    canResubmit: view.status === "rejected",
    resubmitLabel: view.status === "rejected"
      ? pick(LABELS.resubmit, locale) : null,
    kycProviderConfigured: view.kycProviderConfigured,
    kycNotice: view.kycProviderConfigured
      ? null : pick(LABELS.kycBlocked, locale),
    documentCount: view.documents.length,
    touchTargetPx: 44,
  };
}

export function screenForQueue(queue, locale = "bn") {
  return {
    kind: "identity-verification-queue",
    title: pick(LABELS.queueTitle, locale),
    titleLabels: both(LABELS.queueTitle),
    empty: queue.cases.length === 0,
    emptyLabel: queue.cases.length === 0
      ? pick(LABELS.emptyQueue, locale) : null,
    rows: queue.cases.map((c) => ({
      id: c.id, subject: pick(LABELS.subject[c.subjectType], locale),
      statusLabel: pick(LABELS.status[c.status], locale),
      submissionCount: c.submissionCount,
      documentCount: c.documentCount,
    })),
    kycProviderConfigured: queue.kycProviderConfigured,
    kycNotice: queue.kycProviderConfigured
      ? null : pick(LABELS.kycBlocked, locale),
    touchTargetPx: 44,
  };
}

export function screenForError(code, locale = "bn") {
  return { kind: "identity-verification-error", code,
    title: pick(LABELS.error, locale), touchTargetPx: 44 };
}
