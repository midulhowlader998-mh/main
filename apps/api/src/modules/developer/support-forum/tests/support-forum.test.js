import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createSupportForumService, SUPPORT_CATEGORIES, CATEGORY_KEYS,
  VISIBILITIES, ROLES, REPORT_REASONS, REPORT_DECISIONS } from "../service.js";
import { createSupportForumRoutes, SUPPORT_FORUM_ROUTES } from "../routes.js";
import { supportCategoryScreen, supportQuestionListScreen,
  supportDiscussionScreen, supportModerationScreen } from "../screen.js";

const asker = { tenantId: "t1", actorId: "dev-a", role: "developer", ageBand: "adult" };
const dev = { tenantId: "t1", actorId: "dev-b", role: "developer", ageBand: "adult" };
const devC = { tenantId: "t1", actorId: "dev-c", role: "developer", ageBand: "adult" };
const mod = { tenantId: "t1", actorId: "mod-1", role: "moderator", ageBand: "adult" };
const mod2 = { tenantId: "t1", actorId: "mod-2", role: "moderator", ageBand: "adult" };
const admin = { tenantId: "t1", actorId: "root", role: "super_admin", ageBand: "adult" };
const make = (opts = {}) => createSupportForumService({
  moderatorGrantChecker: ({ actorId }) => ["mod-1", "mod-2"].includes(actorId), ...opts });
const code = async (p) => { try { await p; return null; } catch (e) { return e.code; } };
let n = 0;
const ask = (s, actor = asker, extra = {}) => s.createQuestion(actor, {
  category: "api", titleEn: `Webhook retry question ${++n}`,
  bodyEn: `How do webhook retries work in case ${n}?`, ...extra });

test("চুক্তির গণনা বাঁধা: বিভাগ ৯, দৃশ্যমানতা ২, ভূমিকা ৩, অভিযোগের কারণ ৭, সিদ্ধান্ত ৩, পথ ২৯", () => {
  assert.equal(SUPPORT_CATEGORIES.length, 9);
  assert.equal(CATEGORY_KEYS.length, 9);
  assert.equal(VISIBILITIES.length, 2);
  assert.equal(ROLES.length, 3);
  assert.equal(REPORT_REASONS.length, 7);
  assert.equal(REPORT_DECISIONS.length, 3);
  assert.equal(SUPPORT_FORUM_ROUTES.length, 29);
  for (const c of SUPPORT_CATEGORIES) assert.ok(c.bn && c.en);
});

test("খালি ফোরামে সৎ খালি অবস্থা, বানানো সংখ্যা বা নমুনা প্রশ্ন নয়", async () => {
  const s = make();
  const cats = await s.listCategories(asker);
  assert.equal(cats.total, 9);
  assert.ok(cats.categories.every((c) => c.questionCount === 0 && c.answerCount === 0 && c.solvedCount === 0));
  const list = await s.listQuestions(asker);
  assert.deepEqual([list.total, list.emptyState], [0, "no_questions"]);
  const search = await s.search(asker, { query: "webhook" });
  assert.deepEqual([search.total, search.emptyState, search.searchIndex], [0, "no_results", "not_connected"]);
  const stats = await s.stats(admin);
  assert.deepEqual([stats.questions, stats.answers, stats.solved, stats.customers, stats.revenue, stats.pilot],
    [0, 0, 0, 0, 0, 0]);
});

