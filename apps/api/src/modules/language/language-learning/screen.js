// Language-learning screens (step 313): language choice, path/lesson,
// vocabulary practice and pronunciation. Rendered only from service
// views — no static content, no invented words. bn/en, honest empty
// and blocked states, locked/completed/verdict as text (never colour
// alone), >=44px touch targets, all values HTML-escaped, RTL target
// text isolated with dir="rtl" + unicode-bidi so it cannot break the
// surrounding layout. contentRefs/evidenceRef/audioRef never render.
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

const L = {
  bn: {
    title: "ভাষা শেখা", choose: "ভাষা বাছুন",
    empty: "এখনো কোনো ভাষা-পথ প্রকাশিত হয়নি।",
    contentUnbound: "বিষয়বস্তু এখনো যুক্ত হয়নি; পাঠ দেখানো যাচ্ছে না।",
    draft: "খসড়া", published: "প্রকাশিত", archived: "বন্ধ",
    lessons: "পাঠ", learners: "শিক্ষার্থী", completed: "সম্পন্ন",
    locked: "আগের পাঠ শেষ হলে খুলবে", enrollLocked: "ভর্তি হলে খুলবে",
    open: "খোলা আছে", done: "শেষ হয়েছে",
    all_ages: "সব বয়সের জন্য", guardian_required: "অভিভাবকের সম্মতি লাগবে",
    adults_only: "শুধু প্রাপ্তবয়স্কদের জন্য",
    vocabulary_review: "শব্দ অনুশীলন", sentence_practice: "বাক্য অনুশীলন",
    pronunciation: "উচ্চারণ", conversation_prompt: "কথোপকথন",
    unknown: "এই শব্দের অর্থ জানা নেই।",
    meanings: "অর্থ",
    correct: "উচ্চারণ ঠিক হয়েছে।", incorrect: "উচ্চারণ ঠিক হয়নি; আবার চেষ্টা করুন।",
    uncertain: "উচ্চারণ নিশ্চিতভাবে বিচার করা যায়নি।",
    unavailable: "উচ্চারণ বিচারের সেবা এখন নেই; চেষ্টা সংরক্ষিত হয়েছে।",
    mic_denied: "মাইক্রোফোনের অনুমতি পাওয়া যায়নি; বিচার হয়নি।",
    vocabCorrect: "উত্তর ঠিক হয়েছে।", vocabIncorrect: "উত্তর ঠিক হয়নি।",
  },
  en: {
    title: "Language learning", choose: "Choose a language",
    empty: "No language path has been published yet.",
    contentUnbound: "Content is not connected yet; lessons cannot be shown.",
    draft: "Draft", published: "Published", archived: "Closed",
    lessons: "lessons", learners: "learners", completed: "completed",
    locked: "Finish the previous lesson to open", enrollLocked: "Enroll to open",
    open: "Open", done: "Done",
    all_ages: "All ages", guardian_required: "Guardian consent required",
    adults_only: "Adults only",
    vocabulary_review: "Vocabulary practice", sentence_practice: "Sentence practice",
    pronunciation: "Pronunciation", conversation_prompt: "Conversation",
    unknown: "The meaning of this word is not known.",
    meanings: "Meanings",
    correct: "Pronunciation was correct.", incorrect: "Pronunciation was not correct; try again.",
    uncertain: "Pronunciation could not be judged with confidence.",
    unavailable: "Pronunciation judging is unavailable; the attempt was saved.",
    mic_denied: "Microphone permission was not given; nothing was judged.",
    vocabCorrect: "The answer was correct.", vocabIncorrect: "The answer was not correct.",
  },
};
const labels = (locale) => L[locale === "en" ? "en" : "bn"];
const wrap = (t, inner) =>
  `<section aria-label="${esc(t.title)}" style="max-width:100%;overflow-wrap:anywhere">` +
  `<h1>${esc(t.title)}</h1>${inner}</section>`;
const dirAttr = (path) => path?.scriptDirection === "rtl"
  ? ` dir="rtl" style="unicode-bidi:isolate"` : "";

