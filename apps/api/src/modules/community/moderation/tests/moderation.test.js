import test from "node:test";
import assert from "node:assert/strict";
import { createModerationService } from "../service.js";
import { createModerationRoutes } from "../routes.js";
import { moderationQueueScreen, moderationReportScreen, moderationNoticeScreen } from "../screen.js";

const T = "tenant-a";
const mod = { tenantId: T, actorId: "mod-1", isModerator: true, ageBand: "adult" };
const mod2 = { tenantId: T, actorId: "mod-2", isModerator: true, ageBand: "adult" };
const ops = { tenantId: T, actorId: "ops-1", isOps: true, ageBand: "adult" };
const author = { tenantId: T, actorId: "author", ageBand: "adult" };
const reporter = { tenantId: T, actorId: "reporter", ageBand: "adult" };
const system = { tenantId: T, actorId: "system-1", isSystem: true, ageBand: "unknown" };
const code = async (p) => { try { await p; return null; } catch (e) { return e.code; } };

function setup(options = {}) {
  const contents = new Map(Object.entries(options.contents ?? {
    "pub-1": { authorId: "author", state: "visible", snapshotHash: "hash-1", contextLabel: "প্রকাশনা এক" },
  }));
  const effects = []; const reputation = []; const notices = [];
  const s = createModerationService({
    contentPort: { lookup: async ({ contentId }) => contents.get(contentId) ?? null },
    effectPort: options.noEffect ? undefined : { apply: async (e) => {
      if (options.effectFails) throw new Error("down"); effects.push(e); return true; } },
    reputationPort: async (e) => reputation.push(e),
    notifyPort: async (e) => notices.push(e),
    limits: options.limits,
  });
  return { s, contents, effects, reputation, notices };
}
async function reported(s, over = {}) {
  return s.fileReport({ ...reporter, contentType: "publication", contentId: "pub-1",
    reason: "spam", detail: "একই বিজ্ঞাপন বারবার দেওয়া হয়েছে।", ...over });
}
async function decideHide(s, caseId, who = mod) {
  await s.claimCase({ ...who, caseId });
  return s.decideCase({ ...who, caseId, outcome: "hide", clause: "spam.unsolicited",
    reason: "নীতির স্প্যাম ধারা ভাঙা হয়েছে, প্রসঙ্গ যাচাই করা হয়েছে।" });
}

test("খালি সারিতে সৎ খালি অবস্থা, নমুনা মামলা নয়", async () => {
  const { s } = setup();
  const queue = s.listQueue(mod);
  assert.equal(queue.total, 0); assert.equal(queue.emptyState, "no_open_cases");
  assert.ok(moderationQueueScreen(queue, "bn").emptyState.message.includes("খালি"));
  assert.ok(moderationQueueScreen(queue, "en").emptyState.message.includes("empty"));
});

test("মূল প্রবাহ: অভিযোগ, সারি, নিরপেক্ষ সিদ্ধান্ত, আপিলে ভিন্ন মডারেটর, ফেরত", async () => {
  const { s, effects, reputation, notices } = setup();
  const r = await reported(s);
  assert.equal(r.status, "open"); assert.equal(r.provisionalHidden, false);
  const queue = s.listQueue(mod);
  assert.equal(queue.total, 1); assert.equal(queue.cases[0].reportCount, 1);
  const decided = await decideHide(s, r.caseId);
  assert.equal(decided.decision.outcome, "hide");
  assert.equal(decided.decision.policyVersion, "policy-reference-1");
  assert.deepEqual(effects.map((e) => e.kind), ["hide"]);
  assert.deepEqual(reputation.map((e) => e.kind), ["sanction_recorded"]);
  const notice = s.getCase({ ...author, caseId: r.caseId });
  assert.equal(notice.decision.clause, "spam.unsolicited");
  assert.equal(notice.appealAvailable, true);
  assert.ok(!JSON.stringify(notice).includes("reporter"));
  assert.ok(!JSON.stringify(notices).includes("reporter"));
  const appeal = await s.appealCase({ ...author, caseId: r.caseId,
    grounds: "এটি আমার নিজের কাজের ঘোষণা, স্প্যাম নয়।" });
  await s.claimAppeal({ ...mod2, appealId: appeal.appealId });
  const out = await s.decideAppeal({ ...mod2, appealId: appeal.appealId, outcome: "overturn",
    clause: "spam.unsolicited", reason: "প্রসঙ্গ দেখে সিদ্ধান্তটি ভুল ছিল।" });
  assert.equal(out.decisionOverturned, true);
  assert.deepEqual(effects.map((e) => e.kind), ["hide", "restore"]);
  assert.deepEqual(reputation.map((e) => e.kind), ["sanction_recorded", "sanction_corrected"]);
  assert.equal(s.getCase({ ...author, caseId: r.caseId }).status, "closed");
});

