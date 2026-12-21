// Product-catalog screens (step 388): create/detail/price/review
// share one renderer over the service's role-scoped view. bn/en,
// status as text (never colour alone), honest empty state, >=44px
// touch targets, all values HTML-escaped. No discount, sales count
// or rating is ever rendered — none exists in the payload. Asset
// references and rights statements are not screen payload either.
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const L = {
  bn: {
    title: "পণ্য", empty: "এখনো কোনো পণ্য নেই।",
    draft: "খসড়া", in_review: "পর্যালোচনায়", published: "প্রকাশিত",
    paused: "বিরত", suspended: "স্থগিত", archived: "প্রত্যাহার করা",
    free: "বিনামূল্যে", assets: "সম্পদ", edition: "সংস্করণ",
    terms: "ব্যবহারের শর্ত", reviewQueue: "প্রকাশের পর্যালোচনা",
    all_ages: "সব বয়সের জন্য", guardian_required: "অভিভাবকের সম্মতি লাগবে",
    adults_only: "শুধু প্রাপ্তবয়স্কদের জন্য",
  },
  en: {
    title: "Products", empty: "No products yet.",
    draft: "Draft", in_review: "In review", published: "Published",
    paused: "Paused", suspended: "Suspended", archived: "Withdrawn",
    free: "Free", assets: "assets", edition: "edition",
    terms: "Licence terms", reviewQueue: "Publication review",
    all_ages: "All ages", guardian_required: "Guardian consent required",
    adults_only: "Adults only",
  },
};

export function screenForProduct(product, locale = "bn") {
  const t = L[locale === "en" ? "en" : "bn"];
  if (!product)
    return `<section aria-label="${t.title}"><h1>${t.title}</h1><p>${t.empty}</p></section>`;
  const name = locale === "en" ? product.titleEn : product.titleBn;
  const desc = locale === "en" ? product.descriptionEn : product.descriptionBn;
  const terms = locale === "en" ? product.licenceTermsEn : product.licenceTermsBn;
  const price = product.isFree ? t.free
    : `${esc(product.priceMinor)} ${esc(product.currency)}`;
  const audience = product.audience ? t[product.audience] : "";
  return `<section aria-label="${t.title}">` +
    `<h1 style="min-height:44px">${esc(name)}</h1>` +
    (desc ? `<p>${esc(desc)}</p>` : "") +
    `<p><strong>${esc(t[product.status] ?? product.status)}</strong> · ${price} · ` +
    `${esc(product.assetCount)} ${t.assets} · ${t.edition} ${esc(product.editionNo)}` +
    (audience ? ` · ${esc(audience)}` : "") + `</p>` +
    (terms ? `<p>${t.terms}: ${esc(terms)}</p>` : "") +
    `</section>`;
}

export function screenForProducts(products, locale = "bn") {
  const t = L[locale === "en" ? "en" : "bn"];
  if (!products?.length)
    return `<section aria-label="${t.title}"><h1>${t.title}</h1><p>${t.empty}</p></section>`;
  return products.map((p) => screenForProduct(p, locale)).join("\n");
}

export function screenForReviewQueue(products, locale = "bn") {
  const t = L[locale === "en" ? "en" : "bn"];
  const pending = (products ?? []).filter((p) => p.status === "in_review");
  if (!pending.length)
    return `<section aria-label="${t.reviewQueue}"><h1>${t.reviewQueue}</h1><p>${t.empty}</p></section>`;
  return `<section aria-label="${t.reviewQueue}"><h1>${t.reviewQueue}</h1>` +
    pending.map((p) => screenForProduct(p, locale)).join("\n") + `</section>`;
}
