// Website-draft screens (step 233): editor list, mobile preview and
// publish-review checklist. bn/en labels, honest empty states, status
// as text (never colour alone), >=44px touch targets, all escaped.
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

const L = {
  bn: { title: "ওয়েবসাইট খসড়া", empty: "এখনো কোনো খসড়া নেই।",
    draft: "খসড়া", publish_pending: "প্রকাশ-পর্যালোচনায়",
    published: "প্রকাশিত", pages: "পৃষ্ঠা", emptyPages: "খালি পৃষ্ঠা",
    preview: "পূর্বরূপ", noContent: "এই পৃষ্ঠায় এখনো লেখা নেই।",
    noFacts: "প্রতিষ্ঠানের তথ্য এখনো বসানো হয়নি।",
    themeFallback: "নির্বাচিত থিম আর নেই; বিকল্প থিমে দেখানো হচ্ছে।",
    review: "প্রকাশ-পর্যালোচনা", ready: "প্রকাশের জন্য প্রস্তুত",
    blocked: "প্রকাশ আটকে আছে", warnings: "সতর্কবার্তা",
    classes: "ক্লাস", subjects: "বিষয়", contact: "যোগাযোগ" },
  en: { title: "Website draft", empty: "No draft yet.",
    draft: "Draft", publish_pending: "In publish review",
    published: "Published", pages: "pages", emptyPages: "empty pages",
    preview: "Preview", noContent: "This page has no text yet.",
    noFacts: "Institution facts have not been added yet.",
    themeFallback: "The chosen theme is gone; showing a fallback theme.",
    review: "Publish review", ready: "Ready to publish",
    blocked: "Publishing is blocked", warnings: "Warnings",
    classes: "Classes", subjects: "Subjects", contact: "Contact" },
};
const pick = (locale) => L[locale === "en" ? "en" : "bn"];
const name = (facts, locale) =>
  (locale === "en" ? facts.nameEn || facts.nameBn : facts.nameBn || facts.nameEn);

export function screenForDrafts(drafts, locale = "bn") {
  const t = pick(locale);
  const rows = (drafts ?? []).map((d) =>
    `<li><a href="/site/website-draft/${esc(d.id)}" ` +
    `style="display:flex;min-height:44px;align-items:center;gap:8px">` +
    `<span>${esc(name(d.facts, locale) || d.institutionId)}</span>` +
    `<span>${esc(t[d.status] ?? d.status)}</span>` +
    `<span>${esc(d.counts.pages)} ${t.pages}</span>` +
    `<span>${esc(d.counts.emptyPages)} ${t.emptyPages}</span></a></li>`).join("");
  const body = rows
    ? `<ul style="list-style:none;padding:0;margin:0">${rows}</ul>`
    : `<p>${t.empty}</p>`;
  return `<section aria-label="${t.title}"><h1>${t.title}</h1>${body}</section>`;
}

export function screenForPreview(preview, locale = "bn") {
  const t = pick(locale);
  const f = preview.facts;
  const title = name(f, locale);
  const facts = title
    ? `<h1>${esc(title)}</h1>` +
      (f.classes.length ? `<p>${t.classes}: ${esc(f.classes.join(", "))}</p>` : "") +
      (f.subjects.length ? `<p>${t.subjects}: ${esc(f.subjects.join(", "))}</p>` : "") +
      (f.email || f.phone
        ? `<p>${t.contact}: ${esc([f.email, f.phone].filter(Boolean).join(" · "))}</p>` : "")
    : `<p>${t.noFacts}</p>`;
  const pages = preview.pages.map((p) => {
    const body = locale === "en" ? p.bodyEn || p.bodyBn : p.bodyBn || p.bodyEn;
    const heading = locale === "en" ? p.titleEn || p.titleBn : p.titleBn || p.titleEn;
    return `<article><h2>${esc(heading)}</h2>` +
      (body ? `<p>${esc(body)}</p>` : `<p>${t.noContent}</p>`) + `</article>`;
  }).join("");
  const warn = preview.themeFallback ? `<p role="alert">${t.themeFallback}</p>` : "";
  const primary = preview.theme?.tokens?.primary ?? "#14532d";
  return `<section aria-label="${t.preview}" ` +
    `style="max-width:480px;margin:0 auto;border-top:6px solid ${esc(primary)}">` +
    `${warn}${facts}${pages}</section>`;
}

export function screenForReview(checklist, locale = "bn") {
  const t = pick(locale);
  const blockers = checklist.blockers.map((b) =>
    `<li style="min-height:44px">${esc(b)}</li>`).join("");
  const warnings = checklist.warnings.map((w) =>
    `<li style="min-height:44px">${esc(w)}</li>`).join("");
  return `<section aria-label="${t.review}"><h1>${t.review}</h1>` +
    `<p>${checklist.ready ? t.ready : t.blocked}</p>` +
    (blockers ? `<ul>${blockers}</ul>` : "") +
    (warnings ? `<h2>${t.warnings}</h2><ul>${warnings}</ul>` : "") +
    `</section>`;
}
