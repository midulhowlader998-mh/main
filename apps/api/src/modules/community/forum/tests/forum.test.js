import test from "node:test";
import assert from "node:assert/strict";
import { createForumService } from "../service.js";
import { createForumRoutes } from "../routes.js";
import { forumCategoryScreen, forumTopicListScreen, forumDiscussionScreen } from "../screen.js";

const T = "tenant-a";
const mod = { tenantId: T, actorId: "mod-1", isModerator: true, ageBand: "adult" };
const mod2 = { tenantId: T, actorId: "mod-2", isModerator: true, ageBand: "adult" };
const asker = { tenantId: T, actorId: "asker", ageBand: "adult" };
const answerer = { tenantId: T, actorId: "answerer", ageBand: "adult" };
const other = { tenantId: T, actorId: "other", ageBand: "adult" };
const guest = { tenantId: T, actorId: null, ageBand: "unknown" };
const code = async (p) => { try { await p; return null; } catch (e) { return e.code; } };

async function setup(options) {
  const s = createForumService(options);
  const cat = await s.createCategory({ ...mod, slug: "study-help", titleBn: "পড়াশোনা সাহায্য",
    titleEn: "Study help", visibility: "public" });
  return { s, cat };
}
async function topicWithReply(s, cat) {
  const topic = await s.createTopic({ ...asker, categoryId: cat.id,
    titleBn: "ভগ্নাংশ যোগ কীভাবে করব", bodyBn: "হর আলাদা হলে কী করব বুঝতে পারছি না।" });
  const reply = await s.createReply({ ...answerer, topicId: topic.id,
    bodyBn: "আগে হরের লসাগু নিন, তারপর লব মিলিয়ে যোগ করুন।" });
  return { topic, reply };
}

test("খালি ফোরামে সৎ খালি অবস্থা, নমুনা কার্যকলাপ নয়", async () => {
  const s = createForumService();
  const list = await s.listCategories(guest);
  assert.equal(list.emptyState, "no_categories");
  assert.equal(forumCategoryScreen(list, "bn").emptyState.message, "এখনো কোনো শ্রেণি নেই।");
  assert.equal(forumCategoryScreen(list, "en").emptyState.message, "No categories yet.");
  const { cat } = await setup();
  const s2 = createForumService();
  const c2 = await s2.createCategory({ ...mod, slug: "x-cat", titleEn: "X", visibility: "public" });
  const topics = await s2.listTopics({ ...guest, categoryId: c2.id });
  assert.equal(topics.total, 0); assert.equal(topics.category.topicCount, 0);
  assert.equal(topics.category.lastActivitySeq, null);
  assert.ok(forumTopicListScreen(topics, "bn").emptyState.message.includes("প্রথম প্রশ্ন"));
  assert.ok(cat.id);
});

test("মূল প্রবাহ: প্রশ্ন, জবাব, ভোট, গৃহীত উত্তর, অনুসন্ধানে পাওয়া", async () => {
  const { s, cat } = await setup();
  const { topic, reply } = await topicWithReply(s, cat);
  const vote = await s.voteReply({ ...other, replyId: reply.id, value: 1 });
  assert.equal(vote.score, 1); assert.equal(vote.reputationStatus, "not_connected");
  const accepted = await s.acceptReply({ ...asker, replyId: reply.id });
  assert.equal(accepted.solved, true);
  const view = await s.getTopic({ ...guest, topicId: topic.id });
  assert.equal(view.solved, true); assert.equal(view.replies[0].accepted, true);
  assert.equal(view.replyCount, 1);
  const found = await s.search({ ...guest, query: "লসাগু" });
  assert.equal(found.total, 1);
  const solvedOnly = await s.listTopics({ ...guest, categoryId: cat.id, solved: true });
  assert.equal(solvedOnly.total, 1);
  const screen = forumDiscussionScreen(view, "bn");
  assert.ok(screen.replies[0].badges.includes("গৃহীত উত্তর"));
  assert.ok(forumDiscussionScreen(view, "en").replies[0].badges.includes("Accepted answer"));
});

