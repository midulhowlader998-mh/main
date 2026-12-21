// Routine screens (step 238): admin board, teacher's own routine and
// the student class routine share one renderer with role-scoped data
// from the service. bn/en labels and day/subject names, honest empty
// state, status/conflict as text (never colour alone), >=44px touch
// targets, all values HTML-escaped.
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

const L = {
  bn: { title: "রুটিন", empty: "এখনো কোনো রুটিন নেই।",
    emptySlots: "এখনো কোনো পর্ব বসানো হয়নি।",
    draft: "খসড়া", published: "প্রকাশিত", period: "পর্ব",
    break: "বিরতি", conflict: "সংঘর্ষ", online: "অনলাইন",
    days: ["রবিবার", "সোমবার", "মঙ্গলবার", "বুধবার", "বৃহস্পতিবার",
      "শুক্রবার", "শনিবার"] },
  en: { title: "Routine", empty: "No routine yet.",
    emptySlots: "No periods placed yet.",
    draft: "Draft", published: "Published", period: "Period",
    break: "Break", conflict: "Conflict", online: "Online",
    days: ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday",
      "Friday", "Saturday"] },
};

export function screenForRoutine(routine, locale = "bn") {
  const t = L[locale === "en" ? "en" : "bn"];
  if (!routine) return `<section aria-label="${t.title}">` +
    `<h1>${t.title}</h1><p>${t.empty}</p></section>`;
  const name = locale === "en" ? routine.nameEn : routine.nameBn;
  const conflictSlots = new Set((routine.conflicts ?? [])
    .flatMap((c) => [c.slotAId, c.slotBId]));
  const slots = [...(routine.slots ?? [])].sort((a, b) =>
    a.dayOfWeek - b.dayOfWeek || a.periodOrdinal - b.periodOrdinal);
  const rows = slots.map((s) => {
    const subject = s.kind === "break" ? t.break
      : (locale === "en" ? s.subjectNameEn : s.subjectNameBn) ??
        s.subjectId ?? "";
    const place = s.mode === "online" ? t.online
      : s.roomLabel ?? s.roomId ?? "";
    const badge = conflictSlots.has(s.id) ? ` <strong>${t.conflict}</strong>` : "";
    return `<li style="display:flex;min-height:44px;align-items:center;` +
      `gap:8px;flex-wrap:wrap"><span>${esc(t.days[s.dayOfWeek])}</span>` +
      `<span>${t.period} ${esc(s.periodOrdinal)}</span>` +
      `<span>${esc(s.startTime)}–${esc(s.endTime)}</span>` +
      `<span>${esc(subject)}</span><span>${esc(place)}</span>${badge}</li>`;
  }).join("");
  const body = rows
    ? `<ul style="list-style:none;padding:0;margin:0">${rows}</ul>`
    : `<p>${t.emptySlots}</p>`;
  const status = routine.status === "published" ? t.published : t.draft;
  return `<section aria-label="${t.title}"><h1>${esc(name)}</h1>` +
    `<p>${status}</p>${body}</section>`;
}

export function screenForRoutines(items, locale = "bn") {
  const t = L[locale === "en" ? "en" : "bn"];
  if (!items?.length) return `<section aria-label="${t.title}">` +
    `<h1>${t.title}</h1><p>${t.empty}</p></section>`;
  return items.map((r) => screenForRoutine(r, locale)).join("");
}
