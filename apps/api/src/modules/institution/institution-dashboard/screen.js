// Institution-dashboard screens (step 353): main dashboard, class
// breakdown, report list. bn/en labels, honest blocked / unavailable
// / empty / suppressed states as text (never colour alone, never a
// fabricated zero), >=44px touch targets, mobile-first wrapping,
// all values escaped. The screen renders exactly the API numbers.
const esc = (s) => String(s ?? "").replace(/[&<>\"]/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

const L = {
  bn: { title: "প্রতিষ্ঠান ড্যাশবোর্ড", classesTitle: "শ্রেণিভিত্তিক বিবরণ",
    reportsTitle: "প্রতিবেদনের তালিকা",
    enrollment: "শিক্ষার্থী", teachers: "শিক্ষক", classes: "শ্রেণি",
    courses: "কোর্স", results: "ফল (মূল্যায়িত)", admissions: "ভর্তি অপেক্ষমাণ",
    blocked_no_source: "তথ্যের উৎস যুক্ত নেই — সংখ্যা দেখানো যাচ্ছে না",
    unavailable: "তথ্য এখন পাওয়া যাচ্ছে না",
    not_in_scope: "আপনার পরিধির বাইরে",
    empty: "এই প্রতিষ্ঠানে এখনো কোনো তথ্য নেই।",
    partial: "কিছু অংশের তথ্য পাওয়া যায়নি; বাকিগুলো নিচে আছে।",
    suppressed: "ছোট দল — ব্যক্তি চেনা এড়াতে আড়াল করা হয়েছে",
    mismatch: "শ্রেণির যোগফল মোট শিক্ষার্থীর সঙ্গে মেলেনি — যাচাই দরকার",
    ownClasses: "কেবল আপনার শ্রেণিগুলো",
    studentsInClass: "শিক্ষার্থী", average: "গড়", passed: "উত্তীর্ণ",
    available: "পাওয়া যাচ্ছে", notAvailable: "পাওয়া যাচ্ছে না",
    snapshots: "সংরক্ষিত সমষ্টি-চিত্র" },
  en: { title: "Institution dashboard", classesTitle: "Class breakdown",
    reportsTitle: "Reports",
    enrollment: "Students", teachers: "Teachers", classes: "Classes",
    courses: "Courses", results: "Results (assessed)",
    admissions: "Admissions pending",
    blocked_no_source: "No data source connected — no number to show",
    unavailable: "Data unavailable right now",
    not_in_scope: "Outside your scope",
    empty: "This institution has no data yet.",
    partial: "Some sections could not be loaded; the rest are below.",
    suppressed: "Small group — hidden to avoid identifying anyone",
    mismatch: "Class total does not match enrollment — needs checking",
    ownClasses: "Your classes only",
    studentsInClass: "students", average: "average", passed: "passed",
    available: "Available", notAvailable: "Not available",
    snapshots: "Saved aggregate snapshots" },
};
const pick = (locale) => L[locale === "en" ? "en" : "bn"];

function card(t, label, section, valueOf) {
  const body = section?.state === "ready"
    ? `<strong>${esc(valueOf(section.data) ?? "—")}</strong>`
    : `<span>${esc(t[section?.state] ?? t.unavailable)}</span>`;
  return `<li style="flex:1 1 140px;min-height:44px">` +
    `<span>${esc(label)}</span> ${body}</li>`;
}

export function screenForDashboard(dashboard, locale = "bn") {
  const t = pick(locale);
  const s = dashboard?.sections ?? {};
  const cards = [
    card(t, t.enrollment, s.enrollment, (d) => d.studentCount),
    card(t, t.teachers, s.teachers, (d) => d.teacherCount),
    card(t, t.classes, s.classes, (d) => d.classCount),
    card(t, t.courses, s.courses, (d) => d.courseCount),
    card(t, t.results, s.results, (d) => d.institution.suppressed
      ? t.suppressed : d.institution.assessedCount),
    card(t, t.admissions, s.admissions, (d) => d.pendingCount),
  ].join("");
  const notes = [
    dashboard?.scope === "own_classes" ? `<p>${t.ownClasses}</p>` : "",
    dashboard?.status === "partial" ? `<p>${t.partial}</p>` : "",
    dashboard?.empty ? `<p>${t.empty}</p>` : "",
    dashboard?.reconciliation?.matches === false
      ? `<p>${t.mismatch}</p>` : "",
  ].join("");
  return `<section aria-label="${t.title}"><h1>${t.title}</h1>${notes}` +
    `<ul style="list-style:none;padding:0;margin:0;display:flex;` +
    `flex-wrap:wrap;gap:8px">${cards}</ul></section>`;
}

export function screenForClasses(result, locale = "bn") {
  const t = pick(locale);
  if (result?.state !== "ready")
    return `<section aria-label="${t.classesTitle}">` +
      `<h1>${t.classesTitle}</h1>` +
      `<p>${esc(t[result?.state] ?? t.unavailable)}</p></section>`;
  const rows = (result.items ?? []).map((c) => {
    const r = c.result;
    const resultText = !r ? ""
      : r.suppressed ? ` · ${t.suppressed}`
      : ` · ${t.passed}: ${esc(r.passedCount ?? "—")}` +
        ` · ${t.average}: ${esc(r.averageScore ?? "—")}`;
    return `<li style="display:flex;min-height:44px;align-items:center;` +
      `gap:8px;flex-wrap:wrap"><span>${esc(c.label ?? c.classId)}</span>` +
      `<span>${esc(c.studentCount)} ${t.studentsInClass}</span>` +
      `<span>${resultText}</span></li>`;
  }).join("");
  const body = rows
    ? `<ul style="list-style:none;padding:0;margin:0">${rows}</ul>`
    : `<p>${t.empty}</p>`;
  return `<section aria-label="${t.classesTitle}">` +
    `<h1>${t.classesTitle}</h1>${body}</section>`;
}

export function screenForReports(result, locale = "bn") {
  const t = pick(locale);
  const rows = (result?.reports ?? []).map((r) =>
    `<li style="display:flex;min-height:44px;align-items:center;` +
    `gap:8px;flex-wrap:wrap"><span>${esc(t[r.key] ?? r.key)}</span>` +
    `<span>${r.available ? t.available : t.notAvailable}</span></li>`)
    .join("");
  return `<section aria-label="${t.reportsTitle}">` +
    `<h1>${t.reportsTitle}</h1>` +
    `<ul style="list-style:none;padding:0;margin:0">${rows}</ul>` +
    `<p>${t.snapshots}: ${esc(result?.snapshots?.length ?? 0)}</p></section>`;
}
