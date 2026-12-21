import { ERROR_TEXT } from "./errors.js";
/** Screen models (step 488): category / topic list / discussion, mobile
 * cards, bn/en. Pure functions over service views; they add no data and
 * no sample discussion, so hidden or private content cannot leak through
 * a screen. User text is returned both as plain text and escaped HTML. */
const TEXT = {
  bn: { categoriesTitle: "ফোরামের শ্রেণি", topicsTitle: "বিষয়ের তালিকা", discussionTitle: "আলোচনা",
    emptyCategories: "এখনো কোনো শ্রেণি নেই।", emptyTopics: "এখনো কোনো বিষয় নেই। প্রথম প্রশ্নটি করুন।",
    emptyReplies: "এখনো কোনো জবাব নেই।", solved: "সমাধান হয়েছে", unsolved: "সমাধান বাকি",
    pinned: "পিন করা", closed: "বন্ধ", merged: "একীভূত", hidden: "লুকানো", deleted: "সরানো",
    accepted: "গৃহীত উত্তর", edited: "সম্পাদিত", editedAfterAccept: "গৃহীত হওয়ার পর সম্পাদিত — আবার যাচাই করুন",
    topics: "বিষয়", replies: "জবাব", score: "ভোটের হিসাব",
    notice: "এটি প্রশ্নোত্তরের জ্ঞানভান্ডার, সামাজিক ফিড নয়; ব্যক্তিগত যোগাযোগের তথ্য বা অর্থের লেনদেন এখানে নয়।",
    visibility: { public: "প্রকাশ্য", members: "সদস্যদের", private_group: "বন্ধ গ্রুপের" } },
  en: { categoriesTitle: "Forum categories", topicsTitle: "Topics", discussionTitle: "Discussion",
    emptyCategories: "No categories yet.", emptyTopics: "No topics yet. Ask the first question.",
    emptyReplies: "No replies yet.", solved: "Solved", unsolved: "Not solved yet",
    pinned: "Pinned", closed: "Closed", merged: "Merged", hidden: "Hidden", deleted: "Removed",
    accepted: "Accepted answer", edited: "Edited", editedAfterAccept: "Edited after acceptance — please re-check",
    topics: "topics", replies: "replies", score: "Vote score",
    notice: "This is a question-and-answer knowledge base, not a social feed; no personal contact details or money exchange here.",
    visibility: { public: "Public", members: "Members", private_group: "Private group" } },
};
const t = (locale) => TEXT[locale === "en" ? "en" : "bn"];
const pick = (locale, bn, en) => (locale === "en" ? (en ?? bn) : (bn ?? en)) ?? null;
export const escapeHtml = (s) => (s ?? "").replace(/[&<>"']/g,
  (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
const stateLabel = (x, topic) => topic.state === "closed" ? x.closed : topic.state === "merged" ? x.merged
  : topic.state === "hidden" ? x.hidden : topic.state === "deleted" ? x.deleted : null;

export function forumCategoryScreen(list, locale = "bn") {
  const x = t(locale);
  const cards = (list?.categories ?? []).map((cat) => ({ categoryId: cat.id, layout: "card",
    title: pick(locale, cat.titleBn, cat.titleEn),
    description: pick(locale, cat.descriptionBn, cat.descriptionEn),
    visibilityLabel: x.visibility[cat.visibility] ?? cat.visibility,
    countsLabel: `${cat.topicCount} ${x.topics} · ${cat.replyCount} ${x.replies} · ${cat.solvedCount} ${x.solved}` }));
  return { screen: "forum_categories", locale, title: x.categoriesTitle, layout: "mobile_card_list",
    notice: x.notice, emptyState: cards.length ? null : { message: x.emptyCategories }, cards };
}
export function forumTopicListScreen(list, locale = "bn") {
  const x = t(locale);
  const cards = (list?.topics ?? []).map((topic) => ({ topicId: topic.id, layout: "card",
    title: pick(locale, topic.titleBn, topic.titleEn),
    badges: [topic.pinned ? x.pinned : null, topic.solved ? x.solved : x.unsolved, stateLabel(x, topic)].filter(Boolean),
    repliesLabel: `${topic.replyCount} ${x.replies}` }));
  return { screen: "forum_topics", locale, title: x.topicsTitle, layout: "mobile_card_list",
    notice: x.notice, emptyState: cards.length ? null : { message: x.emptyTopics }, cards };
}
export function forumDiscussionScreen(topic, locale = "bn") {
  const x = t(locale);
  if (!topic) return { screen: "forum_discussion", locale, title: x.discussionTitle, topic: null };
  const body = pick(locale, topic.bodyBn, topic.bodyEn);
  const replies = (topic.replies ?? []).map((r) => {
    const rBody = pick(locale, r.bodyBn, r.bodyEn);
    return { replyId: r.id, layout: "card", authorId: r.authorId, body: rBody, bodyHtml: escapeHtml(rBody),
      badges: [r.accepted ? x.accepted : null, r.editCount ? x.edited : null,
        r.editedAfterAccept ? x.editedAfterAccept : null,
        r.state === "hidden" ? x.hidden : r.state === "deleted" ? x.deleted : null].filter(Boolean),
      scoreLabel: `${x.score}: ${r.score}` };
  });
  return { screen: "forum_discussion", locale, title: x.discussionTitle, layout: "mobile_card_list",
    notice: x.notice,
    topic: { topicId: topic.id, title: pick(locale, topic.titleBn, topic.titleEn), body, bodyHtml: escapeHtml(body),
      badges: [topic.pinned ? x.pinned : null, topic.solved ? x.solved : x.unsolved, stateLabel(x, topic)].filter(Boolean),
      redirectTo: topic.redirectTo ?? null },
    emptyState: replies.length ? null : { message: x.emptyReplies }, replies };
}
export function forumErrorScreen(error, locale = "bn") {
  const code = error?.code ?? "VALIDATION"; const text = ERROR_TEXT[code] ?? ERROR_TEXT.VALIDATION;
  return { screen: "forum_error", locale, code, message: locale === "en" ? text.en : text.bn };
}
