import test from "node:test";
import assert from "node:assert/strict";
import { createReportSystemService } from "../service.js";
import { createReportSystemRoutes } from "../routes.js";
import { reportFormScreen, myReportsScreen, reviewQueueScreen, ownerNoticeScreen } from "../screen.js";

const T = "tenant-a";
const reporter = { tenantId: T, actorId: "reporter-1", ageBand: "adult" };
const reporter2 = { tenantId: T, actorId: "reporter-2", ageBand: "adult" };
const owner = { tenantId: T, actorId: "owner-1", ageBand: "adult" };
const reviewer = { tenantId: T, actorId: "rev-1", isReviewer: true, ageBand: "adult" };
const reviewer2 = { tenantId: T, actorId: "rev-2", isReviewer: true, ageBand: "adult" };
const code = async (p) => { try { await p; return null; } catch (e) { return e.code; } };

function setup(options = {}) {
  const targets = new Map([
    ["course:c1", { ownerId: "owner-1", titleBn: "গণিত কোর্স", titleEn: "Maths course", state: "active" }],
    ["book:b1", { ownerId: "owner-1", titleBn: "একটি বই", titleEn: "A book", state: "active" }],
    ["comment:m1", { ownerId: "owner-1", titleBn: "মন্তব্য", titleEn: "Comment", state: "deleted" }],
  ]);
  const calls = { executed: [], notified: [] };
  const s = createReportSystemService({
    targetResolver: async ({ tenantId, targetType, targetId }) =>
      tenantId === T ? targets.get(`${targetType}:${targetId}`) ?? null : null,
    actionExecutor: async (a) => { calls.executed.push(a); return { applied: true }; },
    notifier: async (n) => { calls.notified.push(n); return true; },
    ...options,
  });
  return { s, targets, calls };
}
const file = (s, who = reporter, over = {}) => s.fileReport({ ...who, targetType: "course",
  targetId: "c1", category: "fraud", description: "কোর্সে প্রতারণামূলক দাবি আছে।", ...over });

test("খালি অবস্থা সৎ, পর্দা বাংলা ও ইংরেজিতে", async () => {
  const { s } = setup();
  const mine = await s.myReports(reporter);
  assert.equal(mine.total, 0); assert.equal(mine.emptyState, "no_reports");
  assert.equal(myReportsScreen(mine, "bn").emptyState.message, "এখনো কোনো অভিযোগ করেননি।");
  assert.equal(myReportsScreen(mine, "en").emptyState.message, "You have not filed any report yet.");
  const queue = await s.reviewQueue(reviewer);
  assert.equal(queue.emptyState, "queue_empty");
  assert.equal(reviewQueueScreen(queue, "bn").emptyState.message, "পর্যালোচনার সারি খালি।");
  assert.equal(ownerNoticeScreen(await s.ownerNotices(owner), "en").emptyState.message,
    "No decisions about your items.");
  const form = reportFormScreen("bn");
  assert.equal(form.categories.length, 8); assert.equal(form.targetTypes.length, 7);
  assert.ok(form.notice.includes("পরিচয়"));
  assert.ok(reportFormScreen("en").notice.includes("never shown"));
});

test("মূল প্রবাহ: জমা, দাবি, ব্যবস্থা, মালিকের নোটিশ, আপিলে উল্টানো", async () => {
  const { s, calls } = setup();
  const r = await file(s);
  assert.equal(r.status, "submitted"); assert.equal(r.duplicate, false);
  assert.ok(r.statusMessageBn.includes("দোষী নয়"));
  const queue = await s.reviewQueue(reviewer);
  assert.equal(queue.total, 1); assert.equal(queue.clusters[0].priority, "high");
  assert.equal(queue.clusters[0].autoActionTaken, false);
  await s.claimCluster({ ...reviewer, reportId: r.id });
  const decided = await s.decideReport({ ...reviewer, reportId: r.id,
    action: "hide_content", reason: "প্রতারণার দাবি প্রমাণিত।" });
  assert.equal(decided.enforcementStatus, "applied");
  assert.equal(decided.notificationStatus, "sent");
  assert.equal(calls.executed.length, 1);
  const mine = await s.myReports(reporter);
  assert.equal(mine.reports[0].status, "action_taken");
  const notices = await s.ownerNotices(owner);
  assert.equal(notices.total, 1); assert.equal(notices.notices[0].canAppeal, true);
  const appeal = await s.appealReport({ ...owner, reportId: r.id,
    grounds: "দাবিটি সত্য, প্রমাণ আছে।" });
  const outcome = await s.decideAppeal({ ...reviewer2, appealId: appeal.appealId,
    outcome: "overturn", reason: "মালিকের প্রমাণ যথেষ্ট।" });
  assert.equal(outcome.reportStatus, "dismissed");
  assert.equal(calls.executed[1].action, "restore_content");
});