test("একই বিষয়ে অনেক অভিযোগ এক মামলায় একীভূত, পুনঃজমা idempotent", async () => {
  const { s } = setup();
  const a = await reported(s);
  const dup = await reported(s);
  assert.equal(dup.duplicate, true); assert.equal(dup.caseId, a.caseId);
  const b = await s.fileReport({ tenantId: T, actorId: "reporter-2", ageBand: "adult",
    contentType: "publication", contentId: "pub-1", reason: "fraud" });
  assert.equal(b.caseId, a.caseId);
  const queue = s.listQueue(mod);
  assert.equal(queue.total, 1);
  assert.equal(queue.cases[0].reportCount, 2);
  assert.equal(queue.cases[0].distinctReporters, 2);
  assert.deepEqual(queue.cases[0].reasons, { spam: 1, fraud: 1 });
});

test("শিশু-নিরাপত্তায় আগে সতর্কতামূলক লুকানো, খারিজে ফেরত", async () => {
  const { s, effects } = setup();
  const r = await s.fileReport({ ...reporter, contentType: "chat", contentId: "pub-1",
    reason: "child_safety", detail: "শিশুকে গোপনে যোগাযোগের আহ্বান আছে।" });
  assert.equal(r.provisionalHidden, true);
  assert.equal(r.provisionalEffectStatus, "applied");
  assert.deepEqual(effects.map((e) => e.kind), ["provisional_hide"]);
  assert.equal(s.listQueue(mod).cases[0].priorityBand, "urgent");
  await s.claimCase({ ...mod, caseId: r.caseId });
  const decided = await s.decideCase({ ...mod, caseId: r.caseId, outcome: "dismiss",
    clause: "child_safety.protection", reason: "প্রসঙ্গ যাচাইয়ে অভিযোগ প্রমাণিত হয়নি।" });
  assert.equal(decided.decision.effectStatus, "applied");
  assert.deepEqual(effects.map((e) => e.kind), ["provisional_hide", "restore"]);
});

test("স্বয়ংক্রিয় চিহ্ন শুধু চিহ্নিত করে, সিদ্ধান্ত মানুষের", async () => {
  const { s, effects } = setup();
  const flag = await s.submitAutomatedFlag({ ...system, contentType: "review",
    contentId: "pub-1", reason: "spam" });
  assert.equal(flag.decision, null); assert.equal(flag.provisionalHidden, false);
  assert.equal(effects.length, 0);
  assert.equal(await code(s.submitAutomatedFlag({ ...reporter, contentType: "review",
    contentId: "pub-1", reason: "spam" })), "FORBIDDEN");
  const child = await s.submitAutomatedFlag({ ...system, contentType: "review",
    contentId: "pub-1", reason: "child_safety" });
  assert.equal(child.caseId, flag.caseId);
  assert.equal(child.provisionalHidden, true);
});

