// Reputation-link screens (step 453): public profile summary,
// proposal-comparison list and the subject's own explained detail
// share one renderer over the service's role-scoped view. bn/en,
// status as text (never colour alone), honest "new" state with no
// invented score, >=44px touch targets, all values HTML-escaped.
// Counterpart and source identity never render.
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

const L = {
  bn: {
    title: "সুনাম", newState: "নতুন হিসাব — এখনো গণনাযোগ্য ঘটনা নেই, তাই নম্বর নেই।",
    score: "নম্বর", tier: "স্তর", confidence: "আস্থার মাত্রা",
    events: "গণনাযোগ্য ঘটনা", completed: "সম্পন্ন কাজ",
    reviews: "রিভিউ", average: "গড় তারকা",
    formula: "সূত্রের সংস্করণ", compare: "প্রস্তাব তুলনা",
    detail: "আমার সুনামের বিস্তারিত", contribution: "প্রভাব",
    appeal: "আপিল করুন", hints: "উন্নতির ইঙ্গিত",
    tiers: { new: "নতুন", emerging: "উঠতি", established: "প্রতিষ্ঠিত",
      trusted: "বিশ্বস্ত", exemplary: "অনুকরণীয়", at_risk: "ঝুঁকিতে" },
  },
  en: {
    title: "Reputation",
    newState: "New account — no counted events yet, so no score.",
    score: "Score", tier: "Tier", confidence: "Confidence",
    events: "Counted events", completed: "Completed work",
    reviews: "Reviews", average: "Average stars",
    formula: "Formula version", compare: "Proposal comparison",
    detail: "My reputation detail", contribution: "Contribution",
    appeal: "Appeal", hints: "Improvement hints",
    tiers: { new: "New", emerging: "Emerging",
      established: "Established", trusted: "Trusted",
      exemplary: "Exemplary", at_risk: "At risk" },
  },
};
const t = (locale) => L[locale === "en" ? "en" : "bn"];

export function screenForSummary(summary, locale = "bn") {
  const x = t(locale);
  if (!summary || summary.state === "new" || summary.score === null)
    return `<section aria-label="${x.title}"><h2>${x.title}</h2>` +
      `<p>${x.newState}</p>` +
      `<p>${x.completed}: ${esc(summary?.completedWorkCount ?? 0)}` +
      ` · ${x.events}: ${esc(summary?.eventCount ?? 0)}</p></section>`;
  return `<section aria-label="${x.title}"><h2>${x.title}</h2>` +
    `<p style="min-height:44px"><strong>${x.score}: ` +
    `${esc(summary.score)}</strong> · ${x.tier}: ` +
    `${esc(x.tiers[summary.tier] ?? summary.tier)} · ` +
    `${x.confidence}: ${esc(summary.confidence)}</p>` +
    `<p>${x.completed}: ${esc(summary.completedWorkCount)} · ` +
    `${x.events}: ${esc(summary.eventCount)} · ${x.reviews}: ` +
    `${esc(summary.reviewCount)}` +
    (summary.averageRating === null ? ""
      : ` · ${x.average}: ${esc(summary.averageRating)}`) +
    `</p><p>${x.formula}: ${esc(summary.formulaVersion)}</p></section>`;
}

export function screenForComparison(data, locale = "bn") {
  const x = t(locale);
  const rows = data?.subjects ?? [];
  const items = rows.map((s) =>
    `<li style="min-height:44px">${esc(s.subjectId)} — ` +
    (s.score === null ? esc(x.tiers.new)
      : `${x.score}: ${esc(s.score)} · ` +
        `${esc(x.tiers[s.tier] ?? s.tier)}`) +
    ` · ${x.completed}: ${esc(s.completedWorkCount)} · ` +
    `${x.events}: ${esc(s.eventCount)}</li>`).join("");
  return `<section aria-label="${x.compare}"><h2>${x.compare}</h2>` +
    `<ol>${items}</ol></section>`;
}

export function screenForMyDetail(detail, locale = "bn") {
  const x = t(locale);
  const lang = locale === "en" ? "en" : "bn";
  const events = detail?.events ?? [];
  const items = events.map((e) =>
    `<li style="min-height:44px"><strong>` +
    `${esc(e.label?.[lang] ?? e.type)}</strong>` +
    (e.rating ? ` · ${esc(e.rating)}` : "") +
    ` · ${esc(e.statusLabel?.[lang] ?? e.status)}` +
    ` · ${x.contribution}: ${esc(e.contribution)}` +
    (e.canAppeal
      ? ` <button type="submit" style="min-height:44px">` +
        `${x.appeal}</button>` : "") +
    `</li>`).join("");
  const hints = (detail?.improvementHints ?? [])
    .map((h) => `<li>${esc(h[lang])}</li>`).join("");
  return `<section aria-label="${x.detail}"><h2>${x.detail}</h2>` +
    screenForSummary(detail, locale) +
    (items ? `<ul>${items}</ul>` : `<p>${x.newState}</p>`) +
    (hints ? `<h3>${x.hints}</h3><ul>${hints}</ul>` : "") +
    `</section>`;
}
