// Checkout screens (step 393): cart, checkout, payment and the
// failed-payment message share renderers over the service's
// server-computed view. bn/en, status as text (never colour alone),
// honest empty/pending/failed states, >=44px touch targets, all
// values HTML-escaped. Success wording appears only for `paid`;
// a pending checkout says plainly that payment is still due and no
// access has been granted. Payment references are not screen payload.
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const L = {
  bn: {
    cart: "ঝুড়ি", checkout: "চেকআউট", empty: "ঝুড়ি খালি।",
    subtotal: "উপমোট", discount: "ছাড়", total: "মোট",
    unavailable: "এখন কেনা যাবে না", priceChanged: "মূল্য বদলেছে",
    pending_payment: "পরিশোধ বাকি — প্রবেশাধিকার এখনো দেওয়া হয়নি।",
    payment_verified: "পরিশোধ যাচাই হয়েছে — প্রবেশাধিকার দেওয়া বাকি।",
    paid: "পরিশোধ সম্পন্ন — প্রবেশাধিকার দেওয়া হয়েছে।",
    cancelled: "বাতিল করা হয়েছে।", expired: "মেয়াদ শেষ — নতুন করে শুরু করুন।",
    failed: "পরিশোধ হয়নি। আবার চেষ্টা করুন।",
    pay: "পরিশোধ করুন", retry: "আবার চেষ্টা করুন",
  },
  en: {
    cart: "Cart", checkout: "Checkout", empty: "Your cart is empty.",
    subtotal: "Subtotal", discount: "Discount", total: "Total",
    unavailable: "Not available for purchase now", priceChanged: "Price changed",
    pending_payment: "Payment due — access has not been granted yet.",
    payment_verified: "Payment verified — access delivery is still pending.",
    paid: "Payment complete — access has been granted.",
    cancelled: "Cancelled.", expired: "Expired — start again.",
    failed: "Payment did not go through. Please try again.",
    pay: "Pay", retry: "Try again",
  },
};
const pick = (locale) => L[locale === "en" ? "en" : "bn"];
const title = (item, locale) => locale === "en" ? item.titleEn : item.titleBn;

export function screenForCart(cart, locale = "bn") {
  const t = pick(locale);
  if (!cart?.items?.length)
    return `<section aria-label="${t.cart}"><h1>${t.cart}</h1><p>${t.empty}</p></section>`;
  const rows = cart.items.map((i) => {
    const price = i.available
      ? `${esc(i.lineTotalMinor)} ${esc(i.currency)}`
      : esc(t.unavailable);
    const changed = i.priceChanged ? ` · <strong>${esc(t.priceChanged)}</strong>` : "";
    return `<li style="min-height:44px">${esc(title(i, locale))} × ${esc(i.quantity)} — ${price}${changed}</li>`;
  }).join("");
  const subtotal = cart.currency
    ? `<p>${t.subtotal}: <strong>${esc(cart.subtotalMinor)} ${esc(cart.currency)}</strong></p>`
    : "";
  return `<section aria-label="${t.cart}"><h1>${t.cart}</h1><ul>${rows}</ul>${subtotal}</section>`;
}

export function screenForCheckout(session, locale = "bn") {
  const t = pick(locale);
  if (!session)
    return `<section aria-label="${t.checkout}"><h1>${t.checkout}</h1><p>${t.empty}</p></section>`;
  const rows = session.items.map((i) =>
    `<li style="min-height:44px">${esc(title(i, locale))} × ${esc(i.quantity)} — ` +
    `${esc(i.lineTotalMinor)} ${esc(session.currency)}</li>`).join("");
  const discount = session.discountMinor > 0
    ? `<p>${t.discount}: −${esc(session.discountMinor)} ${esc(session.currency)}</p>` : "";
  const lastAttempt = session.attempts?.[session.attempts.length - 1];
  const failed = session.status === "pending_payment" && lastAttempt &&
    lastAttempt.status !== "verified";
  const action = session.status === "pending_payment" ||
      session.status === "payment_verified"
    ? `<button type="button" style="min-height:44px">${failed ? t.retry : t.pay}</button>`
    : "";
  return `<section aria-label="${t.checkout}"><h1>${t.checkout}</h1>` +
    `<p><strong>${esc(t[session.status] ?? session.status)}</strong></p>` +
    (failed ? `<p role="alert">${esc(t.failed)}</p>` : "") +
    `<ul>${rows}</ul>` +
    `<p>${t.subtotal}: ${esc(session.subtotalMinor)} ${esc(session.currency)}</p>` +
    discount +
    `<p>${t.total}: <strong>${esc(session.totalMinor)} ${esc(session.currency)}</strong></p>` +
    action + `</section>`;
}