test("নিজের জবাবে ভোট ও নিজের উত্তর গৃহীত করা যায় না", async () => {
  const { s, cat } = await setup();
  const { reply } = await topicWithReply(s, cat);
  assert.equal(await code(s.voteReply({ ...answerer, replyId: reply.id, value: 1 })), "SELF_ACTION");
  const own = await s.createReply({ ...asker, topicId: reply.topicId, bodyBn: "নিজের চেষ্টা লিখলাম এখানে।" });
  assert.equal(await code(s.acceptReply({ ...asker, replyId: own.id })), "SELF_ACTION");
  assert.equal(await code(s.acceptReply({ ...other, replyId: reply.id })), "FORBIDDEN");
});

test("ভোট বদল ও প্রত্যাহারে হিসাব আসল ভোট থেকেই", async () => {
  const { s, cat } = await setup();
  const { reply } = await topicWithReply(s, cat);
  await s.voteReply({ ...other, replyId: reply.id, value: 1 });
  assert.equal((await s.voteReply({ ...other, replyId: reply.id, value: -1 })).score, -1);
  assert.equal((await s.voteReply({ ...other, replyId: reply.id, value: 0 })).score, 0);
  assert.equal(await code(s.voteReply({ ...other, replyId: reply.id, value: 5 })), "VALIDATION");
});

test("একই রকম প্রশ্নের পরামর্শ ও দ্বৈত বিষয়ে নিশ্চিতকরণ", async () => {
  const { s, cat } = await setup();
  await topicWithReply(s, cat);
  const sug = await s.suggestSimilar({ ...other, categoryId: cat.id, titleBn: "ভগ্নাংশ যোগ কীভাবে করব" });
  assert.equal(sug.suggestions.length, 1);
  assert.equal(await code(s.createTopic({ ...other, categoryId: cat.id,
    titleBn: "ভগ্নাংশ যোগ কীভাবে করব", bodyBn: "আমারও একই সমস্যা হচ্ছে প্রতিদিন।" })), "DUPLICATE_SUGGESTED");
  const forced = await s.createTopic({ ...other, categoryId: cat.id, confirmDuplicate: true,
    titleBn: "ভগ্নাংশ যোগ কীভাবে করব", bodyBn: "আমারও একই সমস্যা হচ্ছে প্রতিদিন।" });
  assert.ok(forced.id);
});

test("সম্পাদনার ইতিহাস থাকে, গৃহীত জবাব বদলালে চিহ্ন ওঠে", async () => {
  const { s, cat } = await setup();
  const { topic, reply } = await topicWithReply(s, cat);
  await s.acceptReply({ ...asker, replyId: reply.id });
  const edited = await s.editReply({ ...answerer, replyId: reply.id,
    bodyBn: "আগে হরের লসাগু নিন, উদাহরণসহ যোগ করুন।", expectedVersion: 1 });
  assert.equal(edited.editedAfterAccept, true); assert.equal(edited.editCount, 1);
  const hist = await s.editHistory({ ...mod, replyId: reply.id });
  assert.equal(hist.history.length, 1);
  assert.ok(hist.history[0].bodyBn.includes("লব মিলিয়ে"));
  const publicHist = await s.editHistory({ ...guest, replyId: reply.id });
  assert.equal(publicHist.editCount, 1); assert.equal(publicHist.history.length, 0);
  assert.equal(await code(s.editTopic({ ...asker, topicId: topic.id, bodyBn: "বদল", expectedVersion: 99 })),
    "VERSION_CONFLICT");
});

