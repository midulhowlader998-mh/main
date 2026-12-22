// ধাপ ৫৭৮ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই দেখায়। একটিমাত্র
// বাংলা|EN নিয়ন্ত্রণ, মোবাইল-প্রথম কার্ড, সৎ খালি অবস্থা, বানানো সংখ্যা
// নয়, সময়ের প্রতিশ্রুতির কোনো লেবেল নয়।
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const LABELS = {
  headline: { bn: "পর্যালোচনা সারি", en: "Review queue" },
  empty: { bn: "সারিতে এখন কোনো বস্তু নেই।", en: "There are no items in the queue right now." },
  feedbackHeadline: { bn: "আমার জমার প্রতিক্রিয়া", en: "Feedback on my submission" },
  noFeedback: { bn: "এখনো কোনো সিদ্ধান্ত বা প্রতিক্রিয়া আসেনি।", en: "No decision or feedback has arrived yet." },
  ordering: {
    bn: "ক্রম অগ্রাধিকার অনুযায়ী; কখন শেষ হবে তার প্রতিশ্রুতি দেওয়া হয় না।",
    en: "Ordered by priority; no promise is made about when review will finish.",
  },
  notificationNotSent: {
    bn: "বিজ্ঞপ্তি পাঠানো হয়নি; এই পর্দার অবস্থাই আসল খবর।",
    en: "The notification was not sent; the state on this screen is the real news.",
  },
};
const STATE_LABELS = {
  queued: { bn: "সারিতে অপেক্ষমাণ", en: "Waiting in the queue" },
  in_review: { bn: "পর্যালোচনা চলছে", en: "Under review" },
  second_opinion: { bn: "দ্বিতীয় মতামতের অপেক্ষায়", en: "Awaiting a second opinion" },
  changes_requested: { bn: "সংশোধন চাওয়া হয়েছে", en: "Changes requested" },
  approved: { bn: "অনুমোদিত", en: "Approved" },
  rejected: { bn: "প্রত্যাখ্যাত", en: "Rejected" },
  withdrawn: { bn: "প্রত্যাহার করা হয়েছে", en: "Withdrawn" },
};
const KIND_LABELS = {
  theme: { bn: "থিম", en: "Theme" },
  plugin: { bn: "প্লাগইন", en: "Plugin" },
  vendor_application: { bn: "বিক্রেতা-আবেদন", en: "Vendor application" },
};
const TIER_LABELS = {
  urgent: { bn: "জরুরি অগ্রাধিকার", en: "Urgent priority" },
  high: { bn: "বেশি অগ্রাধিকার", en: "High priority" },
  normal: { bn: "সাধারণ অগ্রাধিকার", en: "Normal priority" },
  low: { bn: "কম অগ্রাধিকার", en: "Low priority" },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const toggle = (loc) => ({ options: ["bn", "en"], selected: loc, count: 1 });
const title = (item, loc) => escapeHtml(loc === "en"
  ? (item.titleEn ?? item.titleBn ?? item.submissionRef)
  : (item.titleBn ?? item.titleEn ?? item.submissionRef));

export function reviewQueueScreen(result, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const items = result?.items ?? [];
  return {
    state: items.length ? "results" : "empty",
    locale: loc, languageToggle: toggle(loc),
    headline: pick(LABELS.headline, loc),
    headlines: { bn: LABELS.headline.bn, en: LABELS.headline.en },
    emptyLabel: items.length ? null : pick(LABELS.empty, loc),
    orderingNote: pick(LABELS.ordering, loc),
    total: result?.total ?? items.length,
    cards: items.map((i) => ({
      id: i.id, kind: i.kind,
      kindLabel: KIND_LABELS[i.kind] ? pick(KIND_LABELS[i.kind], loc) : i.kind,
      title: title(i, loc), titleBn: i.titleBn ?? null, titleEn: i.titleEn ?? null,
      submissionRef: i.submissionRef, versionRef: i.versionRef,
      round: i.round, state: i.state,
      stateLabel: STATE_LABELS[i.state] ? pick(STATE_LABELS[i.state], loc) : i.state,
      priorityTier: i.priorityTier ?? null,
      priorityLabel: i.priorityTier && TIER_LABELS[i.priorityTier]
        ? pick(TIER_LABELS[i.priorityTier], loc) : null,
      securitySensitive: i.securitySensitive === true,
      canClaim: ["queued", "second_opinion"].includes(i.state) && !i.assigneeId,
      checklist: (i.checklist ?? []).map((c) => ({
        key: c.key, label: loc === "en" ? c.en : c.bn,
      })),
    })),
    layout: "mobile_first_cards", minTouchTargetPx: 44,
  };
}

export function reviewFeedbackScreen(item, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const decisions = item?.decisions ?? [];
  const feedback = item?.feedback ?? [];
  const notSent = (item?.notifications ?? []).some((n) => n.status === "not_sent");
  return {
    state: item ? (decisions.length || feedback.length ? "results" : "waiting") : "empty",
    locale: loc, languageToggle: toggle(loc),
    headline: pick(LABELS.feedbackHeadline, loc),
    headlines: { bn: LABELS.feedbackHeadline.bn, en: LABELS.feedbackHeadline.en },
    emptyLabel: item && !decisions.length && !feedback.length
      ? pick(LABELS.noFeedback, loc) : null,
    id: item?.id ?? null, kind: item?.kind ?? null,
    title: item ? title(item, loc) : null,
    submissionRef: item?.submissionRef ?? null, versionRef: item?.versionRef ?? null,
    round: item?.round ?? null, itemState: item?.state ?? null,
    stateLabel: item?.state && STATE_LABELS[item.state]
      ? pick(STATE_LABELS[item.state], loc) : null,
    decisions: decisions.map((d) => ({
      round: d.round, decision: d.decision, reason: escapeHtml(d.reason),
      reviewerRole: d.reviewerRole, provisional: d.provisional === true,
    })),
    feedback: feedback.map((f) => ({
      text: escapeHtml(f.text), authorRole: f.authorRole, round: f.round,
    })),
    notificationNote: notSent ? pick(LABELS.notificationNotSent, loc) : null,
    canResubmit: item?.state === "changes_requested",
    layout: "mobile_first_cards", minTouchTargetPx: 44,
  };
}

export function reviewErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    state: "error", locale: loc, code, total: 0, cards: [],
    languageToggle: toggle(loc),
    layout: "mobile_first_cards", minTouchTargetPx: 44,
  };
}