test("প্রশ্ন, উত্তর ও গৃহীত উত্তরে সমাধান; গণনা আসল সারি থেকে", async () => {
  const s = make();
  const q = await ask(s);
  assert.equal(q.solved, false);
  assert.equal(q.answerCount, 0);
  const a1 = await s.createAnswer(dev, q.id, { bodyEn: "Retries use backoff and a delivery log." });
  const a2 = await s.createAnswer(devC, q.id, { bodyBn: "আরেকটি উপায় হলো সারি ব্যবহার করা।" });
  const accepted = await s.acceptAnswer(asker, a1.id);
  assert.equal(accepted.solved, true);
  assert.equal(accepted.acceptedAnswerId, a1.id);
  assert.equal(accepted.answerCount, 2);
  assert.equal(accepted.answers[0].id, a1.id); // গৃহীত উত্তর সবার আগে
  assert.equal(accepted.answers.find((a) => a.id === a2.id).accepted, false);
  const cats = await s.listCategories(dev);
  const api = cats.categories.find((c) => c.key === "api");
  assert.deepEqual([api.questionCount, api.answerCount, api.solvedCount], [1, 2, 1]);
  const solvedOnly = await s.listQuestions(dev, { solved: true });
  assert.equal(solvedOnly.total, 1);
  const unsolved = await s.listQuestions(dev, { solved: false });
  assert.equal(unsolved.total, 0);
});

test("গৃহীত উত্তর বদল ও প্রত্যাহার শুধু প্রশ্নকর্তার; নিজের উত্তর গৃহীত নয়", async () => {
  const s = make();
  const q = await ask(s);
  const own = await s.createAnswer(asker, q.id, { bodyEn: "My own follow-up note here." });
  const other = await s.createAnswer(dev, q.id, { bodyEn: "A helpful answer from another dev." });
  const third = await s.createAnswer(devC, q.id, { bodyEn: "Another helpful answer from a third dev." });
  assert.equal(await code(s.acceptAnswer(asker, own.id)), "SELF_ACTION");
  assert.equal(await code(s.acceptAnswer(dev, other.id)), "FORBIDDEN");
  assert.equal(await code(s.acceptAnswer(mod, other.id)), "FORBIDDEN");
  await s.acceptAnswer(asker, other.id);
  const swapped = await s.acceptAnswer(asker, third.id);
  assert.equal(swapped.acceptedAnswerId, third.id);
  assert.equal(swapped.answers.filter((a) => a.accepted).length, 1);
  const withdrawn = await s.unacceptAnswer(asker, third.id);
  assert.equal(withdrawn.solved, false);
  assert.equal(withdrawn.acceptedAnswerId, null);
});

test("ব্যক্তিগত প্রশ্ন শুধু প্রশ্নকর্তা ও মডারেটরের; অন্যের কাছে অস্তিত্বই নেই", async () => {
  const s = make();
  const priv = await ask(s, asker, { visibility: "private", titleEn: "Private payout issue details",
    bodyEn: "My payout is stuck, please look privately." });
  await ask(s, asker, { titleEn: "Public theme question here", bodyEn: "A public question body." });
  assert.equal(await code(s.getQuestion(dev, priv.id)), "NOT_FOUND");
  assert.equal((await s.getQuestion(asker, priv.id)).id, priv.id);
  assert.equal((await s.getQuestion(mod, priv.id)).id, priv.id);
  const listForDev = await s.listQuestions(dev);
  assert.equal(listForDev.total, 1);
  const searchForDev = await s.search(dev, { query: "payout" });
  assert.equal(searchForDev.total, 0);
  const catsForDev = await s.listCategories(dev);
  assert.equal(catsForDev.categories.reduce((x, c) => x + c.questionCount, 0), 1);
  const catsForAsker = await s.listCategories(asker);
  assert.equal(catsForAsker.categories.reduce((x, c) => x + c.questionCount, 0), 2);
  assert.equal(await code(s.createAnswer(dev, priv.id, { bodyEn: "Trying to answer privately." })), "NOT_FOUND");
});

