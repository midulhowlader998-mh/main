import { ERROR_TEXT } from "./errors.js";
/** Screen models (step 498): report / queue / decision / appeal / notice,
 * mobile cards, bn/en. Pure functions over service views; they add no
 * data and no sample cases, so reporter identity or hidden context
 * cannot leak through a screen. User text is escaped for HTML use. */
const TEXT = {
  bn: { reportTitle: "অভিযোগ করুন", queueTitle: "পর্যালোচনার সারি", decisionTitle: "সিদ্ধান্ত",
    appealTitle: "আপিল", noticeTitle: "মডারেশনের সিদ্ধান্ত",
    emptyQueue: "পর্যালোচনার সারি খালি। এখন কোনো মামলা নেই।",
    notice: "অভিযোগই প্রমাণ নয়; নিরপেক্ষ মডারেটর নীতির ধারা ও কারণসহ সিদ্ধান্ত দেবেন। অভিযোগকারীর পরিচয় অভিযুক্তের কাছে যাবে না। মডারেশনে টাকার সিদ্ধান্ত হয় না।",
    provisional: "শিশু-নিরাপত্তায় সতর্কতামূলকভাবে লুকানো — পর্যালোচনা বাকি",
    brigade: "অভিযোগের বন্যার সংকেত — যাচাই করে দেখুন",
    claimedByMe: "আপনি নিয়েছেন", claimed: "অন্য মডারেটর নিয়েছেন", unclaimed: "নেওয়া হয়নি",
    priority: { urgent: "জরুরি", high: "উচ্চ অগ্রাধিকার", normal: "সাধারণ" },
    reasons: { spam: "স্প্যাম", fraud: "প্রতারণা", harassment: "হয়রানি", child_safety: "শিশু-নিরাপত্তা",
      personal_info: "ব্যক্তিগত তথ্য", misinformation: "ভুল তথ্য", other: "অন্য" },
    outcomes: { dismiss: "খারিজ", warn: "সতর্কতা", hide: "বিষয়বস্তু লুকানো", restrict: "সীমাবদ্ধতা", suspend: "হিসাব স্থগিত" },
    contentTypes: { publication: "প্রকাশনা", review: "রিভিউ", group: "গ্রুপ", forum: "ফোরাম", chat: "চ্যাট", profile: "প্রোফাইল" },
    appealAvailable: "এই সিদ্ধান্তে আপিল করা যাবে; ভিন্ন মডারেটর দেখবেন।",
    reports: "অভিযোগ", priorUpheld: "আগের প্রমাণিত মামলা" },
  en: { reportTitle: "Report", queueTitle: "Review queue", decisionTitle: "Decision",
    appealTitle: "Appeal", noticeTitle: "Moderation decision",
    emptyQueue: "The review queue is empty. There are no cases right now.",
    notice: "A report alone is not proof; a neutral moderator decides with a policy clause and reason. The reporter's identity is never shared with the accused. Moderation does not decide money.",
    provisional: "Provisionally hidden for child safety — review pending",
    brigade: "Report-flood signal — verify before acting",
    claimedByMe: "Claimed by you", claimed: "Claimed by another moderator", unclaimed: "Unclaimed",
    priority: { urgent: "Urgent", high: "High priority", normal: "Normal" },
    reasons: { spam: "Spam", fraud: "Fraud", harassment: "Harassment", child_safety: "Child safety",
      personal_info: "Personal information", misinformation: "Misinformation", other: "Other" },
    outcomes: { dismiss: "Dismiss", warn: "Warning", hide: "Hide content", restrict: "Restriction", suspend: "Account suspension" },
    contentTypes: { publication: "Publication", review: "Review", group: "Group", forum: "Forum", chat: "Chat", profile: "Profile" },
    appealAvailable: "You may appeal this decision; a different moderator will review it.",
    reports: "reports", priorUpheld: "prior upheld cases" },
};
const t = (locale) => TEXT[locale === "en" ? "en" : "bn"];
export const escapeHtml = (s) => (s ?? "").replace(/[&<>"]/g,
  (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]))
  .replace(/'/g, "&#39;");

export function moderationReportScreen(contentType, locale = "bn") {
  const x = t(locale);
  return { screen: "moderation_report", locale, title: x.reportTitle, layout: "mobile_card_list",
    notice: x.notice, contentType, contentTypeLabel: x.contentTypes[contentType] ?? contentType,
    reasonOptions: Object.entries(x.reasons).map(([value, label]) => ({ value, label })) };
}
export function moderationQueueScreen(queue, locale = "bn") {
  const x = t(locale);
  const cards = (queue?.cases ?? []).map((kase) => ({ caseId: kase.caseId, layout: "card",
    title: `${x.contentTypes[kase.contentType] ?? kase.contentType} · ${escapeHtml(kase.contextLabel ?? kase.contentId)}`,
    badges: [x.priority[kase.priorityBand] ?? kase.priorityBand,
      kase.provisionalHidden ? x.provisional : null,
      kase.brigadeSignal ? x.brigade : null,
      kase.claimedByMe ? x.claimedByMe : kase.claimedBy ? x.claimed : x.unclaimed].filter(Boolean),
    reasonLabels: Object.entries(kase.reasons ?? {}).map(([r, n]) => `${x.reasons[r] ?? r} × ${n}`),
    countsLabel: `${kase.reportCount} ${x.reports} · ${kase.authorHistory?.priorUpheld ?? 0} ${x.priorUpheld}` }));
  return { screen: "moderation_queue", locale, title: x.queueTitle, layout: "mobile_card_list",
    notice: x.notice, emptyState: cards.length ? null : { message: x.emptyQueue }, cards };
}
export function moderationDecisionScreen(caseView, locale = "bn") {
  const x = t(locale);
  return { screen: "moderation_decision", locale, title: x.decisionTitle, layout: "mobile_card_list",
    notice: x.notice, caseId: caseView?.caseId ?? null,
    outcomeOptions: Object.entries(x.outcomes).map(([value, label]) => ({ value, label })),
    reports: (caseView?.reports ?? []).map((r) => ({ reportId: r.reportId,
      reasonLabel: x.reasons[r.reason] ?? r.reason, detail: r.detail, detailHtml: escapeHtml(r.detail),
      reporterRef: r.reporterRef })) };
}
export function moderationAppealScreen(caseView, locale = "bn") {
  const x = t(locale);
  return { screen: "moderation_appeal", locale, title: x.appealTitle, layout: "mobile_card_list",
    notice: x.notice, caseId: caseView?.caseId ?? null,
    decision: caseView?.decision ? { outcomeLabel: x.outcomes[caseView.decision.outcome] ?? caseView.decision.outcome,
      clause: caseView.decision.clause, reason: caseView.decision.reason,
      reasonHtml: escapeHtml(caseView.decision.reason) } : null,
    appealAvailable: caseView?.appealAvailable === true,
    appealHint: caseView?.appealAvailable ? x.appealAvailable : null };
}
export function moderationNoticeScreen(caseView, locale = "bn") {
  const x = t(locale);
  return { screen: "moderation_notice", locale, title: x.noticeTitle, layout: "mobile_card_list",
    notice: x.notice, caseId: caseView?.caseId ?? null,
    provisionalBadge: caseView?.provisionalHidden ? x.provisional : null,
    decision: caseView?.decision ? { outcomeLabel: x.outcomes[caseView.decision.outcome] ?? caseView.decision.outcome,
      clause: caseView.decision.clause, policyVersion: caseView.decision.policyVersion,
      reason: caseView.decision.reason, reasonHtml: escapeHtml(caseView.decision.reason) } : null,
    appealHint: caseView?.appealAvailable ? x.appealAvailable : null };
}
export function moderationErrorScreen(error, locale = "bn") {
  const code = error?.code ?? "VALIDATION"; const text = ERROR_TEXT[code] ?? ERROR_TEXT.VALIDATION;
  return { screen: "moderation_error", locale, code, message: locale === "en" ? text.en : text.bn };
}
