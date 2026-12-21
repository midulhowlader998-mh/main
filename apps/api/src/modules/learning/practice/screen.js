// Practice screens (step 318): start, question, feedback and
// history renderers over the service's role-scoped views — the same
// numbers the API sends, no static counts. bn/en, honest empty
// states, outcome as text (never colour alone), >=44px touch
// targets, wraps on small screens, all values HTML-escaped.
// Answer keys/explanations render only inside a feedback result,
// which the service releases only after that item was recorded.
const esc = (s) => String(s ?? "").replace(/[&<>\"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const L = {
  bn: {
    title: "অনুশীলন", history: "অনুশীলনের ইতিহাস",
    emptyHistory: "এখনো কোনো অনুশীলন হয়নি।",
    noQuestion: "আর কোনো প্রশ্ন বাকি নেই।",
    start: "অনুশীলন শুরু করুন", resume: "আগের অধিবেশন চালিয়ে যান",
    questions: "প্রশ্ন", answered: "উত্তর দেওয়া", level: "কঠিনতার স্তর",
    correct: "সঠিক", wrong: "ভুল", skipped: "বাদ",
    pendingReview: "যাচাই বাকি", pending_review: "যাচাই বাকি", score: "ফল",
    in_progress: "চলছে", completed: "শেষ",
    explanation: "ব্যাখ্যা", correctAnswer: "সঠিক উত্তর",
    weakTopics: "দুর্বল বিষয়", noWeak: "দুর্বল বিষয় এখনো চিহ্নিত হয়নি।",
    excluded: "ব্যাখ্যা না থাকায় বাদ পড়া প্রশ্ন",
    mcq: "সঠিকটি বেছে নিন", matching: "মিল করুন",
    fill_blank: "শূন্যস্থান পূরণ করুন", written: "লিখে উত্তর দিন",
  },
  en: {
    title: "Practice", history: "Practice history",
    emptyHistory: "No practice yet.",
    noQuestion: "No questions remain.",
    start: "Start practice", resume: "Resume previous session",
    questions: "questions", answered: "answered", level: "difficulty level",
    correct: "correct", wrong: "wrong", skipped: "skipped",
    pendingReview: "pending review", pending_review: "pending review", score: "score",
    in_progress: "In progress", completed: "Completed",
    explanation: "Explanation", correctAnswer: "Correct answer",
    weakTopics: "Weak topics", noWeak: "No weak topics identified yet.",
    excluded: "questions excluded for missing explanation",
    mcq: "Choose the correct one", matching: "Match the pairs",
    fill_blank: "Fill in the blank", written: "Write your answer",
  },
};
const pick = (locale) => L[locale === "en" ? "en" : "bn"];
const countsLine = (t, v) =>
  `${esc(t.correct)} ${esc(v.counts.correct)} · ` +
  `${esc(t.wrong)} ${esc(v.counts.wrong)} · ` +
  `${esc(t.skipped)} ${esc(v.counts.skipped)} · ` +
  `${esc(t.pendingReview)} ${esc(v.counts.pendingReview)}` +
  (v.scorePercent === null || v.scorePercent === undefined
    ? "" : ` · ${esc(t.score)} ${esc(v.scorePercent)}%`);

export function screenForPracticeStart(view, locale = "bn") {
  const t = pick(locale);
  if (!view)
    return `<section aria-label="${t.title}"><h1>${t.title}</h1>` +
      `<p>${t.emptyHistory}</p></section>`;
  const name = locale === "en" ? view.titleEn : view.titleBn;
  return `<section aria-label="${t.title}" style="max-width:100%">` +
    `<h1>${esc(name ?? t.title)}</h1>` +
    `<p><strong>${esc(t[view.status] ?? view.status)}</strong> · ` +
    `${esc(view.totalItems)} ${esc(t.questions)} · ` +
    `${esc(t.answered)} ${esc(view.answeredCount)}/${esc(view.totalItems)} · ` +
    `${esc(t.level)} ${esc(view.difficultyLevel)}</p>` +
    `<p>${countsLine(t, view)}</p>` +
    (view.excludedCount
      ? `<p>${esc(t.excluded)}: ${esc(view.excludedCount)}</p>` : "") +
    `<button type="button" style="min-height:44px;min-width:44px">` +
    `${esc(view.resumed ? t.resume : t.start)}</button></section>`;
}

export function screenForPracticeQuestion(view, locale = "bn") {
  const t = pick(locale);
  const item = view?.nextItem ?? null;
  if (!item)
    return `<section aria-label="${t.title}"><p>${t.noQuestion}</p>` +
      (view ? `<p>${countsLine(t, view)}</p>` : "") + `</section>`;
  const prompt = locale === "en" ? item.promptEn : item.promptBn;
  const label = (o) => locale === "en" ? o.labelEn : o.labelBn;
  let body = "";
  if (item.type === "mcq")
    body = `<ol>${(item.options ?? []).map((o) =>
      `<li style="display:flex;min-height:44px;align-items:center;flex-wrap:wrap">` +
      `${esc(label(o))}</li>`).join("")}</ol>`;
  else if (item.type === "matching")
    body = `<ol>${(item.lefts ?? []).map((o) =>
      `<li style="min-height:44px">${esc(label(o))}</li>`).join("")}</ol>` +
      `<ol>${(item.rights ?? []).map((o) =>
        `<li style="min-height:44px">${esc(label(o))}</li>`).join("")}</ol>`;
  return `<section aria-label="${t.title}" style="max-width:100%">` +
    `<p>${esc(t[item.type] ?? item.type)} · ${esc(t.level)} ` +
    `${esc(item.difficulty)}</p><h2>${esc(prompt)}</h2>${body}</section>`;
}

export function screenForPracticeFeedback(result, locale = "bn") {
  const t = pick(locale);
  const f = result?.feedback;
  if (!f)
    return `<section aria-label="${t.title}"><p>${t.noQuestion}</p></section>`;
  const message = locale === "en" ? f.message.en : f.message.bn;
  const explanation = f.explanation
    ? (locale === "en" ? f.explanation.en : f.explanation.bn) : null;
  const ca = f.correctAnswer;
  const caText = !ca ? null
    : ca.text ?? (locale === "en" ? ca.labelEn : ca.labelBn) ??
      (ca.pairs ? ca.pairs.map((p) => locale === "en"
        ? `${p.leftEn} = ${p.rightEn}` : `${p.leftBn} = ${p.rightBn}`)
        .join("; ") : null);
  return `<section aria-label="${t.title}" style="max-width:100%">` +
    `<p><strong>${esc(t[f.outcome] ?? f.outcome)}</strong> — ` +
    `${esc(message)}</p>` +
    (caText ? `<p>${esc(t.correctAnswer)}: ${esc(caText)}</p>` : "") +
    (explanation
      ? `<p>${esc(t.explanation)}: ${esc(explanation)}</p>` : "") +
    (result.session ? `<p>${countsLine(t, result.session)}</p>` : "") +
    `</section>`;
}

export function screenForPracticeHistory(history, locale = "bn") {
  const t = pick(locale);
  if (!history?.sessions?.length)
    return `<section aria-label="${t.history}"><h1>${t.history}</h1>` +
      `<p>${t.emptyHistory}</p></section>`;
  const rows = history.sessions.map((s) => {
    const name = locale === "en" ? s.titleEn : s.titleBn;
    return `<li style="display:flex;min-height:44px;align-items:center;` +
      `gap:8px;flex-wrap:wrap"><span>${esc(name ?? t.title)}</span>` +
      `<span>${esc(t[s.status] ?? s.status)}</span>` +
      `<span>${esc(t.answered)} ${esc(s.answeredCount)}/` +
      `${esc(s.totalItems)}</span><span>${countsLine(t, s)}</span></li>`;
  }).join("");
  const weak = (history.weakTopics ?? []).map((w) =>
    `<li style="min-height:44px">${esc(locale === "en" ? w.topicEn : w.topicBn)}` +
    ` — ${esc(w.accuracyPercent)}%</li>`).join("");
  return `<section aria-label="${t.history}" style="max-width:100%">` +
    `<h1>${t.history}</h1><ul>${rows}</ul>` +
    `<h2>${esc(t.weakTopics)}</h2>` +
    (weak ? `<ul>${weak}</ul>` : `<p>${t.noWeak}</p>`) + `</section>`;
}