test("অনুসন্ধান আসল সারিতে বাংলা-ইংরেজি মিশ্র; লুকানো ও সরানো আসে না", async () => {
  const s = make();
  const q1 = await s.createQuestion(asker, { category: "plugins",
    titleBn: "প্লাগইন বসাতে সমস্যা", bodyBn: "প্লাগইন বসানোর সময় ত্রুটি দেখায়।" });
  const q2 = await ask(s, asker, { category: "themes", titleEn: "Theme colour tokens guide",
    bodyEn: "How to change theme colour tokens safely?" });
  await s.createAnswer(dev, q2.id, { bodyBn: "প্লাগইন নয়, থিমের টোকেন বদলান।" });
  const bn = await s.search(dev, { query: "প্লাগইন" });
  assert.equal(bn.total, 2);
  assert.equal(bn.results[0].id, q1.id); // শিরোনামের মিল আগে
  const en = await s.search(dev, { query: "colour tokens" });
  assert.equal(en.results[0].id, q2.id);
  const filtered = await s.search(dev, { query: "প্লাগইন", category: "plugins" });
  assert.deepEqual(filtered.results.map((r) => r.id), [q1.id]);
  await s.moderateQuestion(mod, q1.id, { action: "hide", reason: "যাচাই চলছে" });
  assert.equal((await s.search(dev, { query: "প্লাগইন বসাতে" })).results
    .some((r) => r.id === q1.id), false);
  assert.equal(await code(s.search(dev, { query: "" })), "VALIDATION");
});

test("একই রকম প্রশ্নের পরামর্শ; প্রায় হুবহু একই হলে নিশ্চিতকরণ লাগে", async () => {
  const s = make();
  await s.createQuestion(asker, { category: "sdk_cli",
    titleEn: "CLI login token refresh fails", bodyEn: "The CLI login refresh fails every time." });
  const sug = await s.suggestSimilar(dev, { category: "sdk_cli", titleEn: "CLI login token refresh fails" });
  assert.equal(sug.total, 1);
  assert.equal(await code(s.createQuestion(dev, { category: "sdk_cli",
    titleEn: "CLI login token refresh fails", bodyEn: "Same problem on my machine too." })),
    "DUPLICATE_SUGGESTED");
  const confirmed = await s.createQuestion(dev, { category: "sdk_cli", confirmDuplicate: true,
    titleEn: "CLI login token refresh fails", bodyEn: "Same problem on my machine too." });
  assert.ok(confirmed.id);
});

test("সম্পাদনায় ইতিহাস থাকে; গৃহীত উত্তর বদলালে চিহ্ন ওঠে; সংস্করণ-সংঘর্ষ আটকায়", async () => {
  const s = make();
  const q = await ask(s);
  const a = await s.createAnswer(dev, q.id, { bodyEn: "First version of the answer." });
  await s.acceptAnswer(asker, a.id);
  const edited = await s.editAnswer(dev, a.id, { bodyEn: "Corrected version of the answer.", expectedVersion: 1 });
  assert.equal(edited.editedAfterAccept, true);
  assert.equal(edited.editCount, 1);
  assert.equal(await code(s.editAnswer(dev, a.id, { bodyEn: "Stale edit attempt here.", expectedVersion: 1 })),
    "VERSION_CONFLICT");
  assert.equal(await code(s.editAnswer(devC, a.id, { bodyEn: "Someone else editing." })), "FORBIDDEN");
  const history = await s.editHistory(dev, { answerId: a.id });
  assert.equal(history.history[0].bodyEn, "First version of the answer.");
  assert.equal(await code(s.editHistory(devC, { answerId: a.id })), "FORBIDDEN");
  const qEdited = await s.editQuestion(asker, q.id, { titleEn: "Updated webhook question title" });
  assert.equal(qEdited.editCount, 1);
});

test("গৃহীত উত্তর সরালে বা লুকালে সমাধান-চিহ্ন ওঠে; বন্ধ প্রশ্নে উত্তর নয়", async () => {
  const s = make();
  const q = await ask(s);
  const a = await s.createAnswer(dev, q.id, { bodyEn: "Answer that will be removed." });
  await s.acceptAnswer(asker, a.id);
  await s.deleteAnswer(dev, a.id);
  const after = await s.getQuestion(asker, q.id);
  assert.equal(after.solved, false);
  assert.equal(after.answerCount, 0);
  const a2 = await s.createAnswer(devC, q.id, { bodyEn: "Answer that will be hidden." });
  await s.acceptAnswer(asker, a2.id);
  await s.moderateAnswer(mod, a2.id, { action: "hide", reason: "ভুল তথ্য" });
  assert.equal((await s.getQuestion(asker, q.id)).solved, false);
  await s.moderateQuestion(mod, q.id, { action: "close", reason: "আলোচনা শেষ" });
  assert.equal(await code(s.createAnswer(dev, q.id, { bodyEn: "Late answer attempt." })), "INVALID_STATE");
  await s.moderateQuestion(mod, q.id, { action: "reopen", reason: "আবার খোলা হলো" });
  assert.ok((await s.createAnswer(dev, q.id, { bodyEn: "Answer after reopening." })).id);
});