test("একই বস্তুতে বহু অভিযোগ এক গুচ্ছে, কিন্তু স্বয়ংক্রিয় শাস্তি নয়", async () => {
  const { s, calls } = setup();
  await file(s); await file(s, reporter2);
  await file(s, { tenantId: T, actorId: "reporter-3", ageBand: "adult" });
  const queue = await s.reviewQueue(reviewer);
  assert.equal(queue.total, 1);
  assert.equal(queue.clusters[0].reportCount, 3);
  assert.equal(queue.clusters[0].distinctReporterCount, 3);
  assert.equal(calls.executed.length, 0); // গণ-অভিযোগে বস্তু লুকায় না
  const notices = await s.ownerNotices(owner);
  assert.equal(notices.total, 0); // সিদ্ধান্তের আগে মালিক কিছু দেখেন না
});

test("শিশু-নিরাপত্তা সবার আগে, বন্ধ অবস্থাতেও জমা হয়", async () => {
  const { s } = setup();
  await file(s, reporter, { category: "spam", description: "স্প্যাম বার্তা পাঠানো হচ্ছে।" });
  const child = await file(s, reporter2, { category: "child_safety",
    description: "শিশুর নিরাপত্তা নিয়ে গুরুতর উদ্বেগ আছে।" });
  assert.equal(child.priority, "critical");
  const queue = await s.reviewQueue(reviewer);
  assert.equal(queue.clusters[0].category, "child_safety");
  await s.setEnabled({ tenantId: T, actorId: "admin", isPlatformAdmin: true, ageBand: "adult", enabled: false });
  assert.equal(await code(file(s, reporter, { targetType: "book", targetId: "b1" })), "MODULE_DISABLED");
  const still = await file(s, reporter, { targetType: "book", targetId: "b1",
    category: "child_safety", description: "শিশু-নিরাপত্তার উদ্বেগ জানাচ্ছি।" });
  assert.equal(still.status, "submitted");
  const queue2 = await s.reviewQueue(reviewer); // পর্যালোচনা বন্ধ হয় না
  assert.ok(queue2.total >= 2);
});

test("খারিজ, আপিলে উল্টালে আবার পর্যালোচনা, নিজে শাস্তি নয়", async () => {
  const { s } = setup();
  const r = await file(s);
  await s.claimCluster({ ...reviewer, reportId: r.id });
  const d = await s.decideReport({ ...reviewer, reportId: r.id,
    action: "dismiss_insufficient_evidence", reason: "প্রমাণ যথেষ্ট নয়।" });
  assert.equal(d.enforcementStatus, "not_required");
  assert.equal((await s.myReports(reporter)).reports[0].canAppeal, true);
  const appeal = await s.appealReport({ ...reporter, reportId: r.id,
    grounds: "নতুন প্রমাণ যোগ করেছি।" });
  const outcome = await s.decideAppeal({ ...reviewer2, appealId: appeal.appealId,
    outcome: "overturn", reason: "নতুন প্রমাণ দেখা দরকার।" });
  assert.equal(outcome.reportStatus, "under_review");
  const queue = await s.reviewQueue(reviewer);
  assert.equal(queue.clusters[0].assigneeId, null);
});

test("প্রান্তিক: খালি বর্ণনা, নিজের বস্তু, মুছে যাওয়া বস্তু, অজানা বস্তু", async () => {
  const { s } = setup();
  assert.equal(await code(file(s, reporter, { description: "  " })), "DESCRIPTION_REQUIRED");
  assert.equal(await code(file(s, owner)), "SELF_REPORT");
  assert.equal(await code(file(s, reporter, { targetType: "comment", targetId: "m1" })), "TARGET_GONE");
  assert.equal(await code(file(s, reporter, { targetId: "nope" })), "TARGET_NOT_FOUND");
  assert.equal(await code(file(s, reporter, { category: "bogus" })), "VALIDATION");
  assert.equal(await code(s.fileReport({ tenantId: T, actorId: null, targetType: "course",
    targetId: "c1", category: "spam", description: "অতিথির অভিযোগ চলবে না।" })), "AUTH_REQUIRED");
});

test("দ্বৈত জমা: একই অভিযোগে নতুন সারি নয়, চাবি পুনর্ব্যবহারে সংঘাত", async () => {
  const { s } = setup();
  const first = await file(s, reporter, { idempotencyKey: "k1" });
  const again = await file(s, reporter, { idempotencyKey: "k1" });
  assert.equal(again.id, first.id); assert.equal(again.duplicate, true);
  const noKey = await file(s, reporter, { description: "একই বিষয়ে আবার লিখছি বিস্তারিত।" });
  assert.equal(noKey.id, first.id); assert.equal(noKey.duplicate, true);
  assert.equal(await code(file(s, reporter, { idempotencyKey: "k1", category: "spam",
    description: "ভিন্ন অভিযোগ একই চাবিতে।" })), "IDEMPOTENCY_CONFLICT");
  assert.equal((await s.reviewQueue(reviewer)).clusters[0].reportCount, 1);
});

