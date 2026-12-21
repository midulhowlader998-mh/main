// Fee screens (step 253): admin fee board, guardian/self due view and
// receipt share role-scoped data from the service. bn/en labels and
// fee-head names, honest empty state, status as text (never colour
// alone), >=44px touch targets, all values HTML-escaped. Pending
// money is shown as pending verification, never as paid; discount
// and waiver are disclosed separately from money collected.
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

const L = {
  bn: {
    board: "ফি-বোর্ড", statement: "বকেয়া ও পরিশোধ", receipt: "রসিদ",
    empty: "এখনো কোনো ফি ধার্য হয়নি।",
    total: "মোট ধার্য", discount: "ছাড়", waiver: "মওকুফ",
    payable: "পরিশোধযোগ্য", settled: "পরিশোধিত (যাচাইকৃত)",
    pending: "যাচাই অপেক্ষমাণ (পরিশোধিত নয়)", outstanding: "বকেয়া",
    due: "শেষ তারিখ", period: "মেয়াদ",
    status: {
      draft: "খসড়া", issued: "ধার্য করা হয়েছে", partially_paid: "আংশিক পরিশোধিত",
      paid: "পরিশোধিত", overdue: "বকেয়া (সময় পার)", void: "বাতিল", waived: "ছাড়/মওকুফে নিষ্পত্তি",
    },
  },
  en: {
    board: "Fee board", statement: "Dues and payments", receipt: "Receipt",
    empty: "No fees have been charged yet.",
    total: "Total charged", discount: "Discount", waiver: "Waiver",
    payable: "Payable", settled: "Paid (verified)",
    pending: "Pending verification (not paid)", outstanding: "Outstanding",
    due: "Due date", period: "Period",
    status: {
      draft: "Draft", issued: "Charged", partially_paid: "Partially paid",
      paid: "Paid", overdue: "Overdue", void: "Void", waived: "Settled by discount/waiver",
    },
  },
};
const t = (locale) => L[locale === "en" ? "en" : "bn"];
// Integer minor units -> major with two decimals; no float money math
// beyond display formatting of an already-exact integer.
export function formatMinor(amountMinor, currency = "BDT") {
  const sign = amountMinor < 0 ? "-" : "";
  const abs = Math.abs(amountMinor);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")} ${currency}`;
}
const headName = (item, locale) =>
  (locale === "en" ? item.labelEn : item.labelBn) ?? item.label ?? item.code;

function invoiceCard(inv, locale) {
  const x = t(locale);
  const heads = (inv.items ?? []).map((i) =>
    `<li style="display:flex;min-height:44px;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">` +
    `<span>${esc(headName(i, locale))}</span><span>${esc(formatMinor(i.amountMinor, inv.currency))}</span></li>`).join("");
  const lines = [
    [x.total, inv.totalMinor], [x.discount, -(inv.discountMinor ?? 0)],
    [x.waiver, -(inv.waiverMinor ?? 0)], [x.payable, inv.payableMinor],
    [x.settled, inv.settledMinor], [x.pending, inv.pendingMinor],
    [x.outstanding, inv.outstandingMinor],
  ].map(([label, v]) => `<p style="display:flex;min-height:44px;align-items:center;justify-content:space-between;gap:8px">` +
      `<span>${esc(label)}</span><strong>${esc(formatMinor(v, inv.currency))}</strong></p>`).join("");
  return `<article><h2>${esc(inv.invoiceNumber ?? x.status.draft)} · ${esc(x.status[inv.effectiveStatus] ?? inv.effectiveStatus)}</h2>` +
    `<p>${x.period}: ${esc(inv.periodLabel)} · ${x.due}: ${esc(inv.dueDate)}</p>` +
    `<ul style="list-style:none;padding:0;margin:0">${heads}</ul>${lines}</article>`;
}

/** Admin board: invoices already scoped by the service for the actor. */
export function screenForFeeBoard(invoices, locale = "bn") {
  const x = t(locale);
  if (!invoices?.length) return `<section aria-label="${x.board}"><h1>${x.board}</h1><p>${x.empty}</p></section>`;
  return `<section aria-label="${x.board}"><h1>${x.board}</h1>` +
    invoices.map((i) => invoiceCard(i, locale)).join("") + `</section>`;
}

/** Guardian/self due view from payerStatement(). */
export function screenForStatement(statement, locale = "bn") {
  const x = t(locale);
  if (!statement?.invoices?.length) {
    return `<section aria-label="${x.statement}"><h1>${x.statement}</h1><p>${x.empty}</p></section>`;
  }
  const currency = statement.invoices[0].currency;
  const summary = [
    [x.total, statement.totalMinor], [x.discount, -statement.discountMinor],
    [x.waiver, -statement.waiverMinor], [x.settled, statement.settledMinor],
    [x.pending, statement.pendingMinor], [x.outstanding, statement.outstandingMinor],
  ].map(([label, v]) => `<p style="display:flex;min-height:44px;align-items:center;justify-content:space-between;gap:8px">` +
    `<span>${esc(label)}</span><strong>${esc(formatMinor(v, currency))}</strong></p>`).join("");
  return `<section aria-label="${x.statement}"><h1>${x.statement}</h1>${summary}` +
    statement.invoices.map((i) => invoiceCard(i, locale)).join("") + `</section>`;
}

/** Receipt screen: only ever built from a settled collection receipt. */
export function screenForReceipt(receipt, locale = "bn") {
  const x = t(locale);
  if (!receipt) return `<section aria-label="${x.receipt}"><h1>${x.receipt}</h1><p>${x.empty}</p></section>`;
  return `<section aria-label="${x.receipt}"><h1>${x.receipt} ${esc(receipt.receiptNumber)}</h1>` +
    `<p>${esc(receipt.invoiceNumber)} · ${x.period}: ${esc(receipt.periodLabel)}</p>` +
    `<p style="display:flex;min-height:44px;align-items:center;justify-content:space-between;gap:8px">` +
    `<span>${esc(x.settled)}</span><strong>${esc(formatMinor(receipt.amountMinor, receipt.currency))}</strong></p>` +
    (receipt.invoice ? invoiceCard(receipt.invoice, locale) : "") + `</section>`;
}