test("অভিযোগ, সিদ্ধান্ত ও আপিল: কারণ বাধ্যতামূলক, ভিন্ন মডারেটর আপিল দেখেন", async () => {
  const s = make();
  const q = await ask(s);
  const a = await s.createAnswer(dev, q.id, { bodyEn: "Answer with a wrong claim inside." });
  const report = await s.reportContent(devC, { answerId: a.id, reason: "misinformation",
    detail: "এই দাবিটি ভুল।" });
  const duplicate = await s.reportContent(devC, { answerId: a.id, reason: "spam" });
  assert.equal(duplicate.id, report.id); // দ্বৈত অভিযোগ একটিই
  assert.equal(await code(s.reportContent(dev, { answerId: a.id, reason: "spam" })), "SELF_ACTION");
  const queue = await s.listReports(mod);
  assert.deepEqual([queue.total, queue.openTotal], [1, 1]);
  assert.equal(await code(s.decideReport(mod, report.id, { decision: "hide" })), "REASON_REQUIRED");
  const decided = await s.decideReport(mod, report.id, { decision: "hide", reason: "ভুল তথ্য প্রমাণিত" });
  assert.equal(decided.status, "decided");
  const view = await s.getQuestion(asker, q.id);
  assert.equal(view.answers.find((x) => x.id === a.id).bodyEn, null); // লুকানো লেখা ফাঁস নয়
  const appeal = await s.appealModeration(dev, report.id, { grounds: "আমার উত্তরটি ঠিক ছিল।" });
  assert.equal(await code(s.decideAppeal(mod, appeal.id, { outcome: "overturn", reason: "নিজের সিদ্ধান্ত" })),
    "CONFLICT_OF_INTEREST");
  const outcome = await s.decideAppeal(mod2, appeal.id, { outcome: "overturn", reason: "আপিল যুক্তিসংগত" });
  assert.equal(outcome.outcome, "overturn");
  assert.equal((await s.getQuestion(asker, q.id)).answers.find((x) => x.id === a.id).bodyEn,
    "Answer with a wrong claim inside.");
});

test("মডারেশন: পিন, লুকানো ও ফিরিয়ে আনা অডিটসহ; নিজের লেখায় নিজে নয়", async () => {
  const s = make();
  const q = await ask(s);
  await s.moderateQuestion(mod, q.id, { action: "pin", reason: "গুরুত্বপূর্ণ প্রশ্ন" });
  const list = await s.listQuestions(dev);
  assert.equal(list.questions[0].pinned, true);
  await s.moderateQuestion(mod, q.id, { action: "hide", reason: "যাচাই চলছে" });
  assert.equal((await s.listQuestions(dev)).total, 0);
  assert.equal(await code(s.getQuestion(dev, q.id)), "NOT_FOUND");
  assert.equal((await s.getQuestion(asker, q.id)).state, "hidden");
  await s.moderateQuestion(mod2, q.id, { action: "restore", reason: "যাচাই শেষ" });
  assert.equal((await s.listQuestions(dev)).total, 1);
  const ownQ = await ask(s, mod, { titleEn: "Moderator own question", bodyEn: "Moderator asking something." });
  assert.equal(await code(s.moderateQuestion(mod, ownQ.id, { action: "hide", reason: "নিজেরটা" })),
    "CONFLICT_OF_INTEREST");
  const audit = await s.auditTrail(mod);
  assert.ok(audit.some((x) => x.action === "question_pinned" && x.messageBn && x.messageEn));
  assert.ok(audit.every((x) => !("bodyEn" in x) && !("bodyBn" in x)));
});

