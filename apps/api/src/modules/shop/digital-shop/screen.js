// Digital shop screens (step 383): one renderer over the service's own
// view, so screen numbers always match API numbers. bn/en, honest empty /
// closed / verification-pending / pending-payment states, state as text
// (never colour alone), >=44px touch targets, single column on small
// screens, all values escaped. No sales, revenue, rating or customer
// claim is rendered — the model has no such field (0/0/0).
const esc = (s) => String(s ?? "").replace(/[&<>\"]/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

const L = {
  bn: {
    categories: "শ্রেণি", listings: "ডিজিটাল পণ্য", search: "খুঁজুন",
    emptyStore: "এই দোকানে এখনো কোনো পণ্য প্রকাশ হয়নি।",
    emptyCategory: "এই শ্রেণিতে এখনো কোনো পণ্য নেই।",
    closed: "দোকানটি এখন বন্ধ আছে।", draft: "দোকানটি এখনো খোলা হয়নি।",
    suspended: "দোকানটি সাময়িকভাবে স্থগিত আছে।",
    verificationPending: "বিক্রেতা যাচাই বাকি আছে; যাচাই শেষ না হলে দোকান খোলা যাবে না।",
    pendingPayment: "পরিশোধ অপেক্ষমাণ — পরিশোধের ব্যবস্থা যুক্ত না হওয়া পর্যন্ত কেনা সম্পন্ন নয়।",
    price: "দাম", free: "বিনামূল্যে", items: "টি পণ্য",
    kind: { course: "কোর্স", book: "বই", template: "টেমপ্লেট", plugin: "প্লাগইন", service: "সেবা" },
    settings: "দোকানের সেটিংস", defaultLocale: "মূল ভাষা",
  },
  en: {
    categories: "Categories", listings: "Digital products", search: "Search",
    emptyStore: "No products have been published in this shop yet.",
    emptyCategory: "There are no products in this category yet.",
    closed: "This shop is currently closed.", draft: "This shop has not opened yet.",
    suspended: "This shop is temporarily suspended.",
    verificationPending: "Seller verification is pending; the shop cannot open until it is complete.",
    pendingPayment: "Payment pending — the purchase is not complete until payment is connected.",
    price: "Price", free: "Free", items: "products",
    kind: { course: "Course", book: "Book", template: "Template", plugin: "Plugin", service: "Service" },
    settings: "Shop settings", defaultLocale: "Default language",
  },
};
const pick = (locale) => (locale === "en" ? L.en : L.bn);
const name = (row, locale) => (locale === "en" ? row.nameEn : row.nameBn) ?? row.nameBn ?? "";
const title = (row, locale) => (locale === "en" ? row.titleEn : row.titleBn) ?? row.titleBn ?? "";

const CSS = `<style>
.ds{max-width:720px;margin:0 auto;padding:16px;font-size:16px;line-height:1.6;overflow-wrap:anywhere}
.ds ul{list-style:none;padding:0}.ds li{padding:12px 0;border-bottom:1px solid #8884}
.ds a,.ds button{display:inline-flex;align-items:center;min-height:44px;padding:0 12px}
.ds .state{font-weight:600}
@media (max-width:480px){.ds{padding:12px}}
</style>`;

export function screenForStorefront({ store, categories = [], listings = [], total = 0,
  categorySlug = null, intent = null } = {}, locale = "bn") {
  const t = pick(locale);
  const statusNote = store.status === "closed" ? t.closed
    : store.status === "suspended" ? t.suspended
    : store.status === "draft" ? t.draft : null;
  const cats = categories.map((c) =>
    `<li><a href="?category=${esc(c.slug)}">${esc(name(c, locale))}</a> (${c.listingCount} ${t.items})</li>`).join("");
  const rows = listings.map((l) => `<li>
    <strong>${esc(title(l, locale))}</strong>
    <span>${esc(t.kind[l.kind] ?? l.kind)}</span>
    <span>${t.price}: ${l.priceMinor === 0 ? t.free : `${esc(l.currency)} ${(l.priceMinor / 100).toFixed(2)}`}</span>
  </li>`).join("");
  const empty = store.status === "open" && total === 0
    ? `<p class="state">${categorySlug ? t.emptyCategory : t.emptyStore}</p>` : "";
  return `${CSS}<main class="ds" lang="${locale === "en" ? "en" : "bn"}">
  <h1>${esc(name(store, locale))}</h1>
  ${store.descriptionBn || store.descriptionEn
    ? `<p>${esc(locale === "en" ? store.descriptionEn : store.descriptionBn)}</p>` : ""}
  ${statusNote ? `<p class="state">${statusNote}</p>` : ""}
  ${store.isOwner && store.sellerVerification && store.sellerVerification !== "verified"
    ? `<p class="state">${t.verificationPending}</p>` : ""}
  ${intent?.status === "pending_payment" ? `<p class="state">${t.pendingPayment}</p>` : ""}
  <h2>${t.categories}</h2><ul>${cats}</ul>
  <h2>${t.listings} (${total})</h2>${empty}<ul>${rows}</ul>
</main>`;
}

export function screenForSettings({ store, settings } = {}, locale = "bn") {
  const t = pick(locale);
  return `${CSS}<main class="ds" lang="${locale === "en" ? "en" : "bn"}">
  <h1>${t.settings}: ${esc(name(store, locale))}</h1>
  ${store.sellerVerification !== "verified" ? `<p class="state">${t.verificationPending}</p>` : ""}
  <p>${t.defaultLocale}: ${esc(settings?.defaultLocale ?? "bn")}</p>
</main>`;
}
