// Lesson-experience screens (step 293): teacher editor list and the
// learner reading view share one renderer over the service's
// role-scoped view. bn/en status and titles, honest empty state,
// locked/completed state as text (never colour alone), >=44px touch
// targets, all values HTML-escaped. mediaRef and exerciseRef are
// never rendered; locked block bodies/URLs are absent by design.
const esc = (s) => String(s ?? "").replace(/[&<>\"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const L = {
  bn: {
    title: "পাঠ", empty: "এখনো কোনো পাঠ নেই।",
    emptyBlocks: "এখনো কোনো বিষয়বস্তু ব্লক বসানো হয়নি।",
    draft: "খসড়া", published: "প্রকাশিত", superseded: "পুরোনো সংস্করণ",
    archived: "বন্ধ", blocks: "ব্লক", required: "আবশ্যিক",
    locked: "ভর্তি হলে খুলবে", preview: "বিনামূল্যে দেখা যাবে",
    done: "সম্পন্ন", pending: "বাকি", prerequisite: "আগে পূর্বশর্ত পাঠ শেষ করুন",
    progress: "অগ্রগতি", source: "উৎস",
    text: "লেখা", video: "ভিডিও", audio: "শব্দ", exercise: "অনুশীলনী",
    file: "ফাইল", external_link: "বাইরের লিংক",
    all_ages: "সব বয়সের জন্য", guardian_required: "অভিভাবকের সম্মতি লাগবে",
    adults_only: "শুধু প্রাপ্তবয়স্কদের জন্য",
  },
  en: {
    title: "Lesson", empty: "No lessons yet.",
    emptyBlocks: "No content blocks placed yet.",
    draft: "Draft", published: "Published", superseded: "Superseded",
    archived: "Closed", blocks: "blocks", required: "required",
    locked: "Enroll to open", preview: "Free preview",
    done: "Completed", pending: "Remaining",
    prerequisite: "Finish the prerequisite lesson first",
    progress: "Progress", source: "Source",
    text: "Text", video: "Video", audio: "Audio", exercise: "Exercise",
    file: "File", external_link: "External link",
    all_ages: "All ages", guardian_required: "Guardian consent required",
    adults_only: "Adults only",
  },
};

export function screenForLesson(lesson, locale = "bn") {
  const t = L[locale === "en" ? "en" : "bn"];
  if (!lesson)
    return `<section aria-label="${t.title}"><h1>${t.title}</h1><p>${t.empty}</p></section>`;
  const name = locale === "en" ? lesson.titleEn : lesson.titleBn;
  const blocks = (lesson.blocks ?? []).map((b) => {
    const blockName = locale === "en" ? b.titleEn : b.titleBn;
    const state = b.locked ? t.locked
      : b.satisfied ? t.done
      : b.freePreview ? t.preview : t.pending;
    const body = !b.locked && b.type === "text"
      ? `<p>${esc(locale === "en" ? b.bodyEn : b.bodyBn)}</p>` : "";
    const source = !b.locked && b.sourceAttribution
      ? `<span>${esc(t.source)}: ${esc(b.sourceAttribution)}</span>` : "";
    return `<li style="display:flex;min-height:44px;align-items:center;gap:8px;flex-wrap:wrap">` +
      `<span>${esc(t[b.type] ?? b.type)}</span><span>${esc(blockName)}</span>` +
      (b.required ? `<span>${esc(t.required)}</span>` : "") +
      `<span>${esc(state)}</span>${source}${body}</li>`;
  }).join("");
  const suitability = lesson.childSuitability ? t[lesson.childSuitability] : "";
  const progress = lesson.progress
    ? ` · ${esc(t.progress)} ${esc(lesson.progress.progressPercent)}%` +
      ` (${esc(lesson.progress.completedRequired)}/${esc(lesson.progress.totalRequired)})`
    : "";
  return `<section aria-label="${t.title}"><h1>${esc(name)}</h1>` +
    `<p><strong>${esc(t[lesson.status] ?? lesson.status)}</strong> · ` +
    `${esc(lesson.blockCount)} ${t.blocks}` +
    (suitability ? ` · ${esc(suitability)}` : "") + progress +
    (!lesson.prerequisitesMet ? ` · ${esc(t.prerequisite)}` : "") +
    `</p>` +
    (blocks ? `<ol>${blocks}</ol>` : `<p>${t.emptyBlocks}</p>`) + `</section>`;
}

export function screenForLessons(lessons, locale = "bn") {
  const t = L[locale === "en" ? "en" : "bn"];
  if (!lessons?.length)
    return `<section aria-label="${t.title}"><h1>${t.title}</h1><p>${t.empty}</p></section>`;
  return lessons.map((l) => screenForLesson(l, locale)).join("\n");
}
