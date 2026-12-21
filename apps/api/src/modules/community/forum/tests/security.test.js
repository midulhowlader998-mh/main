import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createForumService } from "../service.js";
import { createForumRoutes } from "../routes.js";
import { forumDiscussionScreen, escapeHtml } from "../screen.js";

const T = "tenant-a";
const mod = { tenantId: T, actorId: "mod-1", isModerator: true, ageBand: "adult" };
const asker = { tenantId: T, actorId: "asker", ageBand: "adult" };
const answerer = { tenantId: T, actorId: "answerer", ageBand: "adult" };
const other = { tenantId: T, actorId: "other", ageBand: "adult" };
const guest = { tenantId: T, actorId: null, ageBand: "unknown" };
const code = async (p) => { try { await p; return null; } catch (e) { return e.code; } };

async function setup(options) {
  const s = createForumService(options);
  const cat = await s.createCategory({ ...mod, slug: "study-help", titleBn: "পড়াশোনা", visibility: "public" });
  const topic = await s.createTopic({ ...asker, categoryId: cat.id,
    titleBn: "ভগ্নাংশ যোগ কীভাবে করব", bodyBn: "হর আলাদা হলে কী করব।" });
  const reply = await s.createReply({ ...answerer, topicId: topic.id, bodyBn: "লসাগু নিয়ে যোগ করুন।" });
  return { s, cat, topic, reply };
}

test("অন্য tenant-এ পড়া, খোঁজ, ভোট, audit সব বন্ধ", async () => {
  const { s, cat, topic, reply } = await setup();
  const alien = { tenantId: "tenant-b", actorId: "asker", ageBand: "adult" };
  assert.equal(await code(s.getTopic({ ...alien, topicId: topic.id })), "NOT_FOUND");
  assert.equal(await code(s.listTopics({ ...alien, categoryId: cat.id })), "NOT_FOUND");
  assert.equal((await s.search({ ...alien, query: "লসাগু" })).total, 0);
  assert.equal((await s.listCategories(alien)).categories.length, 0);
  assert.equal(await code(s.voteReply({ ...alien, replyId: reply.id, value: 1 })), "NOT_FOUND");
  assert.equal(s.listAudit({ ...alien, isModerator: true }).length, 0);
  assert.equal((await s.listReports({ ...alien, isModerator: true })).total, 0);
});

test("বন্ধ গ্রুপের ফোরাম সদস্য ছাড়া ফাঁস হয় না, port না থাকলে বন্ধই থাকে", async () => {
  const members = new Set(["asker"]);
  const s = createForumService({ membershipChecker: async ({ groupId, actorId }) =>
    groupId === "g-1" && members.has(actorId) });
  const cat = await s.createCategory({ ...mod, slug: "private-study", titleBn: "বন্ধ পড়া",
    visibility: "private_group", groupId: "g-1" });
  const topic = await s.createTopic({ ...asker, categoryId: cat.id,
    titleBn: "গ্রুপের প্রশ্ন", bodyBn: "শুধু সদস্যদের জন্য লেখা।" });
  assert.equal(await code(s.getTopic({ ...other, topicId: topic.id })), "NOT_FOUND");
  assert.equal(await code(s.getTopic({ ...mod, topicId: topic.id })), "NOT_FOUND");
  assert.equal((await s.search({ ...other, query: "সদস্যদের" })).total, 0);
  assert.equal((await s.listCategories(other)).categories.length, 0);
  const noPort = createForumService();
  const cat2 = await noPort.createCategory({ ...mod, slug: "private-two", titleBn: "বন্ধ দুই",
    visibility: "private_group", groupId: "g-2" });
  assert.equal(await code(noPort.createTopic({ ...asker, categoryId: cat2.id,
    titleBn: "প্রশ্ন", bodyBn: "উত্তর চাই এখানে।" })), "NOT_FOUND");
});

test("অতিথি, অপ্রাপ্তবয়স্ক ও অজানা বয়সে লেখা/ভোট বন্ধ, পড়া খোলা", async () => {
  const { s, cat, topic, reply } = await setup();
  assert.ok(await s.getTopic({ ...guest, topicId: topic.id }));
  for (const actor of [guest, { ...other, ageBand: "minor" }, { ...other, ageBand: "unknown" }]) {
    assert.ok(["AUTH_REQUIRED", "AGE_RESTRICTED"].includes(
      await code(s.createReply({ ...actor, topicId: topic.id, bodyBn: "আমার মতামত লিখলাম।" }))));
    assert.ok(["AUTH_REQUIRED", "AGE_RESTRICTED"].includes(
      await code(s.voteReply({ ...actor, replyId: reply.id, value: 1 }))));
    assert.ok(["AUTH_REQUIRED", "AGE_RESTRICTED"].includes(
      await code(s.createTopic({ ...actor, categoryId: cat.id, titleBn: "নতুন প্রশ্ন", bodyBn: "বিবরণ লিখলাম।" }))));
  }
});

