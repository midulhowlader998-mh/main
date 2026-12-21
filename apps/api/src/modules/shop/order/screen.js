// Order screens (step 398): my orders, order detail, receipt and
// refund-request share one renderer over the service's scoped
// view. bn/en, status as text (never colour alone), honest
// empty/pending/failed states, >=44px touch targets, all values
// HTML-escaped. A pending order renders as pending — the screen
// never dresses it up as done, and no delivered/shipping text
// exists because no such state exists.
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

const L = {
  bn: {
    title: "আমার অর্ডার", empty: "এখনো কোনো অর্ডার নেই।",
    receipt: "রসিদ", refund: "ফেরত চাওয়া",
    refundReason: "ফেরতের কারণ", total: "মোট",
    refunded: "ফেরত হয়েছে", net: "নিট",
    pending_payment: "পরিশোধ যাচাই বাকি",
    payment_failed: "পরিশোধ যাচাই হয়নি",
    paid_pending_fulfilment: "পরিশোধ হয়েছে, প্রবেশাধিকার বাকি",
    fulfilment_failed: "প্রবেশাধিকার দেওয়া যায়নি, আবার চেষ্টা হবে",
    fulfilled: "প্রবেশাধিকার দেওয়া হয়েছে",
    refund_requested: "ফেরতের আবেদন বিবেচনায়",
    refund_pending: "ফেরত অনুমোদিত, টাকা ফেরত বাকি",
    partially_refunded: "আংশিক ফেরত হয়েছে",
    refundedStatus: "ফেরত সম্পন্ন",
    cancelled: "বাতিল",
    active: "প্রবেশ চালু", suspended: "প্রবেশ স্থগিত",
    revoked: "প্রবেশ বন্ধ", pending: "প্রবেশ বাকি",
    free: "বিনামূল্যে", noReceipt: "রসিদ এখনো হয়নি।",
  },
  en: {
    title: "My orders", empty: "No orders yet.",
    receipt: "Receipt", refund: "Request a refund",
    refundReason: "Reason for the refund", total: "Total",
    refunded: "Refunded", net: "Net",
    pending_payment: "Payment verification pending",
    payment_failed: "Payment not verified",
    paid_pending_fulfilment: "Paid, access pending",
    fulfilment_failed: "Access could not be granted yet",
    fulfilled: "Access granted",
    refund_requested: "Refund request under review",
    refund_pending: "Refund approved, money back pending",
    partially_refunded: "Partially refunded",
    refundedStatus: "Refund complete",
    cancelled: "Cancelled",
    active: "Access active", suspended: "Access suspended",
    revoked: "Access closed", pending: "Access pending",
    free: "Free", noReceipt: "No receipt yet.",
  },
};
const t = (locale) => L[locale === "en" ? "en" : "bn"];
const statusText = (x, order) =>
  order.status === "refunded" ? x.refundedStatus
    : x[order.status] ?? order.status;
const money = (x, order, minor) => order.isFree && minor === 0
  ? x.free : `${esc(minor)} ${esc(order.currency)}`;

export function screenForOrder(order, locale = "bn") {
  const x = t(locale);
  if (!order)
    return `<section aria-label="${x.title}"><h1>${x.title}</h1>` +
      `<p>${x.empty}</p></section>`;
  const items = (order.items ?? []).map((item) => {
    const name = locale === "en" ? item.titleEn : item.titleBn;
    return `<li>${esc(name)} × ${esc(item.quantity)} — ` +
      `${esc(item.lineTotalMinor)} ${esc(order.currency)} · ` +
      `${esc(x[item.entitlementStatus] ?? item.entitlementStatus)}</li>`;
  }).join("");
  return `<section aria-label="${x.title}">` +
    `<h1 style="min-height:44px">${esc(order.orderNumber)}</h1>` +
    `<p><strong>${esc(statusText(x, order))}</strong></p>` +
    `<ul>${items}</ul>` +
    `<p>${x.total}: ${money(x, order, order.totalMinor)}` +
    (order.refundedMinor > 0
      ? ` · ${x.refunded}: ${esc(order.refundedMinor)} ` +
        `${esc(order.currency)} · ${x.net}: ` +
        `${esc(order.netMinor)} ${esc(order.currency)}` : "") +
    `</p></section>`;
}

export function screenForOrders(orders, locale = "bn") {
  const x = t(locale);
  if (!orders?.length)
    return `<section aria-label="${x.title}"><h1>${x.title}</h1>` +
      `<p>${x.empty}</p></section>`;
  return orders.map((o) => screenForOrder(o, locale)).join("\n");
}

export function screenForReceipt(receipt, locale = "bn") {
  const x = t(locale);
  if (!receipt)
    return `<section aria-label="${x.receipt}"><h1>${x.receipt}</h1>` +
      `<p>${x.noReceipt}</p></section>`;
  const items = (receipt.items ?? []).map((item) => {
    const name = locale === "en" ? item.titleEn : item.titleBn;
    return `<li>${esc(name)} × ${esc(item.quantity)} — ` +
      `${esc(item.lineTotalMinor)} ${esc(receipt.currency)}</li>`;
  }).join("");
  return `<section aria-label="${x.receipt}">` +
    `<h1 style="min-height:44px">${esc(receipt.receiptNumber)}</h1>` +
    `<p>${esc(receipt.orderNumber)}</p><ul>${items}</ul>` +
    `<p>${x.total}: ${esc(receipt.totalMinor)} ` +
    `${esc(receipt.currency)}` +
    (receipt.refundedMinor > 0
      ? ` · ${x.refunded}: ${esc(receipt.refundedMinor)} ` +
        `${esc(receipt.currency)} · ${x.net}: ` +
        `${esc(receipt.netMinor)} ${esc(receipt.currency)}` : "") +
    `</p></section>`;
}

export function screenForRefundRequest(order, locale = "bn") {
  const x = t(locale);
  if (!order) return screenForOrder(null, locale);
  return `<section aria-label="${x.refund}">` +
    `<h1 style="min-height:44px">${x.refund}</h1>` +
    `<p>${esc(order.orderNumber)} · ` +
    `<strong>${esc(statusText(x, order))}</strong></p>` +
    `<label>${x.refundReason}` +
    `<textarea name="reason" rows="3" ` +
    `style="min-height:44px;width:100%;box-sizing:border-box">` +
    `</textarea></label>` +
    `<button type="button" data-order-id="${esc(order.id)}" ` +
    `style="min-height:44px;min-width:44px">${x.refund}</button>` +
    `</section>`;
}
