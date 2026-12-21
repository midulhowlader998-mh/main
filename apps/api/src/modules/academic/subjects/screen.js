// Subject screens (step 223): admin subject list, teacher's taught
// subjects and the student subject view share one renderer with
// role-scoped data from the service. bn/en labels, honest empty state,
// nature/status as text (never colour alone), >=44px touch targets,
// all values HTML-escaped.
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

const L = {
  bn: { title: "বিষয়", empty: "এখনো কোনো বিষয় নেই।", active: "সক্রিয়",
    inactive: "নিষ্ক্রিয়", compulsory: "আবশ্যিক", optional: "ঐচ্ছিক",
    fullMarks: "পূর্ণমান", teachers: "শিক্ষক" },
  en: { title: "Subjects", empty: "No subjects yet.", active: "Active",
    inactive: "Inactive", compulsory: "Compulsory", optional: "Optional",
    fullMarks: "Full marks", teachers: "teachers" },
};

export function screenForSubjects(items, locale = "bn") {
  const t = L[locale === "en" ? "en" : "bn"];
  const name = (s) => locale === "en" ? s.nameEn : s.nameBn;
  const rows = (items ?? []).map((s) => {
    const nature = s.nature === "optional" ? t.optional
      : s.nature === "compulsory" ? t.compulsory : "";
    const marks = s.marksStructure
      ? `${t.fullMarks} ${esc(s.marksStructure.fullMarks)}` : "";
    const teachers = s.activeTeachers === undefined ? ""
      : `${esc(s.activeTeachers)} ${t.teachers}`;
    return `<li><a class="subject-row" href="/subjects/${esc(s.subjectId ?? s.id)}" ` +
      `style="display:flex;min-height:44px;align-items:center;gap:8px">` +
      `<span>${esc(name(s))}</span><span>${esc(s.code)}</span>` +
      (nature ? `<span>${nature}</span>` : "") +
      (marks ? `<span>${marks}</span>` : "") +
      `<span>${s.status === "active" ? t.active : t.inactive}</span>` +
      (teachers ? `<span>${teachers}</span>` : "") +
      `</a></li>`;
  }).join("");
  const body = rows
    ? `<ul style="list-style:none;padding:0;margin:0">${rows}</ul>`
    : `<p>${t.empty}</p>`;
  return `<section aria-label="${t.title}"><h1>${t.title}</h1>${body}</section>`;
}