test("দ্বৈত জমা: একই চাবিতে একই ফল, ভিন্ন তথ্যে সংঘর্ষ", async () => {
  const s = make();
  const body = { category: "other", titleEn: "Idempotent question title",
    bodyEn: "Idempotent question body text.", idempotencyKey: "k-1" };
  const first = await s.createQuestion(asker, body);
  const again = await s.createQuestion(asker, body);
  assert.equal(again.id, first.id);
  assert.equal((await s.listQuestions(asker)).total, 1);
  assert.equal(await code(s.createQuestion(asker, { ...body, bodyEn: "Different body entirely." })),
    "IDEMPOTENCY_CONFLICT");
  const aBody = { bodyEn: "Idempotent answer body.", idempotencyKey: "k-2" };
  const a1 = await s.createAnswer(dev, first.id, aBody);
  const a2 = await s.createAnswer(dev, first.id, aBody);
  assert.equal(a2.id, a1.id);
  assert.equal((await s.getQuestion(asker, first.id)).answerCount, 1);
});

test("লেখা বন্ধ থাকলে নতুন লেখা আটকায়; পড়া, অভিযোগ, মডারেশন ও সরানো চলে", async () => {
  const s = make();
  const q = await ask(s);
  const a = await s.createAnswer(dev, q.id, { bodyEn: "Answer before the switch." });
  s.setEnabled(false);
  assert.equal(await code(ask(s)), "MODULE_DISABLED");
  assert.equal(await code(s.createAnswer(devC, q.id, { bodyEn: "Answer while disabled." })), "MODULE_DISABLED");
  assert.equal(await code(s.acceptAnswer(asker, a.id)), "MODULE_DISABLED");
  assert.equal((await s.getQuestion(dev, q.id)).id, q.id);
  const report = await s.reportContent(devC, { answerId: a.id, reason: "spam" });
  assert.equal(report.status, "open");
  await s.decideReport(mod, report.id, { decision: "dismiss", reason: "অভিযোগ টেকেনি" });
  await s.deleteAnswer(dev, a.id);
  assert.equal((await s.getQuestion(asker, q.id)).answerCount, 0);
  s.setEnabled(true);
  assert.ok((await ask(s)).id);
});

test("হার-সীমা ও অতিলম্বা লেখা প্রত্যাখ্যাত, কেটে ছোট করা হয় না", async () => {
  const s = make({ limits: { questionsPerActor: 1 } });
  await ask(s);
  assert.equal(await code(ask(s)), "RATE_LIMITED");
  const s2 = make();
  assert.equal(await code(s2.createQuestion(asker, { category: "api",
    titleEn: "x".repeat(161), bodyEn: "body" })), "VALIDATION");
  assert.equal(await code(s2.createQuestion(asker, { category: "nope",
    titleEn: "Title", bodyEn: "Body" })), "VALIDATION");
  assert.equal(await code(s2.createQuestion(asker, { category: "api", visibility: "public",
    titleEn: "Title", bodyEn: "Body" })), "VALIDATION");
  assert.equal(await code(s2.createQuestion(asker, { category: "api", titleEn: "Only title" })),
    "VALIDATION");
});

