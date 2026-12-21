// Student-dashboard screens (step 348): main dashboard, my-courses
// list, next-lesson card — one renderer over the service's
// role-scoped view, so screen numbers always match API numbers.
// bn/en, honest empty / all-completed / partial-blocked states,
// state as text (never colour alone), >=44px touch targets, all
// values escaped, small-screen friendly. No learner name/contact/
// age, no ranking, no comparison, no advertisement is ever rendered.
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

const L = {
  bn: {
    title: "আমার ড্যাশবোর্ড", courses: "আমার কোর্স", next: "পরের পাঠ",
    whatNow: "এখন কী করব",
    empty: "এখনো কোনো কোর্সে ভর্তি নেই — পছন্দের কোর্স বেছে শুরু করুন।",
    allCompleted: "সব কোর্স সম্পন্ন — অভিনন্দন! নতুন কোর্স বেছে এগিয়ে যান।",
    blocked: "ড্যাশবোর্ড এখন দেখানো যাচ্ছে না।",
    partial: "কিছু কার্ড এখন লোড হয়নি; বাকিগুলো ঠিক আছে।",
    cardBlocked: "এই কার্ডের তথ্য এখন পাওয়া যাচ্ছে না।",
    cardEmpty: "এখানে এখনো তথ্য নেই।",
    continueCourse: "চলমান কোর্স এগিয়ে নিন",
    startCourse: "নতুন কোর্স শুরু করুন",
    noNext: "পরের পাঠ এখন ঠিক করা যাচ্ছে না।",
    lessons: "পাঠ", of: "/", percent: "%",
    enrolled: "ভর্তি কোর্স", active: "চলমান", completed: "সম্পন্ন",
    status: { active: "চলমান", completed: "সম্পন্ন", paused: "বিরতিতে" },
    widget: {
      progress: "অগ্রগতি", streak: "ধারাবাহিকতা",
      mistakes: "ভুলের খাতা", languagePath: "ভাষা-পথ",
    },
    progressLine: (d) => `${d.completedLessons}${"/"}${d.totalLessons} পাঠ` +
      (d.percent === null ? "" : ` (${d.percent}%)`),
    streakLine: (d) => `বর্তমান ধারা ${d.currentStreak} দিন · সেরা ${d.bestStreak} দিন`,
    mistakesLine: (d) => `খোলা ভুল ${d.openCount} · আজ পর্যালোচনা ${d.dueReviewCount}`,
    languageLine: (d) => `${d.languageCode} · ${d.level} · ${d.completedUnits}/${d.totalUnits} একক`,
  },
  en: {
    title: "My dashboard", courses: "My courses", next: "Next lesson",
    whatNow: "What should I do now",
    empty: "Not enrolled in any course yet — pick a course to start.",
    allCompleted: "All courses completed — well done! Pick a new course to go further.",
    blocked: "Your dashboard cannot be shown right now.",
    partial: "Some cards did not load; the rest are fine.",
    cardBlocked: "This card's data is unavailable right now.",
    cardEmpty: "Nothing here yet.",
    continueCourse: "Continue your course",
    startCourse: "Start a new course",
    noNext: "The next lesson cannot be decided right now.",
    lessons: "lessons", of: "/", percent: "%",
    enrolled: "Enrolled courses", active: "Active", completed: "Completed",
    status: { active: "Active", completed: "Completed", paused: "Paused" },
    widget: {
      progress: "Progress", streak: "Streak",
      mistakes: "Mistake notebook", languagePath: "Language path",
    },
    progressLine: (d) => `${d.completedLessons}/${d.totalLessons} lessons` +
      (d.percent === null ? "" : ` (${d.percent}%)`),
    streakLine: (d) => `Current streak ${d.currentStreak} days · best ${d.bestStreak} days`,
    mistakesLine: (d) => `Open mistakes ${d.openCount} · due for review ${d.dueReviewCount}`,
    languageLine: (d) => `${d.languageCode} · ${d.level} · ${d.completedUnits}/${d.totalUnits} units`,
  },
};
const pick = (locale) => L[locale === "en" ? "en" : "bn"];
const title = (t, locale) => esc(locale === "en" ? t?.en : t?.bn);
const card = (label, inner) =>
  `<section aria-label="${esc(label)}" style="min-height:44px">` +
  `<h2>${esc(label)}</h2>${inner}</section>`;

