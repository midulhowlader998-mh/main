// ধাপ ৯৪৮ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই দেখায়। একটিমাত্র
// বাংলা|EN নিয়ন্ত্রণ, মোবাইল-প্রথম কার্ড: যোগাযোগ তালিকা,
// আলোচনার ধাপ-বোর্ড, অনুসরণের কাজ। যোগাযোগের তথ্য শুধু আড়াল
// করা রূপে; বানানো সংখ্যা বা বিক্রির হিসাব নেই; খালি অবস্থা সৎ।
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const LABELS = {
  headline: { bn: "হালকা CRM", en: "Light CRM" },
  consentNote: { bn: "সম্মতি ছাড়া যোগাযোগের তথ্য রাখা বা বার্তা পাঠানো হয় না।", en: "Contact details are not kept and messages are not sent without consent." },
  empty: { bn: "এখনো কোনো যোগাযোগ নেই।", en: "No contacts yet." },
  emptyDeals: { bn: "এখনো কোনো আলোচনা নেই।", en: "No deals yet." },
  emptyTasks: { bn: "এখনো কোনো অনুসরণের কাজ নেই।", en: "No follow-up tasks yet." },
  lead: { bn: "সম্ভাব্য গ্রাহক", en: "Lead" },
  customer: { bn: "গ্রাহক", en: "Customer" },
  partner: { bn: "অংশীদার", en: "Partner" },
  other: { bn: "অন্যান্য", en: "Other" },
  unknown: { bn: "সম্মতি অজানা", en: "Consent unknown" },
  granted: { bn: "সম্মতি আছে", en: "Consent granted" },
  declined: { bn: "সম্মতি নেই", en: "Consent declined" },
  withdrawn: { bn: "সম্মতি প্রত্যাহার", en: "Consent withdrawn" },
  new: { bn: "নতুন", en: "New" },
  contacted: { bn: "যোগাযোগ হয়েছে", en: "Contacted" },
  qualified: { bn: "যোগ্য", en: "Qualified" },
  proposal: { bn: "প্রস্তাব", en: "Proposal" },
  negotiation: { bn: "আলোচনা চলছে", en: "Negotiation" },
  won: { bn: "সফল", en: "Won" },
  lost: { bn: "ব্যর্থ", en: "Lost" },
  open: { bn: "খোলা", en: "Open" },
  done: { bn: "শেষ", en: "Done" },
  cancelled: { bn: "বাতিল", en: "Cancelled" },
  portUnbound: { bn: "বিজ্ঞপ্তি-ব্যবস্থা সংযুক্ত নয়; বার্তা ও স্মরণ পাঠানো যাবে না (not_sent)।", en: "Notifications are not connected; messages and reminders cannot be sent (not_sent)." },
  frozen: { bn: "নতুন যোগাযোগ, আলোচনা, নোট, কাজ, আমদানি, রপ্তানি ও বার্তা বন্ধ; প্রত্যাহার চলবে।", en: "New contacts, deals, notes, tasks, imports, exports and messages are disabled; withdrawing still works." },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const toggle = (loc) => ({ options: ["bn", "en"], selected: loc, count: 1 });

export function crmLightScreen(data, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const contacts = data?.contacts ?? [];
  const deals = data?.deals ?? [];
  const tasks = data?.tasks ?? [];
  return {
    state: contacts.length ? "results" : "empty",
    locale: loc, languageToggle: toggle(loc),
    headline: pick(LABELS.headline, loc),
    headlines: { bn: LABELS.headline.bn, en: LABELS.headline.en },
    consentNoteLabel: pick(LABELS.consentNote, loc),
    role: data?.role ?? "observer",
    emptyLabel: contacts.length ? null : pick(LABELS.empty, loc),
    emptyDealsLabel: deals.length ? null : pick(LABELS.emptyDeals, loc),
    emptyTasksLabel: tasks.length ? null : pick(LABELS.emptyTasks, loc),
    contactCards: contacts.map((c) => ({
      id: c.id, category: c.category,
      categoryLabel: pick(LABELS[c.category] ?? LABELS.other, loc),
      title: escapeHtml(loc === "en" ? c.nameEn : c.nameBn),
      titleBn: c.nameBn, titleEn: c.nameEn,
      sourceLabel: escapeHtml(c.sourceLabel),
      consentStatus: c.consentStatus,
      consentLabel: pick(LABELS[c.consentStatus] ?? LABELS.unknown, loc),
      emailMasked: c.emailMasked, phoneMasked: c.phoneMasked,
      status: c.status,
    })),
    contactCount: data?.contactCount ?? contacts.length,
    byConsent: data?.byConsent ?? {},
    dealCards: deals.map((d) => ({
      id: d.id, contactId: d.contactId,
      title: escapeHtml(loc === "en" ? d.titleEn : d.titleBn),
      titleBn: d.titleBn, titleEn: d.titleEn,
      stage: d.stage,
      stageLabel: pick(LABELS[d.stage] ?? LABELS.new, loc),
      valueLabel: d.valueLabel, ownerId: d.ownerId,
    })),
    dealCount: data?.dealCount ?? deals.length,
    byStage: data?.byStage ?? {},
    taskCards: tasks.map((t) => ({
      id: t.id, contactId: t.contactId,
      title: escapeHtml(loc === "en" ? t.titleEn : t.titleBn),
      titleBn: t.titleBn, titleEn: t.titleEn,
      assigneeId: t.assigneeId, dueLabel: t.dueLabel,
      status: t.status,
      statusLabel: pick(LABELS[t.status] ?? LABELS.open, loc),
    })),
    taskCount: data?.taskCount ?? tasks.length,
    notificationPortBound: data?.notificationPortBound ?? false,
    notificationPortLabel: data?.notificationPortBound
      ? null : pick(LABELS.portUnbound, loc),
    writesFrozen: data?.writesFrozen ?? false,
    frozenLabel: data?.writesFrozen ? pick(LABELS.frozen, loc) : null,
    auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44,
    live: false,
  };
}

export function crmLightErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    state: "error", locale: loc, code, contactCards: [],
    dealCards: [], taskCards: [], languageToggle: toggle(loc),
    auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44, live: false,
  };
}
