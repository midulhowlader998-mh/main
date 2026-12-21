// Progress-report screens (step 378): create/recipient model + report
// view + export state, over the service's role-scoped snapshot so
// screen numbers always match API numbers. bn/en, honest
// empty/blocked/suppressed/partial states as text (never colour
// alone), each section labelled with its source, >=44px touch
// targets, small-screen-safe wrapping, all values escaped. A
// blocked or suppressed number renders as words, never as 0, and an
// unavailable export renders as words, never as a fake button. No
// learner name/contact/age and no letter grade is ever rendered.
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

const L = {
  bn: {
    title: "অগ্রগতি প্রতিবেদন", createTitle: "প্রতিবেদন তৈরি",
    snapshot: "এটি তৈরি-মুহূর্তের ছবি; উৎসের সংখ্যা পরে বদলালেও এই প্রতিবেদন বদলায় না।",
    partial: "কিছু অংশের তথ্য পাওয়া যায়নি; সেই অংশে সংখ্যা দেখানো হচ্ছে না।",
    degraded: "কিছু উৎস-সারি বাতিল হয়েছে; বাকি রেকর্ড করা তথ্য থেকেই সংখ্যা এসেছে।",
    progress: "অগ্রগতি", assessment: "মূল্যায়ন", mistakes: "ভুলের খাতা",
    source: "উৎস", lessons: "পাঠ সম্পন্ন", courses: "কোর্স",
    released: "প্রকাশিত মূল্যায়ন", pending: "অপ্রকাশিত",
    score: "মোট নম্বর", openMistakes: "খোলা ভুল", learned: "শেখা হয়েছে",
    learners: "শিক্ষার্থী", recipients: "প্রাপক",
    empty: "রেকর্ড করা তথ্য নেই।",
    blocked: "এই অংশের তথ্য এখন পাওয়া যাচ্ছে না; সংখ্যা দেখানো হচ্ছে না।",
    suppressed: "ছোট দলের সংখ্যা গোপনীয়তার জন্য দেখানো হয় না।",
    exportLabel: "রপ্তানি (PDF)",
    exportBlocked: "রপ্তানি সেবা এখন পাওয়া যাচ্ছে না; কোনো ফাইল তৈরি হবে না।",
    subjectLearner: "শিক্ষার্থীর প্রতিবেদন",
    subjectClass: "শ্রেণির প্রতিবেদন",
    subjectInstitution: "প্রতিষ্ঠানের প্রতিবেদন",
  },
  en: {
    title: "Progress report", createTitle: "Create report",
    snapshot: "This is a snapshot from creation; later source changes do not alter it.",
    partial: "Some sections are unavailable; no numbers are shown for them.",
    degraded: "Some source rows were rejected; numbers come from the remaining recorded data.",
    progress: "Progress", assessment: "Assessment", mistakes: "Mistake notebook",
    source: "Source", lessons: "lessons completed", courses: "courses",
    released: "released assessments", pending: "unreleased",
    score: "total score", openMistakes: "open mistakes", learned: "learned",
    learners: "learners", recipients: "Recipients",
    empty: "No recorded data.",
    blocked: "This section is unavailable; no number is shown.",
    suppressed: "Small-group numbers are hidden for privacy.",
    exportLabel: "Export (PDF)",
    exportBlocked: "Export is unavailable; no file will be created.",
    subjectLearner: "Learner report",
    subjectClass: "Class report",
    subjectInstitution: "Institution report",
  },
};
const pick = (locale) => L[locale === "en" ? "en" : "bn"];
const nameOf = (row, locale) =>
  (locale === "en" ? row?.titleEn : row?.titleBn) ??
  row?.titleBn ?? row?.titleEn ?? "";
const row = (inner) =>
  `<li style="display:flex;flex-wrap:wrap;min-height:44px;align-items:center;gap:8px">${inner}</li>`;

function sectionModel(s, locale) {
  const t = pick(locale);
  const base = { source: s.source, status: s.status,
                 label: t[s.source] ?? s.source };
  if (s.status === "blocked") return { ...base, message: t.blocked };
  if (s.status === "suppressed") return { ...base, message: t.suppressed };
  if (s.status === "empty") return { ...base, message: t.empty };
  if (s.source === "progress") return { ...base,
    courseCount: s.courseCount, lessonsTotal: s.lessonsTotal,
    lessonsCompleted: s.lessonsCompleted, percent: s.percent,
    courses: (s.courses ?? []).map((c) => ({
      courseId: c.courseId, title: nameOf(c, locale),
      lessonsTotal: c.lessonsTotal,
      lessonsCompleted: c.lessonsCompleted, percent: c.percent })) };
  if (s.source === "assessment") return { ...base,
    releasedCount: s.releasedCount, pendingCount: s.pendingCount,
    totalScore: s.totalScore, totalMaxScore: s.totalMaxScore,
    percent: s.percent,
    items: (s.items ?? []).map((i) => ({
      assessmentId: i.assessmentId, title: nameOf(i, locale),
      score: i.score, maxScore: i.maxScore, percent: i.percent })) };
  return { ...base, openCount: s.openCount, learnedCount: s.learnedCount,
    suppressedAny: s.suppressedAny === true,
    byTopic: (s.byTopic ?? []).map((x) => ({
      topicId: x.topicId, title: nameOf(x, locale),
      openCount: x.openCount, affectedLearners: x.affectedLearners })) };
}