export function screenForNext(next, locale = "bn") {
  const t = pick(locale);
  if (!next) return card(t.next, `<p>${t.blocked}</p>`);
  if (next.state === "no_courses")
    return card(t.next, `<p>${t.empty}</p>`);
  if (next.state === "all_completed")
    return card(t.next, `<p>${t.allCompleted}</p>`);
  if (next.state !== "ready")
    return card(t.next, `<p role="alert">${t.noNext}</p>`);
  const verb = next.reason === "continue_course"
    ? t.continueCourse : t.startCourse;
  const lesson = next.lesson
    ? `<p style="min-height:44px;display:flex;align-items:center">` +
      `<strong>${title(next.lesson.title, locale)}</strong></p>` : "";
  return card(t.next,
    `<p>${t.whatNow}: ${verb}</p>` +
    `<p>${title(next.courseTitle, locale)}</p>${lesson}`);
}

export function screenForCourses(view, locale = "bn") {
  const t = pick(locale);
  if (!view) return card(t.courses, `<p>${t.blocked}</p>`);
  const courses = view.courses ?? [];
  if (courses.length === 0)
    return card(t.courses, `<p>${t.empty}</p>`);
  const items = courses.map((c) =>
    `<li style="min-height:44px;display:flex;flex-direction:column;` +
    `justify-content:center">` +
    `<span><strong>${title(c.title, locale)}</strong> · ` +
    `${esc(t.status[c.status] ?? c.status)}</span>` +
    `<span>${c.completedLessons}${t.of}${c.totalLessons} ${t.lessons}` +
    (c.percent === null ? "" : ` (${c.percent}${t.percent})`) +
    `</span></li>`).join("");
  return card(t.courses,
    `<ul style="list-style:none;padding:0;display:flex;` +
    `flex-direction:column;gap:8px">${items}</ul>`);
}

function widgetCard(w, locale) {
  const t = pick(locale);
  const label = t.widget[w.key] ?? w.key;
  if (w.state === "blocked")
    return card(label, `<p role="alert">${t.cardBlocked}</p>`);
  if (w.state === "empty" || !w.data)
    return card(label, `<p>${t.cardEmpty}</p>`);
  const line = { progress: t.progressLine, streak: t.streakLine,
    mistakes: t.mistakesLine, languagePath: t.languageLine }[w.key];
  return card(label, `<p>${esc(line ? line(w.data) : "")}</p>`);
}

export function screenForDashboard(view, locale = "bn") {
  const t = pick(locale);
  if (!view)
    return `<section aria-label="${t.title}"><h1>${t.title}</h1>` +
      `<p role="alert">${t.blocked}</p></section>`;
  const s = view.summary ?? {};
  const head = `<section aria-label="${t.title}"><h1>${t.title}</h1>` +
    (view.state === "empty" ? `<p>${t.empty}</p>` : "") +
    (view.state === "all_completed" ? `<p>${t.allCompleted}</p>` : "") +
    (view.partial ? `<p role="alert">${t.partial}</p>` : "") +
    `<p style="min-height:44px;display:flex;align-items:center;gap:8px;flex-wrap:wrap">` +
    `<span>${t.enrolled} ${s.enrolledCourses ?? 0}</span>` +
    `<span>${t.active} ${s.activeCourses ?? 0}</span>` +
    `<span>${t.completed} ${s.completedCourses ?? 0}</span>` +
    `<span>${s.completedLessons ?? 0}${t.of}${s.totalLessons ?? 0} ${t.lessons}</span></p>`;
  const widgets = (view.widgets ?? [])
    .map((w) => widgetCard(w, locale)).join("");
  return head + screenForNext(view.next, locale) + widgets +
    screenForCourses(view, locale) + `</section>`;
}

export function screenForDashboardError(locale = "bn") {
  const t = pick(locale);
  return `<section aria-label="${t.title}"><h1>${t.title}</h1>` +
    `<p role="alert">${t.blocked}</p></section>`;
}