export function screenForLanguageChoice(result, locale = "bn") {
  const t = labels(locale);
  const paths = result?.paths ?? [];
  if (!paths.length) {
    const note = result?.contentStatus === "unbound" ? t.contentUnbound : t.empty;
    return wrap(t, `<h2>${esc(t.choose)}</h2><p>${esc(note)}</p>`);
  }
  const items = paths.map((p) => {
    const name = locale === "en" ? p.titleEn : p.titleBn;
    return `<li style="display:flex;min-height:44px;align-items:center;gap:8px;flex-wrap:wrap">` +
      `<span${dirAttr(p)}>${esc(name)}</span>` +
      `<span>${esc(p.targetLanguage)} · ${esc(p.cefrLevel)} · ` +
      `${esc(p.lessonCount)} ${esc(t.lessons)} · ` +
      `${esc(p.completedLessons)}/${esc(p.lessonCount)} ${esc(t.completed)}</span></li>`;
  }).join("");
  return wrap(t, `<h2>${esc(t.choose)}</h2><ul>${items}</ul>`);
}

export function screenForPath(path, locale = "bn") {
  const t = labels(locale);
  if (!path) return wrap(t, `<p>${esc(t.empty)}</p>`);
  const name = locale === "en" ? path.titleEn : path.titleBn;
  const suitability = path.childSuitability ? t[path.childSuitability] : "";
  const units = (path.units ?? []).map((u) => {
    const unitName = locale === "en" ? u.titleEn : u.titleBn;
    const lessons = (u.lessons ?? []).map((l) => {
      const lessonName = locale === "en" ? l.titleEn : l.titleBn;
      const state = l.completed ? t.done
        : l.locked ? (path.enrolled ? t.locked : t.enrollLocked) : t.open;
      const steps = (l.practiceSteps ?? []).map((s) => t[s] ?? s).join(" → ");
      return `<li style="display:flex;min-height:44px;align-items:center;gap:8px;flex-wrap:wrap">` +
        `<span${dirAttr(path)}>${esc(lessonName)}</span>` +
        `<span>${esc(state)}</span>` +
        (steps ? `<span>${esc(steps)}</span>` : "") + `</li>`;
    }).join("");
    return `<h3${dirAttr(path)}>${esc(unitName)} (${esc(u.cefr)})</h3>` +
      (lessons ? `<ul>${lessons}</ul>` : "");
  }).join("");
  return wrap(t,
    `<h2${dirAttr(path)}>${esc(name)}</h2>` +
    `<p><strong>${esc(t[path.status] ?? path.status)}</strong> · ` +
    `${esc(path.targetLanguage)} · ${esc(path.cefrLevel)} · ` +
    `${esc(path.completedLessons)}/${esc(path.lessonCount)} ${esc(t.completed)}` +
    (suitability ? ` · ${esc(suitability)}` : "") + `</p>` +
    (path.contentStatus === "unbound" ? `<p>${esc(t.contentUnbound)}</p>` : "") +
    (units || `<p>${esc(t.empty)}</p>`));
}

export function screenForPaths(paths, locale = "bn") {
  const t = labels(locale);
  if (!paths?.length) return wrap(t, `<p>${esc(t.empty)}</p>`);
  return paths.map((p) => screenForPath(p, locale)).join("\n");
}

export function screenForLookup(result, locale = "bn") {
  const t = labels(locale);
  if (!result || result.known !== true || !result.meanings?.length)
    return wrap(t, `<h2>${esc(t.vocabulary_review)}</h2><p>${esc(t.unknown)}</p>`);
  const items = result.meanings.map((m) => {
    const meaning = locale === "en" ? (m.meaningEn ?? m.meaningBn) : (m.meaningBn ?? m.meaningEn);
    return `<li style="min-height:44px">` +
      `<span style="unicode-bidi:isolate">${esc(meaning)}</span>` +
      (m.partOfSpeech ? ` <span>(${esc(m.partOfSpeech)})</span>` : "") +
      (m.source ? ` <span>${esc(m.source)}</span>` : "") + `</li>`;
  }).join("");
  return wrap(t,
    `<h2>${esc(t.vocabulary_review)}</h2>` +
    `<p><span style="unicode-bidi:isolate">${esc(result.term)}</span> — ${esc(t.meanings)}</p>` +
    `<ul>${items}</ul>`);
}

export function screenForPronunciation(attempt, locale = "bn") {
  const t = labels(locale);
  const verdict = attempt?.verdict;
  const text = t[verdict] ?? t.uncertain;
  return wrap(t,
    `<h2>${esc(t.pronunciation)}</h2><p>${esc(text)}</p>`);
}

export function screenForVocabAttempt(attempt, locale = "bn") {
  const t = labels(locale);
  return wrap(t,
    `<h2>${esc(t.vocabulary_review)}</h2>` +
    `<p>${esc(attempt?.correct === true ? t.vocabCorrect : t.vocabIncorrect)}</p>`);
}
