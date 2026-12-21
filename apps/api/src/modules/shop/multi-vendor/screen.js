// Multi-vendor screens (step 528): public storefront, seller
// dashboard, admin application queue. bn/en, mobile-first, >=44px
// targets, escaped, honest empty states. No sample numbers: every
// figure rendered came from the service. The payout area states
// plainly when payout is not connected instead of showing a button
// that would fake success.
const esc=s=>String(s??"").replace(/[&<>\"]/g,
 c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
const L={bn:{store:"দোকান",emptyListings:"কোনো পণ্য নেই।",price:"দাম",
  seller:"বিক্রেতা",notVendor:"আপনি এখনো অনুমোদিত বিক্রেতা নন।",
  listings:"আমার পণ্য",orders:"আমার অর্ডার",emptyOrders:"কোনো অর্ডার নেই।",
  balance:"যাচাইকৃত ব্যালেন্স",available:"পেআউটযোগ্য",
  payoutOff:"পেআউটের ব্যবস্থা এখনো যুক্ত হয়নি।",
  suspended:"দোকান স্থগিত আছে।",approved:"দোকান চালু আছে।",
  queue:"বিক্রেতা আবেদন",emptyQueue:"কোনো আবেদন নেই।",
  pending:"অপেক্ষমাণ",rejected:"প্রত্যাখ্যাত",gross:"মোট বিক্রি",
  commission:"কমিশন",net:"নিট"},
 en:{store:"Store",emptyListings:"No products yet.",price:"Price",
  seller:"Seller",notVendor:"You are not an approved vendor yet.",
  listings:"My products",orders:"My orders",emptyOrders:"No orders yet.",
  balance:"Verified balance",available:"Available for payout",
  payoutOff:"Payout is not connected yet.",
  suspended:"This store is suspended.",approved:"This store is active.",
  queue:"Vendor applications",emptyQueue:"No applications yet.",
  pending:"Pending",rejected:"Rejected",gross:"Gross sales",
  commission:"Commission",net:"Net"}};
const pick=l=>L[l==="en"?"en":"bn"];
const li=inner=>`<li style="min-height:44px">${inner}</li>`;
export function screenForStorefront(store,locale="bn"){
 const t=pick(locale);
 if(!store)return`<section aria-label="${t.store}"><p>${t.emptyListings}</p></section>`;
 const rows=store.listings?.length?`<ul>${store.listings.map(l=>li(
  `<strong>${esc(l.title)}</strong> — ${t.price}: ${esc(l.priceMinor)} ${esc(l.currency)}`
 )).join("")}</ul>`:`<p>${t.emptyListings}</p>`;
 return`<section aria-label="${t.store}" style="max-width:100%">`+
  `<h1>${esc(store.storeName)}</h1><p>${esc(store.description)}</p>${rows}</section>`;
}
export function screenForSeller(data,locale="bn"){
 const t=pick(locale);
 if(!data?.vendor)
  return`<section aria-label="${t.seller}"><h1>${t.seller}</h1><p>${t.notVendor}</p></section>`;
 const listings=data.listings?.length?`<ul>${data.listings.map(l=>li(
  `<strong>${esc(l.title)}</strong> — ${esc(l.priceMinor)} ${esc(l.currency)}`
 )).join("")}</ul>`:`<p>${t.emptyListings}</p>`;
 const orders=data.orders?.length?`<ul>${data.orders.map(o=>li(
  `${esc(o.orderId)} — ${t.gross}: ${esc(o.grossMinor)} · `+
  `${t.commission}: ${esc(o.commissionMinor)} · ${t.net}: ${esc(o.netMinor)} ${esc(o.currency)}`
 )).join("")}</ul>`:`<p>${t.emptyOrders}</p>`;
 const balances=data.balance?.balances?.length
  ?data.balance.balances.map(b=>`<p>${t.available}: <strong>`+
   `${esc(b.availableMinor)} ${esc(b.currency)}</strong></p>`).join("")
  :`<p>${t.available}: <strong>0</strong></p>`;
 const payout=data.balance?.payoutConnected?"":`<p>${t.payoutOff}</p>`;
 const status=data.vendor.status==="suspended"?t.suspended:t.approved;
 return`<section aria-label="${t.seller}" style="max-width:100%">`+
  `<h1>${esc(data.vendor.storeName)}</h1><p>${status}</p>`+
  `<h2>${t.balance}</h2>${balances}${payout}`+
  `<h2>${t.listings}</h2>${listings}<h2>${t.orders}</h2>${orders}</section>`;
}
export function screenForAdminQueue(applications,locale="bn"){
 const t=pick(locale);
 if(!applications?.length)
  return`<section aria-label="${t.queue}"><h1>${t.queue}</h1><p>${t.emptyQueue}</p></section>`;
 const label=s=>t[s]??s;
 return`<section aria-label="${t.queue}" style="max-width:100%"><h1>${t.queue}</h1><ul>`+
  applications.map(x=>li(`<strong>${esc(x.storeName)}</strong> (${esc(x.slug)}) — `+
   `${esc(label(x.status))}`)).join("")+`</ul></section>`;
}
