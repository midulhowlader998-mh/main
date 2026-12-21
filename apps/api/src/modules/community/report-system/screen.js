import { ERROR_TEXT } from "./errors.js";
import { REPORT_CATEGORIES, TARGET_TYPES } from "./service.js";
/** Screen models (step 503): report form, my reports, reviewer queue,
 * owner notice; mobile cards, bn/en. Pure functions over service views;
 * they add no data, so reporter privacy cannot leak through a screen.
 * User text is returned both as plain text and escaped HTML. */
const TEXT = {
  bn: { formTitle: "অভিযোগ জানান", mineTitle: "আমার অভিযোগ", queueTitle: "পর্যালোচনার সারি",
    ownerTitle: "আপনার বস্তুর বিষয়ে সিদ্ধান্ত",
    notice: "অভিযোগ মানেই বস্তুটি দোষী নয়; পর্যালোচনার পর সিদ্ধান্ত হবে। আপনার পরিচয় বস্তুর মালিকের কাছে যাবে না।",
    emptyMine: "এখনো কোনো অভিযোগ করেননি।", emptyQueue: "পর্যালোচনার সারি খালি।",
    emptyOwner: "আপনার বস্তুর বিষয়ে কোনো সিদ্ধান্ত নেই।",
    duplicate: "একই অভিযোগ আগেই জমা আছে।", canAppeal: "আপিল করা যাবে",
    priority: { critical: "সর্বোচ্চ অগ্রাধিকার", high: "উচ্চ অগ্রাধিকার", normal: "সাধারণ অগ্রাধিকার", low: "নিম্ন অগ্রাধিকার" },
    category: { child_safety: "শিশু-নিরাপত্তা", personal_info: "ব্যক্তিগত তথ্য", harassment: "হয়রানি",
      fraud: "প্রতারণা", copyright: "কপিরাইট", misinformation: "ভুল তথ্য", spam: "স্প্যাম", other: "অন্যান্য" },
    target: { course: "কোর্স", book: "বই", comment: "মন্তব্য", message: "বার্তা",
      seller_product: "বিক্রেতার পণ্য", theme: "থিম", plugin: "প্লাগইন" } },
  en: { formTitle: "File a report", mineTitle: "My reports", queueTitle: "Review queue",
    ownerTitle: "Decisions about your items",
    notice: "A report does not mean the item is guilty; a decision follows review. Your identity is never shown to the item owner.",
    emptyMine: "You have not filed any report yet.", emptyQueue: "The review queue is empty.",
    emptyOwner: "No decisions about your items.",
    duplicate: "The same report is already filed.", canAppeal: "Appeal available",
    priority: { critical: "Highest priority", high: "High priority", normal: "Normal priority", low: "Low priority" },
    category: { child_safety: "Child safety", personal_info: "Personal information", harassment: "Harassment",
      fraud: "Fraud", copyright: "Copyright", misinformation: "Misinformation", spam: "Spam", other: "Other" },
    target: { course: "Course", book: "Book", comment: "Comment", message: "Message",
      seller_product: "Seller product", theme: "Theme", plugin: "Plugin" } },
};
const t = (locale) => TEXT[locale === "en" ? "en" : "bn"];
const pick = (locale, bn, en) => (locale === "en" ? (en ?? bn) : (bn ?? en)) ?? null;
export const escapeHtml = (s) => (s ?? "").replace(/[&<>"]/g,
  (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]));

export function reportFormScreen(locale = "bn") {
  const x = t(locale);
  return { screen: "report_form", locale, title: x.formTitle, layout: "mobile_card_list",
    notice: x.notice,
    categories: REPORT_CATEGORIES.map((value) => ({ value, label: x.category[value] })),
    targetTypes: TARGET_TYPES.map((value) => ({ value, label: x.target[value] })) };
}
export function myReportsScreen(list, locale = "bn") {
  const x = t(locale);
  const cards = (list?.reports ?? []).map((r) => ({ reportId: r.id, layout: "card",
    title: pick(locale, r.targetTitleBn, r.targetTitleEn) ?? x.target[r.targetType],
    categoryLabel: x.category[r.category],
    statusMessage: locale === "en" ? r.statusMessageEn : r.statusMessageBn,
    outcomeMessage: locale === "en" ? r.outcomeMessageEn : r.outcomeMessageBn,
    badges: [r.canAppeal ? x.canAppeal : null].filter(Boolean) }));
  return { screen: "my_reports", locale, title: x.mineTitle, layout: "mobile_card_list",
    notice: x.notice, warning: list?.reporterWarning
      ? (locale === "en" ? list.reporterWarning.messageEn : list.reporterWarning.messageBn) : null,
    emptyState: cards.length ? null : { message: x.emptyMine }, cards };
}
export function reviewQueueScreen(queue, locale = "bn") {
  const x = t(locale);
  const cards = (queue?.clusters ?? []).map((cl) => ({ clusterId: cl.clusterId, layout: "card",
    title: pick(locale, cl.targetTitleBn, cl.targetTitleEn) ?? x.target[cl.targetType],
    categoryLabel: x.category[cl.category], priorityLabel: x.priority[cl.priority],
    targetCurrentState: cl.targetCurrentState,
    reports: cl.reports.map((r) => ({ reportId: r.id, description: r.description,
      descriptionHtml: escapeHtml(r.description) })) }));
  return { screen: "report_review_queue", locale, title: x.queueTitle, layout: "mobile_card_list",
    notice: x.notice, emptyState: cards.length ? null : { message: x.emptyQueue }, cards };
}
export function ownerNoticeScreen(list, locale = "bn") {
  const x = t(locale);
  const cards = (list?.notices ?? []).map((n) => ({ caseId: n.caseId, layout: "card",
    title: pick(locale, n.targetTitleBn, n.targetTitleEn) ?? x.target[n.targetType],
    categoryLabel: x.category[n.category],
    ownerMessage: locale === "en" ? n.ownerMessageEn : n.ownerMessageBn,
    badges: [n.canAppeal ? x.canAppeal : null].filter(Boolean) }));
  return { screen: "report_owner_notices", locale, title: x.ownerTitle, layout: "mobile_card_list",
    emptyState: cards.length ? null : { message: x.emptyOwner }, cards };
}
export function reportErrorScreen(error, locale = "bn") {
  const code = error?.code ?? "VALIDATION"; const text = ERROR_TEXT[code] ?? ERROR_TEXT.VALIDATION;
  return { screen: "report_error", locale, code, message: locale === "en" ? text.en : text.bn };
}
