// Mobile-learning screens (step 358): home, lesson, practice,
// offline-queue status and bottom navigation — one renderer over
// the service's role-scoped view, so screen numbers always match
// API numbers. bn/en, honest empty/offline/blocked states, state
// as text (never colour alone), >=44px touch targets, >=16px base
// text (readable without zoom), long Bangla words wrap anywhere,
// single column on small screens, all values escaped. No device
// token, hash, or push token is ever rendered, and pending queue
// items are shown as waiting — never as sent or completed.
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

const L = {
  bn: {
    title: "মোবাইল শেখা", home: "হোম", practice: "অনুশীলন",
    queue: "অপেক্ষমাণ", settings: "সেটিংস",
    empty: "এখনো কোনো পাঠ দেওয়া হয়নি।",
    blocked: "মোবাইল শেখা এখন দেখানো যাচ্ছে না।",
    next: "পরের পাঠ", resume: "যেখানে ছিলেন সেখান থেকে",
    start: "শুরু করুন", lessons: "পাঠ", completed: "সম্পন্ন",
    inProgress: "চলমান", notStarted: "শুরু হয়নি",
    state: { not_started: "শুরু হয়নি", in_progress: "চলমান",
      completed: "সম্পন্ন" },
    pendingWaiting: "সংযোগ ফিরলে পাঠানো হবে — অপেক্ষমাণ",
    pendingNone: "অপেক্ষমাণ কিছু নেই।",
    conflict: "সংঘর্ষে আটকেছে", rejected: "বাতিল হয়েছে",
    offlineMedia: "সংযোগ নেই বলে মাধ্যম এখন আসছে না; লেখা পড়া যাবে।",
    slowMedia: "ধীর সংযোগের জন্য ছোট সংস্করণ বেছে দেওয়া হয়েছে।",
    position: "অবস্থান", seconds: "সেকেন্ড",
    practiceEmpty: "অনুশীলনের জন্য পরের পাঠ নেই।",
    summaryOnly: "সারাংশ-রূপ (কেবল দেখা যাবে)",
  },
  en: {
    title: "Mobile learning", home: "Home", practice: "Practice",
    queue: "Waiting", settings: "Settings",
    empty: "No lessons have been assigned yet.",
    blocked: "Mobile learning cannot be shown right now.",
    next: "Next lesson", resume: "Resume where you left off",
    start: "Start", lessons: "Lessons", completed: "Completed",
    inProgress: "In progress", notStarted: "Not started",
    state: { not_started: "Not started", in_progress: "In progress",
      completed: "Completed" },
    pendingWaiting: "Will send when connection returns — waiting",
    pendingNone: "Nothing is waiting.",
    conflict: "Held by a conflict", rejected: "Rejected",
    offlineMedia: "No connection, so media is not loading; text is readable.",
    slowMedia: "A smaller version was chosen for the slow connection.",
    position: "Position", seconds: "seconds",
    practiceEmpty: "There is no next lesson to practise.",
    summaryOnly: "Summary view (view only)",
  },
};
const pick = (locale) => L[locale === "en" ? "en" : "bn"];
const titleOf = (lesson, locale) =>
  (locale === "en" ? lesson?.title?.en : lesson?.title?.bn) ||
  lesson?.title?.bn || lesson?.title?.en || "";

const wrap = (inner) =>
  `<div style="max-width:100%;min-width:0;overflow-wrap:anywhere;` +
  `word-break:break-word;font-size:16px;line-height:1.5">${inner}</div>`;
const bigButton = (label) =>
  `<button type="button" style="display:block;width:100%;min-height:44px;` +
  `font-size:16px;overflow-wrap:anywhere">${esc(label)}</button>`;

export function bottomNavigation(locale = "bn", active = "home", queue = null) {
  const t = pick(locale);
  const pending = queue?.pending ?? 0;
  const item = (key, label) =>
    `<a href="#" ${active === key ? 'aria-current="page"' : ""} ` +
    `style="display:flex;align-items:center;justify-content:center;` +
    `min-height:44px;min-width:0;flex:1;overflow-wrap:anywhere">` +
    `${esc(label)}${key === "queue" && pending > 0 ? ` (${pending})` : ""}</a>`;
  return `<nav aria-label="${esc(t.title)}" style="display:flex;gap:4px;` +
    `max-width:100%">` +
    item("home", t.home) + item("practice", t.practice) +
    item("queue", t.queue) + item("settings", t.settings) + `</nav>`;
}

function queueBanner(view, t) {
  const q = view?.queue;
  if (!q) return "";
  if (q.pending > 0)
    return `<p role="status">${esc(t.pendingWaiting)}: ${q.pending}</p>`;
  return `<p>${esc(t.pendingNone)}</p>`;
}

