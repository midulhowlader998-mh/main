// Learning-streak screens (step 328): student dashboard streak card,
// practice calendar, encouragement slot — one renderer over the
// service's role-scoped view, so screen numbers always match API
// numbers. bn/en, honest empty and blocked states, state as text
// (never colour alone), >=44px touch targets, all values escaped.
// No learner name/contact/age/source reference is ever rendered,
// and no comparison with other learners appears anywhere.
const esc = (s) => String(s ?? "").replace(/[&<>\"]/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

const L = {
  bn: {
    title: "আমার ধারাবাহিকতা", calendar: "চর্চার পঞ্জিকা",
    empty: "এখনো চর্চার দিন নেই — আজ ছোট্ট একটা চর্চা দিয়েই শুরু হোক।",
    blocked: "ধারাবাহিকতা এখন দেখানো যাচ্ছে না।",
    current: "বর্তমান ধারা", best: "সেরা ধারা", daysUnit: "দিন",
    activeDays: "চর্চার দিন", frozenDays: "freeze দিন",
    freezeCredits: "জমা freeze",
    active: "চর্চা হয়েছে", frozen: "freeze", missed: "বাদ",
    pending: "আজ বাকি", pause: "বিশ্রাম", none: "—",
    weekly: "এই সপ্তাহে", weeklyGoal: "সাপ্তাহিক লক্ষ্য",
    state: {
      empty: "শুরু হয়নি", active_today: "আজ চর্চা হয়েছে",
      pending_today: "আজ চর্চা বাকি", freeze_pending: "আজ চর্চা করলে ধারা সেতু হবে",
      broken: "নতুন ছন্দের অপেক্ষায়", pause_today: "আজ বিশ্রামের দিন",
    },
  },
  en: {
    title: "My streak", calendar: "Practice calendar",
    empty: "No practice days yet — let today start with one small practice.",
    blocked: "Your streak cannot be shown right now.",
    current: "Current streak", best: "Best streak", daysUnit: "days",
    activeDays: "Practice days", frozenDays: "Freeze days",
    freezeCredits: "Banked freezes",
    active: "Practised", frozen: "Freeze", missed: "Missed",
    pending: "Today pending", pause: "Rest", none: "—",
    weekly: "This week", weeklyGoal: "Weekly goal",
    state: {
      empty: "Not started", active_today: "Practised today",
      pending_today: "Practice pending today",
      freeze_pending: "Practice today bridges the streak",
      broken: "Waiting for a new rhythm", pause_today: "Rest day today",
    },
  },
};
const pick = (locale) => L[locale === "en" ? "en" : "bn"];
const messageOf = (view, locale) =>
  (locale === "en" ? view?.encouragement?.message?.en
    : view?.encouragement?.message?.bn) ?? "";

export function screenForStreak(view, locale = "bn") {
  const t = pick(locale);
  if (!view)
    return `<section aria-label="${t.title}"><h1>${t.title}</h1><p>${t.blocked}</p></section>`;
  if (view.empty)
    return `<section aria-label="${t.title}"><h1>${t.title}</h1>` +
      `<p>${t.empty}</p><p>${esc(messageOf(view, locale))}</p></section>`;
  const stateText = t.state[view.state] ?? view.state;
  return `<section aria-label="${t.title}"><h1>${t.title}</h1>` +
    `<p style="min-height:44px;display:flex;align-items:center;gap:8px">` +
    `<strong>${view.currentStreak} ${t.daysUnit}</strong> ${t.current}` +
    ` · ${t.best} ${view.bestStreak} ${t.daysUnit}</p>` +
    `<p>${esc(stateText)}</p>` +
    `<p>${t.activeDays} ${view.totalActiveDays} · ${t.frozenDays} ` +
    `${view.totalFrozenDays} · ${t.freezeCredits} ${view.freezeCredits}</p>` +
    `<p>${t.weekly} ${view.activeDaysThisWeek ?? 0} ${t.daysUnit} · ` +
    `${t.weeklyGoal} ${view.weeklyGoalDays ?? 0} ${t.daysUnit}</p>` +
    `<p>${esc(messageOf(view, locale))}</p></section>`;
}

export function screenForStreakHistory(view, locale = "bn") {
  const t = pick(locale);
  if (!view)
    return `<section aria-label="${t.calendar}"><h1>${t.calendar}</h1><p>${t.blocked}</p></section>`;
  const cells = (view.entries ?? []).map((e) => {
    const label = t[e.state] ?? e.state;
    const mark = e.state === "active" ? "✓ " : "";
    return `<li style="min-height:44px;display:flex;flex-direction:column;` +
      `justify-content:center;min-width:64px">` +
      `<span>${esc(e.date)}</span><span>${mark}${esc(label)}</span></li>`;
  }).join("");
  return `<section aria-label="${t.calendar}"><h1>${t.calendar}</h1>` +
    screenForStreak(view, locale) +
    (cells
      ? `<ul style="display:flex;flex-wrap:wrap;gap:8px;list-style:none;padding:0">${cells}</ul>`
      : `<p>${t.empty}</p>`) +
    `</section>`;
}

export function screenForStreakError(locale = "bn") {
  const t = pick(locale);
  return `<section aria-label="${t.title}"><h1>${t.title}</h1><p role="alert">${t.blocked}</p></section>`;
}
