// Mistake-notebook screens (step 323): list, detail, review prompt
// and weak-topic summary over the service's role-scoped views.
// bn/en, honest empty state, supportive language (never shaming,
// never ranking), status as text (never colour alone), >=44px
// touch targets, all values HTML-escaped. Guardian/teacher summary
// screens render counts and topics only — no answers exist in those
// views to render.
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const L = {
  bn: {
    title: "ভুলের খাতা",
    empty: "এখনো কোনো ভুল জমা হয়নি। অনুশীলনে ভুল হলে তা এখানে জমবে, যাতে আবার চেষ্টা করা যায়।",
    needs_practice: "আবার অনুশীলন দরকার", reviewing: "সংশোধন চলছে", learned: "শেখা হয়েছে",
    concept_gap: "ধারণার ঘাটতি", calculation: "হিসাবের ভুল",
    comprehension: "প্রশ্ন বোঝার ভুল", procedure: "পদ্ধতির ভুল",
    recall: "মনে রাখার ভুল", uncategorized: "শ্রেণি জানা নেই",
    times: "বার হয়েছে", reopened: "আবার খুলেছে", due: "আজ আবার চেষ্টার দিন",
    nextReview: "পরের অনুশীলন", myAnswer: "আমার উত্তর",
    correctAnswer: "সঠিক উত্তর", howToFix: "কীভাবে ঠিক হবে",
    explanationMissing: "ব্যাখ্যা এখনো আসেনি",
    reviewPrompt: "আবার উত্তর দিন", summary: "দুর্বল বিষয়ের সারাংশ",
    weakTopics: "যে বিষয়ে আরো অনুশীলন দরকার", openMistakes: "খোলা ভুল",
    total: "মোট ভুল", suppressed: "ছোট দলের ঘর গোপন রাখা হয়েছে",
    classSummary: "শ্রেণির ধরন-সারাংশ", learners: "শিক্ষার্থী",
    noWeak: "এখন কোনো দুর্বল বিষয় নেই।",
  },
  en: {
    title: "Mistake notebook",
    empty: "No mistakes recorded yet. When practice goes wrong it lands here so you can try again.",
    needs_practice: "Needs practice", reviewing: "Correction in progress", learned: "Learned",
    concept_gap: "Concept gap", calculation: "Calculation slip",
    comprehension: "Question comprehension", procedure: "Procedure slip",
    recall: "Recall slip", uncategorized: "Category unknown",
    times: "times", reopened: "reopened", due: "Due to retry today",
    nextReview: "Next practice", myAnswer: "My answer",
    correctAnswer: "Correct answer", howToFix: "How to fix it",
    explanationMissing: "No explanation yet",
    reviewPrompt: "Answer again", summary: "Weak-topic summary",
    weakTopics: "Topics that need more practice", openMistakes: "open mistakes",
    total: "total mistakes", suppressed: "small-group cells kept private",
    classSummary: "Class pattern summary", learners: "learners",
    noWeak: "No weak topics right now.",
  },
};
const pick = (locale, bn, en) => (locale === "en" ? en ?? bn : bn ?? en) ?? "";

