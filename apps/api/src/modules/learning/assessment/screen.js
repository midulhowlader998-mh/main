// Course-assessment screens (step 308): start, question, result and
// teacher marking screens over the service's role-scoped views. The
// answer key is absent from learner payloads by construction, so no
// screen can render it. bn/en, honest empty/pending states, status as
// text (never colour alone), >=44px touch targets, all values escaped.
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const L = {
  bn: {
    title: "মূল্যায়ন", empty: "এখনো কোনো মূল্যায়ন নেই।",
    draft: "খসড়া", published: "প্রকাশিত", closed: "বন্ধ", archived: "সংরক্ষিত",
    questions: "প্রশ্ন", marks: "নম্বর", pass: "পাস", fail: "পাস হয়নি",
    pending: "খাতা দেখা বাকি — ফল এখনো চূড়ান্ত নয়।",
    notReleased: "ফল এখনো প্রকাশ করা হয়নি।",
    start: "পরীক্ষা শুরু করুন", submit: "জমা দিন",
    attempts: "চেষ্টা", timeLimit: "সময়-সীমা (সেকেন্ড)",
    correct: "সঠিক", wrong: "ভুল", blank: "খালি", marked: "নম্বর দেওয়া হয়েছে",
    pending_marking: "নম্বর বাকি", expired: "সময় শেষ",
    marking: "খাতা দেখা", noQueue: "দেখার মতো খাতা নেই।",
    result: "ফলাফল", total: "মোট",
  },
  en: {
    title: "Assessment", empty: "No assessments yet.",
    draft: "Draft", published: "Published", closed: "Closed", archived: "Archived",
    questions: "questions", marks: "marks", pass: "Passed", fail: "Not passed",
    pending: "Marking pending — the result is not final yet.",
    notReleased: "The result has not been released yet.",
    start: "Start assessment", submit: "Submit",
    attempts: "attempts", timeLimit: "Time limit (seconds)",
    correct: "Correct", wrong: "Wrong", blank: "Blank", marked: "Marked",
    pending_marking: "Marking pending", expired: "Time expired",
    marking: "Marking", noQueue: "No scripts waiting.",
    result: "Result", total: "Total",
  },
};
const pick = (locale) => L[locale === "en" ? "en" : "bn"];
const btn = (label) =>
  `<button type="button" style="min-height:44px;min-width:44px;padding:10px 16px">${esc(label)}</button>`;

export function screenForAssessment(asm, locale = "bn") {
  const t = pick(locale);
  if (!asm) return `<section aria-label="${t.title}"><h1>${t.title}</h1><p>${t.empty}</p></section>`;
  const name = locale === "en" ? asm.titleEn : asm.titleBn;
  const qs = (asm.questions ?? []).filter((q) => !q.voided).map((q) => {
    const prompt = locale === "en" ? q.promptEn : q.promptBn;
    const opts = (q.options ?? []).map((o) =>
      `<li style="display:flex;min-height:44px;align-items:center;gap:8px">` +
      `<span>${esc(locale === "en" ? o.textEn : o.textBn)}</span></li>`).join("");
    return `<li><p>${esc(prompt)} (${esc(q.marks)} ${t.marks})</p>` +
      (opts ? `<ul>${opts}</ul>` : "") + `</li>`;
  }).join("");
  return `<section aria-label="${t.title}"><h1>${esc(name)}</h1>` +
    `<p><strong>${esc(t[asm.status] ?? asm.status)}</strong> · ` +
    `${esc(asm.questionCount)} ${t.questions} · ${esc(asm.totalMarks)} ${t.marks} · ` +
    `${esc(asm.maxAttempts)} ${t.attempts}` +
    (asm.timeLimitSec ? ` · ${t.timeLimit}: ${esc(asm.timeLimitSec)}` : "") + `</p>` +
    (qs ? `<ol>${qs}</ol>` : `<p>${t.empty}</p>`) +
    (asm.status === "published" ? btn(t.start) : "") + `</section>`;
}

export function screenForAssessments(list, locale = "bn") {
  const t = pick(locale);
  if (!list?.length)
    return `<section aria-label="${t.title}"><h1>${t.title}</h1><p>${t.empty}</p></section>`;
  return list.map((a) => screenForAssessment(a, locale)).join("\n");
}

export function screenForResult(result, locale = "bn") {
  const t = pick(locale);
  if (!result) return `<section aria-label="${t.result}"><h1>${t.result}</h1><p>${t.empty}</p></section>`;
  if (result.resultsReleased === false && result.total === undefined)
    return `<section aria-label="${t.result}"><h1>${t.result}</h1><p>${t.notReleased}</p></section>`;
  const rows = (result.breakdown ?? []).map((b) =>
    `<li style="display:flex;min-height:44px;align-items:center;gap:8px">` +
    `<span>${esc(t[b.state] ?? b.state)}</span>` +
    `<span>${b.earned === null ? "—" : esc(b.earned)} / ${esc(b.max)}</span></li>`).join("");
  const summary = result.total === null || result.total === undefined
    ? `<p>${t.pending}</p>`
    : `<p><strong>${t.total}: ${esc(result.total)} / ${esc(result.maxTotal)}` +
      ` (${esc(result.percent)}%) — ${result.passed ? t.pass : t.fail}</strong></p>`;
  return `<section aria-label="${t.result}"><h1>${t.result}</h1>` +
    (result.expired ? `<p>${t.expired}</p>` : "") + summary +
    (rows ? `<ul>${rows}</ul>` : "") + `</section>`;
}

export function screenForMarkingQueue(queue, locale = "bn") {
  const t = pick(locale);
  if (!queue?.length)
    return `<section aria-label="${t.marking}"><h1>${t.marking}</h1><p>${t.noQueue}</p></section>`;
  const items = queue.map((r) =>
    `<li style="display:flex;min-height:44px;align-items:center;gap:8px">` +
    `<span>${esc(r.attemptId)}</span><span>${t.pending}</span></li>`).join("");
  return `<section aria-label="${t.marking}"><h1>${t.marking}</h1><ul>${items}</ul></section>`;
}
