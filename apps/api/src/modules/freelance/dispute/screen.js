import { ERROR_TEXT } from "./errors.js";

/**
 * Screen models (step 448): party view, decider review (contract, both
 * statements and evidence side by side), decision view — mobile cards,
 * bn/en. Pure functions over service views, which are already
 * privacy-filtered per viewer, so a screen can never widen access.
 * decider_only evidence of the other party renders as redacted metadata.
 */
const TEXT = {
  bn: {
    partyTitle: "বিরোধ", reviewTitle: "মধ্যস্থতাকারীর পর্যালোচনা", decisionTitle: "সিদ্ধান্ত",
    empty: "এখনো কোনো বিরোধ নেই।", escrow: "আটকানো এসক্রো", reason: "কারণ",
    evidence: "প্রমাণ", redacted: "গোপন প্রমাণ (শুধু সিদ্ধান্তদাতা দেখেন)",
    quarantined: "ফাইল যাচাইয়ের অপেক্ষায় — এখনো নিরাপদ বলা যায় না",
    refund: "ক্রেতাকে ফেরত", release: "ফ্রিল্যান্সারকে ছাড়", fee: "ফি", feePayer: "ফি দেবেন",
    rationale: "সিদ্ধান্তের কারণ", notExecuted: "টাকা এখনো সরানো হয়নি।",
    executed: "টাকা ভাগ কার্যকর হয়েছে।", appeal: "আপিলের পথ খোলা আছে কার্যকর হওয়ার আগে।",
    uploadHint: "মোবাইল থেকে প্রমাণ যোগ করুন; পাসওয়ার্ড বা গোপন কোড প্রমাণে দেবেন না।",
    states: {
      awaiting_response: "সাড়ার অপেক্ষায়", evidence_open: "প্রমাণ জমা চলছে",
      under_review: "পর্যালোচনায়", decided_pending_execution: "সিদ্ধান্ত হয়েছে, কার্যকর বাকি",
      executed: "কার্যকর হয়েছে", appealed: "আপিলে",
      withdrawal_pending_unfreeze: "প্রত্যাহার অপেক্ষমাণ", withdrawn: "প্রত্যাহৃত",
    },
    reasons: {
      non_delivery: "সরবরাহ হয়নি", quality: "মানের সমস্যা",
      partial_delivery: "আংশিক সরবরাহ", refund_request: "ফেরতের আবেদন",
      scope_disagreement: "কাজের পরিধি নিয়ে মতবিরোধ", other: "অন্যান্য",
    },
  },
  en: {
    partyTitle: "Dispute", reviewTitle: "Mediator review", decisionTitle: "Decision",
    empty: "No disputes yet.", escrow: "Frozen escrow", reason: "Reason",
    evidence: "Evidence", redacted: "Private evidence (decider only)",
    quarantined: "File awaiting safety scan — not yet shown as safe",
    refund: "Refund to buyer", release: "Release to freelancer", fee: "Fee", feePayer: "Fee paid by",
    rationale: "Decision rationale", notExecuted: "No money has moved yet.",
    executed: "The split has been executed.", appeal: "Appeal is open before execution.",
    uploadHint: "Add evidence from mobile; never put passwords or secret codes in evidence.",
    states: {
      awaiting_response: "Awaiting response", evidence_open: "Evidence open",
      under_review: "Under review", decided_pending_execution: "Decided, execution pending",
      executed: "Executed", appealed: "Appealed",
      withdrawal_pending_unfreeze: "Withdrawal pending", withdrawn: "Withdrawn",
    },
    reasons: {
      non_delivery: "Non-delivery", quality: "Quality problem",
      partial_delivery: "Partial delivery", refund_request: "Refund request",
      scope_disagreement: "Scope disagreement", other: "Other",
    },
  },
};
const t = (locale) => TEXT[locale === "en" ? "en" : "bn"];
const pick = (locale, bn, en) => (locale === "en" ? (en ?? bn) : (bn ?? en)) ?? null;