// Structured screen model: the exact sections the HTML renders, so a
// native client can render the same honest states.
export function buildProgressReportScreenModel(view, locale = "bn") {
  const t = pick(locale);
  if (!view) return { title: t.title, state: "blocked", sections: [] };
  return {
    title: t.title,
    state: view.status === "partial" ? "partial" : "ok",
    subjectLabel: view.subjectType === "class" ? t.subjectClass
      : view.subjectType === "institution" ? t.subjectInstitution
      : t.subjectLearner,
    learnerCount: view.learnerCount,
    periodStart: view.periodStart, periodEnd: view.periodEnd,
    snapshotNote: t.snapshot,
    partialMessage: view.status === "partial" ? t.partial : null,
    degradedMessage: view.degraded ? t.degraded : null,
    sections: (view.sections ?? []).map((s) => sectionModel(s, locale)),
    recipients: (view.recipients ?? []).map((r) => ({ role: r.role })),
    export: view.export?.available
      ? { available: true, label: t.exportLabel,
          href: `/api/reports/progress/${view.id}/export?format=pdf` }
      : { available: false, message: t.exportBlocked },
  };
}

function sectionHtml(s, locale) {
  const t = pick(locale);
  const head = `<h2>${esc(s.label)}</h2><p>${t.source}: ${esc(s.source)}</p>`;
  if (s.message) return `<article>${head}<p>${esc(s.message)}</p></article>`;
  if (s.source === "progress") {
    const courses = s.courses.map((c) => row(
      `<span>${esc(c.title || c.courseId)}</span>` +
      `<span>${c.lessonsCompleted}/${c.lessonsTotal} ${t.lessons}</span>` +
      (c.percent === null ? "" : `<span>${c.percent}%</span>`))).join("");
    return `<article>${head}` +
      `<p><strong>${s.lessonsCompleted}/${s.lessonsTotal}</strong> ${t.lessons}` +
      (s.percent === null ? "" : ` (${s.percent}%)`) +
      ` · ${s.courseCount} ${t.courses}</p>` +
      (courses ? `<ul>${courses}</ul>` : "") + `</article>`;
  }
  if (s.source === "assessment") {
    const items = s.items.map((i) => row(
      `<span>${esc(i.title || i.assessmentId)}</span>` +
      `<span>${i.score}/${i.maxScore}</span><span>${i.percent}%</span>`)).join("");
    return `<article>${head}` +
      `<p>${s.releasedCount} ${t.released} · ${s.pendingCount} ${t.pending}</p>` +
      `<p>${t.score}: <strong>${s.totalScore}/${s.totalMaxScore}</strong>` +
      (s.percent === null ? "" : ` (${s.percent}%)`) + `</p>` +
      (items ? `<ul>${items}</ul>` : "") + `</article>`;
  }
  const topics = s.byTopic.map((x) => row(
    `<span>${esc(x.title || x.topicId)}</span>` +
    `<span>${x.openCount} ${t.openMistakes}</span>`)).join("");
  return `<article>${head}` +
    `<p><strong>${s.openCount}</strong> ${t.openMistakes} · ` +
    `<strong>${s.learnedCount}</strong> ${t.learned}</p>` +
    (topics ? `<ul>${topics}</ul>` : "") +
    (s.suppressedAny ? `<p>${esc(t.suppressed)}</p>` : "") + `</article>`;
}

export function screenForProgressReport(view, locale = "bn") {
  const t = pick(locale);
  const m = buildProgressReportScreenModel(view, locale);
  if (m.state === "blocked")
    return `<section aria-label="${t.title}"><h1>${t.title}</h1><p role="alert">${t.blocked}</p></section>`;
  const exportHtml = m.export.available
    ? `<a href="${esc(m.export.href)}" style="display:inline-flex;min-height:44px;align-items:center">${esc(m.export.label)}</a>`
    : `<p>${esc(m.export.message)}</p>`;
  return `<section aria-label="${t.title}"><h1>${t.title}</h1>` +
    `<p>${esc(m.subjectLabel)}` +
    (m.learnerCount === null || m.learnerCount === undefined
      ? "" : ` · ${m.learnerCount} ${t.learners}`) + `</p>` +
    `<p>${esc(m.snapshotNote)}</p>` +
    (m.partialMessage ? `<p role="alert">${esc(m.partialMessage)}</p>` : "") +
    (m.degradedMessage ? `<p>${esc(m.degradedMessage)}</p>` : "") +
    m.sections.map((s) => sectionHtml(s, locale)).join("") +
    (m.recipients.length
      ? `<h2>${t.recipients}</h2><ul>${m.recipients.map((r) =>
          row(`<span>${esc(r.role)}</span>`)).join("")}</ul>` : "") +
    exportHtml + `</section>`;
}

// Create-screen model: subject/recipient choices only — the screen
// never carries counts, so there is nothing to tamper with.
export function buildProgressReportCreateModel(locale = "bn") {
  const t = pick(locale);
  return {
    title: t.createTitle,
    subjects: [
      { key: "learner", label: t.subjectLearner },
      { key: "class", label: t.subjectClass },
      { key: "institution", label: t.subjectInstitution },
    ],
    recipientRoles: ["learner", "guardian", "teacher", "institution_admin"],
    note: t.snapshot,
  };
}

export function screenForProgressReportError(locale = "bn") {
  const t = pick(locale);
  return `<section aria-label="${t.title}"><h1>${t.title}</h1><p role="alert">${t.blocked}</p></section>`;
}
