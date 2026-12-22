// ধাপ ৯৭৩ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই দেখায়। একটিমাত্র
// বাংলা|EN নিয়ন্ত্রণ, মোবাইল-প্রথম কার্ড। scan পোর্ট অসংযুক্ত
// থাকলে অযাচাইকৃত অবস্থা স্পষ্ট; বাজার-যোগ্যতা কেবল অনুমোদনের
// পর; সময়ের প্রতিশ্রুতি পর্দায় নেই।
const LABELS = {
  headline: { bn: "ছাঁচ যাচাই", en: "Template verification" },
  submitted: { bn: "জমা হয়েছে — যাচাই বাকি", en: "Submitted — verification outstanding" },
  unverified: { bn: "অযাচাইকৃত — যাচাই সম্পন্ন হয়নি", en: "Unverified — verification did not complete" },
  validation_failed: { bn: "যাচাই ব্যর্থ — সংশোধন করুন", en: "Verification failed — please fix and resubmit" },
  awaiting_review: { bn: "যাচাই পাস — পর্যালোচনার অপেক্ষায়", en: "Verification passed — awaiting review" },
  approved: { bn: "অনুমোদিত — বাজারে তালিকার যোগ্য", en: "Approved — eligible for marketplace listing" },
  rejected: { bn: "প্রত্যাখ্যাত", en: "Rejected" },
  withdrawn: { bn: "প্রত্যাহার করা (নিজে)", en: "Withdrawn" },
  revoked: { bn: "অনুমোদন প্রত্যাহার করা", en: "Approval revoked" },
  not_run: { bn: "যাচাই চলেনি", en: "Not run" },
  passed: { bn: "পাস", en: "Passed" },
  failed: { bn: "ব্যর্থ", en: "Failed" },
  blocking: { bn: "আটকানো সমস্যা", en: "Blocking issue" },
  warning: { bn: "সতর্কতা", en: "Warning" },
  empty: { bn: "এখনো কোনো ছাঁচ জমা হয়নি।", en: "No template has been submitted yet." },
  submissions: { bn: "আমার জমা", en: "My submissions" },
  reviewQueue: { bn: "পর্যালোচনার সারি", en: "Review queue" },
  report: { bn: "যাচাই প্রতিবেদন", en: "Verification report" },
  findings: { bn: "সমস্যা ও কারণ", en: "Issues and reasons" },
  noFindings: { bn: "কোনো সমস্যা পাওয়া যায়নি।", en: "No issues were found." },
  submit: { bn: "ছাঁচ জমা দিন", en: "Submit template" },
  validate: { bn: "যাচাই চালান", en: "Run verification" },
  approve: { bn: "অনুমোদন করুন", en: "Approve" },
  reject: { bn: "প্রত্যাখ্যান করুন", en: "Reject" },
  withdraw: { bn: "জমা প্রত্যাহার করুন", en: "Withdraw submission" },
  revoke: { bn: "অনুমোদন প্রত্যাহার করুন", en: "Revoke approval" },
  resubmit: { bn: "সংশোধন করে নতুন সংস্করণ জমা দিন", en: "Fix and submit a new version" },
  eligible: { bn: "বাজারে তালিকার যোগ্য", en: "Eligible for marketplace listing" },
  notEligible: { bn: "বাজারে তালিকার যোগ্য নয়", en: "Not eligible for marketplace listing" },
  scanUnbound: { bn: "যাচাইয়ের ব্যবস্থা সংযুক্ত নয়; ফল অযাচাইকৃত বলেই দেখানো হয়, পাস নয়।", en: "Verification is not connected; results are shown as unverified, never as passed." },
  frozen: { bn: "ছাঁচ জমা, যাচাই ও অনুমোদন বন্ধ; প্রত্যাখ্যান ও প্রত্যাহার চলবে।", en: "Submission, verification and approval are disabled; rejection and revoking still work." },
  safeNote: { bn: "যাচাই ও পর্যালোচনা ছাড়া ছাঁচ বাজারে ওঠে না; অন্যের নকশা নকল করা ছাঁচ পাস হয় না।", en: "No template reaches the marketplace without verification and review; copied designs do not pass." },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const toggle = (loc) => ({ options: ["bn", "en"], selected: loc, count: 1 });
const card = (s, loc, data) => ({
  submissionId: s.submissionId, name: s.name,
  versionLabel: s.versionLabel, status: s.status,
  statusLabel: pick(LABELS[s.status] ?? LABELS.submitted, loc),
  verificationState: s.verificationState,
  verificationLabel: pick(LABELS[s.verificationState]
    ?? LABELS.not_run, loc),
  marketplaceEligible: s.marketplaceEligible,
  eligibilityLabel: pick(s.marketplaceEligible
    ? LABELS.eligible : LABELS.notEligible, loc),
  runCount: s.runCount, blockingFindingCount: s.blockingFindingCount,
  canValidate: !data?.isStaff && !data?.writesFrozen
    && ["submitted", "unverified", "validation_failed",
      "awaiting_review"].includes(s.status),
  validateLabel: pick(LABELS.validate, loc),
  canWithdraw: !data?.isStaff
    && ["submitted", "unverified", "validation_failed",
      "awaiting_review"].includes(s.status),
  withdrawLabel: pick(LABELS.withdraw, loc),
  canDecide: data?.isStaff === true
    && ["submitted", "unverified", "validation_failed",
      "awaiting_review"].includes(s.status),
  approveLabel: pick(LABELS.approve, loc),
  rejectLabel: pick(LABELS.reject, loc),
  canRevoke: data?.role === "super_admin" && data?.isStaff === true
    && s.status === "approved",
  revokeLabel: pick(LABELS.revoke, loc),
});

export function templateVerificationScreen(data, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const submissions = data?.submissions ?? [];
  const queue = data?.queue ?? [];
  const selected = data?.selected ?? null;
  const run = selected?.latestRun ?? null;
  return {
    state: submissions.length || queue.length ? "results" : "empty",
    locale: loc, languageToggle: toggle(loc),
    headline: pick(LABELS.headline, loc),
    headlines: { bn: LABELS.headline.bn, en: LABELS.headline.en },
    role: data?.role ?? "member",
    emptyLabel: submissions.length || queue.length
      ? null : pick(LABELS.empty, loc),
    submissionsLabel: pick(LABELS.submissions, loc),
    submissionCards: submissions.map((s) => card(s, loc, data)),
    reviewQueueLabel: data?.isStaff
      ? pick(LABELS.reviewQueue, loc) : null,
    reviewQueue: data?.isStaff
      ? queue.map((s) => card(s, loc, data)) : [],
    canSubmit: !data?.isStaff && !data?.writesFrozen
      && ["member", "tenant_admin"].includes(data?.role),
    submitLabel: pick(LABELS.submit, loc),
    reportLabel: selected ? pick(LABELS.report, loc) : null,
    selected: selected ? {
      ...card(selected, loc, data),
      designOrigin: selected.designOrigin,
      originalDesign: selected.originalDesign,
      declaredPermissions: selected.declaredPermissions
        .map((p) => p.permissionKey),
      detectedPermissions: selected.detectedPermissions,
      declaredExternalHosts: selected.declaredExternalHosts,
      detectedExternalHosts: selected.detectedExternalHosts,
      pendingReason: run?.pendingReason ?? null,
      findingsLabel: pick(LABELS.findings, loc),
      findings: (run?.findings ?? []).map((f) => ({
        code: f.code, severity: f.severity,
        severityLabel: pick(LABELS[f.severity] ?? LABELS.warning, loc),
        path: f.path, message: pick(f.messages, loc),
      })),
      noFindingsLabel: run && run.findings.length === 0
        ? pick(LABELS.noFindings, loc) : null,
      decisions: selected.decisions,
      canResubmit: selected.canResubmit === true
        && !data?.writesFrozen,
      resubmitLabel: pick(LABELS.resubmit, loc),
    } : null,
    selectedSubmissionId: selected?.submissionId ?? null,
    safeNote: pick(LABELS.safeNote, loc),
    scanBound: data?.scanBound === true,
    scanLabel: data?.scanBound ? null : pick(LABELS.scanUnbound, loc),
    writesFrozen: data?.writesFrozen ?? false,
    frozenLabel: data?.writesFrozen ? pick(LABELS.frozen, loc) : null,
    auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44,
    live: false,
  };
}

export function templateVerificationErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    state: "error", locale: loc, code,
    submissionCards: [], reviewQueue: [], selected: null,
    languageToggle: toggle(loc), auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44, live: false,
  };
}
