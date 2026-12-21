// Learning-progress screens (step 303): student dashboard progress
// card, course chapter list, lesson completion mark — one renderer
// over the service's role-scoped view, so screen numbers always match
// API numbers. bn/en, honest empty and blocked states, state as text
// (never colour alone), >=44px touch targets, all values escaped.
// No learner name/contact/age/evidence is ever rendered.
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

const L = {
  bn: {
    title: "আমার অগ্রগতি", courseTitle: "কোর্সের অগ্রগতি",
    empty: "এখনো কোনো কোর্সে ভর্তি নেই।",
    emptyCourse: "এই কোর্সে এখনো কোনো পাঠ নেই।",
    blocked: "অগ্রগতি এখন দেখানো যাচ্ছে না।",
    lessons: "পাঠ", completed: "সম্পন্ন", inProgress: "চলছে",
    notStarted: "শুরু হয়নি", verified: "যাচাইকৃত",
    removed: "কোর্স থেকে সরানো হয়েছে",
  },
  en: {
    title: "My progress", courseTitle: "Course progress",
    empty: "Not enrolled in any course yet.",
    emptyCourse: "This course has no lessons yet.",
    blocked: "Progress cannot be shown right now.",
    lessons: "lessons", completed: "Completed", inProgress: "In progress",
    notStarted: "Not started", verified: "verified",
    removed: "Removed from the course",
  },
};
const pick = (locale) => L[locale === "en" ? "en" : "bn"];
const nameOf = (row, locale) =>
  (locale === "en" ? row.titleEn : row.titleBn) ?? row.titleBn ?? row.titleEn ?? "";

function bar(percent, label) {
  const p = Math.max(0, Math.min(100, percent ?? 0));
  return `<div role="progressbar" aria-label="${esc(label)}" aria-valuenow="${p}" ` +
    `aria-valuemin="0" aria-valuemax="100" style="min-height:44px;display:flex;align-items:center;gap:8px">` +
    `<span style="flex:1;height:10px;background:#8884;border-radius:5px;overflow:hidden">` +
    `<span style="display:block;height:100%;width:${p}%;background:currentColor"></span></span>` +
    `<strong>${p}%</strong></div>`;
}

export function screenForCourseProgress(view, locale = "bn") {
  const t = pick(locale);
  if (!view)
    return `<section aria-label="${t.courseTitle}"><h1>${t.courseTitle}</h1><p>${t.blocked}</p></section>`;
  const title = nameOf(view, locale);
  if (view.empty)
    return `<section aria-label="${t.courseTitle}"><h1>${esc(title)}</h1><p>${t.emptyCourse}</p>${bar(0, t.courseTitle)}</section>`;
  const chapters = (view.chapters ?? []).map((ch) => {
    const lessons = (ch.lessons ?? []).map((l) => {
      const state = l.removed ? t.removed
        : l.state === "completed" ? `${t.completed}${l.verified ? ` (${t.verified})` : ""}`
        : l.state === "in_progress" ? `${t.inProgress} ${l.partialPercent}%`
        : t.notStarted;
      const mark = l.state === "completed" && !l.removed ? "✓ " : "";
      return `<li style="display:flex;min-height:44px;align-items:center;gap:8px">` +
        `<span>${mark}${esc(nameOf(l, locale))}</span><span>${esc(state)}</span></li>`;
    }).join("");
    return `<h3>${esc(nameOf(ch, locale))} — ${ch.percent}%</h3>` +
      (lessons ? `<ul>${lessons}</ul>` : "");
  }).join("");
  return `<section aria-label="${t.courseTitle}"><h1>${esc(title)}</h1>` +
    bar(view.percent, t.courseTitle) +
    `<p>${view.completedLessons}/${view.totalLessons} ${t.lessons} ${t.completed}` +
    ` · ${t.verified} ${view.verifiedPercent}%</p>${chapters}</section>`;
}

export function screenForMyProgress(view, locale = "bn") {
  const t = pick(locale);
  if (!view)
    return `<section aria-label="${t.title}"><h1>${t.title}</h1><p>${t.blocked}</p></section>`;
  if (view.empty)
    return `<section aria-label="${t.title}"><h1>${t.title}</h1><p>${t.empty}</p>${bar(0, t.title)}</section>`;
  const cards = (view.courses ?? []).map((c) =>
    `<article><h2>${esc(nameOf(c, locale))}</h2>${bar(c.percent, nameOf(c, locale))}` +
    `<p>${c.completedLessons}/${c.totalLessons} ${t.lessons} ${t.completed}</p></article>`).join("");
  return `<section aria-label="${t.title}"><h1>${t.title}</h1>` +
    bar(view.percent, t.title) +
    `<p>${view.completedLessons}/${view.totalLessons} ${t.lessons} ${t.completed}</p>${cards}</section>`;
}

export function screenForProgressError(locale = "bn") {
  const t = pick(locale);
  return `<section aria-label="${t.title}"><h1>${t.title}</h1><p role="alert">${t.blocked}</p></section>`;
}
