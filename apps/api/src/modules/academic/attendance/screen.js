// Attendance screens (step 243): the teacher's hajira screen, the
// admin report and the guardian's own-child view share renderers fed
// with role-scoped data from the service. bn/en status labels, honest
// empty state, status as text (never colour alone), >=44px touch
// targets, all values HTML-escaped.
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

const L = {
  bn: { title: "উপস্থিতি", report: "উপস্থিতি প্রতিবেদন",
    empty: "এখনো কোনো হাজিরা জমা হয়নি।",
    emptyReport: "এই সময়ে কোনো হাজিরার লেখা নেই।",
    period: "পর্ব", day: "দিনের হাজিরা", longAbsence: "টানা অনুপস্থিতি",
    sessions: "হাজিরা-জমা", records: "লেখা",
    status: { present: "উপস্থিত", absent: "অনুপস্থিত", late: "দেরি",
      on_leave: "ছুটিতে" } },
  en: { title: "Attendance", report: "Attendance report",
    empty: "No attendance submitted yet.",
    emptyReport: "No attendance records in this period.",
    period: "Period", day: "Daily attendance",
    longAbsence: "Long absence", sessions: "Submissions",
    records: "Records",
    status: { present: "Present", absent: "Absent", late: "Late",
      on_leave: "On leave" } },
};
const pick = (locale) => L[locale === "en" ? "en" : "bn"];

export function screenForSession(session, locale = "bn") {
  const t = pick(locale);
  if (!session?.records?.length)
    return `<section aria-label="${t.title}"><h1>${t.title}</h1>` +
      `<p>${t.empty}</p></section>`;
  const when = session.periodOrdinal
    ? `${t.period} ${esc(session.periodOrdinal)}` : t.day;
  const rows = session.records.map((r) => {
    const name = (locale === "en" ? r.personNameEn : r.personNameBn) ??
      r.personId;
    const reason = r.reason ? `<span>${esc(r.reason)}</span>` : "";
    return `<li style="display:flex;min-height:44px;align-items:center;` +
      `gap:8px;flex-wrap:wrap"><span>${esc(name)}</span>` +
      `<strong>${esc(t.status[r.status] ?? r.status)}</strong>` +
      `${reason}</li>`;
  }).join("");
  const c = session.counts ?? {};
  const summary = [t.status.present, t.status.absent, t.status.late,
    t.status.on_leave].map((label, i) =>
    `${label}: ${[c.present, c.absent, c.late, c.onLeave][i] ?? 0}`)
    .join(" · ");
  return `<section aria-label="${t.title}"><h1>${t.title}</h1>` +
    `<p>${esc(session.date)} · ${when}</p><p>${esc(summary)}</p>` +
    `<ul style="list-style:none;padding:0;margin:0">${rows}</ul></section>`;
}

export function screenForSessions(items, locale = "bn") {
  const t = pick(locale);
  if (!items?.length)
    return `<section aria-label="${t.title}"><h1>${t.title}</h1>` +
      `<p>${t.empty}</p></section>`;
  return items.map((s) => screenForSession(s, locale)).join("");
}

export function screenForReport(report, locale = "bn") {
  const t = pick(locale);
  if (!report?.people?.length)
    return `<section aria-label="${t.report}"><h1>${t.report}</h1>` +
      `<p>${t.emptyReport}</p></section>`;
  const rows = report.people.map((p) => {
    const name = (locale === "en" ? p.personNameEn : p.personNameBn) ??
      p.personId;
    const flag = p.longAbsence
      ? ` <strong>${t.longAbsence}: ${esc(p.longestAbsentStreak)}</strong>`
      : "";
    return `<li style="display:flex;min-height:44px;align-items:center;` +
      `gap:8px;flex-wrap:wrap"><span>${esc(name)}</span>` +
      `<span>${t.status.present}: ${esc(p.present)}</span>` +
      `<span>${t.status.absent}: ${esc(p.absent)}</span>` +
      `<span>${t.status.late}: ${esc(p.late)}</span>` +
      `<span>${t.status.on_leave}: ${esc(p.onLeave)}</span>${flag}</li>`;
  }).join("");
  return `<section aria-label="${t.report}"><h1>${t.report}</h1>` +
    `<p>${esc(report.dateFrom)} – ${esc(report.dateTo)} · ` +
    `${t.sessions}: ${esc(report.sessionCount)} · ` +
    `${t.records}: ${esc(report.recordCount)}</p>` +
    `<ul style="list-style:none;padding:0;margin:0">${rows}</ul></section>`;
}
