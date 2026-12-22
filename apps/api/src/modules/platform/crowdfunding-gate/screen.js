// ধাপ ৯৮৩ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই দেখায়। একটিমাত্র
// বাংলা|EN নিয়ন্ত্রণ, মোবাইল-প্রথম কার্ড। বন্ধ দরজাকে খোলা,
// pending যাচাইকে আইনসম্মত বা আগ্রহকে অর্থ বলে দেখানো হয় না;
// ফেরতের নিয়ম বন্ধ অবস্থাতেও দেখা যায়।
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const LABELS = {
  headline: { bn: "ক্রাউডফান্ডিং আইনি দরজা", en: "Crowdfunding legal gate" },
  closed: { bn: "দরজা বন্ধ — ক্রাউডফান্ডিং চালু নয়, অর্থ দেওয়ার কোনো পথ নেই", en: "Gate closed — crowdfunding is not launched and there is no way to give money" },
  open: { bn: "দরজা খোলার সিদ্ধান্ত কার্যকর — এই মডিউলে অর্থ নেওয়া হয় না", en: "Gate-opening decision in effect — this module does not take money" },
  empty: { bn: "এখনো কোনো আইনি পর্যালোচনা জমা পড়েনি; দরজা বন্ধ।", en: "No legal review has been submitted yet; the gate is closed." },
  legalPending: { bn: "আইনি/লাইসেন্স যাচাই অপেক্ষমাণ; আইনসম্মতির কোনো দাবি নয়, এটি আইনি পরামর্শও নয়।", en: "Legal/licence verification is pending; no claim of lawfulness is made and this is not legal advice." },
  paymentPending: { bn: "অর্থ ধরে রাখা ও ফেরতের পেমেন্ট ব্যবস্থা সংযুক্ত/প্রস্তুত নয়; কোনো অর্থ নড়েনি।", en: "The escrow and refund payment arrangement is not connected/ready; no money has moved." },
  interest: { bn: "শুধু আগ্রহ জানানো যায়; আগ্রহ মানেই অর্থ নয়, বিপণনের জন্য ব্যবহার হবে না।", en: "You may only register interest; interest is not money and will not be used for marketing." },
  refundRules: { bn: "অর্থ ধরে রাখা ও ফেরতের নিয়ম", en: "Escrow and refund rules" },
  frozen: { bn: "নতুন পর্যালোচনা, শর্ত-পূরণ, দরজা খোলা ও আগ্রহ বন্ধ; প্রত্যাহার, স্থগিত ও দরজা বন্ধের সিদ্ধান্ত চলবে।", en: "New reviews, condition marking, gate opening and interest are disabled; withdrawing, suspending and closing decisions still work." },
  pending: { bn: "অপেক্ষমাণ", en: "Pending" },
  unmet: { bn: "অপূর্ণ", en: "Unmet" },
  met: { bn: "পূরণ", en: "Met" },
  expired: { bn: "প্রমাণ মেয়াদোত্তীর্ণ", en: "Evidence expired" },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const toggle = (loc) => ({ options: ["bn", "en"], selected: loc, count: 1 });

export function crowdfundingGateScreen(data, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const gate = data?.gate ?? {};
  const review = gate.review ?? null;
  const conditionCards = (gate.conditions ?? []).map((c) => ({
    key: c.key,
    description: escapeHtml(loc === "en" ? c.descriptionEn : c.descriptionBn),
    descriptionBn: c.descriptionBn, descriptionEn: c.descriptionEn,
    derived: c.derived, metStatus: c.metStatus,
    metLabel: pick(LABELS[c.metStatus] ?? LABELS.pending, loc),
  }));
  return {
    state: review ? "results" : "empty",
    locale: loc, languageToggle: toggle(loc),
    headline: pick(LABELS.headline, loc),
    headlines: { bn: LABELS.headline.bn, en: LABELS.headline.en },
    role: data?.role ?? "member",
    gateState: gate.gateState ?? "closed",
    gateOpen: gate.gateOpen === true,
    gateLabel: pick(gate.gateOpen ? LABELS.open : LABELS.closed, loc),
    reasons: gate.reasons ?? [],
    unmetConditions: gate.unmetConditions ?? [],
    closedMessage: gate.gateOpen ? null
      : (loc === "en" ? gate.closedMessageEn : gate.closedMessageBn),
    emptyLabel: review ? null : pick(LABELS.empty, loc),
    review: review ? {
      reviewId: review.reviewId,
      title: escapeHtml(loc === "en" ? review.titleEn : review.titleBn),
      titleBn: review.titleBn, titleEn: review.titleEn,
      jurisdictionLabel: review.jurisdictionLabel,
      status: review.status, conclusionCode: review.conclusionCode,
      paymentStatus: review.paymentStatus,
      escrowRules: escapeHtml(loc === "en"
        ? review.escrowRulesEn : review.escrowRulesBn),
      refundRules: escapeHtml(loc === "en"
        ? review.refundRulesEn : review.refundRulesBn),
      refundRulesLabel: pick(LABELS.refundRules, loc),
      decisions: review.decisions ?? [],
    } : null,
    conditionCards,
    legalVerificationStatus: gate.legalVerificationStatus
      ?? "pending_legal_verification",
    legalLabel: gate.legalVerificationStatus === "verified"
      ? null : pick(LABELS.legalPending, loc),
    paymentReadinessStatus: gate.paymentReadinessStatus
      ?? "pending_payment_readiness",
    paymentLabel: gate.paymentReadinessStatus === "ready"
      ? null : pick(LABELS.paymentPending, loc),
    interestLabel: pick(LABELS.interest, loc),
    moneyCollectionEnabled: gate.moneyCollectionEnabled === true,
    moneyCollectionInModule: false,
    fundsCollected: false, fundsMoved: false,
    crowdfundingLaunched: false,
    legalAdvice: false, lawfulnessClaimed: false,
    legalPortBound: data?.legalPortBound ?? false,
    paymentPortBound: data?.paymentPortBound ?? false,
    writesFrozen: data?.writesFrozen ?? false,
    frozenLabel: data?.writesFrozen ? pick(LABELS.frozen, loc) : null,
    auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44,
    live: false,
  };
}
export function crowdfundingGateErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    state: "error", locale: loc, code, conditionCards: [],
    gateState: "closed", gateOpen: false,
    moneyCollectionEnabled: false, fundsCollected: false,
    legalAdvice: false, lawfulnessClaimed: false,
    languageToggle: toggle(loc),
    auditChain: false, layout: "mobile_first_cards",
    minTouchTargetPx: 44, live: false,
  };
}
