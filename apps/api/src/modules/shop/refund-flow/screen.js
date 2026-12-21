// Refund screens (step 403): one renderer over the service view, so the
// screen always matches the API. bn/en, honest empty/blocked/pending
// states as text (never colour alone), >=44px targets, single column.
// Blocked/pending is never worded as refunded. No customer/revenue claim.
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const L = {
  bn: { title: "ফেরত-আবেদন", empty: "কোনো ফেরত-আবেদন নেই।", amount: "ফেরতের অঙ্ক",
    refunded: "ফেরত হয়েছে", policy: "নীতিমালার সংস্করণ", history: "ঘটনাপঞ্জি",
    blocked: "ফেরত আটকে আছে — প্রদানকারী বা খতিয়ান যুক্ত না হওয়া পর্যন্ত টাকা ফেরত হয়নি।",
    pending: "প্রদানকারীর জবাবের অপেক্ষায় — এখনো ফেরত সম্পন্ন নয়।",
    partial: "আংশিক ফেরত হয়েছে; বাকি অংশ এখনো খোলা আছে।",
    revocationBlocked: "টাকা ফেরত হয়েছে, কিন্তু প্রবেশাধিকার প্রত্যাহার বাকি আছে।",
    second: "দ্বিতীয় অনুমোদকের অনুমোদন বাকি আছে।",
    status: { submitted: "আবেদন জমা হয়েছে", under_review: "পর্যালোচনাধীন",
      info_requested: "তথ্য চাওয়া হয়েছে", approved: "অনুমোদিত", rejected: "প্রত্যাখ্যাত",
      provider_pending: "প্রদানকারীর কাছে পাঠানো হয়েছে",
      partially_completed: "আংশিক সম্পন্ন", completed: "সম্পন্ন",
      completed_revocation_blocked: "টাকা ফেরত, প্রত্যাহার বাকি", failed: "ব্যর্থ" } },
  en: { title: "Refund requests", empty: "No refund requests.", amount: "Refund amount",
    refunded: "Refunded so far", policy: "Policy version", history: "History",
    blocked: "Refund blocked — no money has been returned until the provider and ledger are connected.",
    pending: "Awaiting the provider — the refund is not complete yet.",
    partial: "Partly refunded; the remainder is still open.",
    revocationBlocked: "Money refunded, but entitlement revocation is still pending.",
    second: "A second approver is still required.",
    status: { submitted: "Submitted", under_review: "Under review",
      info_requested: "Information requested", approved: "Approved", rejected: "Rejected",
      provider_pending: "Sent to provider", partially_completed: "Partially completed",
      completed: "Completed", completed_revocation_blocked: "Refunded, revocation pending",
      failed: "Failed" } },
};
const CSS = `<style>.rf{max-width:720px;margin:0 auto;padding:16px;font-size:16px;line-height:1.6;overflow-wrap:anywhere}.rf li{padding:12px 0;border-bottom:1px solid #8884}.rf button,.rf a{display:inline-flex;align-items:center;min-height:44px;padding:0 12px}.rf .state{font-weight:600}@media (max-width:480px){.rf{padding:12px}}</style>`;
const money = (minor, currency) => `${esc(currency)} ${(minor / 100).toFixed(2)}`;
export function screenForRefund(refund, locale = "bn") {
  const t = locale === "en" ? L.en : L.bn;
  if (!refund) return `${CSS}<main class="rf" lang="${locale === "en" ? "en" : "bn"}"><h1>${t.title}</h1><p class="state">${t.empty}</p></main>`;
  const note = String(refund.executionState).startsWith("blocked") ? t.blocked
    : refund.status === "provider_pending" ? t.pending
    : refund.status === "partially_completed" ? t.partial
    : refund.status === "completed_revocation_blocked" ? t.revocationBlocked
    : refund.secondApproverRequired ? t.second : null;
  const events = (refund.events ?? []).map((e) => `<li>${esc(e.type)}</li>`).join("");
  return `${CSS}<main class="rf" lang="${locale === "en" ? "en" : "bn"}">
<h1>${t.title}</h1>
<p class="state">${esc(t.status[refund.status] ?? refund.status)}</p>
${note ? `<p class="state">${note}</p>` : ""}
<p>${t.amount}: ${money(refund.amountMinor, refund.currency)}</p>
<p>${t.refunded}: ${money(refund.refundedMinor, refund.currency)}</p>
<p>${t.policy}: ${esc(refund.policyVersion)}</p>
<h2>${t.history}</h2><ul>${events}</ul></main>`;
}
export function screenForRefundList({ refunds = [], total = 0 } = {}, locale = "bn") {
  const t = locale === "en" ? L.en : L.bn;
  const rows = refunds.map((r) =>
    `<li><span class="state">${esc(t.status[r.status] ?? r.status)}</span> ${money(r.amountMinor, r.currency)}</li>`).join("");
  return `${CSS}<main class="rf" lang="${locale === "en" ? "en" : "bn"}"><h1>${t.title} (${total})</h1>${total === 0 ? `<p class="state">${t.empty}</p>` : `<ul>${rows}</ul>`}</main>`;
}