test("বন্ধ বিষয়ে জবাব নয়, পিন তালিকার ওপরে, কারণ ছাড়া মডারেশন নয়", async () => {
  const { s, cat } = await setup();
  const { topic } = await topicWithReply(s, cat);
  const second = await s.createTopic({ ...other, categoryId: cat.id,
    titleEn: "How to revise grammar", bodyEn: "I forget rules while writing." });
  await s.moderateTopic({ ...mod, topicId: topic.id, action: "pin", reason: "সবার কাজে লাগবে" });
  const list = await s.listTopics({ ...guest, categoryId: cat.id });
  assert.equal(list.topics[0].id, topic.id);
  assert.equal(await code(s.moderateTopic({ ...mod, topicId: second.id, action: "close" })), "REASON_REQUIRED");
  await s.moderateTopic({ ...mod, topicId: second.id, action: "close", reason: "উত্তর সম্পূর্ণ" });
  assert.equal(await code(s.createReply({ ...asker, topicId: second.id, bodyEn: "One more thought here." })),
    "INVALID_STATE");
  const audit = s.listAudit(mod);
  assert.ok(audit.some((a) => a.action === "topic_pinned" && a.messageBn && a.messageEn && a.reason));
});

test("একীভূত হলে জবাব সরে, পুরোনো ঠিকানা নতুনটিতে যায়", async () => {
  const { s, cat } = await setup();
  const { topic, reply } = await topicWithReply(s, cat);
  const dup = await s.createTopic({ ...other, categoryId: cat.id, confirmDuplicate: true,
    titleBn: "ভগ্নাংশ যোগ কীভাবে করব", bodyBn: "হর মেলানো নিয়ে আমার প্রশ্ন আলাদা করে।" });
  const dupReply = await s.createReply({ ...answerer, topicId: dup.id, bodyBn: "লসাগু পদ্ধতিই এখানেও চলবে।" });
  const merged = await s.moderateTopic({ ...mod, topicId: dup.id, action: "merge",
    targetTopicId: topic.id, reason: "একই প্রশ্ন" });
  assert.equal(merged.redirectTo, topic.id);
  const old = await s.getTopic({ ...guest, topicId: dup.id });
  assert.equal(old.state, "merged"); assert.equal(old.redirectTo, topic.id);
  const target = await s.getTopic({ ...guest, topicId: topic.id });
  assert.equal(target.replyCount, 2);
  assert.ok(target.replies.some((r) => r.id === dupReply.id && r.originalTopicId === dup.id));
  assert.ok(target.replies.some((r) => r.id === reply.id));
  assert.equal(await code(s.createReply({ ...other, topicId: dup.id, bodyBn: "আরেকটি কথা বলি।" })), "INVALID_STATE");
});

test("গৃহীত উত্তর বদল ও প্রত্যাহার; নিষ্ক্রিয় প্রশ্নকর্তায় মডারেটর", async () => {
  const { s, cat } = await setup();
  const { topic, reply } = await topicWithReply(s, cat);
  const better = await s.createReply({ ...other, topicId: topic.id, bodyBn: "ছবি এঁকে হর মেলালে সহজ হয়।" });
  await s.acceptReply({ ...asker, replyId: reply.id });
  await s.acceptReply({ ...asker, replyId: better.id });
  let view = await s.getTopic({ ...guest, topicId: topic.id });
  assert.equal(view.acceptedReplyId, better.id);
  await s.unacceptReply({ ...asker, replyId: better.id });
  view = await s.getTopic({ ...guest, topicId: topic.id });
  assert.equal(view.solved, false);
  assert.equal(await code(s.acceptReply({ ...mod, replyId: reply.id, reason: "সঠিক উত্তর" })), "FORBIDDEN");
  const byMod = await s.acceptReply({ ...mod, replyId: reply.id, reason: "প্রশ্নকর্তা নিষ্ক্রিয়, উত্তর যাচাই করা",
    hostAuthorInactive: true });
  assert.equal(byMod.byModerator, true);
});