test("সৎ অবস্থা: resolver, executor, notifier, evidence store না থাকলে ভুয়া সাফল্য নয়", async () => {
  const bare = createReportSystemService();
  assert.equal(await code(bare.fileReport({ ...reporter, targetType: "course", targetId: "c1",
    category: "spam", description: "যাচাই ছাড়া জমা হবে না।" })), "TARGET_UNVERIFIABLE");
  const { s } = setup({ actionExecutor: undefined, notifier: undefined });
  const r = await file(s, reporter, { evidence: [{ name: "shot.png", mime: "image/png", sizeBytes: 1234 }] });
  assert.equal(r.evidence[0].storageStatus, "metadata_only_not_connected");
  assert.equal(await code(s.evidenceAccess({ ...reporter, reportId: r.id, evidenceId: r.evidence[0].id })),
    "EVIDENCE_NOT_CONNECTED");
  await s.claimCluster({ ...reviewer, reportId: r.id });
  const d = await s.decideReport({ ...reviewer, reportId: r.id, action: "remove_content",
    reason: "নিয়ম ভাঙা প্রমাণিত।" });
  assert.equal(d.enforcementStatus, "enforcement_not_connected");
  assert.equal(d.notificationStatus, "not_connected");
});

test("executor ব্যর্থ হলে সিদ্ধান্ত লেখা হয় না, অভিযোগ অক্ষত থাকে", async () => {
  const { s } = setup({ actionExecutor: async () => ({ applied: false }) });
  const r = await file(s);
  await s.claimCluster({ ...reviewer, reportId: r.id });
  assert.equal(await code(s.decideReport({ ...reviewer, reportId: r.id,
    action: "hide_content", reason: "লুকাতে হবে।" })), "ENFORCEMENT_FAILED");
  const queue = await s.reviewQueue(reviewer);
  assert.equal(queue.clusters[0].status, "under_review");
  assert.equal((await s.myReports(reporter)).reports[0].status, "under_review");
  const audit = await s.listAudit(reviewer);
  assert.ok(audit.entries.some((a) => a.action === "enforcement_failed"));
});

test("লক্ষ্য পরে মুছে গেলেও স্ন্যাপশটে পর্যালোচনা পর্দা ভাঙে না", async () => {
  const { s, targets } = setup();
  const r = await file(s);
  targets.set("course:c1", { ownerId: "owner-1", titleBn: "গণিত কোর্স", state: "deleted" });
  const queue = await s.reviewQueue(reviewer);
  assert.equal(queue.clusters[0].targetCurrentState, "deleted");
  assert.equal(queue.clusters[0].targetTitleBn, "গণিত কোর্স");
  const screen = reviewQueueScreen(queue, "bn");
  assert.equal(screen.cards[0].title, "গণিত কোর্স");
  assert.ok(r.id);
});

test("route: host পরিচয় জেতে, বাংলা ত্রুটি, পর্দা route", async () => {
  const { s } = setup();
  const handle = createReportSystemRoutes(s);
  const res = await handle({ method: "POST", path: "/api/reports",
    context: { ...reporter, locale: "bn" },
    body: { tenantId: "evil", actorId: "owner-1", targetType: "course", targetId: "c1",
      category: "spam", description: "স্প্যাম ছড়ানো হচ্ছে এখানে।" } });
  assert.equal(res.status, 201);
  const mine = await handle({ method: "GET", path: "/api/reports/mine/screen",
    context: { ...reporter, locale: "en" } });
  assert.equal(mine.body.data.cards.length, 1);
  const denied = await handle({ method: "GET", path: "/api/admin/reports",
    context: { ...reporter, locale: "bn" } });
  assert.equal(denied.status, 403);
  assert.ok(denied.body.error.message.includes("অনুমতি"));
  const missing = await handle({ method: "GET", path: "/api/nope", context: reporter });
  assert.equal(missing.status, 404);
});

test("মালিকের আপিল উল্টালে একই ব্যবস্থার সব অভিযোগ একসঙ্গে খারিজ", async () => {
  const { s } = setup();
  const r1 = await file(s); await file(s, reporter2);
  await s.claimCluster({ ...reviewer, reportId: r1.id });
  await s.decideReport({ ...reviewer, reportId: r1.id, action: "hide_content", reason: "প্রমাণিত।" });
  const appeal = await s.appealReport({ ...owner, reportId: r1.id, grounds: "প্রমাণ দিচ্ছি আবার।" });
  await s.decideAppeal({ ...reviewer2, appealId: appeal.appealId, outcome: "overturn",
    reason: "মালিকের প্রমাণ যথেষ্ট।" });
  assert.equal((await s.myReports(reporter)).reports[0].status, "dismissed");
  assert.equal((await s.myReports(reporter2)).reports[0].status, "dismissed");
  assert.equal((await s.ownerNotices(owner)).total, 0);
});
