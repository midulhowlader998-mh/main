// Course-catalog screens (step 288): teacher course list, learner
// course list and course detail share one renderer over the service's
// role-scoped view. bn/en status and titles, honest empty state,
// status and locked state as text (never colour alone), >=44px touch
// targets, all values HTML-escaped. Lesson contentRefs are never
// rendered — they are not part of any screen payload by design.
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const L = {
  bn: {
    title: "কোর্স", empty: "এখনো কোনো কোর্স নেই।",
    emptyModules: "এখনো কোনো module বসানো হয়নি।",
    draft: "খসড়া", in_review: "পর্যালোচনায়", published: "প্রকাশিত", archived: "বন্ধ",
    free: "বিনামূল্যে", learners: "শিক্ষার্থী", lessons: "পাঠ",
    locked: "ভর্তি হলে খুলবে", preview: "বিনামূল্যে দেখা যাবে",
    enrollmentClosed: "ভর্তি বন্ধ",
    all_ages: "সব বয়সের জন্য", guardian_required: "অভিভাবকের সম্মতি লাগবে",
    adults_only: "শুধু প্রাপ্তবয়স্কদের জন্য",
  },
  en: {
    title: "Courses", empty: "No courses yet.",
    emptyModules: "No modules placed yet.",
    draft: "Draft", in_review: "In review", published: "Published", archived: "Closed",
    free: "Free", learners: "learners", lessons: "lessons",
    locked: "Enroll to open", preview: "Free preview",
    enrollmentClosed: "Enrollment closed",
    all_ages: "All ages", guardian_required: "Guardian consent required",
    adults_only: "Adults only",
  },
};

export function screenForCourse(course, locale = "bn") {
  const t = L[locale === "en" ? "en" : "bn"];
  if (!course) return `<section aria-label="${t.title}"><h1>${t.title}</h1><p>${t.empty}</p></section>`;
  const name = locale === "en" ? course.titleEn : course.titleBn;
  const price = course.free ? t.free : `${esc(course.priceMinor)} ${esc(course.currency)}`;
  const modules = (course.modules ?? []).map((m) => {
    const moduleName = locale === "en" ? m.titleEn : m.titleBn;
    const lessons = (m.lessons ?? []).map((l) => {
      const lessonName = locale === "en" ? l.titleEn : l.titleBn;
      const state = l.locked ? t.locked : (l.freePreview ? t.preview : "");
      return `<li style="display:flex;min-height:44px;align-items:center;gap:8px">` +
        `<span>${esc(lessonName)}</span>` +
        (state ? `<span>${esc(state)}</span>` : "") + `</li>`;
    }).join("");
    return `<h3>${esc(moduleName)}</h3>` + (lessons ? `<ul>${lessons}</ul>` : "");
  }).join("");
  const suitability = course.childSuitability ? t[course.childSuitability] : "";
  return `<section aria-label="${t.title}"><h1>${esc(name)}</h1>` +
    `<p><strong>${esc(t[course.status] ?? course.status)}</strong> · ${price} · ` +
    `${esc(course.learnerCount)} ${t.learners} · ${esc(course.lessonCount)} ${t.lessons}` +
    (suitability ? ` · ${esc(suitability)}` : "") +
    (course.status === "published" && !course.enrollmentOpen ? ` · ${t.enrollmentClosed}` : "") +
    `</p>` +
    (modules || `<p>${t.emptyModules}</p>`) + `</section>`;
}

export function screenForCourses(courses, locale = "bn") {
  const t = L[locale === "en" ? "en" : "bn"];
  if (!courses?.length)
    return `<section aria-label="${t.title}"><h1>${t.title}</h1><p>${t.empty}</p></section>`;
  return courses.map((c) => screenForCourse(c, locale)).join("\n");
}
