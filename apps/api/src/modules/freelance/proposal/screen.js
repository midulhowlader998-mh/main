import { ERROR_TEXT } from "./errors.js";

/**
 * Screen models (step 438): write / compare / accept, mobile card lists,
 * bn/en. Pure functions over service views — they add no data, so nothing
 * hidden from the screen can leak through them. No contact field exists.
 */
const TEXT = {
  bn: {
    writeTitle: "প্রস্তাব লিখুন", compareTitle: "প্রস্তাব তুলনা", acceptTitle: "বাছাই ও চুক্তি",
    empty: "এখনো কোনো প্রস্তাব নেই।", total: "মোট মূল্য", milestones: "মাইলফলক",
    delivery: "সরবরাহ পরিকল্পনা (দিন)", revisions: "সংশোধন", reputation: "সুনাম",
    reputationUnknown: "সুনামের তথ্য এখনো যুক্ত হয়নি", proof: "কাজের প্রমাণ",
    proofUnverified: "প্রমাণ যাচাই হয়নি", proofVerified: "প্রমাণ যাচাই হয়েছে",
    escrowWarning: "এসক্রোতে টাকা আটকানো নিশ্চিত না হলে বাছাই সম্পন্ন হবে না এবং কাজ শুরু হয়েছে বলা যাবে না।",
    consent: "আমি এই শর্তে চুক্তিতে সম্মত।", contactHidden: "নিয়োগের আগে বাইরের যোগাযোগের তথ্য দেখানো হয় না।",
    states: { submitted: "জমা", in_discussion: "আলোচনায়", accepted: "গৃহীত", rejected: "প্রত্যাখ্যাত", withdrawn: "প্রত্যাহৃত", expired: "মেয়াদ শেষ" },
  },
  en: {
    writeTitle: "Write a proposal", compareTitle: "Compare proposals", acceptTitle: "Accept and contract",
    empty: "No proposals yet.", total: "Total price", milestones: "Milestones",
    delivery: "Delivery plan (days)", revisions: "Revisions", reputation: "Reputation",
    reputationUnknown: "Reputation data is not connected yet", proof: "Work proof",
    proofUnverified: "Proof not verified", proofVerified: "Proof verified",
    escrowWarning: "Acceptance does not complete, and work must not be described as started, until the escrow hold is confirmed.",
    consent: "I agree to the contract on these terms.", contactHidden: "Outside contact details are not shown before hiring.",
    states: { submitted: "Submitted", in_discussion: "In discussion", accepted: "Accepted", rejected: "Rejected", withdrawn: "Withdrawn", expired: "Expired" },
  },
};
const t = (locale) => TEXT[locale === "en" ? "en" : "bn"];
const pick = (locale, bn, en) => (locale === "en" ? (en ?? bn) : (bn ?? en)) ?? null;

export function proposalWriteScreen(locale = "bn") {
  const x = t(locale);
  return {
    screen: "proposal_write", locale, title: x.writeTitle, contactNotice: x.contactHidden,
    fields: ["cover", "totalMinor", "milestones", "deliveryDays", "revisions", "proofRefs"],
    milestoneEditor: { sumMustEqualTotal: true, minItems: 1, maxItems: 20 },
  };
}

export function proposalCompareScreen(compare, locale = "bn") {
  const x = t(locale);
  const cards = (compare?.cards ?? []).map((c) => ({
    proposalId: c.proposalId, layout: "card",
    stateLabel: x.states[c.state] ?? c.state,
    rows: [
      { label: x.total, value: `${c.totalMinor} ${c.currency}` },
      { label: x.milestones, value: c.milestones.map((m) => `${pick(locale, m.titleBn, m.titleEn)}: ${m.amountMinor}`).join("; ") },
      { label: x.delivery, value: String(c.deliveryDays) },
      { label: x.revisions, value: String(c.revisions) },
      { label: x.reputation, value: c.reputation ? JSON.stringify(c.reputation) : x.reputationUnknown },
      { label: x.proof, value: c.proofStatus === "verified_by_port" ? x.proofVerified : x.proofUnverified },
    ],
  }));
  return {
    screen: "proposal_compare", locale, title: x.compareTitle, contactNotice: x.contactHidden,
    layout: "mobile_card_list", emptyState: cards.length ? null : x.empty, cards,
  };
}

export function proposalAcceptScreen(proposal, locale = "bn") {
  const x = t(locale);
  return {
    screen: "proposal_accept", locale, title: x.acceptTitle,
    summary: proposal ? {
      proposalId: proposal.id, version: proposal.version,
      total: `${proposal.totalMinor} ${proposal.currency}`,
      milestones: proposal.milestones.map((m) => ({
        title: pick(locale, m.titleBn, m.titleEn), amountMinor: m.amountMinor,
      })),
      stateLabel: x.states[proposal.state] ?? proposal.state,
    } : null,
    escrowWarning: x.escrowWarning, consentLabel: x.consent, contactNotice: x.contactHidden,
  };
}

export function proposalErrorScreen(error, locale = "bn") {
  const code = error?.code ?? "VALIDATION";
  const text = ERROR_TEXT[code] ?? ERROR_TEXT.VALIDATION;
  return { screen: "proposal_error", locale, code, message: locale === "en" ? text.en : text.bn };
}