function evidenceCards(dispute, locale) {
  const x = t(locale);
  return (dispute?.evidence ?? []).map((e) => ({
    evidenceId: e.id, layout: "card", kind: e.kind, submittedBy: e.submittedBy,
    body: e.contentRedacted ? x.redacted
      : pick(locale, e.statementBn, e.statementEn)
        ?? (e.scanStatus === "quarantined_unscanned" ? x.quarantined : e.kind),
    scanStatus: e.scanStatus,
  }));
}

export function disputePartyScreen(dispute, locale = "bn") {
  const x = t(locale);
  if (!dispute) {
    return { screen: "dispute_party", locale, title: x.partyTitle, emptyState: x.empty, cards: [] };
  }
  return {
    screen: "dispute_party", locale, title: x.partyTitle, layout: "mobile_card_list",
    disputeId: dispute.id, stateLabel: x.states[dispute.state] ?? dispute.state,
    rows: [
      { label: x.reason, value: x.reasons[dispute.reasonCode] ?? dispute.reasonCode },
      { label: x.escrow, value: `${dispute.escrowHeldMinor} ${dispute.currency}` },
    ],
    evidenceTitle: x.evidence, evidence: evidenceCards(dispute, locale),
    uploadHint: x.uploadHint,
    decision: dispute.decision ? disputeDecisionScreen(dispute, locale) : null,
  };
}

export function disputeReviewScreen(dispute, locale = "bn") {
  const x = t(locale);
  if (!dispute) {
    return { screen: "dispute_review", locale, title: x.reviewTitle, emptyState: x.empty, columns: [] };
  }
  const byParty = (id) => evidenceCards(dispute, locale).filter((c) => c.submittedBy === id);
  return {
    screen: "dispute_review", locale, title: x.reviewTitle, layout: "side_by_side",
    disputeId: dispute.id, contractId: dispute.contractId,
    stateLabel: x.states[dispute.state] ?? dispute.state,
    escrow: `${dispute.escrowHeldMinor} ${dispute.currency}`,
    milestones: (dispute.milestones ?? []).map((m) => ({
      milestoneId: m.id, amountMinor: m.amountMinor ?? null,
      title: pick(locale, m.titleBn, m.titleEn),
    })),
    columns: [
      { partyId: dispute.buyerId, role: "buyer", evidence: byParty(dispute.buyerId) },
      { partyId: dispute.freelancerId, role: "freelancer", evidence: byParty(dispute.freelancerId) },
    ],
  };
}

export function disputeDecisionScreen(dispute, locale = "bn") {
  const x = t(locale);
  const dec = dispute?.decision;
  if (!dec) {
    return { screen: "dispute_decision", locale, title: x.decisionTitle, emptyState: x.empty, rows: [] };
  }
  return {
    screen: "dispute_decision", locale, title: x.decisionTitle,
    outcome: dec.outcome,
    rows: [
      { label: x.refund, value: `${dec.buyerRefundMinor} ${dec.currency}` },
      { label: x.release, value: `${dec.freelancerReleaseMinor} ${dec.currency}` },
      { label: x.fee, value: `${dec.feeMinor} ${dec.currency}` },
      { label: x.feePayer, value: dec.feePayer },
      { label: x.rationale, value: pick(locale, dec.rationaleBn, dec.rationaleEn) },
    ],
    executionNotice: dispute.state === "executed" ? x.executed : x.notExecuted,
    appealNotice: dispute.state === "decided_pending_execution" && !dec.final ? x.appeal : null,
  };
}

export function disputeErrorScreen(error, locale = "bn") {
  const code = error?.code ?? "VALIDATION";
  const text = ERROR_TEXT[code] ?? ERROR_TEXT.VALIDATION;
  return { screen: "dispute_error", locale, code, message: locale === "en" ? text.en : text.bn };
}
