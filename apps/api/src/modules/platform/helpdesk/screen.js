// ধাপ ৯৪৩ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই দেখায়। খণ্ডের
// পাঁচ পর্দা (টিকিট তৈরি, আমার টিকিট, বিস্তারিত, কর্মীর সারি,
// সমাধান মূল্যায়ন) এক মডেলে কার্ড আকারে; একটিমাত্র বাংলা|EN
// নিয়ন্ত্রণ, মোবাইল-প্রথম, সৎ খালি/বন্ধ অবস্থা। ভেতরের নোট
// কর্মী ছাড়া কারো পর্দায় আসে না; বিজ্ঞপ্তি বা ফাইল-যাচাই
// অসংযুক্ত থাকলে লেবেলেই সৎভাবে লেখা থাকে। সমাধান-সময়ের
// কোনো লেবেল বা প্রতিশ্রুতি পর্দায় নেই।
import { SENSITIVE_WARNING } from "./service.js";
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;").replaceAll('"', "&quot;")
  .replaceAll("'", "&#39;");
const LABELS = {
  headline: { bn: "হেল্পডেস্ক", en: "Helpdesk" },
  create: { bn: "টিকিট তৈরি", en: "Create a ticket" },
  mine: { bn: "আমার টিকিট", en: "My tickets" },
  detail: { bn: "টিকিটের বিস্তারিত", en: "Ticket details" },
  queue: { bn: "কর্মীর সারি", en: "Staff queue" },
  rating: { bn: "সমাধান মূল্যায়ন", en: "Rate the resolution" },
  empty: { bn: "এখনো কোনো টিকিট নেই।", en: "No tickets yet." },
  noQueues: { bn: "এখনো কোনো সারি তৈরি হয়নি; টিকিট খোলা যাবে না।", en: "No queue has been created yet; tickets cannot be opened." },
  open: { bn: "খোলা", en: "Open" },
  in_progress: { bn: "কাজ চলছে", en: "In progress" },
  waiting_requester: { bn: "আপনার উত্তরের অপেক্ষায়", en: "Waiting for your reply" },
  resolved: { bn: "সমাধান হয়েছে বলে জানানো হয়েছে", en: "Reported resolved" },
  closed: { bn: "বন্ধ", en: "Closed" },
  withdrawn: { bn: "প্রত্যাহার করা", en: "Withdrawn" },
  unassigned: { bn: "দায়িত্ব দেওয়া হয়নি", en: "Unassigned" },
  notSent: { bn: "বিজ্ঞপ্তি পাঠানো হয়নি; বিজ্ঞপ্তি ব্যবস্থা এখনো যুক্ত নয়।", en: "No notification was sent; notifications are not connected yet." },
  notVerified: { bn: "সংযুক্তি যাচাই হয়নি; ফাইল যাচাই এখনো যুক্ত নয়।", en: "The attachment is not verified; file verification is not connected yet." },
  frozen: { bn: "নতুন টিকিট ও জবাব বন্ধ আছে; নিজের টিকিট প্রত্যাহার চলবে।", en: "New tickets and replies are disabled; withdrawing your own ticket still works." },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const toggle = (loc) => ({ options: ["bn", "en"], selected: loc, count: 1 });
const card = (t, loc) => ({
  id: t.id, queueId: t.queueId, category: t.category,
  queueLabel: escapeHtml(loc === "en" ? t.queueNameEn : t.queueNameBn),
  subject: escapeHtml(t.subject), status: t.status,
  statusLabel: pick(LABELS[t.status] ?? LABELS.open, loc),
  priority: t.priority, escalated: t.escalated,
  assigneeId: t.assigneeId,
  assigneeLabel: t.assigneeId ? null : pick(LABELS.unassigned, loc),
  duplicateOf: t.duplicateOf,
  notificationStatus: t.notification.status,
  notificationLabel: t.notification.status === "sent"
    ? null : pick(LABELS.notSent, loc),
  attachments: (t.attachments ?? []).map((a) => ({
    id: a.id, fileName: escapeHtml(a.fileName),
    verification: a.verification,
    verificationLabel: a.verification === "verified"
      ? null : pick(LABELS.notVerified, loc),
  })),
  canWithdraw: ["open", "in_progress", "waiting_requester"]
    .includes(t.status),
  canReopen: ["resolved", "closed"].includes(t.status) && !t.duplicateOf,
  canRate: ["resolved", "closed"].includes(t.status)
    && !t.duplicateOf && !t.rating,
});

export function helpdeskScreen(data, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const mine = data?.myTickets ?? [];
  const queue = data?.queueTickets ?? [];
  const queues = data?.queues ?? [];
  const staffView = ["agent", "queue_admin", "observer"]
    .includes(data?.role);
  return {
    state: mine.length || queue.length ? "results" : "empty",
    locale: loc, languageToggle: toggle(loc),
    headline: pick(LABELS.headline, loc),
    headlines: { bn: LABELS.headline.bn, en: LABELS.headline.en },
    views: ["create", "mine", "detail", "queue", "rating"]
      .map((id) => ({ id, label: pick(LABELS[id], loc),
        labelBn: LABELS[id].bn, labelEn: LABELS[id].en })),
    sensitiveWarning: pick(SENSITIVE_WARNING, loc),
    sensitiveWarnings: { ...SENSITIVE_WARNING },
    role: data?.role ?? "member",
    emptyLabel: mine.length ? null : pick(LABELS.empty, loc),
    noQueuesLabel: queues.length ? null : pick(LABELS.noQueues, loc),
    queueCards: queues.map((q) => ({
      id: q.id, category: q.category, status: q.status,
      name: escapeHtml(loc === "en" ? q.nameEn : q.nameBn),
      nameBn: q.nameBn, nameEn: q.nameEn,
      defaultPriority: q.defaultPriority })),
    ticketCards: mine.map((t) => card(t, loc)),
    queueCardsTickets: staffView ? queue.map((t) => card(t, loc)) : [],
    ratingCards: mine.filter((t) => card(t, loc).canRate)
      .map((t) => card(t, loc)),
    writesFrozen: data?.writesFrozen ?? false,
    frozenLabel: data?.writesFrozen ? pick(LABELS.frozen, loc) : null,
    notificationConnected: data?.notificationConnected ?? false,
    fileVerifierConnected: data?.fileVerifierConnected ?? false,
    layout: "mobile_first_cards", minTouchTargetPx: 44,
    live: false,
  };
}

export function helpdeskErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    state: "error", locale: loc, code, ticketCards: [],
    queueCardsTickets: [], queueCards: [], ratingCards: [],
    sensitiveWarning: pick(SENSITIVE_WARNING, loc),
    languageToggle: toggle(loc),
    layout: "mobile_first_cards", minTouchTargetPx: 44, live: false,
  };
}
