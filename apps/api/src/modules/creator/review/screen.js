// Review screens (step 428): product review list with aggregate
// and distribution, write-review star picker, seller response
// area and moderation queue share one renderer over the service's
// role-scoped view. bn/en, status as text (never colour alone),
// honest empty state with no invented average, >=44px touch
// targets, all values HTML-escaped. Buyer identity never renders.
const esc = (s) => String(s ?? "").replace(/[&<>\"]/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

const L = {
  bn: {
    title: "রিভিউ", empty: "এখনো কোনো রিভিউ নেই।",
    noAverage: "গড় এখনো নেই, কারণ রিভিউ শূন্য।",
    average: "গড়", basedOn: "টি রিভিউর ভিত্তিতে",
    verified: "যাচাই করা ক্রেতা", refunded: "ফেরত পাওয়া ক্রয়",
    version: "কেনা সংস্করণ", helpful: "সহায়ক",
    sellerResponse: "বিক্রেতার জবাব",
    responsePending: "বিক্রেতার জবাব পর্যালোচনায় আছে।",
    editedAfter: "জবাবের পর রিভিউ সম্পাদিত হয়েছে।",
    write: "রিভিউ লিখুন", stars: "তারকা বাছুন",
    yourReview: "আপনার মতামত", submit: "রিভিউ জমা দিন",
    onlyVerified: "শুধু যাচাই করা ক্রয়ের ভিত্তিতে রিভিউ দেওয়া যায়।",
    respond: "জবাব দিন", queue: "রিভিউ মডারেশন",
    queueEmpty: "পর্যালোচনার অপেক্ষায় কিছু নেই।",
    pending_moderation: "পর্যালোচনায়", published: "প্রকাশিত",
    removed: "সরিয়ে নেওয়া হয়েছে", withdrawn: "প্রত্যাহার করা",
    star: "তারকা",
  },
  en: {
    title: "Reviews", empty: "No reviews yet.",
    noAverage: "No average yet, because there are zero reviews.",
    average: "Average", basedOn: "review(s)",
    verified: "Verified buyer", refunded: "Refunded purchase",
    version: "Purchased version", helpful: "Helpful",
    sellerResponse: "Seller response",
    responsePending: "The seller response is under moderation.",
    editedAfter: "The review was edited after the response.",
    write: "Write a review", stars: "Choose stars",
    yourReview: "Your review", submit: "Submit review",
    onlyVerified: "Reviews require a verified purchase.",
    respond: "Respond", queue: "Review moderation",
    queueEmpty: "Nothing is waiting for moderation.",
    pending_moderation: "In moderation", published: "Published",
    removed: "Removed", withdrawn: "Withdrawn",
    star: "star",
  },
};
const t = (locale) => L[locale === "en" ? "en" : "bn"];

export function screenForReview(review, locale = "bn") {
  const x = t(locale);
  if (!review)
    return `<section aria-label="${x.title}"><h2>${x.title}</h2><p>${x.empty}</p></section>`;
  const badges = [x.verified];
  if (review.purchaseRefunded) badges.push(x.refunded);
  if (review.purchasedVersion !== null && review.purchasedVersion !== undefined)
    badges.push(`${x.version}: ${esc(review.purchasedVersion)}`);
  let response = "";
  if (review.response?.status === "published")
    response = `<div><strong>${x.sellerResponse}</strong>` +
      `<p>${esc(review.response.body)}</p></div>`;
  else if (review.response?.status === "pending_moderation")
    response = `<p>${x.responsePending}</p>`;
  return `<article aria-label="${x.title}">` +
    `<p style="min-height:44px"><strong>${esc(review.rating)} ${x.star}</strong>` +
    ` · ${badges.map(esc).join(" · ")}</p>` +
    `<p>${esc(review.body)}</p>` +
    (review.editedAfterResponse ? `<p>${x.editedAfter}</p>` : "") +
    `<p>${x.helpful}: ${esc(review.helpfulCount ?? 0)}</p>` +
    response + `</article>`;
}

export function screenForProductReviews(data, locale = "bn") {
  const x = t(locale);
  const agg = data?.aggregate;
  const reviews = data?.reviews ?? [];
  if (!agg || agg.count === 0)
    return `<section aria-label="${x.title}"><h2>${x.title}</h2>` +
      `<p>${x.empty}</p><p>${x.noAverage}</p></section>`;
  const dist = [5, 4, 3, 2, 1].map((s) =>
    `<li>${s} ${x.star}: ${esc(agg.distribution[s] ?? 0)}</li>`).join("");
  return `<section aria-label="${x.title}"><h2>${x.title}</h2>` +
    `<p><strong>${x.average}: ${esc(agg.average)}</strong>` +
    ` (${esc(agg.count)} ${x.basedOn})</p><ul>${dist}</ul>` +
    reviews.map((r) => screenForReview(r, locale)).join("\n") +
    `</section>`;
}

export function screenForReviewForm(locale = "bn") {
  const x = t(locale);
  const stars = [1, 2, 3, 4, 5].map((s) =>
    `<label style="display:inline-block;min-width:44px;min-height:44px">` +
    `<input type="radio" name="rating" value="${s}"> ${s} ${x.star}</label>`
  ).join("");
  return `<section aria-label="${x.write}"><h2>${x.write}</h2>` +
    `<p>${x.onlyVerified}</p>` +
    `<fieldset><legend>${x.stars}</legend>${stars}</fieldset>` +
    `<label>${x.yourReview}` +
    `<textarea name="body" rows="4" style="min-height:44px"></textarea></label>` +
    `<button type="submit" style="min-height:44px">${x.submit}</button>` +
    `</section>`;
}

export function screenForSellerResponse(review, locale = "bn") {
  const x = t(locale);
  return `<section aria-label="${x.respond}">` +
    screenForReview(review, locale) +
    `<label>${x.sellerResponse}` +
    `<textarea name="body" rows="3" style="min-height:44px"></textarea></label>` +
    `<button type="submit" style="min-height:44px">${x.respond}</button>` +
    `</section>`;
}

export function screenForModerationQueue(queue, locale = "bn") {
  const x = t(locale);
  const reviews = queue?.reviews ?? [];
  const responses = queue?.responses ?? [];
  const reports = queue?.reports ?? [];
  if (!reviews.length && !responses.length && !reports.length)
    return `<section aria-label="${x.queue}"><h2>${x.queue}</h2>` +
      `<p>${x.queueEmpty}</p></section>`;
  const items = reviews.map((r) =>
    `<article><p><strong>${esc(x[r.status] ?? r.status)}</strong>` +
    ` · ${esc(r.rating)} ${x.star}</p><p>${esc(r.body)}</p></article>`);
  for (const resp of responses)
    items.push(`<article><p><strong>${x.sellerResponse}</strong>` +
      ` · ${esc(x.pending_moderation)}</p><p>${esc(resp.body)}</p></article>`);
  for (const rep of reports)
    items.push(`<article><p><strong>${esc(rep.reasonCode)}</strong></p>` +
      (rep.detail ? `<p>${esc(rep.detail)}</p>` : "") + `</article>`);
  return `<section aria-label="${x.queue}"><h2>${x.queue}</h2>` +
    items.join("\n") + `</section>`;
}
