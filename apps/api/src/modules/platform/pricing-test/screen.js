// ধাপ ৮০৮ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই; পর্দায় বানানো
// সংখ্যা নেই। মোবাইল-প্রথম, একটিমাত্র বাংলা|EN বদল, সৎ খালি অবস্থা,
// pending পেমেন্ট কখনো "পরিশোধিত" দেখায় না।
import { errorMessages } from "./errors.js";
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const L = {
  headline: { bn: "মূল্য পরীক্ষা", en: "Pricing test" },
  empty: { bn: "কোনো মূল্য পরীক্ষা এখনো তৈরি হয়নি।", en: "No pricing test has been created yet." },
  honest: { bn: "গ্রাহক ০, আয় ০ — এটি পরীক্ষার কাঠামো; ক্লিক বা আগ্রহ মূল্য-সাফল্য নয়, শুধু সম্পন্ন পেমেন্ট (ফেরত বাদে) গণনায় আসে।", en: "Customers 0, revenue 0 — this is test structure; clicks or interest are not price success, only settled payments net of refunds count." },
  adultOnly: { bn: "শুধু প্রাপ্তবয়স্কদের জন্য; শিশুদের লক্ষ্য করা হয় না।", en: "Adults only; children are not targeted." },
  pending: { bn: "পেমেন্ট মুলতুবি — পরিশোধিত নয়।", en: "Payment pending — not paid." },
  settled: { bn: "পেমেন্ট সম্পন্ন বলে যাচাই হয়েছে।", en: "Payment verified as settled." },
  frozen: { bn: "নতুন পরীক্ষা বন্ধ আছে; প্রত্যাহার চলবে।", en: "New tests are disabled; withdrawal still works." },
  assigned: { bn: "বণ্টিত", en: "Assigned" },
  viewed: { bn: "মূল্য দেখেছেন", en: "Viewed price" },
  abandoned: { bn: "মাঝপথে ছেড়েছেন", en: "Abandoned" },
  net: { bn: "নিট (ফেরত বাদে)", en: "Net (after refunds)" },
  yourPrice: { bn: "আপনার জন্য নির্ধারিত মূল্য", en: "Price assigned to you" },
};
const pick = (e, loc) => (loc === "en" ? e.en : e.bn);
const base = (loc) => ({ locale: loc, layout: "mobile-first", live: false,
  languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
  headline: pick(L.headline, loc),
  headlines: { bn: L.headline.bn, en: L.headline.en },
  honestLabel: pick(L.honest, loc), adultOnlyLabel: pick(L.adultOnly, loc) });

export function pricingTestScreen({ summary = null, results = null } = {},
  locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const experiments = summary?.experiments ?? [];
  return { ...base(loc),
    emptyLabel: experiments.length ? null : pick(L.empty, loc),
    writesFrozen: summary?.writesFrozen ?? false,
    frozenLabel: summary?.writesFrozen ? pick(L.frozen, loc) : null,
    paymentPortBound: summary?.paymentPortBound ?? false,
    rows: experiments.map((e) => ({
      experimentRef: e.experimentRef, packageRef: escapeHtml(e.packageRef),
      status: e.status, currency: e.currency,
      hypothesis: escapeHtml(e.hypothesis[loc]),
      variants: e.variants.map((v) => ({ key: v.key,
        label: escapeHtml(v.label[loc]), priceMinor: v.priceMinor,
        priceLabel: v.priceLabels[loc], weightBps: v.weightBps })),
      decision: e.decision ? { outcome: e.decision.outcome,
        chosenVariantKey: e.decision.chosenVariantKey,
        rationale: escapeHtml(e.decision.rationale[loc]) } : null })),
    results: results ? {
      experimentRef: results.experimentRef, proven: results.proven,
      labels: { assigned: pick(L.assigned, loc),
        viewed: pick(L.viewed, loc), abandoned: pick(L.abandoned, loc),
        net: pick(L.net, loc) },
      variants: results.variants.map((r) => ({ ...r,
        priceLabel: r.priceLabels[loc] })),
      totals: results.totals } : null,
    summary };
}
export function pricingTestBuyerScreen({ quote = null, payment = null } = {},
  locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return { ...base(loc),
    emptyLabel: quote ? null : pick(L.empty, loc),
    quote: quote ? { experimentRef: quote.experimentRef,
      packageRef: escapeHtml(quote.packageRef), status: quote.status,
      priceMinor: quote.priceMinor, currency: quote.currency,
      yourPriceLabel: pick(L.yourPrice, loc),
      priceLabel: quote.priceLabels[loc],
      disclosure: quote.disclosure[loc],
      disclosures: quote.disclosure } : null,
    payment: payment ? { paymentRef: payment.paymentRef,
      status: payment.status, paid: payment.paid,
      priceLabel: payment.priceLabels[loc],
      statusLabel: pick(payment.paid ? L.settled : L.pending, loc) }
      : null };
}
export function pricingTestErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const messages = errorMessages(code);
  return { ...base(loc), state: "error", code,
    message: pick(messages, loc), messages };
}
