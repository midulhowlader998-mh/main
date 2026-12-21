// Bundle screens (step 478): renderers over the service's own view, so
// screen numbers always match API numbers. bn/en, honest savings (only
// when the server computed a real one), honest empty / paused /
// unavailable / pending states, state as text (never colour alone),
// >=44px touch targets, single column on small screens, all values
// escaped. No sales, revenue, rating or customer claim is rendered —
// the model has no such field (0/0/0).
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

const L = {
  bn: {
    components: "বান্ডলের অংশ", separatePrice: "আলাদা মূল্য",
    share: "বান্ডলে ভাগ", bundlePrice: "বান্ডলের মূল্য",
    separateTotal: "আলাদা কিনলে মোট", savings: "সাশ্রয়",
    noSavings: "আলাদা মূল্যের যোগফলের সমান মূল্য; সাশ্রয়ের দাবি নেই।",
    free: "বিনামূল্যে", paused: "বান্ডলটি এখন বিরতিতে আছে; নতুন ক্রয় বন্ধ।",
    draft: "বান্ডলটি এখনো প্রকাশ হয়নি।",
    unavailable: "একটি অংশ এখন পাওয়া যাচ্ছে না; নতুন ক্রয় বন্ধ আছে।",
    pendingRevision: "সংশোধনী খসড়া আছে; প্রকাশ না হওয়া পর্যন্ত বর্তমান সংস্করণই চলবে।",
    library: "আমার লাইব্রেরি", libraryEmpty: "লাইব্রেরিতে এখনো কিছু নেই।",
    builder: "বান্ডল তৈরির সারাংশ",
    kind: { course: "কোর্স", book: "ইবুক", digital_product: "ডিজিটাল পণ্য" },
    access: {
      active: "প্রবেশ সক্রিয়", already_owned: "আগে থেকেই আপনার কাছে আছে",
      grant_failed: "প্রবেশ দেওয়া বাকি আছে", suspended: "প্রবেশ স্থগিত",
      refund_pending: "ফেরত অপেক্ষমাণ; প্রবেশ স্থগিত", refunded: "ফেরত হয়েছে; প্রবেশ বন্ধ",
    },
  },
  en: {
    components: "Bundle components", separatePrice: "Separate price",
    share: "Share in bundle", bundlePrice: "Bundle price",
    separateTotal: "Total if bought separately", savings: "You save",
    noSavings: "Priced at the sum of the separate prices; no savings claimed.",
    free: "Free", paused: "This bundle is paused; new purchases are closed.",
    draft: "This bundle is not published yet.",
    unavailable: "A component is currently unavailable; new purchases are closed.",
    pendingRevision: "A revision draft exists; the current version applies until it is published.",
    library: "My library", libraryEmpty: "Your library is empty.",
    builder: "Bundle builder summary",
    kind: { course: "Course", book: "Ebook", digital_product: "Digital product" },
    access: {
      active: "Access active", already_owned: "Already in your library",
      grant_failed: "Access delivery pending", suspended: "Access suspended",
      refund_pending: "Refund pending; access suspended", refunded: "Refunded; access closed",
    },
  },
};
const pick = (locale) => (locale === "en" ? L.en : L.bn);
const title = (row, locale) =>
  (locale === "en" ? row.titleEn : row.titleBn) ?? row.titleBn ?? "";
const money = (t, currency, minor) =>
  minor === 0 ? t.free : `${esc(currency)} ${(minor / 100).toFixed(2)}`;

const CSS = `<style>
.bd{max-width:720px;margin:0 auto;padding:16px;font-size:16px;line-height:1.6;overflow-wrap:anywhere}
.bd ul{list-style:none;padding:0}.bd li{padding:12px 0;border-bottom:1px solid #8884}
.bd a,.bd button{display:inline-flex;align-items:center;min-height:44px;padding:0 12px}
.bd .state{font-weight:600}
@media (max-width:480px){.bd{padding:12px}}
</style>`;

function priceBlock(bundle, t) {
  const savings = bundle.savingsMinor > 0
    ? `<p class="state">${t.savings}: ${money(t, bundle.currency, bundle.savingsMinor)}</p>`
    : `<p class="state">${t.noSavings}</p>`;
  return `<p>${t.separateTotal}: ${money(t, bundle.currency, bundle.componentSumMinor)}</p>
  <p>${t.bundlePrice}: ${money(t, bundle.currency, bundle.bundlePriceMinor)}</p>
  ${savings}`;
}
function itemRows(bundle, t, locale) {
  return bundle.items.map((x) => `<li>
    <strong>${esc(title(x, locale))}</strong>
    <span>${esc(t.kind[x.kind] ?? x.kind)}</span>
    <span>${t.separatePrice}: ${money(t, bundle.currency, x.priceMinor)}</span>
    <span>${t.share}: ${money(t, bundle.currency, x.allocationMinor)}</span>
  </li>`).join("");
}

export function screenForBundle(bundle, locale = "bn") {
  const t = pick(locale);
  const notes = [
    bundle.status === "paused" ? t.paused : null,
    bundle.status === "draft" ? t.draft : null,
    bundle.unavailableComponentIds?.length ? t.unavailable : null,
    bundle.hasPendingRevision ? t.pendingRevision : null,
  ].filter(Boolean).map((n) => `<p class="state">${n}</p>`).join("");
  const desc = locale === "en" ? bundle.descriptionEn : bundle.descriptionBn;
  return `${CSS}<main class="bd" lang="${locale === "en" ? "en" : "bn"}">
  <h1>${esc(title(bundle, locale))}</h1>
  ${desc ? `<p>${esc(desc)}</p>` : ""}
  ${notes}
  <h2>${t.components} (${bundle.items.length})</h2>
  <ul>${itemRows(bundle, t, locale)}</ul>
  ${priceBlock(bundle, t)}
</main>`;
}

export function screenForBuilder(bundle, locale = "bn") {
  const t = pick(locale);
  return `${CSS}<main class="bd" lang="${locale === "en" ? "en" : "bn"}">
  <h1>${t.builder}: ${esc(title(bundle, locale))}</h1>
  ${bundle.status === "draft" ? `<p class="state">${t.draft}</p>` : ""}
  <h2>${t.components} (${bundle.items.length})</h2>
  <ul>${itemRows(bundle, t, locale)}</ul>
  ${priceBlock(bundle, t)}
</main>`;
}

export function screenForLibrary(entries = [], locale = "bn") {
  const t = pick(locale);
  const rows = entries.map((e) => `<li>
    <strong>${esc(title(e, locale))}</strong>
    <span class="state">${esc(t.access[e.status] ?? e.status)}</span>
  </li>`).join("");
  return `${CSS}<main class="bd" lang="${locale === "en" ? "en" : "bn"}">
  <h1>${t.library} (${entries.length})</h1>
  ${entries.length === 0 ? `<p class="state">${t.libraryEmpty}</p>` : ""}
  <ul>${rows}</ul>
</main>`;
}
