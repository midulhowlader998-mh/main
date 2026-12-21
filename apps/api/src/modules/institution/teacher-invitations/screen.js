// Teacher-invitation screens (step 228): admin invitation list and
// the invitee's accept screen. bn/en labels, honest empty state,
// status and delivery as text (never colour alone, never "sent"
// without evidence), >=44px touch targets, all values escaped.
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

const L = {
  bn: { title: "শিক্ষক আমন্ত্রণ", empty: "এখনো কোনো আমন্ত্রণ নেই।",
    pending: "অপেক্ষমাণ", accepted: "গৃহীত", declined: "প্রত্যাখ্যাত",
    revoked: "বাতিল", expired: "মেয়াদ শেষ",
    teacher: "শিক্ষক", assistant_teacher: "সহকারী শিক্ষক",
    department_head: "বিভাগীয় প্রধান",
    not_sent_no_provider: "মেইল পাঠানো হয়নি — সরবরাহকারী যুক্ত নেই",
    queued: "পাঠানোর সারিতে আছে, পৌঁছানো নিশ্চিত নয়",
    dispatch_failed: "পাঠানো ব্যর্থ হয়েছে",
    not_dispatched: "এখনো পাঠানো হয়নি",
    accept: "গ্রহণ করুন", decline: "প্রত্যাখ্যান করুন",
    restricted: "পরিচয় যাচাই বাকি — যাচাই না হওয়া পর্যন্ত শিশু/শিক্ষার্থীর তথ্যে প্রবেশ নেই।",
    duties: "বিষয়-দায়িত্ব" },
  en: { title: "Teacher invitations", empty: "No invitations yet.",
    pending: "Pending", accepted: "Accepted", declined: "Declined",
    revoked: "Revoked", expired: "Expired",
    teacher: "Teacher", assistant_teacher: "Assistant teacher",
    department_head: "Department head",
    not_sent_no_provider: "Mail NOT sent — no provider configured",
    queued: "Queued for sending; delivery not confirmed",
    dispatch_failed: "Sending failed",
    not_dispatched: "Not sent yet",
    accept: "Accept", decline: "Decline",
    restricted: "Identity verification pending — no child/student data access until verified.",
    duties: "Subject duties" },
};
const pick = (locale) => L[locale === "en" ? "en" : "bn"];

export function screenForInvitations(items, locale = "bn") {
  const t = pick(locale);
  const rows = (items ?? []).map((i) =>
    `<li style="display:flex;min-height:44px;align-items:center;` +
    `gap:8px;flex-wrap:wrap">` +
    `<span>${esc(i.inviteeEmail ?? i.inviteeAccountId)}</span>` +
    `<span>${esc(t[i.role] ?? i.role)}</span>` +
    `<span>${esc(t[i.status] ?? i.status)}</span>` +
    `<span>${esc(t[i.deliveryStatus] ?? i.deliveryStatus)}</span>` +
    `<span>${t.duties}: ${esc(i.subjectDuties?.length ?? 0)}</span>` +
    `</li>`).join("");
  const body = rows
    ? `<ul style="list-style:none;padding:0;margin:0">${rows}</ul>`
    : `<p>${t.empty}</p>`;
  return `<section aria-label="${t.title}"><h1>${t.title}</h1>${body}</section>`;
}

export function screenForAccept(invitation, locale = "bn") {
  const t = pick(locale);
  if (!invitation)
    return `<section aria-label="${t.title}"><h1>${t.title}</h1>` +
      `<p>${t.empty}</p></section>`;
  const i = invitation;
  const duties = (i.subjectDuties ?? []).map((d) =>
    `<li>${esc(d.subjectId)}${d.classId ? ` · ${esc(d.classId)}` : ""}</li>`)
    .join("");
  const actions = i.status === "pending"
    ? `<button type="button" data-action="accept" ` +
      `style="min-height:44px;min-width:44px">${t.accept}</button>` +
      `<button type="button" data-action="decline" ` +
      `style="min-height:44px;min-width:44px">${t.decline}</button>`
    : `<p>${esc(t[i.status] ?? i.status)}</p>`;
  return `<section aria-label="${t.title}"><h1>${t.title}</h1>` +
    `<p>${esc(t[i.role] ?? i.role)}</p>` +
    (i.message ? `<p>${esc(i.message)}</p>` : "") +
    (duties ? `<p>${t.duties}</p><ul>${duties}</ul>` : "") +
    `<p>${t.restricted}</p>${actions}</section>`;
}
