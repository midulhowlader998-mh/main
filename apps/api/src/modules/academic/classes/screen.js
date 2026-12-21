// Class screens (step 213): admin list, teacher's own classes and the
// student class view share one renderer with role-scoped data from the
// service. bn/en labels, honest empty state, status as text (never
// colour alone), >=44px touch targets, all values HTML-escaped.
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const L = {
  bn: { title: "ক্লাস", empty: "এখনো কোনো ক্লাস নেই।", active: "সক্রিয়",
    inactive: "নিষ্ক্রিয়", students: "শিক্ষার্থী", capacity: "ধারণক্ষমতা",
    unlimited: "সীমা নেই", year: "শিক্ষাবর্ষ" },
  en: { title: "Classes", empty: "No classes yet.", active: "Active",
    inactive: "Inactive", students: "students", capacity: "Capacity",
    unlimited: "no limit", year: "Academic year" },
};

export function screenForClasses(items, locale = "bn") {
  const t = L[locale === "en" ? "en" : "bn"];
  const name = (c) => locale === "en" ? c.nameEn : c.nameBn;
  const rows = (items ?? []).map((c) =>
    `<li><a class="class-row" href="/classes/${esc(c.id)}" ` +
    `style="display:flex;min-height:44px;align-items:center;gap:8px">` +
    `<span>${esc(name(c))}</span><span>${esc(c.code)}</span>` +
    `<span>${t.year} ${esc(c.academicYear)}</span>` +
    `<span>${c.status === "active" ? t.active : t.inactive}</span>` +
    `<span>${esc(c.activeStudents ?? 0)} ${t.students}</span>` +
    `<span>${t.capacity}: ${c.capacity ?? t.unlimited}</span>` +
    `</a></li>`).join("");
  const body = rows
    ? `<ul style="list-style:none;padding:0;margin:0">${rows}</ul>`
    : `<p>${t.empty}</p>`;
  return `<section aria-label="${t.title}"><h1>${t.title}</h1>${body}</section>`;
}