test("পর্দা: বাংলা-ইংরেজি, একটিমাত্র ভাষা-বদল, মোবাইল কার্ড, সৎ খালি অবস্থা", async () => {
  const s = make();
  const emptyCats = supportCategoryScreen(await s.listCategories(asker), "bn");
  assert.equal(emptyCats.state, "empty");
  assert.equal(emptyCats.languageToggle.count, 1);
  assert.equal(emptyCats.layout, "mobile_first_cards");
  assert.ok(emptyCats.minTouchTargetPx >= 44);
  const q = await s.createQuestion(asker, { category: "api",
    titleBn: "ওয়েবহুক প্রশ্ন", titleEn: "Webhook <b>question</b>",
    bodyBn: "বিবরণ বাংলায়।", bodyEn: "Details in English." });
  const a = await s.createAnswer(dev, q.id, { bodyBn: "উত্তর বাংলায়।", bodyEn: "Answer <script>x</script>" });
  await s.acceptAnswer(asker, a.id);
  const bn = supportDiscussionScreen(await s.getQuestion(asker, q.id), "bn");
  assert.equal(bn.question.title, "ওয়েবহুক প্রশ্ন");
  assert.ok(bn.cards[0].badges.includes("গৃহীত উত্তর"));
  const en = supportDiscussionScreen(await s.getQuestion(asker, q.id), "en");
  assert.equal(en.question.title, "Webhook &lt;b&gt;question&lt;/b&gt;");
  assert.ok(en.cards[0].bodyHtml.includes("&lt;script&gt;"));
  assert.ok(!en.cards[0].bodyHtml.includes("<script>"));
  const list = supportQuestionListScreen(await s.listQuestions(asker), "en");
  assert.equal(list.total, 1);
  assert.equal(list.cards[0].answersLabel, "1 Answers");
  const modScreen = supportModerationScreen(await s.listReports(mod), "bn");
  assert.equal(modScreen.state, "empty");
  assert.ok(modScreen.emptyLabel);
});

test("পথ-কারখানা HTTP আকারে পুরো প্রবাহ; ভুল পদ্ধতিতে ৪০৫, অজানায় ৪০৪", async () => {
  const s = make();
  const handle = createSupportForumRoutes(s);
  const created = await handle({ method: "POST", path: "/api/developer/support/questions",
    actor: asker, body: { category: "api", titleEn: "Route question title",
      bodyEn: "Route question body." } });
  assert.equal(created.status, 201);
  const answered = await handle({ method: "POST",
    path: `/api/developer/support/questions/${created.body.id}/answers`,
    actor: dev, body: { bodyEn: "Route answer body." } });
  assert.equal(answered.status, 201);
  const accepted = await handle({ method: "POST",
    path: `/api/developer/support/answers/${answered.body.id}/accept`, actor: asker });
  assert.equal(accepted.body.solved, true);
  const screen = await handle({ method: "GET",
    path: `/api/developer/support/questions/${created.body.id}/screen`,
    actor: asker, query: { locale: "en" } });
  assert.equal(screen.body.screen.languageToggle.count, 1);
  const wrong = await handle({ method: "PUT", path: "/api/developer/support/questions", actor: asker });
  assert.equal(wrong.status, 405);
  const unknown = await handle({ method: "GET", path: "/api/nope", actor: asker });
  assert.equal(unknown.status, 404);
  const broken = await handle({ method: "GET",
    path: "/api/developer/support/questions/%E0%A4", actor: asker });
  assert.equal(broken.status, 405);
});

test("মাইগ্রেশন পাঠে যাচাই: ৮ টেবিলে বাধ্যতামূলক সারি-নিরাপত্তা ও down, ভুয়া সংখ্যার কলাম নেই", () => {
  const sql = readFileSync(new URL("../migrations/0001_support_forum.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL("../migrations/0001_support_forum.down.sql", import.meta.url), "utf8");
  const tables = [...sql.matchAll(/CREATE TABLE (dev_support_\w+)/g)].map((m) => m[1]);
  assert.equal(tables.length, 8);
  for (const t of tables) {
    assert.ok(sql.includes(`ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY;`), t);
    assert.ok(sql.includes(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY;`), t);
    assert.ok(sql.includes(`CREATE POLICY tenant_isolation ON ${t}`), t);
    assert.ok(down.includes(`DROP TABLE IF EXISTS ${t};`), t);
  }
  const ddl = sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
  assert.ok(!/\b(view_count|like_count|vote_count|score|reputation|followers)\b/.test(ddl));
  assert.ok(!/\b(created_at|updated_at|timestamp|timestamptz)\b/.test(ddl));
  assert.ok(sql.includes("NOT applied to any live database"));
  assert.ok(sql.includes("dev_support_accepted_fk"));
});
