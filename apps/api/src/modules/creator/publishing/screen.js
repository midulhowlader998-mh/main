// Publishing screens (step 413): draft editor checklist, review
// queue and public detail share one renderer over the service's
// role-scoped view. bn/en, status as text (never colour alone),
// honest empty state, >=44px touch targets, all values HTML-escaped.
// No sales count or rating is ever rendered — none exists in the
// payload. File references and rights statements are not screen
// payload either; a scheduled publication says so plainly and is
// never dressed up as already live.
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

const L = {
  bn: {
    title: "প্রকাশনা", empty: "এখনো কোনো প্রকাশনা নেই।",
    draft: "খসড়া", in_review: "পর্যালোচনায়", changes_requested: "সংশোধন চাওয়া হয়েছে",
    approved: "অনুমোদিত", scheduled: "নির্ধারিত প্রকাশের অপেক্ষায়",
    published: "প্রকাশিত", suspended: "স্থগিত", taken_down: "সরিয়ে নেওয়া হয়েছে",
    withdrawn: "প্রত্যাহার করা", free: "বিনামূল্যে",
    missing: "বাকি আছে", complete: "জমা দেওয়ার জন্য প্রস্তুত",
    reviewQueue: "প্রকাশের পর্যালোচনা", version: "সংস্করণ",
    next: {
      draft: "তথ্য পূর্ণ করে পর্যালোচনায় জমা দিন।",
      in_review: "পর্যালোচকের সিদ্ধান্তের অপেক্ষা করুন।",
      changes_requested: "মন্তব্য অনুযায়ী সংশোধন করে আবার জমা দিন।",
      approved: "প্রকাশ করা যাবে।",
      scheduled: "নির্ধারিত প্রকাশ এখনো হয়নি।",
      published: "প্রকাশ্য তালিকায় আছে।",
      suspended: "স্থগিত আছে; আপিল করা যাবে।",
      taken_down: "সরিয়ে নেওয়া হয়েছে; আপিল করা যাবে।",
      withdrawn: "প্রত্যাহার করা হয়েছে।",
    },
  },
  en: {
    title: "Publications", empty: "No publications yet.",
    draft: "Draft", in_review: "In review", changes_requested: "Changes requested",
    approved: "Approved", scheduled: "Waiting for scheduled publication",
    published: "Published", suspended: "Suspended", taken_down: "Taken down",
    withdrawn: "Withdrawn", free: "Free",
    missing: "Still missing", complete: "Ready to submit",
    reviewQueue: "Publication review", version: "version",
    next: {
      draft: "Complete the details and submit for review.",
      in_review: "Wait for the reviewer's decision.",
      changes_requested: "Fix per the comments and submit again.",
      approved: "Ready to publish.",
      scheduled: "Scheduled publication has not happened yet.",
      published: "Listed publicly.",
      suspended: "Suspended; an appeal can be filed.",
      taken_down: "Taken down; an appeal can be filed.",
      withdrawn: "Withdrawn.",
    },
  },
};

export function screenForPublication(pub, locale = "bn", completeness = null) {
  const t = L[locale === "en" ? "en" : "bn"];
  if (!pub)
    return `<section aria-label="${t.title}"><h1>${t.title}</h1><p>${t.empty}</p></section>`;
  const name = locale === "en" ? pub.titleEn : pub.titleBn;
  const desc = locale === "en" ? pub.descriptionEn : pub.descriptionBn;
  const terms = locale === "en" ? pub.licenceTermsEn : pub.licenceTermsBn;
  const price = pub.isFree ? t.free
    : `${esc(pub.priceMinor)} ${esc(pub.currency)}`;
  let checklist = "";
  if (completeness)
    checklist = completeness.complete
      ? `<p>${t.complete}</p>`
      : `<p>${t.missing}: ${completeness.missing.map(esc).join(", ")}</p>`;
  return `<section aria-label="${t.title}">` +
    `<h1 style="min-height:44px">${esc(name)}</h1>` +
    (desc ? `<p>${esc(desc)}</p>` : "") +
    `<p><strong>${esc(t[pub.status] ?? pub.status)}</strong> · ${price}` +
    (pub.liveVersionNo ? ` · ${t.version} ${esc(pub.liveVersionNo)}` : "") +
    `</p><p>${esc(t.next[pub.status] ?? "")}</p>` + checklist +
    (terms ? `<p>${esc(terms)}</p>` : "") +
    `</section>`;
}

export function screenForPublications(pubs, locale = "bn") {
  const t = L[locale === "en" ? "en" : "bn"];
  if (!pubs?.length)
    return `<section aria-label="${t.title}"><h1>${t.title}</h1><p>${t.empty}</p></section>`;
  return pubs.map((p) => screenForPublication(p, locale)).join("\n");
}

export function screenForReviewQueue(pubs, locale = "bn") {
  const t = L[locale === "en" ? "en" : "bn"];
  const pending = (pubs ?? []).filter((p) => p.pendingVersionNo !== null &&
    p.pendingVersionNo !== undefined);
  if (!pending.length)
    return `<section aria-label="${t.reviewQueue}"><h1>${t.reviewQueue}</h1><p>${t.empty}</p></section>`;
  return `<section aria-label="${t.reviewQueue}"><h1>${t.reviewQueue}</h1>` +
    pending.map((p) => screenForPublication(p, locale)).join("\n") + `</section>`;
}