test("শিশু-নিরাপত্তা, ব্যক্তিগত তথ্য ও অর্থের প্রস্তাব আটকায়, চিহ্নে লেখা থাকে না", async () => {
  const { s, topic } = await setup();
  assert.equal(await code(s.createReply({ ...other, topicId: topic.id,
    bodyBn: "কিশোরী হলে ছবি পাঠাও, গোপনে কথা বলি" })), "CHILD_SAFETY");
  assert.equal(await code(s.createReply({ ...other, topicId: topic.id,
    bodyBn: "আমাকে 01712345678 নম্বরে কল করুন" })), "PERSONAL_INFO");
  assert.equal(await code(s.createReply({ ...other, topicId: topic.id,
    bodyEn: "Write to me at someone@example.com please" })), "PERSONAL_INFO");
  assert.equal(await code(s.createReply({ ...other, topicId: topic.id,
    bodyBn: "উত্তর লিখে দিলে টাকা দেব" })), "MONEY_NOT_ALLOWED");
  const flags = s.listSafetyFlags({ tenantId: T, actorId: "root", isPlatformModerator: true, ageBand: "adult" });
  assert.equal(flags.total, 1);
  assert.ok(!JSON.stringify(flags).includes("ছবি"));
  assert.equal(await code(Promise.resolve().then(() => s.listSafetyFlags(mod))), "FORBIDDEN");
  const view = await s.getTopic({ ...guest, topicId: topic.id });
  assert.equal(view.replyCount, 1);
});

test("স্প্যাম: একই লেখা বারবার ও লিংকের বন্যা আটকায়, সীমা কাজ করে", async () => {
  const { s, topic } = await setup();
  await s.createReply({ ...other, topicId: topic.id, bodyBn: "একই কথা বারবার বলছি আমি।" });
  assert.equal(await code(s.createReply({ ...other, topicId: topic.id,
    bodyBn: "একই কথা বারবার বলছি আমি।" })), "SPAM");
  assert.equal(await code(s.createReply({ ...other, topicId: topic.id,
    bodyEn: "see https://a.example https://b.example https://c.example now" })), "SPAM");
  const limited = createForumService({ limits: { repliesPerActor: 1 } });
  const cat = await limited.createCategory({ ...mod, slug: "lim-cat", titleEn: "Lim", visibility: "public" });
  const t2 = await limited.createTopic({ ...asker, categoryId: cat.id, titleEn: "Q one", bodyEn: "Body one here." });
  await limited.createReply({ ...other, topicId: t2.id, bodyEn: "First reply text." });
  assert.equal(await code(limited.createReply({ ...other, topicId: t2.id, bodyEn: "Second reply text." })),
    "RATE_LIMITED");
});

test("ভুয়া কার্যকলাপের ক্ষেত্র পাঠালে বাতিল, সংখ্যা শুধু আসল সারি থেকে", async () => {
  const { s, cat, topic, reply } = await setup();
  for (const field of ["views", "likes", "score", "reputation", "replyCount", "solved", "pinned", "authorId"]) {
    assert.equal(await code(s.createTopic({ ...other, categoryId: cat.id, [field]: 999,
      titleBn: `প্রশ্ন ${field}`, bodyBn: "বিবরণ এখানে লিখলাম।" })), "FORBIDDEN_FIELD", field);
  }
  assert.equal(await code(s.voteReply({ ...other, replyId: reply.id, value: 1, score: 999 })), "FORBIDDEN_FIELD");
  const view = await s.getTopic({ ...guest, topicId: topic.id });
  assert.equal(view.replyCount, 1); assert.equal(view.replies[0].score, 0);
  assert.equal("views" in view, false);
});

test("ছদ্ম ভোটের জাল চিহ্নিত হয়, ভোট নীরবে মোছা হয় না", async () => {
  const { s, reply } = await setup();
  let last;
  for (let i = 1; i <= 5; i++)
    last = await s.voteReply({ tenantId: T, actorId: `sock-${i}`, ageBand: "adult", replyId: reply.id, value: 1 });
  assert.equal(last.manipulationSignal, "single_purpose_voters_review");
  assert.equal(last.score, 5);
});

