import { ERROR_TEXT } from "./errors.js";

/**
 * Screen models (step 443): job escrow status + ops escrow overview,
 * mobile card lists, bn/en. Pure functions over service views — they add
 * no data, so nothing hidden from the screen can leak through them. The
 * not_connected warning is part of the model: unbound escrow must never
 * read as held or released on any screen.
 */
const TEXT = {
  bn: {
    title: "এসক্রো অবস্থা", opsTitle: "পরিচালনার এসক্রো",
    empty: "এখনো কোনো এসক্রো নেই।", noDisputes: "বিরোধে আটকে থাকা এসক্রো নেই।",
    held: "আটকে থাকা (সরবরাহকারী নিশ্চিত)", released: "ছাড় পেয়েছে",
    refunded: "ফেরত গেছে", amount: "মাইলফলকের অঙ্ক", next: "পরবর্তী করণীয়",
    notConnected: "এসক্রো সরবরাহকারী যুক্ত নেই — কোনো টাকা আটকানো বা ছাড় হয়নি।",
    notRevenue: "এসক্রোর টাকা প্ল্যাটফর্মের আয় নয়।",
    totalHeld: "মোট আটকে থাকা", disputes: "বিরোধের তালিকা",
    states: {
      not_connected: "সরবরাহকারী যুক্ত নেই", created: "তৈরি", pending_funding: "টাকা আটকানোর অপেক্ষায়",
      funding_unknown: "আটকানোর ফল অজানা", held: "টাকা আটকানো আছে", delivered: "সরবরাহ হয়েছে",
      approved: "অনুমোদিত", partially_released: "আংশিক ছাড়", partially_refunded: "আংশিক ফেরত",
      partially_settled: "আংশিক মীমাংসিত", released: "ছাড় পেয়েছে", refunded: "ফেরত গেছে",
      dispute_frozen: "বিরোধে আটকানো", funding_reversed: "আটকানো টাকা ফিরে গেছে",
      reconciliation_required: "মিলকরণ প্রয়োজন", cancelled: "বাতিল",
    },
    actions: {
      fund: "টাকা আটকান", deliver: "সরবরাহ জানান", approve: "অনুমোদন দিন",
      release: "টাকা ছাড়ুন", refund: "টাকা ফেরত দিন", refund_consent: "ফেরতে সম্মতি দিন",
      dispute: "বিরোধ খুলুন", sync: "সরবরাহকারীর অবস্থা মেলান",
      dispute_resolve_propose: "বিরোধের ভাগ প্রস্তাব করুন",
      dispute_resolve_approve: "বিরোধের ভাগ অনুমোদন করুন",
    },
  },
  en: {
    title: "Escrow status", opsTitle: "Operations escrow",
    empty: "No escrow yet.", noDisputes: "No escrow is frozen in dispute.",
    held: "Held (provider-confirmed)", released: "Released",
    refunded: "Refunded", amount: "Milestone amount", next: "Next action",
    notConnected: "Escrow provider is not connected — no money is held or released.",
    notRevenue: "Escrow money is not platform revenue.",
    totalHeld: "Total held", disputes: "Disputes",
    states: {
      not_connected: "Provider not connected", created: "Created", pending_funding: "Awaiting funding",
      funding_unknown: "Funding outcome unknown", held: "Money held", delivered: "Delivered",
      approved: "Approved", partially_released: "Partially released", partially_refunded: "Partially refunded",
      partially_settled: "Partially settled", released: "Released", refunded: "Refunded",
      dispute_frozen: "Frozen in dispute", funding_reversed: "Held funding reversed",
      reconciliation_required: "Reconciliation required", cancelled: "Cancelled",
    },
    actions: {
      fund: "Fund escrow", deliver: "Mark delivered", approve: "Approve",
      release: "Release money", refund: "Refund money", refund_consent: "Consent to refund",
      dispute: "Open dispute", sync: "Sync provider status",
      dispute_resolve_propose: "Propose dispute split",
      dispute_resolve_approve: "Approve dispute split",
    },
  },
};
const t = (locale) => TEXT[locale === "en" ? "en" : "bn"];
const pick = (locale, bn, en) => (locale === "en" ? (en ?? bn) : (bn ?? en)) ?? null;

export function escrowStatusScreen(view, locale = "bn") {
  const x = t(locale);
  if (!view) {
    return { screen: "escrow_status", locale, title: x.title, emptyState: x.empty, cards: [] };
  }
  const cards = view.milestones.map((m) => ({
    milestoneId: m.id, layout: "card",
    title: pick(locale, m.titleBn, m.titleEn),
    state: m.state, stateLabel: x.states[m.state] ?? m.state,
    rows: [
      { label: x.amount, value: `${m.amountMinor} ${m.currency}` },
      { label: x.held, value: `${m.heldMinor} ${m.currency}` },
      { label: x.released, value: `${m.releasedMinor} ${m.currency}` },
      { label: x.refunded, value: `${m.refundedMinor} ${m.currency}` },
      {
        label: x.next,
        value: m.allowedActions.length
          ? m.allowedActions.map((a) => x.actions[a] ?? a).join(", ")
          : "—",
      },
    ],
    allowedActions: [...m.allowedActions],
  }));
  return {
    screen: "escrow_status", locale, title: x.title, layout: "mobile_card_list",
    escrowId: view.id, state: view.state, stateLabel: x.states[view.state] ?? view.state,
    providerStatus: view.providerStatus,
    warning: view.providerStatus === "not_connected" ? x.notConnected : null,
    notRevenueNotice: x.notRevenue,
    held: `${view.heldMinor} ${view.currency}`,
    emptyState: cards.length ? null : x.empty,
    cards,
  };
}

export function escrowOpsScreen(overview, locale = "bn") {
  const x = t(locale);
  const totals = Object.entries(overview?.byCurrency ?? {}).map(([currency, v]) => ({
    label: `${x.totalHeld} (${currency})`, value: `${v.heldMinor} ${currency}`,
    releasedMinor: v.releasedMinor, refundedMinor: v.refundedMinor,
  }));
  const disputes = (overview?.disputes ?? []).map((d) => ({
    escrowId: d.escrowId, milestoneId: d.milestoneId, layout: "card",
    stateLabel: x.states.dispute_frozen,
    rows: [{ label: x.held, value: `${d.heldMinor} ${d.currency}` }],
  }));
  return {
    screen: "escrow_ops", locale, title: x.opsTitle, layout: "mobile_card_list",
    providerStatus: overview?.providerStatus ?? "not_connected",
    warning: overview?.providerStatus === "not_connected" ? x.notConnected : null,
    notRevenueNotice: x.notRevenue,
    totals, disputesTitle: x.disputes,
    emptyState: disputes.length ? null : x.noDisputes,
    disputes,
  };
}

export function escrowErrorScreen(error, locale = "bn") {
  const code = error?.code ?? "VALIDATION";
  const text = ERROR_TEXT[code] ?? ERROR_TEXT.VALIDATION;
  return { screen: "escrow_error", locale, code, message: locale === "en" ? text.en : text.bn };
}
