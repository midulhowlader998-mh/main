// Coupon screens (step 473): management + checkout quote, bn/en,
// status as text, >=44px targets, escaped, honest empty states.
// No sample numbers: everything rendered came from the service.
const esc=s=>String(s??"").replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
const L={bn:{title:"কুপন",empty:"কোনো কুপন নেই।",code:"কোড",used:"ব্যবহার হয়েছে",
 left:"বাকি",discount:"ছাড়",subtotal:"উপমোট",total:"মোট",apply:"কুপন বসান",
 noPay:"পরিশোধ লাগবে না — মোট শূন্য।",
 active:"চালু",inactive:"বন্ধ",expired:"মেয়াদ শেষ",scheduled:"শুরু হয়নি",exhausted:"সীমা পূর্ণ"},
 en:{title:"Coupons",empty:"No coupons yet.",code:"Code",used:"Used",left:"Left",
 discount:"Discount",subtotal:"Subtotal",total:"Total",apply:"Apply coupon",
 noPay:"No payment needed — the total is zero.",
 active:"Active",inactive:"Inactive",expired:"Expired",scheduled:"Not started",exhausted:"Limit reached"}};
const pick=l=>L[l==="en"?"en":"bn"];
export function screenForCouponList(coupons,locale="bn"){
 const t=pick(locale);
 if(!coupons?.length)return`<section aria-label="${t.title}"><h1>${t.title}</h1><p>${t.empty}</p></section>`;
 const rows=coupons.map(c=>`<li style="min-height:44px"><strong>${esc(c.code)}</strong> — `+
  `${esc(t[c.status]??c.status)} · ${t.used}: ${esc(c.redeemedCount)}/${esc(c.maxRedemptions)} · `+
  `${t.left}: ${esc(c.remainingUses)}</li>`).join("");
 return`<section aria-label="${t.title}"><h1>${t.title}</h1><ul>${rows}</ul></section>`;
}
export function screenForQuote(quote,locale="bn"){
 const t=pick(locale);
 if(!quote)return`<section aria-label="${t.title}"><label>${t.code} `+
  `<input name="couponCode" autocomplete="off" style="min-height:44px"></label>`+
  `<button type="button" style="min-height:44px">${t.apply}</button></section>`;
 return`<section aria-label="${t.title}"><p><strong>${esc(quote.code)}</strong></p>`+
  `<p>${t.subtotal}: ${esc(quote.subtotalMinor)} ${esc(quote.currency)}</p>`+
  `<p>${t.discount}: −${esc(quote.discountMinor)} ${esc(quote.currency)}</p>`+
  `<p>${t.total}: <strong>${esc(quote.totalMinor)} ${esc(quote.currency)}</strong></p>`+
  (quote.paymentRequired?"":`<p>${t.noPay}</p>`)+`</section>`;
}
