// Notice screens (step 258): admin editor list and the
// teacher/student/guardian notice list share one renderer with
// role-scoped data from the service. bn/en with fallback to the
// language that exists, urgent/status as text (never colour alone),
// honest empty state, >=44px touch target, all values HTML-escaped.
// Body text is plain text: markup in a notice is shown, not run.
const esc = (s) => String(s ?? "").replace(/[&<>\"]/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

const L = {
  bn: { title: "নোটিশ", empty: "এখনো কোনো নোটিশ নেই।",
    draft: "খসড়া", published: "প্রকাশিত", withdrawn: "প্রত্যাহার করা",
    discarded: "বাতিল", urgent: "জরুরি", read: "পড়া হয়েছে",
    unread: "পড়া হয়নি", markRead: "পড়া হয়েছে চিহ্ন দিন",
    attachment: "সংযুক্তি", expired: "মেয়াদ শেষ" },
  en: { title: "Notices", empty: "No notices yet.",
    draft: "Draft", published: "Published", withdrawn: "Withdrawn",
    discarded: "Discarded", urgent: "Urgent", read: "Read",
    unread: "Unread", markRead: "Mark as read",
    attachment: "Attachment", expired: "Expired" },
};

export function screenForNotice(notice, locale = "bn") {
  const t = L[locale === "en" ? "en" : "bn"];
  if (!notice) return `<section aria-label="${t.title}">` +
    `<h1>${t.title}</h1><p>${t.empty}</p></section>`;
  const title = (locale === "en" ? notice.titleEn : notice.titleBn) ??
    notice.titleBn ?? notice.titleEn ?? "";
  const body = (locale === "en" ? notice.bodyEn : notice.bodyBn) ??
    notice.bodyBn ?? notice.bodyEn ?? "";
  const status = t[notice.status] ?? notice.status;
  const badges = [
    notice.priority === "urgent" ? `<strong>${t.urgent}</strong>` : "",
    `<span>${esc(status)}</span>`,
    notice.expired ? `<span>${t.expired}</span>` : "",
    notice.status === "published"
      ? `<span>${notice.isRead ? t.read : t.unread}</span>` : "",
  ].filter(Boolean).join(" ");
  const files = (notice.attachments ?? []).map((a) =>
    `<li style="min-height:44px;display:flex;align-items:center">` +
    `${t.attachment}: ${esc(a.name)}</li>`).join("");
  const action = notice.status === "published" && !notice.isRead &&
      !notice.expired
    ? `<button type="button" data-action="notice-read" ` +
      `data-notice-id="${esc(notice.id)}" ` +
      `style="min-height:44px;min-width:44px">${t.markRead}</button>`
    : "";
  return `<article aria-label="${t.title}">` +
    `<h2>${esc(title)}</h2><p>${badges}</p>` +
    `<p style="white-space:pre-wrap">${esc(body)}</p>` +
    (files ? `<ul style="list-style:none;padding:0;margin:0">${files}</ul>`
      : "") + action + `</article>`;
}

export function screenForNotices(items, locale = "bn") {
  const t = L[locale === "en" ? "en" : "bn"];
  if (!items?.length) return `<section aria-label="${t.title}">` +
    `<h1>${t.title}</h1><p>${t.empty}</p></section>`;
  return `<section aria-label="${t.title}"><h1>${t.title}</h1>` +
    items.map((n) => screenForNotice(n, locale)).join("") + `</section>`;
}
