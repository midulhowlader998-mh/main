// Section screens (step 218): the in-class section board and the
// student's own section view share one renderer with role-scoped data
// from the service. bn/en labels, honest empty state, full /
// teacherless / inactive as text (never colour alone), >=44px touch
// targets, all values HTML-escaped.
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]))
  .replace(/'/g, "&#39;");

const L = {
  bn: { title: "সেকশন", empty: "এখনো কোনো সেকশন নেই।", active: "সক্রিয়",
    inactive: "নিষ্ক্রিয়", students: "শিক্ষার্থী",
    capacity: "ধারণক্ষমতা", unlimited: "সীমা নেই", full: "পূর্ণ",
    teacher: "শ্রেণি-শিক্ষক", noTeacher: "শিক্ষক নির্ধারিত নয়" },
  en: { title: "Sections", empty: "No sections yet.", active: "Active",
    inactive: "Inactive", students: "students", capacity: "Capacity",
    unlimited: "no limit", full: "Full", teacher: "Class teacher",
    noTeacher: "No teacher assigned" },
};

export function screenForSections(items, locale = "bn") {
  const t = L[locale === "en" ? "en" : "bn"];
  const name = (s) => locale === "en" ? s.nameEn : s.nameBn;
  const rows = (items ?? []).map((s) => {
    const members = s.activeMembers ?? 0;
    const isFull = s.capacity !== null && s.capacity !== undefined &&
      members >= s.capacity;
    return `<li><a class="section-row" href="/sections/${esc(s.id)}" ` +
      `style="display:flex;min-height:44px;align-items:center;gap:8px;flex-wrap:wrap">` +
      `<span>${esc(name(s))}</span><span>${esc(s.code)}</span>` +
      `<span>${s.status === "active" ? t.active : t.inactive}</span>` +
      `<span>${esc(members)} ${t.students}</span>` +
      `<span>${t.capacity}: ${s.capacity ?? t.unlimited}` +
      `${isFull ? ` (${t.full})` : ""}</span>` +
      `<span>${t.teacher}: ${s.primaryTeacherId
        ? esc(s.primaryTeacherId) : t.noTeacher}</span>` +
      `</a></li>`;
  }).join("");
  const body = rows
    ? `<ul style="list-style:none;padding:0;margin:0">${rows}</ul>`
    : `<p>${t.empty}</p>`;
  return `<section aria-label="${t.title}"><h1>${t.title}</h1>${body}</section>`;
}