test("নিরপেক্ষতা: লেখক, অভিযোগকারী ও সম্পর্কযুক্ত মডারেটর সিদ্ধান্ত নিতে পারেন না", async () => {
  const { s } = setup();
  const r = await reported(s);
  const authorMod = { tenantId: T, actorId: "author", isModerator: true, ageBand: "adult" };
  const reporterMod = { tenantId: T, actorId: "reporter", isModerator: true, ageBand: "adult" };
  const relatedMod = { ...mod, relatedAuthorIds: ["author"] };
  assert.equal(await code(s.claimCase({ ...authorMod, caseId: r.caseId })), "CONFLICT_OF_INTEREST");
  assert.equal(s.getCase({ ...authorMod, caseId: r.caseId }).appealAvailable, false);
  assert.equal(await code(s.claimCase({ ...reporterMod, caseId: r.caseId })), "CONFLICT_OF_INTEREST");
  assert.equal(await code(s.claimCase({ ...relatedMod, caseId: r.caseId })), "CONFLICT_OF_INTEREST");
  assert.equal(await code(s.decideCase({ ...mod, caseId: r.caseId, outcome: "warn",
    clause: "spam.unsolicited", reason: "কারণ লেখা আছে এখানে।" })), "INVALID_STATE");
  await s.claimCase({ ...mod, caseId: r.caseId });
  assert.equal(await code(s.claimCase({ ...mod2, caseId: r.caseId })), "INVALID_STATE");
  assert.equal(await code(s.releaseCase({ ...mod2, caseId: r.caseId })), "FORBIDDEN");
  await s.releaseCase({ ...mod, caseId: r.caseId });
  await s.claimCase({ ...mod2, caseId: r.caseId });
});

test("সিদ্ধান্তে ধারা ও কারণ বাধ্যতামূলক; মোছা ও টাকার সিদ্ধান্ত নেই", async () => {
  const { s } = setup();
  const r = await reported(s);
  await s.claimCase({ ...mod, caseId: r.caseId });
  assert.equal(await code(s.decideCase({ ...mod, caseId: r.caseId, outcome: "hide",
    clause: "fraud.deception", reason: "কারণ লেখা আছে এখানে।" })), "POLICY_CLAUSE");
  assert.equal(await code(s.decideCase({ ...mod, caseId: r.caseId, outcome: "hide",
    clause: "spam.unsolicited", reason: "" })), "REASON_REQUIRED");
  assert.equal(await code(s.decideCase({ ...mod, caseId: r.caseId, outcome: "delete",
    clause: "spam.unsolicited", reason: "মুছে ফেলতে চাই।" })), "NO_SILENT_DELETION");
  assert.equal(await code(s.decideCase({ ...mod, caseId: r.caseId, outcome: "hide",
    clause: "spam.unsolicited", reason: "কারণ লেখা আছে।", payout: 100 })), "MONEY_NOT_ALLOWED");
  assert.equal(s.listQueue(mod).total, 1);
});

test("শাস্তির ধাপ আনুপাতিক: প্রথম স্প্যামে স্থগিত নয়, ইতিহাসে সীমাবদ্ধতা হয়", async () => {
  const contents = { "pub-1": { authorId: "author", state: "visible" },
    "pub-2": { authorId: "author", state: "visible" }, "pub-3": { authorId: "author", state: "visible" } };
  const { s } = setup({ contents });
  const r1 = await reported(s);
  await s.claimCase({ ...mod, caseId: r1.caseId });
  assert.equal(await code(s.decideCase({ ...mod, caseId: r1.caseId, outcome: "suspend",
    clause: "spam.unsolicited", reason: "কারণ লেখা আছে এখানে।" })), "DISPROPORTIONATE");
  assert.equal(await code(s.decideCase({ ...mod, caseId: r1.caseId, outcome: "restrict",
    sanctionScope: "content_creation", clause: "spam.unsolicited",
    reason: "কারণ লেখা আছে এখানে।" })), "DISPROPORTIONATE");
  await s.decideCase({ ...mod, caseId: r1.caseId, outcome: "warn",
    clause: "spam.unsolicited", reason: "প্রথমবার সতর্কতা দেওয়া হলো।" });
  const r2 = await s.fileReport({ ...reporter, contentType: "publication", contentId: "pub-2", reason: "spam" });
  assert.equal(s.listQueue(mod).cases[0].authorHistory.priorUpheld, 1);
  await s.claimCase({ ...mod, caseId: r2.caseId });
  const restricted = await s.decideCase({ ...mod, caseId: r2.caseId, outcome: "restrict",
    sanctionScope: "content_creation", clause: "spam.unsolicited",
    reason: "আগের সতর্কতার পরও একই কাজ হয়েছে।" });
  assert.equal(restricted.decision.sanctionScope, "content_creation");
});

