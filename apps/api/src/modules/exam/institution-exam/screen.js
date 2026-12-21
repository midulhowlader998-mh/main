// Institution-exam screens (step 263): admin exam board, teacher mark
// sheet and student/guardian exam list share one renderer over the
// service's role-scoped view. bn/en status and subject names, honest
// empty state, status as text (never colour alone), >=44px touch
// targets, all values HTML-escaped. Question-paper refs are never
// rendered — they are not part of any screen payload by design.
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

const L = {
  bn: {
    title: "পরীক্ষা", empty: "এখনো কোনো পরীক্ষা নেই।",
    emptySubjects: "এখনো কোনো বিষয় বসানো হয়নি।",
    draft: "খসড়া", running: "চলমান", marking: "মূল্যায়ন", completed: "সম্পন্ন",
    full: "পূর্ণমান", absent: "অনুপস্থিত", marksPending: "নম্বর এখনো প্রকাশ হয়নি।",
    candidates: "পরীক্ষার্থী",
  },
  en: {
    title: "Exams", empty: "No exams yet.",
    emptySubjects: "No subjects placed yet.",
    draft: "Draft", running: "Running", marking: "Marking", completed: "Completed",
    full: "Full marks", absent: "Absent", marksPending: "Marks are not published yet.",
    candidates: "Candidates",
  },
};

export function screenForExam(exam, locale = "bn") {
  const t = L[locale === "en" ? "en" : "bn"];
  if (!exam) return `<section aria-label="${t.title}"><h1>${t.title}</h1><p>${t.empty}</p></section>`;
  const name = locale === "en" ? exam.nameEn : exam.nameBn;
  const markBySubject = new Map();
  for (const m of exam.marks ?? []) {
    if (!markBySubject.has(m.subjectId)) markBySubject.set(m.subjectId, []);
    markBySubject.get(m.subjectId).push(m);
  }
  const rows = (exam.subjects ?? []).map((s) => {
    const subjectName = locale === "en" ? s.nameEn : s.nameBn;
    const marks = (markBySubject.get(s.id) ?? []).map((m) =>
      m.absent ? `${esc(m.studentId)}: ${t.absent}` : `${esc(m.studentId)}: ${esc(m.score)}`).join(", ");
    return `<li style="display:flex;min-height:44px;align-items:center;gap:8px">` +
      `<span>${esc(subjectName)}</span>` +
      `<span>${t.full}: ${esc(s.fullMarks)}</span>` +
      (s.examDate ? `<span>${esc(s.examDate)}</span>` : "") +
      (marks ? `<span>${marks}</span>` : "") + `</li>`;
  }).join("");
  const pending = exam.marksVisible === false
    ? `<p>${t.marksPending}</p>` : "";
  return `<section aria-label="${t.title}"><h1>${esc(name)}</h1>` +
    `<p><strong>${esc(t[exam.status] ?? exam.status)}</strong> · ` +
    `${t.candidates}: ${esc(exam.candidateCount)}</p>` +
    (rows ? `<ul>${rows}</ul>` : `<p>${t.emptySubjects}</p>`) + pending + `</section>`;
}

export function screenForExams(exams, locale = "bn") {
  const t = L[locale === "en" ? "en" : "bn"];
  if (!exams?.length)
    return `<section aria-label="${t.title}"><h1>${t.title}</h1><p>${t.empty}</p></section>`;
  return exams.map((e) => screenForExam(e, locale)).join("\n");
}
