// ধাপ ৭৯৩ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই দেখায়। একটিমাত্র
// বাংলা|EN নিয়ন্ত্রণ, মোবাইল-প্রথম কার্ড, সৎ খালি/বন্ধ অবস্থা।
// অভ্যন্তরীণ নোট কর্মী ছাড়া কারো পর্দায় আসে না; বিজ্ঞপ্তি বা
// সংযুক্তি অসংযুক্ত থাকলে তা লেবেলেই সৎভাবে লেখা থাকে।
import { SENSITIVE_WARNING } from "./catalog.js";
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const LABELS = {
  headline: { bn: "সাপোর্ট ডেস্ক", en: "Support desk" },
  empty: { bn: "এখনো কোনো টিকিট নেই।", en: "No tickets yet." },
  open: { bn: "খোলা", en: "Open" },
  in_progress: { bn: "কাজ চলছে", en: "In progress" },
  waiting_requester: { bn: "আপনার উত্তরের অপেক্ষায়", en: "Waiting for your reply" },
  resolved: { bn: "সমাধান হয়েছে বলে জানানো হয়েছে", en: "Reported resolved" },
  closed: { bn: "বন্ধ", en: "Closed" },
  withdrawn: { bn: "প্রত্যাহার করা", en: "Withdrawn" },
  notSent: { bn: "বিজ্ঞপ্তি পাঠানো হয়নি; বিজ্ঞপ্তি ব্যবস্থা এখনো যুক্ত নয়।", en: "No notification was sent; notifications are not connected yet." },
  notStored: { bn: "সংযুক্তি সংরক্ষিত হয়নি; সংরক্ষণ ব্যবস্থা এখনো যুক্ত নয়।", en: "The attachment was not stored; storage is not connected yet." },
  frozen: { bn: "নতুন টিকিট ও উত্তর বন্ধ আছে; নিজের টিকিট প্রত্যাহার ও বন্ধ করা চলবে।", en: "New tickets and replies are disabled; withdrawing or closing your own ticket still works." },
  staffDenied: { bn: "সাপোর্ট কর্মীর অনুমতি বাঁধা নেই; কর্মীর সারি দেখা যাবে না।", en: "No support-staff grant is bound; the staff queue is unavailable." },
  helpCentre: { bn: "সাহায্য কেন্দ্র", en: "Help centre" },
  noArticles: { bn: "এখনো কোনো প্রকাশিত নির্দেশিকা নেই।", en: "No published help articles yet." },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const toggle = (loc) => ({ options: ["bn", "en"], selected: loc, count: 1 });
const card = (t, loc) => ({
  id: t.id, category: t.category,
  categoryLabel: escapeHtml(loc === "en" ? t.categoryEn : t.categoryBn),
  subject: escapeHtml(t.subject), status: t.status,
  statusLabel: pick(LABELS[t.status] ?? LABELS.open, loc),
  priority: t.priority, escalated: t.escalated,
  duplicateOf: t.duplicateOf,
  notificationStatus: t.notification.status,
  notificationLabel: t.notification.status === "sent"
    ? null : pick(LABELS.notSent, loc),
  attachments: (t.attachments ?? []).map((a) => ({
    id: a.id, fileName: escapeHtml(a.fileName), status: a.status,
    statusLabel: a.status === "stored" ? null : pick(LABELS.notStored, loc),
  })),
  canWithdraw: ["open", "in_progress", "waiting_requester"]
    .includes(t.status),
  canReopen: ["resolved", "closed"].includes(t.status) && !t.duplicateOf,
  canRate: ["resolved", "closed"].includes(t.status) && !t.rating,
});

export function supportDeskScreen(data, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const mine = data?.myTickets ?? [];
  const queue = data?.queue ?? [];
  const articles = data?.articles ?? [];
  const staffRole = ["support_agent", "support_lead"]
    .includes(data?.role);
  return {
    state: mine.length || queue.length ? "results" : "empty",
    locale: loc, languageToggle: toggle(loc),
    headline: pick(LABELS.headline, loc),
    headlines: { bn: LABELS.headline.bn, en: LABELS.headline.en },
    sensitiveWarning: pick(SENSITIVE_WARNING, loc),
    sensitiveWarnings: { ...SENSITIVE_WARNING },
    role: data?.role ?? "member", staff: data?.staff ?? false,
    staffGrantBound: data?.staffGrantBound ?? false,
    staffDeniedLabel: staffRole && !data?.staff
      ? pick(LABELS.staffDenied, loc) : null,
    emptyLabel: mine.length ? null : pick(LABELS.empty, loc),
    categoryCards: (data?.categories ?? []).map((c) => ({
      id: c.id, name: escapeHtml(loc === "en" ? c.nameEn : c.nameBn),
      nameBn: c.nameBn, nameEn: c.nameEn })),
    ticketCards: mine.map((t) => card(t, loc)),
    queueCards: data?.staff ? queue.map((t) => card(t, loc)) : [],
    helpCentreLabel: pick(LABELS.helpCentre, loc),
    noArticlesLabel: articles.length ? null : pick(LABELS.noArticles, loc),
    articleCards: articles.map((a) => ({
      slug: a.slug, status: a.status,
      title: escapeHtml(loc === "en" ? a.titleEn : a.titleBn),
      titleBn: a.titleBn, titleEn: a.titleEn })),
    writesFrozen: data?.writesFrozen ?? false,
    frozenLabel: data?.writesFrozen ? pick(LABELS.frozen, loc) : null,
    notificationConnected: data?.notificationConnected ?? false,
    storageConnected: data?.storageConnected ?? false,
    layout: "mobile_first_cards", minTouchTargetPx: 44,
    live: false,
  };
}

export function supportDeskErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    state: "error", locale: loc, code, ticketCards: [],
    queueCards: [], articleCards: [],
    sensitiveWarning: pick(SENSITIVE_WARNING, loc),
    languageToggle: toggle(loc),
    layout: "mobile_first_cards", minTouchTargetPx: 44, live: false,
  };
}