test("অভিযোগ, সিদ্ধান্ত ও ভিন্ন মডারেটরের আপিল", async () => {
  const { s, cat } = await setup();
  const { topic, reply } = await topicWithReply(s, cat);
  const report = await s.reportContent({ ...other, replyId: reply.id, reason: "misinformation",
    detail: "ধাপটি ভুল মনে হচ্ছে" });
  const again = await s.reportContent({ ...other, replyId: reply.id, reason: "spam" });
  assert.equal(again.id, report.id); // idempotent while open
  assert.equal((await s.listReports(mod)).total, 1);
  const decided = await s.decideReport({ ...mod, reportId: report.id, decision: "hide", reason: "ভুল ধাপ" });
  assert.equal(decided.status, "decided");
  let view = await s.getTopic({ ...guest, topicId: topic.id });
  assert.equal(view.replies.length, 1); assert.equal(view.replies[0].bodyBn, null);
  const appeal = await s.appealModeration({ ...answerer, reportId: report.id, grounds: "ধাপটি ঠিক আছে, উদাহরণ দিয়েছি" });
  assert.equal(await code(s.decideAppeal({ ...mod, appealId: appeal.id, outcome: "overturn", reason: "আবার দেখলাম" })),
    "CONFLICT_OF_INTEREST");
  const outcome = await s.decideAppeal({ ...mod2, appealId: appeal.id, outcome: "overturn", reason: "উত্তর সঠিক" });
  assert.equal(outcome.outcome, "overturn");
  view = await s.getTopic({ ...guest, topicId: topic.id });
  assert.ok(view.replies[0].bodyBn.includes("লসাগু"));
});

test("বাংলা-ইংরেজি দুই ভাষায় বিষয়, পর্দা ও route ত্রুটি", async () => {
  const { s, cat } = await setup();
  const topic = await s.createTopic({ ...asker, categoryId: cat.id,
    titleBn: "ইংরেজি ব্যাকরণ", titleEn: "English grammar", bodyEn: "How do I practise tense?" });
  const view = await s.getTopic({ ...guest, topicId: topic.id });
  assert.equal(forumDiscussionScreen(view, "bn").topic.title, "ইংরেজি ব্যাকরণ");
  assert.equal(forumDiscussionScreen(view, "en").topic.title, "English grammar");
  const handle = createForumRoutes(s);
  const bad = await handle({ method: "POST", path: `/api/forum/topics/${topic.id}/replies`,
    context: { tenantId: T, actorId: null, ageBand: "unknown", locale: "en" }, body: { bodyEn: "hi there friend" } });
  assert.equal(bad.status, 401); assert.equal(bad.body.error.code, "AUTH_REQUIRED");
  const badBn = await handle({ method: "POST", path: `/api/forum/topics/${topic.id}/replies`,
    context: { tenantId: T, actorId: null, ageBand: "unknown", locale: "bn" }, body: { bodyEn: "hi there friend" } });
  assert.ok(badBn.body.error.message.includes("প্রবেশ"));
});

test("idempotent জমা ও সুনাম/অনুসন্ধান port-এ সৎ অবস্থা", async () => {
  const events = [];
  const { s, cat } = await setup({ reputationLedger: async (e) => events.push(e),
    searchIndex: async (e) => events.push(e) });
  const input = { ...asker, categoryId: cat.id, idempotencyKey: "k-1",
    titleEn: "Algebra basics", bodyEn: "Where do I start with equations?" };
  const a = await s.createTopic(input); const b = await s.createTopic(input);
  assert.equal(a.id, b.id); assert.equal(a.searchIndexStatus, "sent_to_port");
  const reply = await s.createReply({ ...answerer, topicId: a.id, bodyEn: "Start by isolating the variable." });
  const accepted = await s.acceptReply({ ...asker, replyId: reply.id });
  assert.equal(accepted.reputationStatus, "sent_to_port");
  assert.ok(events.some((e) => e.kind === "forum_answer_accepted" && e.recipientId === "answerer"));
});
