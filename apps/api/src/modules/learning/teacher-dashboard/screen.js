// Teacher-dashboard screens (step 343): main dashboard, class detail,
// pending-marking list — one screen model over the service's
// role-scoped view, so screen numbers always match API numbers.
// bn/en, honest empty/blocked/suppressed states as text (never colour
// alone), >=44px touch targets, small-screen-safe wrapping, all
// values escaped. No learner name/contact/age is ever rendered; a
// blocked or suppressed number renders as words, never as 0.
const esc = (s) => String(s ?? "").replace(/[&<>\"]/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

const L = {
  bn: {
    title: "শিক্ষক ড্যাশবোর্ড", classTitle: "শ্রেণির বিবরণ",
    pendingTitle: "বাকি খাতা", classes: "শ্রেণি", learners: "শিক্ষার্থী",
    pending: "বাকি খাতা", upcoming: "আসন্ন কাজ", weak: "দুর্বল বিষয়",
    average: "গড় ফল", affected: "জন শিক্ষার্থীর",
    emptyClasses: "এখনো কোনো শ্রেণির দায়িত্ব দেওয়া হয়নি।",
    emptyClass: "এই শ্রেণিতে এখনো কোনো শিক্ষার্থী নেই।",
    allMarked: "সব খাতা দেখা শেষ।",
    blocked: "এই অংশের তথ্য এখন পাওয়া যাচ্ছে না; সংখ্যা দেখানো হচ্ছে না।",
    suppressed: "ছোট দলের সংখ্যা গোপনীয়তার জন্য দেখানো হয় না।",
    noWeak: "দুর্বল বিষয়ের তথ্য নেই।",
    noAverage: "এখনো মূল্যায়নের ফল নেই।",
    noUpcoming: "আসন্ন কাজ নেই।",
    viewClass: "শ্রেণি দেখুন", viewPending: "বাকি খাতার তালিকা",
  },
  en: {
    title: "Teacher dashboard", classTitle: "Class detail",
    pendingTitle: "Pending marking", classes: "classes",
    learners: "learners", pending: "pending marking",
    upcoming: "Upcoming work", weak: "Weak topics",
    average: "Average result", affected: "learners affected",
    emptyClasses: "No classes have been assigned yet.",
    emptyClass: "This class has no learners yet.",
    allMarked: "All marking is done.",
    blocked: "This section is unavailable; no number is shown.",
    suppressed: "Small-group numbers are hidden for privacy.",
    noWeak: "No weak-topic data.",
    noAverage: "No assessment results yet.",
    noUpcoming: "No upcoming work.",
    viewClass: "View class", viewPending: "Pending-marking list",
  },
};
const pick = (locale) => L[locale === "en" ? "en" : "bn"];
const nameOf = (row, locale, base) =>
  (locale === "en" ? row?.[`${base}En`] : row?.[`${base}Bn`]) ??
  row?.[`${base}Bn`] ?? row?.[`${base}En`] ?? "";
const num = (t, v) => (v === null || v === undefined ? t.blocked : String(v));
const row = (inner) =>
  `<li style="display:flex;flex-wrap:wrap;min-height:44px;align-items:center;gap:8px">${inner}</li>`;
const link = (href, label) =>
  `<a href="${esc(href)}" style="display:inline-flex;min-height:44px;align-items:center">${esc(label)}</a>`;

// Structured screen model: the exact sections/cards the HTML renders,
// so a native client can render the same honest states.
export function buildTeacherDashboardScreenModel(view, locale = "bn") {
  const t = pick(locale);
  if (!view) return { title: t.title, state: "blocked", sections: [] };
  return {
    title: t.title,
    state: view.empty ? "empty" : "ok",
    emptyMessage: view.empty ? t.emptyClasses : null,
    cards: [
      { key: "classes", label: t.classes, value: view.cards.classCount },
      { key: "learners", label: t.learners, value: view.cards.learnerTotal,
        state: view.cards.learnerTotalStatus },
      { key: "pending_marking", label: t.pending,
        value: view.cards.pendingCount, state: view.cards.pendingStatus,
        href: view.cards.pendingHref },
    ],
    classes: (view.classes ?? []).map((c) => ({
      classId: c.classId, href: c.href,
      title: [nameOf(c, locale, "classTitle"),
              nameOf(c, locale, "subjectTitle")].filter(Boolean).join(" — "),
      learnerCount: c.learnerCount, pendingCount: c.pendingCount,
    })),
    upcoming: view.upcoming,
    widgets: view.widgets,
  };
}

export function screenForTeacherDashboard(view, locale = "bn") {
  const t = pick(locale);
  const m = buildTeacherDashboardScreenModel(view, locale);
  if (m.state === "blocked")
    return `<section aria-label="${t.title}"><h1>${t.title}</h1><p role="alert">${t.blocked}</p></section>`;
  const cards = m.cards.map((c) =>
    `<article style="flex:1 1 140px"><h2>${esc(c.label)}</h2>` +
    `<p><strong>${esc(num(t, c.value))}</strong></p>` +
    (c.href ? link(c.href, t.viewPending) : "") + `</article>`).join("");
  const classes = m.classes.map((c) => row(
    `<span>${esc(c.title || c.classId)}</span>` +
    `<span>${esc(num(t, c.learnerCount))} ${t.learners}</span>` +
    `<span>${esc(num(t, c.pendingCount))} ${t.pending}</span>` +
    link(c.href, t.viewClass))).join("");
  const upcoming = view.upcoming?.status === "blocked"
    ? `<p>${t.blocked}</p>`
    : view.upcoming?.items?.length
      ? `<ul>${view.upcoming.items.map((u) => row(
          `<span>${esc(nameOf(u, locale, "title") || u.id)}</span>`)).join("")}</ul>`
      : `<p>${t.noUpcoming}</p>`;
  return `<section aria-label="${t.title}"><h1>${t.title}</h1>` +
    (m.emptyMessage ? `<p>${m.emptyMessage}</p>` : "") +
    `<div style="display:flex;flex-wrap:wrap;gap:12px">${cards}</div>` +
    (classes ? `<ul>${classes}</ul>` : "") +
    `<h2>${t.upcoming}</h2>${upcoming}</section>`;
}

export function screenForTeacherClass(view, locale = "bn") {
  const t = pick(locale);
  if (!view)
    return `<section aria-label="${t.classTitle}"><h1>${t.classTitle}</h1><p role="alert">${t.blocked}</p></section>`;
  const title = (view.subjects ?? []).map((s) =>
    [nameOf(s, locale, "classTitle"), nameOf(s, locale, "subjectTitle")]
      .filter(Boolean).join(" — ")).filter(Boolean).join(", ") || view.classId;
  const weak = view.weakTopics?.status === "blocked" ? `<p>${t.blocked}</p>`
    : view.weakTopics?.status === "suppressed" ? `<p>${t.suppressed}</p>`
    : view.weakTopics?.topics?.length
      ? `<ul>${view.weakTopics.topics.map((w) => row(
          `<span>${esc(nameOf(w, locale, "title") || w.topicId)}</span>` +
          `<span>${w.affectedLearners} ${t.affected}</span>`)).join("")}</ul>` +
        (view.weakTopics.suppressedAny ? `<p>${t.suppressed}</p>` : "")
      : `<p>${t.noWeak}</p>`;
  const avg = view.average?.status === "ok"
    ? `<p>${t.average}: <strong>${view.average.averagePercent}%</strong></p>`
    : view.average?.status === "suppressed" ? `<p>${t.suppressed}</p>`
    : view.average?.status === "empty" ? `<p>${t.noAverage}</p>`
    : `<p>${t.blocked}</p>`;
  const pending = view.pending?.status === "blocked"
    ? `<p>${t.blocked}</p>`
    : view.pending?.total === 0 ? `<p>${t.allMarked}</p>`
    : `<p><strong>${view.pending.total}</strong> ${t.pending}</p>` +
      link(view.pending.href, t.viewPending);
  return `<section aria-label="${t.classTitle}"><h1>${esc(title)}</h1>` +
    (view.empty ? `<p>${t.emptyClass}</p>` : "") +
    `<p>${esc(num(t, view.learnerCount))} ${t.learners}</p>` +
    `<h2>${t.pending}</h2>${pending}` +
    `<h2>${t.weak}</h2>${weak}${avg}</section>`;
}

export function screenForTeacherPending(view, locale = "bn") {
  const t = pick(locale);
  if (!view)
    return `<section aria-label="${t.pendingTitle}"><h1>${t.pendingTitle}</h1><p role="alert">${t.blocked}</p></section>`;
  if (view.empty)
    return `<section aria-label="${t.pendingTitle}"><h1>${t.pendingTitle}</h1><p>${t.allMarked}</p></section>`;
  const items = (view.items ?? []).map((p) => row(
    `<span>${esc(p.id)}</span><span>${esc(p.classId)}</span>` +
    `<span>${esc(p.kind)}</span>`)).join("");
  return `<section aria-label="${t.pendingTitle}"><h1>${t.pendingTitle}</h1>` +
    `<p><strong>${view.total}</strong> ${t.pending}</p><ul>${items}</ul></section>`;
}

export function screenForTeacherDashboardError(locale = "bn") {
  const t = pick(locale);
  return `<section aria-label="${t.title}"><h1>${t.title}</h1><p role="alert">${t.blocked}</p></section>`;
}
