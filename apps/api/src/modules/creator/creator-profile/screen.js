// Creator-profile screens (step 408): public profile and the owner's
// edit view share one renderer over the service's role-scoped view.
// bn/en, status as text (never colour alone), honest empty states,
// >=44px touch targets, single column for mobile, all values
// HTML-escaped. No follower count, income or invented rating is ever
// rendered — none exists in the payload. Evidence references and
// private fields are not screen payload either.
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

const L = {
  bn: {
    title: "ক্রিয়েটর প্রোফাইল", empty: "এখনো কোনো প্রোফাইল নেই।",
    unavailable: "এই প্রোফাইল এখন উপলব্ধ নয়।",
    noPhoto: "ছবি দেওয়া হয়নি।", skills: "দক্ষতা",
    works: "প্রকাশিত কাজ", noWorks: "এখনো কোনো প্রকাশিত কাজ নেই।",
    reviews: "রিভিউ", noReviews: "এখনো কোনো রিভিউ নেই।",
    orders: "সম্পন্ন অর্ডার", verified: "যাচাইকৃত",
    identity: "পরিচয়", organization: "প্রতিষ্ঠান",
    qualification: "যোগ্যতা",
    draft: "খসড়া", published: "প্রকাশিত", hidden: "লুকানো",
    suspended: "স্থগিত",
    publicField: "প্রকাশ্য", privateField: "শুধু আপনার",
    editTitle: "প্রোফাইল সম্পাদনা",
    name: "নাম", headline: "শিরোনাম", bio: "পরিচিতি",
    contactNote: "ইমেইল, ফোন ও পেআউট তথ্য কখনো প্রকাশ্য নয় এবং এখানে রাখাও হয় না।",
  },
  en: {
    title: "Creator profile", empty: "No profile yet.",
    unavailable: "This profile is not available now.",
    noPhoto: "No photo provided.", skills: "Skills",
    works: "Published works", noWorks: "No published works yet.",
    reviews: "Reviews", noReviews: "No reviews yet.",
    orders: "Completed orders", verified: "Verified",
    identity: "identity", organization: "organization",
    qualification: "qualification",
    draft: "Draft", published: "Published", hidden: "Hidden",
    suspended: "Suspended",
    publicField: "Public", privateField: "Only yours",
    editTitle: "Edit profile",
    name: "Name", headline: "Headline", bio: "Bio",
    contactNote: "Email, phone and payout details are never public and are not stored here.",
  },
};
const pick = (locale) => L[locale === "en" ? "en" : "bn"];
const local = (profile, field, locale) =>
  locale === "en" ? profile[`${field}En`] : profile[`${field}Bn`];

export function screenForCreatorProfile(profile, locale = "bn") {
  const t = pick(locale);
  if (!profile)
    return `<section aria-label="${t.title}"><h1>${t.title}</h1><p>${t.empty}</p></section>`;
  const badges = (profile.verificationLevels ?? [])
    .map((level) => `<span>${t.verified}: ${esc(t[level] ?? level)}</span>`)
    .join(" · ");
  const skills = (profile.skills ?? [])
    .map((s) => `<li style="min-height:44px">${esc(locale === "en" ? s.en : s.bn)}</li>`)
    .join("");
  const works = (profile.works ?? [])
    .map((w) => `<li style="min-height:44px">${esc(locale === "en" ? w.titleEn : w.titleBn)}</li>`)
    .join("");
  const links = (profile.links ?? [])
    .map((l) => `<li><a style="min-height:44px" href="${esc(l.url)}" rel="noopener noreferrer nofollow">${esc(l.label)}</a></li>`)
    .join("");
  const review = profile.reviewSummary && profile.reviewSummary.count > 0
    ? `<p>${t.reviews}: ${esc(profile.reviewSummary.average)} (${esc(profile.reviewSummary.count)})</p>`
    : `<p>${t.noReviews}</p>`;
  const orders = profile.completedOrders === null ||
      profile.completedOrders === undefined
    ? "" : `<p>${t.orders}: ${esc(profile.completedOrders)}</p>`;
  return `<section aria-label="${t.title}" style="display:flex;flex-direction:column;max-width:640px">` +
    `<h1 style="min-height:44px">${esc(local(profile, "displayName", locale))}</h1>` +
    (profile.avatarRef ? "" : `<p>${t.noPhoto}</p>`) +
    (badges ? `<p><strong>${badges}</strong></p>` : "") +
    `<p>${esc(local(profile, "headline", locale))}</p>` +
    `<p>${esc(local(profile, "bio", locale))}</p>` +
    `<h2>${t.skills}</h2><ul>${skills}</ul>` +
    (links ? `<ul>${links}</ul>` : "") +
    `<h2>${t.works}</h2>` +
    (works ? `<ul>${works}</ul>` : `<p>${t.noWorks}</p>`) +
    review + orders +
    `</section>`;
}

export function screenForCreatorProfileEdit(profile, locale = "bn") {
  const t = pick(locale);
  if (!profile)
    return `<section aria-label="${t.editTitle}"><h1>${t.editTitle}</h1><p>${t.empty}</p></section>`;
  const row = (label, value, visibility) =>
    `<p style="min-height:44px"><strong>${esc(label)}</strong> ` +
    `(${esc(visibility)}): ${esc(value ?? "")}</p>`;
  return `<section aria-label="${t.editTitle}" style="display:flex;flex-direction:column;max-width:640px">` +
    `<h1>${t.editTitle}</h1>` +
    `<p><strong>${esc(t[profile.status] ?? profile.status)}</strong></p>` +
    row(t.name, local(profile, "displayName", locale), t.publicField) +
    row(t.headline, local(profile, "headline", locale), t.publicField) +
    row(t.bio, local(profile, "bio", locale), t.publicField) +
    row(t.skills, (profile.skills ?? [])
      .map((s) => locale === "en" ? s.en : s.bn).join(", "), t.publicField) +
    `<p>${t.contactNote}</p>` +
    `</section>`;
}

export function screenForCreatorProfileUnavailable(locale = "bn") {
  const t = pick(locale);
  return `<section aria-label="${t.title}"><h1>${t.title}</h1><p>${t.unavailable}</p></section>`;
}
