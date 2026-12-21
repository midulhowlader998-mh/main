// Admission screens (step 248): applicant status, admin review queue and
// guardian status view share one renderer with role-scoped data from the
// service. bn/en labels, honest empty state, status as text (never colour
// alone), >=44px touch targets, all values HTML-escaped. The guardian
// screen renders only the guardianView shape: no document fileRefs, no
// answers, no contact details ever reach it.
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

const L = {
  bn: { title: "ভর্তি", queue: "পর্যালোচনা-সারি", guardian: "সন্তানের ভর্তির অবস্থা",
    empty: "এখনো কোনো আবেদন নেই।", section: "সেকশন", waitlist: "অপেক্ষমাণ ক্রম",
    reason: "কারণ", documents: "নথি",
    status: { draft: "খসড়া", submitted: "জমা হয়েছে", under_review: "পর্যালোচনায়",
      documents_required: "নথি দরকার", waitlisted: "অপেক্ষমাণ", offered: "আসন প্রস্তাবিত",
      accepted: "প্রস্তাব গৃহীত", enrolled: "ভর্তি সম্পন্ন", rejected: "প্রত্যাখ্যাত",
      declined: "প্রস্তাব ফিরিয়ে দেওয়া", withdrawn: "প্রত্যাহার করা",
      expired: "প্রস্তাবের মেয়াদ শেষ" },
    doc: { pending: "বাকি", submitted: "জমা হয়েছে", verified: "যাচাইকৃত",
      rejected: "প্রত্যাখ্যাত" } },
  en: { title: "Admission", queue: "Review queue", guardian: "Your child's admission status",
    empty: "No applications yet.", section: "Section", waitlist: "Waitlist position",
    reason: "Reason", documents: "Documents",
    status: { draft: "Draft", submitted: "Submitted", under_review: "Under review",
      documents_required: "Documents required", waitlisted: "Waitlisted",
      offered: "Seat offered", accepted: "Offer accepted", enrolled: "Enrolled",
      rejected: "Rejected", declined: "Offer declined", withdrawn: "Withdrawn",
      expired: "Offer expired" },
    doc: { pending: "Pending", submitted: "Submitted", verified: "Verified",
      rejected: "Rejected" } },
};
const t = (locale) => L[locale === "en" ? "en" : "bn"];
const row = (inner) =>
  `<li style="display:flex;min-height:44px;align-items:center;gap:8px;flex-wrap:wrap">${inner}</li>`;

function statusLine(app, locale) {
  const x = t(locale);
  const parts = [`<strong>${esc(x.status[app.status] ?? app.status)}</strong>`];
  if (app.waitlistPosition) parts.push(`${esc(x.waitlist)}: ${esc(app.waitlistPosition)}`);
  if (app.sectionId) parts.push(`${esc(x.section)}: ${esc(app.sectionId)}`);
  if (app.decisionReason) parts.push(`${esc(x.reason)}: ${esc(app.decisionReason)}`);
  return parts.join(" · ");
}

/** Applicant's own application status (full own record from the service). */
export function screenForApplication(app, locale = "bn") {
  const x = t(locale);
  if (!app) return `<section aria-label="${esc(x.title)}"><h1>${esc(x.title)}</h1>` +
    `<p>${esc(x.empty)}</p></section>`;
  const docs = (app.documents ?? []).map((d) =>
    row(`<span>${esc(d.label ?? d.key)}</span><span>${esc(x.doc[d.status] ?? d.status)}</span>`),
  ).join("");
  return `<section aria-label="${esc(x.title)}"><h1>${esc(app.fullName)}</h1>` +
    `<p>${statusLine(app, locale)}</p>` +
    (docs ? `<h2>${esc(x.documents)}</h2><ul style="list-style:none;padding:0;margin:0">${docs}</ul>` : "") +
    `</section>`;
}

/** Admin review queue: names + status text only, decisions happen via API. */
export function screenForReviewQueue(applications, locale = "bn") {
  const x = t(locale);
  if (!applications?.length)
    return `<section aria-label="${esc(x.queue)}"><h1>${esc(x.queue)}</h1>` +
      `<p>${esc(x.empty)}</p></section>`;
  const rows = applications.map((a) =>
    row(`<span>${esc(a.fullName)}</span><span>${statusLine(a, locale)}</span>`)).join("");
  return `<section aria-label="${esc(x.queue)}"><h1>${esc(x.queue)}</h1>` +
    `<ul style="list-style:none;padding:0;margin:0">${rows}</ul></section>`;
}

/** Guardian view: renders only the guardianView shape from the service. */
export function screenForGuardian(view, locale = "bn") {
  const x = t(locale);
  if (!view) return `<section aria-label="${esc(x.guardian)}"><h1>${esc(x.guardian)}</h1>` +
    `<p>${esc(x.empty)}</p></section>`;
  const docs = (view.documents ?? []).map((d) =>
    row(`<span>${esc(d.label ?? d.key)}</span><span>${esc(x.doc[d.status] ?? d.status)}</span>`),
  ).join("");
  return `<section aria-label="${esc(x.guardian)}"><h1>${esc(view.applicantName)}</h1>` +
    `<p>${esc(view.cycleTitle)}</p><p>${statusLine(view, locale)}</p>` +
    (docs ? `<h2>${esc(x.documents)}</h2><ul style="list-style:none;padding:0;margin:0">${docs}</ul>` : "") +
    `</section>`;
}
