// Earning-ledger screens (step 418): summary and entry list share one
// renderer over the service's role-scoped view. bn/en with locale
// number formatting, status as text (never colour alone), honest
// empty state with a real zero — no sample amount is ever rendered.
// Held money is labelled held, never presented as available earnings.
const esc = (s) => String(s ?? "").replace(/[&<>\"]/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

// Minor units -> grouped major with two fraction digits, locale
// digits for bn. Integer arithmetic only; sign preserved (an owed
// balance shows as negative available, never hidden).
export function formatMinor(minor, locale = "bn") {
  const sign = minor < 0 ? "-" : "";
  const abs = Math.abs(minor);
  const major = Math.floor(abs / 100);
  const fraction = String(abs % 100).padStart(2, "0");
  const grouped = new Intl.NumberFormat(
    locale === "en" ? "en-US" : "bn-BD").format(major);
  const frac = locale === "en" ? fraction
    : fraction.replace(/\d/g, (d) => "০১২৩৪৫৬৭৮৯"[Number(d)]);
  return `${sign}${grouped}.${frac}`;
}

const L = {
  bn: {
    title: "আয় খাতা", empty: "এখনো কোনো আয়ের এন্ট্রি নেই।",
    gross: "মোট বিক্রি", fee: "প্ল্যাটফর্ম ফি", held: "আটকে আছে (ছাড় পায়নি)",
    available: "ছাড় পাওয়া ব্যালান্স", refunded: "ফেরত গেছে",
    withdrawn: "তোলা হয়েছে", owed: "ফেরত দিতে হবে",
    eligible: "পেআউটের যোগ্য",
    mismatch: "খাতায় অমিল আছে; পেআউট আটকে আছে।",
    sale: "বিক্রি", hold_release: "ছাড়", refund: "ফেরত",
    payout_debit: "পেআউট ডেবিট", adjustment: "সমন্বয়", reversal: "সংশোধনী",
    heldStatus: "আটকে আছে", released: "ছাড় পেয়েছে",
    refundedStatus: "ফেরত গেছে", partially_refunded: "আংশিক ফেরত",
    source: "উৎস", policy: "নীতিমালা",
  },
  en: {
    title: "Earnings ledger", empty: "No earnings entries yet.",
    gross: "Gross sales", fee: "Platform fee", held: "Held (not released)",
    available: "Available balance", refunded: "Refunded",
    withdrawn: "Withdrawn", owed: "Owed back",
    eligible: "Eligible for payout",
    mismatch: "Ledger mismatch; payout is blocked.",
    sale: "Sale", hold_release: "Release", refund: "Refund",
    payout_debit: "Payout debit", adjustment: "Adjustment",
    reversal: "Correction",
    heldStatus: "Held", released: "Released",
    refundedStatus: "Refunded", partially_refunded: "Partially refunded",
    source: "Source", policy: "Policy",
  },
};

export function screenForEarnings(summary, entries, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const t = L[loc];
  const money = (minor) =>
    `${formatMinor(minor, loc)} ${esc(summary.currency)}`;
  const rows = [
    [t.gross, summary.grossMinor], [t.fee, summary.feeMinor],
    [t.held, summary.heldMinor], [t.available, summary.availableMinor],
    [t.refunded, summary.refundedMinor],
    [t.withdrawn, summary.withdrawnMinor],
    [t.eligible, summary.payoutEligibleMinor],
  ];
  if (summary.owedMinor > 0) rows.push([t.owed, summary.owedMinor]);
  let html = `<section aria-label="${t.title}">` +
    `<h1 style="min-height:44px">${t.title}</h1>` +
    rows.map(([label, minor]) =>
      `<p>${esc(label)}: <strong>${money(minor)}</strong></p>`).join("");
  if (!summary.ledgerReconciled) html += `<p>${t.mismatch}</p>`;
  if (!entries?.length) {
    html += `<p>${t.empty}</p></section>`;
    return html;
  }
  const statusLabel = (s) => ({
    held: t.heldStatus, released: t.released,
    refunded: t.refundedStatus,
    partially_refunded: t.partially_refunded,
  })[s] ?? t[s] ?? s;
  html += "<ul>" + entries.map((e) => {
    const signed = e.creditMinor - e.debitMinor;
    return `<li style="min-height:44px">${esc(t[e.kind] ?? e.kind)} · ` +
      `${esc(statusLabel(e.status))} · ${money(signed)} · ` +
      `${t.source}: ${esc(e.sourceType)}/${esc(e.sourceId)}` +
      (e.policyVersion
        ? ` · ${t.policy}: ${esc(e.policyVersion)}` : "") +
      ` · ${esc(e.createdAt)}</li>`;
  }).join("") + "</ul></section>";
  return html;
}