test("ক্ষতিকর কোড পর্দায় escaped, লুকানো লেখা অতিথির কাছে নয়", async () => {
  const { s, topic } = await setup();
  const evil = await s.createReply({ ...other, topicId: topic.id,
    bodyEn: "<script>alert(1)</script> explanation text" });
  const view = await s.getTopic({ ...guest, topicId: topic.id });
  const screen = forumDiscussionScreen(view, "en");
  const card = screen.replies.find((r) => r.replyId === evil.id);
  assert.ok(!card.bodyHtml.includes("<script>"));
  assert.ok(card.bodyHtml.includes("&lt;script&gt;"));
  assert.equal(escapeHtml(`a"b`), "a&quot;b");
  await s.hideReply({ ...mod, replyId: evil.id, reason: "ক্ষতিকর কোড" });
  const after = await s.getTopic({ ...guest, topicId: topic.id });
  const hidden = after.replies.find((r) => r.id === evil.id);
  assert.equal(hidden.bodyEn, null); assert.equal(hidden.authorId, null);
  assert.equal((await s.search({ ...guest, query: "explanation" })).total, 0);
});

test("মডারেটর নিজের লেখার অভিযোগে সিদ্ধান্ত নিতে পারেন না", async () => {
  const { s, topic } = await setup();
  const modReply = await s.createReply({ ...mod, topicId: topic.id, bodyBn: "মডারেটরের নিজের জবাব এখানে।" });
  const report = await s.reportContent({ ...other, replyId: modReply.id, reason: "other", detail: "দেখুন" });
  assert.equal(await code(s.decideReport({ ...mod, reportId: report.id, decision: "dismiss", reason: "ঠিক আছে" })),
    "CONFLICT_OF_INTEREST");
  assert.equal(await code(s.reportContent({ ...answerer, replyId: (await s.getTopic({ ...guest, topicId: topic.id })).replies[0].id,
    reason: "spam" })), "SELF_ACTION");
  assert.equal(await code(s.moderateTopic({ ...other, topicId: topic.id, action: "close", reason: "আমি চাই" })),
    "FORBIDDEN");
});

test("route-এ session-এর tenant/actor/ভূমিকা জেতে, body-র ছদ্ম মান নয়", async () => {
  const { s, cat } = await setup();
  const handle = createForumRoutes(s);
  const res = await handle({ method: "POST", path: "/api/forum/topics",
    context: { tenantId: T, actorId: "asker", ageBand: "adult", locale: "bn" },
    body: { categoryId: cat.id, tenantId: "tenant-b", actorId: "mod-1", isModerator: true, ageBand: "minor",
      titleBn: "route দিয়ে প্রশ্ন", bodyBn: "session দিয়েই লেখক ঠিক হবে।" } });
  assert.equal(res.status, 201);
  assert.equal(res.body.data.authorId, "asker");
  const alien = await handle({ method: "GET", path: `/api/forum/topics/${res.body.data.id}`,
    context: { tenantId: "tenant-b", actorId: "asker", ageBand: "adult", locale: "en" }, body: {} });
  assert.equal(alien.status, 404);
});

test("kill-switch: লেখা বন্ধ থাকলেও পড়া, অভিযোগ ও লুকানো চলে", async () => {
  const { s, cat, topic, reply } = await setup();
  s.setEnabled(false);
  assert.ok(await s.getTopic({ ...guest, topicId: topic.id }));
  assert.equal(await code(s.createReply({ ...other, topicId: topic.id, bodyBn: "নতুন জবাব লিখলাম।" })),
    "MODULE_DISABLED");
  assert.equal(await code(s.createTopic({ ...other, categoryId: cat.id, titleBn: "প্রশ্ন", bodyBn: "বিবরণ।" })),
    "MODULE_DISABLED");
  const report = await s.reportContent({ ...other, replyId: reply.id, reason: "spam" });
  assert.ok(report.id);
  const hidden = await s.hideReply({ ...mod, replyId: reply.id, reason: "নিরাপত্তা" });
  assert.equal(hidden.state, "hidden");
});

test("migration-এ tenant, RLS, ভোটের অনন্যতা; ভুয়া সংখ্যার কলাম নেই", () => {
  const sql = readFileSync(new URL("../migrations/0001_forum.sql", import.meta.url), "utf8");
  for (const table of ["forum_categories", "forum_topics", "forum_replies", "forum_votes",
    "forum_reports", "forum_appeals", "forum_safety_flags", "forum_events"])
    assert.ok(sql.includes(`CREATE TABLE ${table}`), table);
  assert.ok(sql.includes("PRIMARY KEY (tenant_id, reply_id, voter_id)"));
  assert.equal((sql.match(/FORCE ROW LEVEL SECURITY/g) ?? []).length, 10);
  assert.equal((sql.match(/CREATE POLICY tenant_isolation/g) ?? []).length, 10);
  for (const fake of ["view_count", "like_count", "reputation", "activity_score"])
    assert.ok(!sql.includes(fake), fake);
});