test("আপিল একই মডারেটরের কাছে নয়, অন্যের আপিল নয়, দ্বৈত আপিল একটাই", async () => {
  const { s } = setup();
  const r = await reported(s);
  await decideHide(s, r.caseId);
  assert.equal(await code(s.appealCase({ ...reporter, caseId: r.caseId,
    grounds: "আমি আপিল করতে চাই।" })), "FORBIDDEN");
  const appeal = await s.appealCase({ ...author, caseId: r.caseId, grounds: "সিদ্ধান্ত ভুল হয়েছে।" });
  const dup = await s.appealCase({ ...author, caseId: r.caseId, grounds: "আবার আপিল।" });
  assert.equal(dup.duplicate, true); assert.equal(dup.appealId, appeal.appealId);
  assert.equal(await code(s.claimAppeal({ ...mod, appealId: appeal.appealId })), "CONFLICT_OF_INTEREST");
  await s.claimAppeal({ ...mod2, appealId: appeal.appealId });
  const out = await s.decideAppeal({ ...mod2, appealId: appeal.appealId, outcome: "uphold",
    clause: "spam.unsolicited", reason: "প্রমাণ সিদ্ধান্তকেই সমর্থন করে।" });
  assert.equal(out.decisionOverturned, false);
});

test("বিষয়বস্তু আগেই সরে গেলে নিষ্পত্তি ইতিহাস থেকে, লুকানো প্রযোজ্য নয়", async () => {
  const { s } = setup({ contents: { "pub-1": { authorId: "author", state: "gone", snapshotHash: "hash-gone" } } });
  const r = await reported(s);
  await s.claimCase({ ...mod, caseId: r.caseId });
  assert.equal(await code(s.decideCase({ ...mod, caseId: r.caseId, outcome: "hide",
    clause: "spam.unsolicited", reason: "কারণ লেখা আছে এখানে।" })), "INVALID_STATE");
  const decided = await s.decideCase({ ...mod, caseId: r.caseId, outcome: "warn",
    clause: "spam.unsolicited", reason: "ইতিহাস ও hash থেকে যাচাই করে সতর্কতা।" });
  assert.equal(decided.decision.outcome, "warn");
});

test("ভুয়া অভিযোগে ওজন কমে; অভিযোগের বন্যায় সংকেত, নিজে থেকে লুকায় না", async () => {
  const contents = {};
  for (let i = 1; i <= 4; i += 1) contents[`pub-${i}`] = { authorId: "author", state: "visible" };
  const { s, effects } = setup({ contents });
  for (let i = 1; i <= 3; i += 1) {
    const r = await s.fileReport({ ...reporter, contentType: "publication", contentId: `pub-${i}`, reason: "spam" });
    await s.claimCase({ ...mod, caseId: r.caseId });
    await s.decideCase({ ...mod, caseId: r.caseId, outcome: "dismiss",
      clause: "spam.unsolicited", reason: "অভিযোগ প্রমাণিত হয়নি।" });
  }
  const r4 = await s.fileReport({ ...reporter, contentType: "publication", contentId: "pub-4", reason: "spam" });
  const view = s.getCase({ ...mod, caseId: r4.caseId });
  assert.equal(view.reports[0].reporterWeight, 0.25);
  const { s: s2, effects: e2 } = setup();
  let caseId = null;
  for (let i = 1; i <= 5; i += 1) {
    const r = await s2.fileReport({ tenantId: T, actorId: `new-${i}`, ageBand: "adult",
      contentType: "publication", contentId: "pub-1", reason: "harassment" });
    caseId = r.caseId;
  }
  const queue = s2.listQueue(mod);
  assert.equal(queue.cases[0].brigadeSignal, true);
  assert.equal(queue.cases[0].provisionalHidden, false);
  assert.equal(e2.length, 0);
  assert.ok(caseId); assert.equal(effects.length, 0);
});

