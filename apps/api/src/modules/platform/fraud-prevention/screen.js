// Screen models (step 513): the subject sees only the extra step and
// the appeal path -- never scores, weights, thresholds or signal
// detail. The reviewer queue shows reason codes and buckets, still no
// raw subject identity. Pure models, bn+en labels both carried, text
// label (never colour-only), touch target >= 44px, mobile-first.
const LABELS = {
  challengeTitle: { bn: "আরেকটি যাচাই দরকার", en: "One more check is needed" },
  challengeBody: {
    bn: "নিরাপত্তার জন্য এই কাজের আগে অতিরিক্ত যাচাই সম্পন্ন করুন। এটি কোনো শাস্তি নয়।",
    en: "Please complete an extra check before this action. This is not a punishment." },
  holdTitle: { bn: "পর্যালোচনা চলছে", en: "Under review" },
  holdBody: {
    bn: "এই কাজটি পর্যালোচনার জন্য রাখা হয়েছে। সিদ্ধান্তের বিরুদ্ধে আপিল করা যাবে।",
    en: "This action is held for review. You can appeal the decision." },
  releasedTitle: { bn: "যাচাই সম্পন্ন", en: "Check complete" },
  releasedBody: { bn: "আপনি এখন এগিয়ে যেতে পারেন।",
    en: "You can continue now." },
  appeal: { bn: "আপিল করুন", en: "Appeal" },
  queueTitle: { bn: "ঝুঁকি পর্যালোচনার তালিকা", en: "Risk review queue" },
  queueEmpty: { bn: "পর্যালোচনার জন্য কিছু নেই",
    en: "Nothing waiting for review" },
  release: { bn: "মুক্তি দিন", en: "Release" },
  uphold: { bn: "বহাল রাখুন", en: "Uphold hold" },
  escalate: { bn: "বিশেষজ্ঞের কাছে পাঠান", en: "Escalate" },
  reason: { bn: "কারণ", en: "Reason" },
  status: { bn: "অবস্থা", en: "Status" },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const both = (e, locale) => ({ label: pick(e, locale), labels: { bn: e.bn, en: e.en } });

export function screenForSubject(view, locale = "bn") {
  const held = ["pending_review", "upheld_hold", "escalated", "appeal_upheld"]
    .includes(view.status);
  const title = view.status === "challenge_required" ? LABELS.challengeTitle
    : held ? LABELS.holdTitle : LABELS.releasedTitle;
  const body = view.status === "challenge_required" ? LABELS.challengeBody
    : held ? LABELS.holdBody : LABELS.releasedBody;
  return {
    state: view.status, layout: "mobile_first_single_column",
    ...both(title, locale), body: both(body, locale),
    statusLabel: both(LABELS.status, locale),
    appealAvailable: view.appealAvailable === true,
    appealAction: view.appealAvailable ? both(LABELS.appeal, locale) : null,
    minTouchTargetPx: 44,
  };
}

export function screenForQueue({ items = [] } = {}, locale = "bn") {
  return {
    state: items.length ? "queue" : "empty",
    layout: "mobile_first_single_column",
    ...both(LABELS.queueTitle, locale),
    emptyLabel: items.length ? null : both(LABELS.queueEmpty, locale),
    fields: { reason: both(LABELS.reason, locale),
      status: both(LABELS.status, locale) },
    actions: { release: both(LABELS.release, locale),
      uphold: both(LABELS.uphold, locale),
      escalate: both(LABELS.escalate, locale) },
    items: items.map((r) => ({
      assessmentId: r.assessmentId, status: r.status,
      actionType: r.actionType, reasonCodes: [...r.reasonCodes],
      appealOpen: r.appeal?.status === "open",
    })),
    count: items.length, minTouchTargetPx: 44,
  };
}
