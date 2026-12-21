// Institution-result screens (step 268): admin result board (with
// merit list) and student/guardian result card share one renderer
// over the service's role-scoped view — a student payload contains
// only their own entry, so the card cannot show anyone else. bn/en
// subject and status names, honest empty state, status as text (never
// colour alone), >=44px touch targets, all values HTML-escaped.
const esc = (s) => String(s ?? "").replace(/[&<>\"]/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

const L = {
  bn: {
    title: "ফল", empty: "এখনো কোনো ফল-পত্র নেই।",
    draft: "খসড়া", published: "প্রকাশিত", withdrawn: "প্রত্যাহৃত",
    passed: "পাস", failed: "ফেল", absent: "অনুপস্থিত",
    total: "মোট", rank: "মেধাক্রম", candidates: "পরীক্ষার্থী",
    merit: "মেধা-তালিকা", revision: "সংস্করণ",
  },
  en: {
    title: "Results", empty: "No result sheets yet.",
    draft: "Draft", published: "Published", withdrawn: "Withdrawn",
    passed: "Passed", failed: "Failed", absent: "Absent",
    total: "Total", rank: "Merit rank", candidates: "Candidates",
    merit: "Merit list", revision: "Revision",
  },
};

export function screenForSheet(sheet, locale = "bn") {
  const t = L[locale === "en" ? "en" : "bn"];
  if (!sheet)
    return `<section aria-label="${t.title}"><h1>${t.title}</h1><p>${t.empty}</p></section>`;
  const name = locale === "en" ? sheet.nameEn : sheet.nameBn;
  const subjectName = new Map((sheet.subjects ?? []).map((s) =>
    [s.subjectId, locale === "en" ? s.nameEn : s.nameBn]));
  const rows = (sheet.entries ?? []).map((e) => {
    const marks = e.subjects.map((r) => r.absent
      ? `${esc(subjectName.get(r.subjectId))}: ${t.absent}`
      : `${esc(subjectName.get(r.subjectId))}: ${esc(r.score)} (${esc(r.grade)})`)
      .join(", ");
    const total = e.total === null ? t.absent
      : `${t.total}: ${esc(e.total)}/${esc(e.totalFull)} · GPA ${esc(e.gpa ?? "—")}`;
    const rank = e.rank === null ? "" : ` · ${t.rank}: ${esc(e.rank)}`;
    return `<li style="display:flex;min-height:44px;align-items:center;gap:8px">` +
      `<span>${esc(e.studentId)}</span><span>${marks}</span>` +
      `<span>${total}${rank}</span>` +
      `<strong>${esc(t[e.status] ?? e.status)}</strong></li>`;
  }).join("");
  const merit = (sheet.merit ?? []).length
    ? `<h2>${t.merit}</h2><ol>` + sheet.merit.map((m) =>
        `<li style="min-height:44px">${esc(m.rank)}. ${esc(m.studentId)} — ` +
        `${esc(m.total)} (${esc(m.percentage)}%)</li>`).join("") + `</ol>`
    : "";
  return `<section aria-label="${t.title}"><h1>${esc(name)}</h1>` +
    `<p><strong>${esc(t[sheet.status] ?? sheet.status)}</strong> · ` +
    `${t.candidates}: ${esc(sheet.candidateCount)} · ` +
    `${t.revision}: ${esc(sheet.revision)}</p>` +
    (rows ? `<ul>${rows}</ul>` : `<p>${t.empty}</p>`) + merit + `</section>`;
}

export function screenForSheets(sheets, locale = "bn") {
  const t = L[locale === "en" ? "en" : "bn"];
  if (!sheets?.length)
    return `<section aria-label="${t.title}"><h1>${t.title}</h1><p>${t.empty}</p></section>`;
  return sheets.map((s) => screenForSheet(s, locale)).join("\n");
}
