// Question-bank screens (step 273): teacher editor, review queue and
// exam-selection list share one renderer over the service's
// role-scoped view. bn/en status/type/difficulty labels, honest empty
// and missing-image states, status as text (never colour alone),
// >=44px touch targets, all values HTML-escaped. The correct option
// and explanation render only when the view itself carries them
// (teacher/manager) — a student view has nothing to leak.
const esc = (s) => String(s ?? "").replace(/[&<>\"]/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

const L = {
  bn: {
    title: "প্রশ্নব্যাংক", empty: "এখনো কোনো প্রশ্ন নেই।",
    draft: "খসড়া", reviewed: "পর্যালোচিত",
    publishable: "প্রকাশযোগ্য", retired: "অবসরপ্রাপ্ত",
    mcq: "বহুনির্বাচনি", true_false: "সত্য/মিথ্যা",
    short_answer: "সংক্ষিপ্ত", creative: "সৃজনশীল",
    easy: "সহজ", medium: "মাঝারি", hard: "কঠিন",
    correct: "সঠিক উত্তর", explanation: "ব্যাখ্যা",
    source: "উৎস", marks: "নম্বর",
    imageMissing: "ছবি পাওয়া যাচ্ছে না।",
    selected: "পরীক্ষায় বাছাই",
  },
  en: {
    title: "Question bank", empty: "No questions yet.",
    draft: "Draft", reviewed: "Reviewed",
    publishable: "Publishable", retired: "Retired",
    mcq: "Multiple choice", true_false: "True/false",
    short_answer: "Short answer", creative: "Creative",
    easy: "Easy", medium: "Medium", hard: "Hard",
    correct: "Correct answer", explanation: "Explanation",
    source: "Source", marks: "Marks",
    imageMissing: "Image is missing.",
    selected: "Selected for exams",
  },
};

const pick = (bn, en, locale) =>
  locale === "en" ? (en ?? bn ?? "") : (bn ?? en ?? "");

export function screenForQuestion(q, locale = "bn") {
  const t = L[locale === "en" ? "en" : "bn"];
  if (!q)
    return `<section aria-label="${t.title}"><h1>${t.title}</h1><p>${t.empty}</p></section>`;
  const stem = pick(q.stemBn, q.stemEn, locale);
  const subject = pick(q.subjectNameBn, q.subjectNameEn, locale);
  const chapter = pick(q.chapterNameBn, q.chapterNameEn, locale);
  const options = (q.options ?? []).map((o) => {
    const mark = o.isCorrect === true ? ` <strong>(${t.correct})</strong>` : "";
    return `<li style="display:flex;min-height:44px;align-items:center;gap:8px">` +
      `<span>${esc(pick(o.textBn, o.textEn, locale))}</span>${mark}</li>`;
  }).join("");
  const explanation = q.explanationBn || q.explanationEn
    ? `<p>${t.explanation}: ${esc(pick(q.explanationBn, q.explanationEn, locale))}</p>`
    : "";
  const source = q.source
    ? `<p>${t.source}: ${esc(q.source.title)}</p>` : "";
  const image = q.imageMissing ? `<p>${t.imageMissing}</p>` : "";
  return `<section aria-label="${t.title}"><h2>${esc(stem)}</h2>` +
    `<p><strong>${esc(t[q.status] ?? q.status)}</strong> · ` +
    `${esc(t[q.type] ?? q.type)} · ${esc(t[q.difficulty] ?? q.difficulty)} · ` +
    `${t.marks}: ${esc(q.defaultMarks)}</p>` +
    (subject || chapter
      ? `<p>${esc(subject)}${chapter ? ` · ${esc(chapter)}` : ""}</p>` : "") +
    (options ? `<ol>${options}</ol>` : "") +
    image + explanation + source +
    `<p>${t.selected}: ${esc(q.examSelectionCount ?? 0)}</p></section>`;
}

export function screenForQuestions(list, locale = "bn") {
  const t = L[locale === "en" ? "en" : "bn"];
  const items = Array.isArray(list) ? list : list?.items;
  if (!items?.length)
    return `<section aria-label="${t.title}"><h1>${t.title}</h1><p>${t.empty}</p></section>`;
  return `<section aria-label="${t.title}"><h1>${t.title}</h1>` +
    items.map((q) => screenForQuestion(q, locale)).join("\n") + `</section>`;
}
