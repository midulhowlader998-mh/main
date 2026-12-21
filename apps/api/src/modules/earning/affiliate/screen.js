import { ERROR_TEXT } from "./errors.js";
/** Screen models (step 468): links / earnings / disclosure, mobile
 * cards, bn/en. Pure functions over service views; they add no data
 * and no sample earnings, so hidden data cannot leak through a screen.
 * Pending, held and finalized amounts stay separate; empty is zero. */
const TEXT = {
  bn: { linksTitle: "আমার সুপারিশ-লিংক", earningsTitle: "আমার কমিশন",
    empty: "এখনো কোনো লিংক নেই।", createFirst: "প্রথম লিংক তৈরি করুন",
    emptyEarnings: "এখনো কোনো কমিশন নেই।", clicks: "ক্লিক", conversions: "রূপান্তর",
    active: "চালু", inactive: "বন্ধ", pending: "অপেক্ষমাণ", held: "পর্যালোচনায় আটকে আছে",
    finalized: "চূড়ান্ত", reversed: "ফিরিয়ে নেওয়া", payoutEligible: "পেআউটের যোগ্য",
    disclosureLabel: "সুপারিশের প্রকাশ",
    honestNotice: "কমিশন শুধু যাচাইকৃত বিক্রি থেকে হয়; ক্লিকে অর্থ হয় না, নিজের কেনাকাটায় কমিশন হয় না।",
    states: { pending: "অপেক্ষমাণ", held_review: "পর্যালোচনায়", finalized: "চূড়ান্ত",
      partially_reversed: "আংশিক ফিরিয়ে নেওয়া", reversed: "ফিরিয়ে নেওয়া", rejected: "বাতিল" } },
  en: { linksTitle: "My referral links", earningsTitle: "My commission",
    empty: "No links yet.", createFirst: "Create your first link",
    emptyEarnings: "No commission yet.", clicks: "Clicks", conversions: "Conversions",
    active: "Active", inactive: "Disabled", pending: "Pending", held: "Held for review",
    finalized: "Finalized", reversed: "Reversed", payoutEligible: "Eligible for payout",
    disclosureLabel: "Referral disclosure",
    honestNotice: "Commission comes only from a verified sale; clicks earn nothing and your own purchases earn no commission.",
    states: { pending: "Pending", held_review: "In review", finalized: "Finalized",
      partially_reversed: "Partially reversed", reversed: "Reversed", rejected: "Rejected" } },
};
const t = (locale) => TEXT[locale === "en" ? "en" : "bn"];

export function affiliateLinksScreen(links, locale = "bn") {
  const x = t(locale); const list = links ?? [];
  return { screen: "affiliate_links", locale, title: x.linksTitle, layout: "mobile_card_list",
    honestNotice: x.honestNotice,
    emptyState: list.length ? null : { message: x.empty, action: x.createFirst },
    cards: list.map((l) => ({ linkId: l.id, layout: "card", code: l.code, productId: l.productId,
      stateLabel: l.active ? x.active : x.inactive,
      clicksLabel: `${x.clicks}: ${l.clicks}`, conversionsLabel: `${x.conversions}: ${l.conversions}`,
      disclosure: locale === "en" ? l.disclosureEn : l.disclosureBn })) };
}

export function affiliateEarningsScreen(earnings, locale = "bn") {
  const x = t(locale);
  const byCurrency = earnings?.byCurrency ?? {};
  const currencies = Object.keys(byCurrency);
  return { screen: "affiliate_earnings", locale, title: x.earningsTitle, layout: "mobile_card_list",
    honestNotice: x.honestNotice,
    emptyState: (earnings?.conversions ?? []).length ? null : { message: x.emptyEarnings },
    totals: currencies.map((currency) => ({ currency,
      pendingLabel: `${x.pending}: ${byCurrency[currency].pendingMinor}`,
      heldLabel: `${x.held}: ${byCurrency[currency].heldMinor}`,
      finalizedLabel: `${x.finalized}: ${byCurrency[currency].finalizedMinor}`,
      reversedLabel: `${x.reversed}: ${byCurrency[currency].reversedMinor}`,
      payoutEligibleLabel: `${x.payoutEligible}: ${earnings.payoutEligibleByCurrency?.[currency] ?? 0}` })),
    cards: (earnings?.conversions ?? []).map((c) => ({ conversionId: c.id, layout: "card",
      productId: c.productId, stateLabel: x.states[c.state] ?? c.state, currency: c.currency,
      netMinor: c.netMinor, commissionMinor: c.commissionMinor, reversedMinor: c.reversedMinor })) };
}

export function affiliateDisclosureScreen(disclosure, locale = "bn") {
  const x = t(locale);
  return { screen: "affiliate_disclosure", locale, title: x.disclosureLabel, layout: "mobile_card_list",
    productId: disclosure?.productId ?? null,
    disclosure: disclosure ? (locale === "en" ? disclosure.disclosureEn : disclosure.disclosureBn) : null,
    honestNotice: x.honestNotice };
}

export function affiliateErrorScreen(error, locale = "bn") {
  const code = error?.code ?? "VALIDATION"; const text = ERROR_TEXT[code] ?? ERROR_TEXT.VALIDATION;
  return { screen: "affiliate_error", locale, code, message: locale === "en" ? text.en : text.bn };
}
