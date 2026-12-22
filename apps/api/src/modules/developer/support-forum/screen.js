// ধাপ ৬৯৮ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই দেখায়। একটিমাত্র
// বাংলা|EN নিয়ন্ত্রণ, মোবাইল-প্রথম কার্ড, সৎ খালি অবস্থা, বানানো
// সংখ্যা বা নমুনা প্রশ্ন নয়।
import { errorMessages } from "./errors.js";
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const LABELS = {
  headline: { bn: "ডেভেলপার সাপোর্ট ফোরাম", en: "Developer support forum" },
  categories: { bn: "বিভাগ", en: "Categories" },
  questions: { bn: "প্রশ্ন", en: "Questions" },
  answers: { bn: "উত্তর", en: "Answers" },
  solved: { bn: "সমাধান হয়েছে", en: "Solved" },
  unsolved: { bn: "সমাধান বাকি", en: "Not solved yet" },
  accepted: { bn: "গৃহীত উত্তর", en: "Accepted answer" },
  editedAfterAccept: { bn: "গৃহীত হওয়ার পর সম্পাদিত — আবার যাচাই করুন", en: "Edited after acceptance — please re-check" },
  edited: { bn: "সম্পাদিত", en: "Edited" },
  pinned: { bn: "পিন করা", en: "Pinned" },
  closed: { bn: "বন্ধ", en: "Closed" },
  hidden: { bn: "লুকানো", en: "Hidden" },
  deleted: { bn: "সরানো", en: "Removed" },
  private: { bn: "ব্যক্তিগত — শুধু আপনি ও মডারেটর", en: "Private — only you and moderators" },
  tenant: { bn: "ভাড়াটের ডেভেলপারদের", en: "Visible to this tenant's developers" },
  emptyCategories: { bn: "এখনো কোনো প্রশ্ন নেই।", en: "No questions yet." },
  emptyQuestions: { bn: "এখনো কোনো প্রশ্ন নেই। প্রথম প্রশ্নটি করুন।", en: "No questions yet. Ask the first question." },
  emptyAnswers: { bn: "এখনো কোনো উত্তর নেই।", en: "No answers yet." },
  emptyResults: { bn: "খুঁজে কোনো প্রশ্ন পাওয়া যায়নি।", en: "No questions matched the search." },
  emptyReports: { bn: "কোনো অভিযোগ নেই।", en: "No reports." },
  moderation: { bn: "মডারেশন সারি", en: "Moderation queue" },
  notice: {
    bn: "এটি প্রশ্নোত্তরের জ্ঞানভান্ডার, সামাজিক ফিড নয়; ব্যক্তিগত যোগাযোগের তথ্য, গোপন চাবি বা অর্থের লেনদেন এখানে নয়।",
    en: "This is a question-and-answer knowledge base, not a social feed; no personal contact details, secret keys or money exchange here.",
  },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const toggle = (loc) => ({ options: ["bn", "en"], selected: loc, count: 1 });
const localized = (bn, en, loc) => (loc === "en" ? (en ?? bn) : (bn ?? en)) ?? null;
const base = (loc) => ({ locale: loc, languageToggle: toggle(loc),
  headline: pick(LABELS.headline, loc),
  headlines: { bn: LABELS.headline.bn, en: LABELS.headline.en },
  notice: pick(LABELS.notice, loc),
  layout: "mobile_first_cards", minTouchTargetPx: 44 });
function questionCard(q, loc) {
  return { id: q.id, slug: q.slug, category: q.category, visibility: q.visibility,
    visibilityLabel: pick(q.visibility === "private" ? LABELS.private : LABELS.tenant, loc),
    title: escapeHtml(localized(q.titleBn, q.titleEn, loc)),
    titleBn: q.titleBn ?? null, titleEn: q.titleEn ?? null,
    badges: [q.pinned ? pick(LABELS.pinned, loc) : null,
      pick(q.solved ? LABELS.solved : LABELS.unsolved, loc),
      q.state === "closed" ? pick(LABELS.closed, loc) : null,
      q.state === "hidden" ? pick(LABELS.hidden, loc) : null,
      q.state === "deleted" ? pick(LABELS.deleted, loc) : null,
      q.visibility === "private" ? pick(LABELS.private, loc) : null].filter(Boolean),
    answerCount: q.answerCount,
    answersLabel: `${q.answerCount} ${pick(LABELS.answers, loc)}` };
}

export function supportCategoryScreen(result, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const categories = result?.categories ?? [];
  const totalQuestions = categories.reduce((n, c) => n + c.questionCount, 0);
  return { ...base(loc), screen: "support_categories",
    state: totalQuestions ? "results" : "empty",
    title: pick(LABELS.categories, loc),
    emptyLabel: totalQuestions ? null : pick(LABELS.emptyCategories, loc),
    total: result?.total ?? categories.length,
    cards: categories.map((c) => ({ key: c.key,
      title: loc === "en" ? c.titleEn : c.titleBn, titleBn: c.titleBn, titleEn: c.titleEn,
      questionCount: c.questionCount, answerCount: c.answerCount, solvedCount: c.solvedCount,
      countsLabel: `${c.questionCount} ${pick(LABELS.questions, loc)} · ${c.answerCount} ${pick(LABELS.answers, loc)} · ${c.solvedCount} ${pick(LABELS.solved, loc)}` })) };
}

export function supportQuestionListScreen(result, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const questions = result?.questions ?? result?.results ?? [];
  const isSearch = result?.results !== undefined;
  return { ...base(loc), screen: isSearch ? "support_search" : "support_questions",
    state: questions.length ? "results" : "empty",
    title: pick(LABELS.questions, loc),
    emptyLabel: questions.length ? null
      : pick(isSearch ? LABELS.emptyResults : LABELS.emptyQuestions, loc),
    total: result?.total ?? questions.length,
    searchIndex: result?.searchIndex ?? null,
    cards: questions.map((q) => questionCard(q, loc)) };
}

export function supportDiscussionScreen(question, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  if (!question) return { ...base(loc), screen: "support_discussion", state: "empty",
    question: null, cards: [], emptyLabel: pick(LABELS.emptyQuestions, loc), total: 0 };
  const answers = question.answers ?? [];
  const body = localized(question.bodyBn, question.bodyEn, loc);
  return { ...base(loc), screen: "support_discussion",
    state: answers.length ? "results" : "empty",
    emptyLabel: answers.length ? null : pick(LABELS.emptyAnswers, loc),
    total: answers.length,
    question: { ...questionCard(question, loc), body, bodyHtml: escapeHtml(body),
      solved: question.solved === true, acceptedAnswerId: question.acceptedAnswerId ?? null },
    cards: answers.map((a) => {
      const aBody = localized(a.bodyBn, a.bodyEn, loc);
      return { id: a.id, authorId: a.authorId, body: aBody, bodyHtml: escapeHtml(aBody),
        accepted: a.accepted === true,
        badges: [a.accepted ? pick(LABELS.accepted, loc) : null,
          a.editedAfterAccept ? pick(LABELS.editedAfterAccept, loc) : null,
          a.editCount ? pick(LABELS.edited, loc) : null,
          a.state === "hidden" ? pick(LABELS.hidden, loc) : null,
          a.state === "deleted" ? pick(LABELS.deleted, loc) : null].filter(Boolean) };
    }) };
}

export function supportModerationScreen(result, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const reports = result?.reports ?? [];
  return { ...base(loc), screen: "support_moderation",
    state: reports.length ? "results" : "empty",
    title: pick(LABELS.moderation, loc),
    emptyLabel: reports.length ? null : pick(LABELS.emptyReports, loc),
    total: result?.total ?? reports.length, openTotal: result?.openTotal ?? 0,
    cards: reports.map((r) => ({ id: r.id, questionId: r.questionId,
      answerId: r.answerId ?? null, category: r.category, reason: r.reason,
      detail: r.detail ? escapeHtml(r.detail) : null, status: r.status,
      decision: r.decision ?? null })) };
}

export function supportErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const messages = errorMessages(code);
  return { ...base(loc), screen: "support_error", state: "error", code,
    message: pick(messages, loc), messages, total: 0, cards: [] };
}