test("port না থাকলে সৎ অবস্থা; কার্যকর ব্যর্থ হলে সিদ্ধান্ত লেখা হয় না", async () => {
  const bare = createModerationService();
  assert.equal(await code(bare.fileReport({ ...reporter, contentType: "forum",
    contentId: "x", reason: "spam" })), "CONTENT_PORT_NOT_CONNECTED");
  const { s } = setup({ noEffect: true });
  const r = await reported(s);
  const decided = await decideHide(s, r.caseId);
  assert.equal(decided.decision.effectStatus, "not_connected");
  const failing = setup({ effectFails: true });
  const r2 = await reported(failing.s);
  await failing.s.claimCase({ ...mod, caseId: r2.caseId });
  assert.equal(await code(failing.s.decideCase({ ...mod, caseId: r2.caseId, outcome: "hide",
    clause: "spam.unsolicited", reason: "কারণ লেখা আছে এখানে।" })), "EFFECT_FAILED");
  assert.equal(failing.s.listQueue(mod).total, 1);
  assert.equal(failing.s.getCase({ ...author, caseId: r2.caseId }).decision, null);
});

test("জরুরি লুকানোকারী চূড়ান্ত সিদ্ধান্ত দিতে পারেন না", async () => {
  const { s } = setup();
  const r = await s.fileReport({ ...reporter, contentType: "group", contentId: "pub-1", reason: "fraud" });
  await s.emergencyHide({ ...mod, caseId: r.caseId, reason: "প্রতারণার ক্ষতি ঠেকাতে আগে লুকানো হলো।" });
  assert.equal(await code(s.claimCase({ ...mod, caseId: r.caseId })), "CONFLICT_OF_INTEREST");
  await s.claimCase({ ...mod2, caseId: r.caseId });
  const spam = setup();
  const r2 = await reported(spam.s);
  assert.equal(await code(spam.s.emergencyHide({ ...mod, caseId: r2.caseId,
    reason: "আগে লুকাতে চাই।" })), "INVALID_STATE");
});

test("বাংলা-ইংরেজি পর্দা ও route ত্রুটি দুই ভাষায়", async () => {
  const { s } = setup();
  const r = await reported(s);
  await decideHide(s, r.caseId);
  const notice = s.getCase({ ...author, caseId: r.caseId });
  assert.ok(moderationNoticeScreen(notice, "bn").decision.outcomeLabel.includes("লুকানো"));
  assert.ok(moderationNoticeScreen(notice, "en").decision.outcomeLabel.includes("Hide"));
  assert.ok(moderationReportScreen("forum", "bn").reasonOptions.some((o) => o.label === "হয়রানি"));
  const handle = createModerationRoutes(s);
  const bnErr = await handle({ method: "POST", path: "/api/reports",
    context: { tenantId: T, actorId: "author", ageBand: "adult", locale: "bn" },
    body: { contentType: "publication", contentId: "pub-1", reason: "spam" } });
  assert.equal(bnErr.body.error.code, "SELF_ACTION");
  assert.ok(bnErr.body.error.message.includes("নিজের"));
  const enErr = await handle({ method: "POST", path: "/api/reports",
    context: { tenantId: T, actorId: "author", ageBand: "adult", locale: "en" },
    body: { contentType: "publication", contentId: "pub-1", reason: "spam" } });
  assert.ok(enErr.body.error.message.includes("own content"));
  const queueRes = await handle({ method: "GET", path: "/api/moderation/queue",
    context: { tenantId: T, actorId: "mod-1", isModerator: true, ageBand: "adult" } });
  assert.equal(queueRes.status, 200);
  assert.ok(ops.actorId);
});
