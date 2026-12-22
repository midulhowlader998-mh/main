// ধাপ ৮৩৩ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই দেখায়। একটিমাত্র
// বাংলা|EN নিয়ন্ত্রণ, মোবাইল-প্রথম কার্ড। পোর্ট অসংযুক্ত থাকলে
// "মোছা হয়নি" স্পষ্ট; আইনি ব্যতিক্রম লুকানো নয়; সময়-প্রতিশ্রুতি
// পর্দায়ও নেই।
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const LABELS = {
  headline: { bn: "আমার তথ্য মোছা", en: "Delete my data" },
  pending_confirmation: { bn: "নিশ্চিতকরণ বাকি — এখনো কিছু মোছা হয়নি", en: "Awaiting confirmation — nothing deleted yet" },
  pending_approval: { bn: "কর্মীর অনুমোদন বাকি — এখনো কিছু মোছা হয়নি", en: "Awaiting staff approval — nothing deleted yet" },
  pending_execution: { bn: "কার্যকর হওয়া বাকি — এখনো মোছা হয়নি", en: "Pending execution — not deleted yet" },
  executing: { bn: "মোছা চলছে — প্রমাণ ছাড়া সম্পন্ন নয়", en: "Deletion in progress — not complete without proof" },
  partially_deleted: { bn: "আংশিক মোছা প্রমাণিত — বাকি অংশ মোছা হয়নি", en: "Partially deleted with proof — the rest is not deleted" },
  execution_failed: { bn: "মোছা ব্যর্থ — তথ্য মোছা হয়নি", en: "Deletion failed — data not deleted" },
  blocked_legal: { bn: "আইনি সংরক্ষণে আটকানো — কারণ নিচে আছে", en: "Blocked by legal retention — reason below" },
  completed: { bn: "মোছা প্রমাণিত ও সনদ জারি", en: "Deletion proven and certificate issued" },
  completed_with_exceptions: { bn: "আইনি ব্যতিক্রমসহ সম্পন্ন — সব মোছা হয়নি, ব্যতিক্রম নিচে", en: "Completed with legal exceptions — not everything deleted, see exceptions" },
  withdrawn: { bn: "অনুরোধ প্রত্যাহার করা — কিছু মোছা হয়নি", en: "Request withdrawn — nothing deleted" },
  empty: { bn: "এখনো মোছার অনুরোধ নেই। অনুরোধ মানেই মোছা নয়; প্রমাণ ছাড়া মোছা বলা হবে না।", en: "No deletion request yet. A request is not deletion; nothing is called deleted without proof." },
  warning: { bn: "সতর্কতা: মোছা অপরিবর্তনীয় হতে পারে। পরিণতি বুঝে নির্দিষ্ট বাক্যে নিশ্চিত করতে হবে, তারপর ভিন্ন কর্মীর অনুমোদন লাগবে।", en: "Warning: deletion may be irreversible. You must confirm with the exact phrase, then a different staff member must approve." },
  portUnbound: { bn: "আসল মোছার ব্যবস্থা সংযুক্ত নয়; অনুরোধ অপেক্ষমাণ থাকবে, তথ্য মোছা হয়নি।", en: "The real deletion system is not connected; the request stays pending and data is not deleted." },
  frozen: { bn: "নতুন অনুরোধ ও মোছা বন্ধ আছে; অনুরোধ প্রত্যাহার তবু চলবে।", en: "New requests and deletion are disabled; withdrawing a request still works." },
  noTimePromise: { bn: "সম্পন্নের সময় নিয়ে কোনো প্রতিশ্রুতি দেওয়া হয় না।", en: "No promise is made about when this will complete." },
  exceptions: { bn: "আইনি সংরক্ষণে যা থাকল ও কেন থাকল", en: "What is retained for legal reasons and why" },
  certificate: { bn: "মোছার সনদ", en: "Deletion certificate" },
  noCertificate: { bn: "সনদ এখনো নেই", en: "No certificate yet" },
  steps: { bn: "ধাপভিত্তিক অবস্থা", en: "Step-by-step status" },
};
const STEP_LABELS = {
  pending: { bn: "বাকি — মোছা হয়নি", en: "Pending — not deleted" },
  deleted_proven: { bn: "মোছা প্রমাণিত", en: "Deleted with proof" },
  retained_legal: { bn: "আইনি কারণে সংরক্ষিত — মোছা হয়নি", en: "Retained for legal reasons — not deleted" },
  failed: { bn: "ব্যর্থ — মোছা হয়নি", en: "Failed — not deleted" },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const toggle = (loc) => ({ options: ["bn", "en"], selected: loc, count: 1 });

export function dataDeletionScreen(data, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const req = data?.request ?? null;
  return {
    state: req ? "results" : "empty",
    locale: loc, languageToggle: toggle(loc),
    headline: pick(LABELS.headline, loc),
    headlines: { bn: LABELS.headline.bn, en: LABELS.headline.en },
    role: data?.role ?? "member",
    emptyLabel: req ? null : pick(LABELS.empty, loc),
    warningLabel: pick(LABELS.warning, loc),
    noTimePromiseLabel: pick(LABELS.noTimePromise, loc),
    completionTimePromise: null,
    requestCards: (data?.requests ?? []).map((r) => ({
      requestId: r.requestId, status: r.status,
      statusLabel: pick(LABELS[r.status] ?? LABELS.pending_execution, loc),
      deletionClaim: r.deletionClaim,
      accountDeletionProven: r.accountDeletionProven,
      counts: r.counts, selected: req?.requestId === r.requestId,
    })),
    status: req?.status ?? null,
    statusLabel: req
      ? pick(LABELS[req.status] ?? LABELS.pending_execution, loc) : null,
    deletionClaim: req?.deletionClaim ?? "not_deleted",
    accountDeletionProven: req?.accountDeletionProven ?? false,
    counts: req?.counts ?? null,
    stepsLabel: pick(LABELS.steps, loc),
    stepCards: (req?.steps ?? []).map((s) => ({
      category: s.category, status: s.status,
      statusLabel: pick(STEP_LABELS[s.status] ?? STEP_LABELS.pending, loc),
      failureReason: s.failureReason ?? null,
    })),
    exceptionsLabel: pick(LABELS.exceptions, loc),
    exceptionCards: (req?.exceptions ?? []).map((e) => ({
      category: e.category, reasonCode: e.reasonCode,
      explanation: escapeHtml(
        loc === "en" ? e.explanationEn : e.explanationBn),
    })),
    blockedLabel: req?.blocked ? escapeHtml(
      loc === "en" ? req.blocked.explanationEn
        : req.blocked.explanationBn) : null,
    certificateLabel: pick(req?.certificate
      ? LABELS.certificate : LABELS.noCertificate, loc),
    certificateRef: req?.certificate?.certificateRef ?? null,
    executorBound: data?.executorBound ?? false,
    portLabel: data?.executorBound
      ? null : pick(LABELS.portUnbound, loc),
    writesFrozen: data?.writesFrozen ?? false,
    frozenLabel: data?.writesFrozen ? pick(LABELS.frozen, loc) : null,
    auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44,
    live: false,
  };
}

export function dataDeletionErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    state: "error", locale: loc, code, requestCards: [],
    stepCards: [], exceptionCards: [],
    languageToggle: toggle(loc), auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44, live: false,
  };
}