export function screenForMobileHome(view, locale = "bn") {
  const t = pick(locale);
  if (!view)
    return wrap(`<section aria-label="${esc(t.title)}"><h1>${esc(t.title)}</h1>` +
      `<p role="alert">${esc(t.blocked)}</p></section>` +
      bottomNavigation(locale, "home"));
  const lessons = (view.lessons ?? []).map((lesson) =>
    `<li style="min-height:44px;display:flex;flex-direction:column;` +
    `justify-content:center;min-width:0">` +
    `<span>${esc(titleOf(lesson, locale))}</span>` +
    `<span>${esc(t.state[lesson.state] ?? lesson.state)}</span></li>`).join("");
  const next = (view.lessons ?? []).find((l) => l.lessonId === view.nextLessonId);
  return wrap(
    `<section aria-label="${esc(t.title)}"><h1>${esc(t.title)}</h1>` +
    (view.summaryOnly ? `<p>${esc(t.summaryOnly)}</p>` : "") +
    `<p>${esc(t.lessons)} ${view.counts?.total ?? 0} · ` +
    `${esc(t.completed)} ${view.counts?.completed ?? 0} · ` +
    `${esc(t.inProgress)} ${view.counts?.inProgress ?? 0} · ` +
    `${esc(t.notStarted)} ${view.counts?.notStarted ?? 0}</p>` +
    queueBanner(view, t) +
    (view.empty || !lessons
      ? `<p>${esc(t.empty)}</p>`
      : `<ul style="list-style:none;padding:0;margin:0">${lessons}</ul>`) +
    (next && !view.summaryOnly
      ? `<p>${esc(t.next)}: ${esc(titleOf(next, locale))}</p>` +
        bigButton(next.state === "in_progress" ? t.resume : t.start)
      : "") +
    `</section>` + bottomNavigation(locale, "home", view.queue));
}

export function screenForMobileLesson(view, locale = "bn") {
  const t = pick(locale);
  if (!view)
    return wrap(`<section aria-label="${esc(t.title)}"><h1>${esc(t.title)}</h1>` +
      `<p role="alert">${esc(t.blocked)}</p></section>` +
      bottomNavigation(locale, "home"));
  const mediaNotes = (view.media ?? []).map((m) => {
    if (!m.chosen) return `<p>${esc(t.offlineMedia)}</p>`;
    if (m.chosenReason === "smallest_for_slow_connection")
      return `<p>${esc(t.slowMedia)} (${m.chosen.bytes})</p>`;
    return "";
  }).join("");
  const position = view.recordedProgress?.positionSeconds ??
    view.positionSeconds ?? 0;
  return wrap(
    `<section aria-label="${esc(titleOf(view, locale))}">` +
    `<h1>${esc(titleOf(view, locale))}</h1>` +
    `<p>${esc(t.state[view.state] ?? view.state)} · ` +
    `${esc(t.position)} ${position} ${esc(t.seconds)}</p>` +
    mediaNotes +
    bigButton(position > 0 ? t.resume : t.start) +
    `</section>` + bottomNavigation(locale, "home"));
}

export function screenForMobilePractice(view, locale = "bn") {
  const t = pick(locale);
  if (!view)
    return wrap(`<section aria-label="${esc(t.practice)}">` +
      `<h1>${esc(t.practice)}</h1><p role="alert">${esc(t.blocked)}</p></section>` +
      bottomNavigation(locale, "practice"));
  const next = (view.lessons ?? []).find((l) => l.lessonId === view.nextLessonId);
  return wrap(
    `<section aria-label="${esc(t.practice)}"><h1>${esc(t.practice)}</h1>` +
    queueBanner(view, t) +
    (next
      ? `<p>${esc(t.next)}: ${esc(titleOf(next, locale))}</p>` +
        `<p>${esc(t.state[next.state] ?? next.state)}</p>` +
        bigButton(next.state === "in_progress" ? t.resume : t.start)
      : `<p>${esc(t.practiceEmpty)}</p>`) +
    `</section>` + bottomNavigation(locale, "practice", view.queue));
}

export function screenForSyncStatus(view, locale = "bn") {
  const t = pick(locale);
  if (!view)
    return wrap(`<section aria-label="${esc(t.queue)}"><h1>${esc(t.queue)}</h1>` +
      `<p role="alert">${esc(t.blocked)}</p></section>` +
      bottomNavigation(locale, "queue"));
  const q = view.queue ?? { pending: 0, conflict: 0, rejected: 0, applied: 0 };
  return wrap(
    `<section aria-label="${esc(t.queue)}"><h1>${esc(t.queue)}</h1>` +
    (q.pending > 0
      ? `<p role="status">${esc(t.pendingWaiting)}: ${q.pending}</p>`
      : `<p>${esc(t.pendingNone)}</p>`) +
    `<p>${esc(t.completed)} ${q.applied} · ${esc(t.conflict)} ${q.conflict} · ` +
    `${esc(t.rejected)} ${q.rejected}</p>` +
    `</section>` + bottomNavigation(locale, "queue", q));
}

export function screenForMobileError(locale = "bn") {
  const t = pick(locale);
  return wrap(`<section aria-label="${esc(t.title)}"><h1>${esc(t.title)}</h1>` +
    `<p role="alert">${esc(t.blocked)}</p></section>` +
    bottomNavigation(locale, "home"));
}
