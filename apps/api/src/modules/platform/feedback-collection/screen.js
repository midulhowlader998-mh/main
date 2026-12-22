// ধাপ ৮১৩ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই দেখায়। একটিমাত্র
// বাংলা|EN নিয়ন্ত্রণ, মোবাইল-প্রথম কার্ড। প্রতিক্রিয়া না থাকলে সৎ
// শূন্য; ছোট দলের গণনা k=5-এ চাপা; ভুয়া রেটিং/মন্তব্য পর্দায় নেই।
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const LABELS = {
  headline: { bn: "প্রতিক্রিয়া", en: "Feedback" },
  form: { bn: "প্রতিক্রিয়া পাঠান", en: "Send feedback" },
  mine: { bn: "আমার প্রতিক্রিয়া", en: "My feedback" },
  queue: { bn: "বাছাইয়ের তালিকা", en: "Triage queue" },
  empty: { bn: "এখনো কোনো প্রতিক্রিয়া নেই।", en: "No feedback yet." },
  suppressed: { bn: "ছোট দলের গণনা পরিচয় রক্ষায় দেখানো হয় না।", en: "Counts for small groups are hidden to protect identity." },
  frozen: { bn: "নতুন লেখা বন্ধ আছে; নিজের প্রতিক্রিয়া প্রত্যাহার চলবে।", en: "New writes are disabled; withdrawing your own feedback still works." },
  notSent: { bn: "বিজ্ঞপ্তি পাঠানো হয়নি; উত্তর এখানেই দেখা যাবে।", en: "No notification was sent; the reply is visible here." },
  childNote: { bn: "ব্যক্তিগত তথ্য লিখবেন না।", en: "Do not write personal information." },
  submitted: { bn: "জমা হয়েছে", en: "Submitted" },
  triaged: { bn: "বাছাই হয়েছে", en: "Triaged" },
  in_progress: { bn: "কাজ চলছে", en: "In progress" },
  answered: { bn: "উত্তর দেওয়া হয়েছে", en: "Answered" },
  reopened: { bn: "আবার খোলা হয়েছে", en: "Reopened" },
  closed: { bn: "বন্ধ", en: "Closed" },
  duplicate: { bn: "একই সমস্যার সঙ্গে যুক্ত", en: "Linked to the same issue" },
  withdrawn: { bn: "প্রত্যাহার করা", en: "Withdrawn" },
  bug: { bn: "ভাঙা পর্দা/ত্রুটি", en: "Bug" },
  confusion: { bn: "বিভ্রান্তি", en: "Confusion" },
  suggestion: { bn: "প্রস্তাব", en: "Suggestion" },
  complaint: { bn: "অভিযোগ", en: "Complaint" },
  other: { bn: "অন্য", en: "Other" },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const toggle = (loc) => ({ options: ["bn", "en"], selected: loc, count: 1 });
const card = (item, loc, data) => ({
  id: item.id, category: item.category,
  categoryLabel: pick(LABELS[item.category] ?? LABELS.other, loc),
  status: item.status,
  statusLabel: pick(LABELS[item.status] ?? LABELS.submitted, loc),
  screenKey: item.screenKey,
  description: escapeHtml(item.description),
  occurrenceCount: item.occurrenceCount,
  linkedDuplicates: item.linkedDuplicates,
  responseCount: item.responses.length,
  lastNotification: item.responses.length
    ? item.responses[item.responses.length - 1].notification.status : null,
  notificationLabel: item.responses.some(
    (r) => r.notification.status === "not_sent")
    ? pick(LABELS.notSent, loc) : null,
  canWithdraw: !["closed", "withdrawn"].includes(item.status),
  canReopen: ["answered", "closed"].includes(item.status)
    && !data?.writesFrozen,
  canRespond: !["closed", "duplicate", "withdrawn"].includes(item.status)
    && !data?.writesFrozen,
});

export function feedbackCollectionScreen(data, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const mine = data?.mine ?? [];
  const queue = data?.queue ?? null;
  const stats = data?.stats ?? null;
  return {
    state: mine.length || queue?.length ? "results" : "empty",
    locale: loc, languageToggle: toggle(loc),
    headline: pick(LABELS.headline, loc),
    headlines: { bn: LABELS.headline.bn, en: LABELS.headline.en },
    role: data?.role ?? "member",
    formLabel: pick(LABELS.form, loc),
    canSubmit: !data?.writesFrozen,
    childNote: data?.childAccount ? pick(LABELS.childNote, loc) : null,
    contactConsentOffered: !data?.childAccount,
    attachmentOffered: !data?.childAccount,
    mineLabel: pick(LABELS.mine, loc),
    mineCards: mine.map((i) => card(i, loc, data)),
    mineTotal: mine.length,
    emptyLabel: mine.length ? null : pick(LABELS.empty, loc),
    queueLabel: queue ? pick(LABELS.queue, loc) : null,
    queueCards: queue ? queue.map((i) => card(i, loc, data)) : [],
    stats: stats ? {
      total: stats.total, suppressed: stats.suppressed,
      kSuppression: stats.kSuppression,
      suppressedLabel: stats.suppressed
        ? pick(LABELS.suppressed, loc) : null,
      byCategory: stats.byCategory, byStatus: stats.byStatus,
    } : null,
    rating: null, publicWall: false, popularityVote: false,
    writesFrozen: data?.writesFrozen ?? false,
    frozenLabel: data?.writesFrozen ? pick(LABELS.frozen, loc) : null,
    notificationBound: data?.notificationBound ?? false,
    layout: "mobile_first_cards", minTouchTargetPx: 44, live: false,
  };
}
export function feedbackCollectionErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return { state: "error", locale: loc, code, mineCards: [],
    queueCards: [], languageToggle: toggle(loc),
    layout: "mobile_first_cards", minTouchTargetPx: 44, live: false };
}