export function screenForMistake(entry, locale = "bn") {
  const t = L[locale === "en" ? "en" : "bn"];
  if (!entry)
    return `<section aria-label="${t.title}"><h1>${t.title}</h1><p>${t.empty}</p></section>`;
  const subject = pick(locale, entry.subjectTitleBn, entry.subjectTitleEn);
  const topic = pick(locale, entry.topicTitleBn, entry.topicTitleEn);
  const heading = [subject, topic].filter(Boolean).join(" · ") || t.title;
  const fix = entry.howToFix
    ? `<p><strong>${esc(t.howToFix)}:</strong> ${esc(pick(locale, entry.howToFix.bn, entry.howToFix.en))}</p>` : "";
  return `<article aria-label="${esc(heading)}">` +
    `<h2>${esc(heading)}</h2>` +
    `<p><strong>${esc(t[entry.status] ?? entry.status)}</strong> · ` +
    `${esc(t[entry.category] ?? entry.category)} · ` +
    `${esc(entry.occurrenceCount)} ${esc(t.times)}` +
    (entry.reopenedCount ? ` · ${esc(entry.reopenedCount)} ${esc(t.reopened)}` : "") +
    (entry.due ? ` · ${esc(t.due)}` : "") + `</p>` +
    (entry.givenAnswer ? `<p>${esc(t.myAnswer)}: ${esc(entry.givenAnswer)}</p>` : "") +
    (entry.correctAnswer
      ? `<p>${esc(t.correctAnswer)}: ${esc(entry.correctAnswer)}</p>`
      : `<p>${esc(t.explanationMissing)}</p>`) +
    fix +
    (entry.nextReviewAt
      ? `<p>${esc(t.nextReview)}: ${esc(String(entry.nextReviewAt).slice(0, 10))}</p>` : "") +
    (entry.status !== "learned" && entry.reviewable
      ? `<button type="button" style="min-height:44px;min-width:44px">${esc(t.reviewPrompt)}</button>` : "") +
    `</article>`;
}

export function screenForNotebook(notebook, locale = "bn") {
  const t = L[locale === "en" ? "en" : "bn"];
  const entries = notebook?.entries ?? [];
  if (!entries.length)
    return `<section aria-label="${t.title}"><h1>${t.title}</h1><p>${t.empty}</p></section>`;
  return `<section aria-label="${t.title}"><h1>${t.title}</h1>` +
    `<p>${esc(notebook.totalEntries ?? entries.length)} ${esc(t.total)} · ` +
    `${esc(notebook.openCount ?? 0)} ${esc(t.needs_practice)} · ` +
    `${esc(notebook.learnedCount ?? 0)} ${esc(t.learned)} · ` +
    `${esc(notebook.dueCount ?? 0)} ${esc(t.due)}</p>` +
    entries.map((e) => screenForMistake(e, locale)).join("\n") + `</section>`;
}

export function screenForSummary(summary, locale = "bn") {
  const t = L[locale === "en" ? "en" : "bn"];
  if (!summary)
    return `<section aria-label="${t.summary}"><h1>${t.summary}</h1><p>${t.noWeak}</p></section>`;
  if (summary.scope === "teacher") {
    const rows = (summary.byTopic ?? []).map((c) =>
      `<li style="display:flex;min-height:44px;align-items:center;gap:8px;flex-wrap:wrap">` +
      `<span>${esc(pick(locale, c.topicTitleBn, c.topicTitleEn) || c.topicId || c.subjectId || "")}</span>` +
      `<span>${esc(c.openCount)} ${esc(t.openMistakes)}</span>` +
      `<span>${esc(c.learnerCount)} ${esc(t.learners)}</span></li>`).join("");
    return `<section aria-label="${t.classSummary}"><h1>${t.classSummary}</h1>` +
      `<p>${esc(summary.learnersInScope)} ${esc(t.learners)}` +
      (summary.suppressedCells ? ` · ${esc(summary.suppressedCells)} ${esc(t.suppressed)}` : "") +
      `</p>` + (rows ? `<ul>${rows}</ul>` : `<p>${t.noWeak}</p>`) + `</section>`;
  }
  const rows = (summary.byTopic ?? []).filter((w) => w.openCount > 0).map((w) =>
    `<li style="display:flex;min-height:44px;align-items:center;gap:8px;flex-wrap:wrap">` +
    `<span>${esc(pick(locale, w.topicTitleBn, w.topicTitleEn) || w.topicId || w.subjectId || "")}</span>` +
    `<span>${esc(w.openCount)} ${esc(t.openMistakes)}</span></li>`).join("");
  return `<section aria-label="${t.summary}"><h1>${t.summary}</h1>` +
    `<p>${esc(summary.totalEntries ?? 0)} ${esc(t.total)} · ` +
    `${esc(summary.learnedCount ?? 0)} ${esc(t.learned)}</p>` +
    `<h2>${esc(t.weakTopics)}</h2>` +
    (rows ? `<ul>${rows}</ul>` : `<p>${t.noWeak}</p>`) + `</section>`;
}
