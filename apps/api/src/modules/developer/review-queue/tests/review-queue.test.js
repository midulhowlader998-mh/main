import { test } from "node:test";
import assert from "node:assert/strict";
import { ReviewQueueService, CHECKLISTS } from "../service.js";
import { reviewQueueScreen, reviewFeedbackScreen } from "../screen.js";
import { createReviewQueueRoutes, REVIEW_QUEUE_ROUTES } from "../routes.js";
import { ERROR_TEXT } from "../errors.js";

const dev = { tenantId: "t-dev", actorId: "dev-1", role: "developer" };
const dev2 = { tenantId: "t-dev2", actorId: "dev-2", role: "developer" };
const rev = { tenantId: "t-ops", actorId: "rev-1", role: "reviewer" };
const rev2 = { tenantId: "t-ops", actorId: "rev-2", role: "reviewer" };
const senior = { tenantId: "t-ops", actorId: "senior-1", role: "senior_reviewer" };
const admin = { tenantId: "t-ops", actorId: "root-1", role: "super_admin" };

// অনুমতি-পোর্টের পরীক্ষামূলক রূপ: নাম ধরে অনুমতি, ধরন সীমিত করা যায়।
const grantFor = (table) => async ({ actorId, kind }) => {
  const kinds = table[actorId];
  if (!kinds) return { granted: false };
  return { granted: true, actorId, kinds };
};
const allGrants = () => grantFor({
  "rev-1": ["theme", "plugin", "vendor_application"],
  "rev-2": ["theme", "plugin", "vendor_application"],
  "senior-1": ["theme", "plugin", "vendor_application"],
});
const svc = (opts = {}) => new ReviewQueueService({ reviewerGrantVerifier: allGrants(), ...opts });

const submission = (over = {}) => ({
  kind: "theme", submissionRef: "sobuj-campus", versionRef: "1.0.0",
  titleBn: "সবুজ ক্যাম্পাস", titleEn: "Green Campus",
  automatedCheck: { result: "passed", reportRef: "auto-check-1" },
  ...over,
});
const fullChecklist = (kind, result = "pass") =>
  Object.fromEntries(CHECKLISTS[kind].map((c) => [c.key, result]));
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };
const acode = async (fn) => { try { await fn(); } catch (e) { return e.code; } return null; };

test("সারিতে প্রবেশ: সঠিক জমা সারিতে যায়, অবস্থা ও round সৎভাবে দেখায়", () => {
  const s = svc();
  const item = s.enqueue(dev, submission());
  assert.equal(item.state, "queued");
  assert.equal(item.round, 1);
  assert.equal(item.alreadyQueued, false);
  assert.deepEqual(item.decisions, []);
  assert.equal(s.myItems(dev).total, 1);
  assert.equal(s.myItems(dev2).total, 0);
});

test("স্বয়ংক্রিয় যাচাই ব্যর্থ বস্তু সারিতে আসে না", () => {
  const s = svc();
  assert.equal(code(() => s.enqueue(dev, submission({
    automatedCheck: { result: "failed", reportRef: "auto-check-2" },
  }))), "AUTO_CHECK_FAILED");
  assert.equal(code(() => s.enqueue(dev, submission({ automatedCheck: { result: "passed" } }))),
    "VALIDATION");
  assert.equal(s.myItems(dev).total, 0);
});

test("একই সংস্করণ দ্বিতীয়বার ও খোলা অবস্থায় নতুন সংস্করণ — দুটোই আটকায়; পুনরাবৃত্তি-চাবিতে একই ফল", () => {
  const s = svc();
  const first = s.enqueue(dev, submission({ idempotencyKey: "k-1" }));
  const again = s.enqueue(dev, submission({ idempotencyKey: "k-1" }));
  assert.equal(again.id, first.id);
  assert.equal(again.alreadyQueued, true);
  assert.equal(code(() => s.enqueue(dev, submission({ idempotencyKey: "k-1", versionRef: "2.0.0" }))),
    "IDEMPOTENCY_CONFLICT");
  assert.equal(code(() => s.enqueue(dev, submission())), "DUPLICATE_IN_QUEUE");
  assert.equal(code(() => s.enqueue(dev, submission({ versionRef: "2.0.0" }))), "VERSION_IN_QUEUE");
  assert.equal(s.myItems(dev).total, 1);
});

test("দায়িত্ব নেওয়া ও অনুমোদন: কারণ ও পূর্ণ যাচাই-তালিকাসহ সিদ্ধান্ত খাতায় থাকে", async () => {
  const s = svc();
  const item = s.enqueue(dev, submission());
  const claimed = await s.claim(rev, item.id, { coiDeclaration: "none" });
  assert.equal(claimed.state, "in_review");
  assert.equal(claimed.assigneeId, "rev-1");
  const decided = await s.decide(rev, item.id, {
    decision: "approved", reason: "সব যাচাই পাস, মৌলিক কাজ।",
    checklist: fullChecklist("theme"),
  });
  assert.equal(decided.state, "approved");
  assert.equal(decided.provisional, false);
  const feedback = s.feedback(dev, item.id);
  assert.equal(feedback.state, "approved");
  assert.equal(feedback.decisions[0].reason, "সব যাচাই পাস, মৌলিক কাজ।");
  assert.equal(feedback.decisions[0].reviewerRole, "reviewer");
});

test("কারণ ছাড়া কোনো সিদ্ধান্তই হয় না — অনুমোদনেও নয়", async () => {
  const s = svc();
  const item = s.enqueue(dev, submission());
  await s.claim(rev, item.id, { coiDeclaration: "none" });
  for (const decision of ["approved", "rejected", "changes_requested"])
    assert.equal(await acode(() => s.decide(rev, item.id, {
      decision, checklist: fullChecklist("theme"),
    })), "REASON_REQUIRED");
  assert.equal(s.feedback(dev, item.id).state, "in_review");
});

test("যাচাই-তালিকা অসম্পূর্ণ বা fail থাকলে অনুমোদন হয় না; fail নিয়ে প্রত্যাখ্যান হয়", async () => {
  const s = svc();
  const item = s.enqueue(dev, submission());
  await s.claim(rev, item.id, { coiDeclaration: "none" });
  const partial = fullChecklist("theme"); delete partial.originality;
  assert.equal(await acode(() => s.decide(rev, item.id, {
    decision: "approved", reason: "ঠিক আছে।", checklist: partial,
  })), "CHECKLIST_INCOMPLETE");
  const failed = { ...fullChecklist("theme"), originality: "fail" };
  assert.equal(await acode(() => s.decide(rev, item.id, {
    decision: "approved", reason: "ঠিক আছে।", checklist: failed,
  })), "CHECKLIST_FAILED");
  const rejected = await s.decide(rev, item.id, {
    decision: "rejected", reason: "অন্যের কাজের নকল মনে হয়েছে।", checklist: failed,
  });
  assert.equal(rejected.state, "rejected");
});

test("সংশোধন চাওয়া ও পুনর্জমার চক্র: round বাড়ে, আগের সিদ্ধান্ত ইতিহাসে থাকে", async () => {
  const s = svc();
  const item = s.enqueue(dev, submission());
  await s.claim(rev, item.id, { coiDeclaration: "none" });
  await s.comment(rev, item.id, { text: "ছবির বিবরণ যোগ করুন।", visibility: "developer" });
  await s.decide(rev, item.id, {
    decision: "changes_requested", reason: "বিবরণ অসম্পূর্ণ।",
    checklist: { ...fullChecklist("theme"), accessibility_labels: "fail" },
  });
  assert.equal(s.feedback(dev, item.id).feedback[0].text, "ছবির বিবরণ যোগ করুন।");
  assert.equal(code(() => s.resubmit(dev, item.id, {
    versionRef: "1.0.0", note: "ঠিক করেছি।",
    automatedCheck: { result: "passed", reportRef: "auto-check-3" },
  })), "VALIDATION");
  const back = s.resubmit(dev, item.id, {
    versionRef: "1.0.1", note: "সব ছবিতে বিবরণ যোগ করা হয়েছে।",
    automatedCheck: { result: "passed", reportRef: "auto-check-3" },
  });
  assert.equal(back.state, "queued");
  assert.equal(back.round, 2);
  assert.equal(back.decisions.length, 1);
  await s.claim(rev2, item.id, { coiDeclaration: "none" });
  const done = await s.decide(rev2, item.id, {
    decision: "approved", reason: "এবার সম্পূর্ণ।", checklist: fullChecklist("theme"),
  });
  assert.equal(done.state, "approved");
  assert.equal(s.feedback(dev, item.id).decisions.length, 2);
});

test("বণ্টন, পুনর্বণ্টন ও দায়িত্ব ছাড়া: কারণ বাধ্যতামূলক, বস্তু সারিতে ফেরে", async () => {
  const s = svc();
  const item = s.enqueue(dev, submission());
  const assigned = await s.assign(senior, item.id, { assigneeId: "rev-1" });
  assert.equal(assigned.state, "in_review");
  assert.equal(await acode(() => s.assign(senior, item.id, { assigneeId: "rev-2" })),
    "REASON_REQUIRED");
  const moved = await s.assign(senior, item.id, { assigneeId: "rev-2", reason: "কাজের ভাগ সমান করা।" });
  assert.equal(moved.assigneeId, "rev-2");
  assert.equal(await acode(() => s.release(rev2, item.id, {})), "REASON_REQUIRED");
  const released = await s.release(rev2, item.id, { reason: "আজ সময় হবে না।" });
  assert.equal(released.state, "queued");
  assert.equal(released.assigneeId, null);
});

test("ক্রম SLA-মুক্ত: অগ্রাধিকার-স্তর, তারপর round, তারপর আসার ক্রম", async () => {
  const s = svc();
  const a = s.enqueue(dev, submission({ submissionRef: "prothom-theme" }));
  const b = s.enqueue(dev, submission({ submissionRef: "ditiyo-theme" }));
  const c = s.enqueue(dev2, submission({ submissionRef: "tritiyo-theme" }));
  let queue = await s.listQueue(rev);
  assert.deepEqual(queue.items.map((i) => i.id), [a.id, b.id, c.id]);
  assert.equal(queue.ordering, "priority_tier_then_round_then_arrival");
  await s.setPriority(senior, c.id, { tier: "urgent", reason: "নিরাপত্তা-সংক্রান্ত অভিযোগ এসেছে।" });
  queue = await s.listQueue(rev);
  assert.deepEqual(queue.items.map((i) => i.id), [c.id, a.id, b.id]);
  // জমাদাতা নিজের অগ্রাধিকার বদলাতে পারেন না, মূল অংশে বসালেও নয়।
  assert.equal(await acode(() => s.setPriority(dev, a.id, { tier: "urgent", reason: "আমারটা আগে।" })),
    "FORBIDDEN");
  assert.equal(code(() => s.enqueue(dev2, submission({
    submissionRef: "choturtho-theme", priorityTier: "urgent",
  }))), "FORBIDDEN_FIELD");
  assert.equal(code(() => s.enqueue(dev2, submission({
    submissionRef: "choturtho-theme", sla: "fast",
  }))), "FORBIDDEN_FIELD");
});

test("নিরাপত্তা-সংবেদনশীল অনুমোদনে দ্বিতীয় মতামত বাধ্যতামূলক; প্রথমজন দ্বিতীয় হতে পারেন না", async () => {
  const s = svc();
  const item = s.enqueue(dev, submission({
    kind: "plugin", submissionRef: "shokto-plugin", securitySensitive: true,
  }));
  await s.claim(rev, item.id, { coiDeclaration: "none" });
  const provisional = await s.decide(rev, item.id, {
    decision: "approved", reason: "ক্ষমতা সীমিত ও যুক্তিযুক্ত।",
    checklist: fullChecklist("plugin"),
  });
  assert.equal(provisional.state, "second_opinion");
  assert.equal(provisional.provisional, true);
  assert.equal(provisional.notification.status, "not_sent");
  assert.equal(await acode(() => s.claim(rev, item.id, { coiDeclaration: "none" })), "SAME_REVIEWER");
  await s.claim(rev2, item.id, { coiDeclaration: "none" });
  const final = await s.decide(rev2, item.id, {
    decision: "approved", reason: "দ্বিতীয় চোখেও ঠিক আছে।",
    checklist: fullChecklist("plugin"),
  });
  assert.equal(final.state, "approved");
  assert.equal(s.feedback(dev, item.id).decisions.length, 2);
});

test("বিতর্কিত সিদ্ধান্ত দ্বিতীয় মতামতে পাঠানো যায়", async () => {
  const s = svc();
  const item = s.enqueue(dev, submission({ kind: "vendor_application", submissionRef: "bikreta-1" }));
  await s.claim(rev, item.id, { coiDeclaration: "none" });
  const escalated = await s.escalate(rev, item.id, { reason: "কাগজপত্রে অসঙ্গতি, দ্বিতীয় মত চাই।" });
  assert.equal(escalated.state, "second_opinion");
  await s.claim(senior, item.id, { coiDeclaration: "none" });
  const decided = await s.decide(senior, item.id, {
    decision: "changes_requested", reason: "ঠিকানার প্রমাণ আবার দিন।",
    checklist: { ...fullChecklist("vendor_application"), business_details: "fail" },
  });
  assert.equal(decided.state, "changes_requested");
});

test("বিজ্ঞপ্তি পোর্ট অযুক্ত থাকলে not_sent লেখা থাকে; যুক্ত ও সফল হলে তবেই sent", async () => {
  const s = svc();
  const item = s.enqueue(dev, submission());
  await s.claim(rev, item.id, { coiDeclaration: "none" });
  const decided = await s.decide(rev, item.id, {
    decision: "rejected", reason: "নিয়ম মেলে না।",
    checklist: { ...fullChecklist("theme"), license_declared: "fail" },
  });
  assert.deepEqual(decided.notification, { status: "not_sent", reason: "port_unbound" });
  assert.equal(s.feedback(dev, item.id).notifications[0].status, "not_sent");

  const sent = [];
  const s2 = svc({ notificationPort: async (n) => { sent.push(n); return { delivered: true, id: "msg-1" }; } });
  const item2 = s2.enqueue(dev, submission());
  await s2.claim(rev, item2.id, { coiDeclaration: "none" });
  const decided2 = await s2.decide(rev, item2.id, {
    decision: "approved", reason: "সব ঠিক।", checklist: fullChecklist("theme"),
  });
  assert.equal(decided2.notification.status, "sent");
  assert.equal(sent.length, 1);

  const s3 = svc({ notificationPort: async () => { throw new Error("down"); } });
  const item3 = s3.enqueue(dev, submission());
  await s3.claim(rev, item3.id, { coiDeclaration: "none" });
  const decided3 = await s3.decide(rev, item3.id, {
    decision: "approved", reason: "সব ঠিক।", checklist: fullChecklist("theme"),
  });
  assert.deepEqual(decided3.notification, { status: "not_sent", reason: "port_failed" });
  assert.equal(decided3.state, "approved");
});

test("পর্দা: বাংলা ও ইংরেজি, একটিমাত্র ভাষা-নিয়ন্ত্রণ, সৎ খালি অবস্থা, সময়ের প্রতিশ্রুতি নেই", async () => {
  const s = svc();
  const empty = reviewQueueScreen(await s.listQueue(rev), "bn");
  assert.equal(empty.state, "empty");
  assert.equal(empty.languageToggle.count, 1);
  assert.ok(empty.emptyLabel.includes("কোনো বস্তু নেই"));
  const item = s.enqueue(dev, submission());
  const bn = reviewQueueScreen(await s.listQueue(rev), "bn");
  const en = reviewQueueScreen(await s.listQueue(rev), "en");
  assert.equal(bn.cards[0].title, "সবুজ ক্যাম্পাস");
  assert.equal(en.cards[0].title, "Green Campus");
  assert.equal(bn.cards[0].canClaim, true);
  assert.ok(bn.orderingNote.includes("প্রতিশ্রুতি দেওয়া হয় না"));
  assert.ok(!JSON.stringify(bn).match(/sla|dueAt|deadline/i));
  const fb = reviewFeedbackScreen(s.feedback(dev, item.id), "bn");
  assert.equal(fb.state, "waiting");
  assert.ok(fb.emptyLabel.includes("এখনো কোনো সিদ্ধান্ত"));
});

test("প্রান্তবিন্দু দিয়ে পুরো প্রবাহ: জমা, সারি, দায়িত্ব, সিদ্ধান্ত, প্রতিক্রিয়া", async () => {
  const s = svc();
  const handle = createReviewQueueRoutes(s);
  assert.equal(REVIEW_QUEUE_ROUTES.length, 19);
  for (const r of [
    "GET /api/admin/review-queue",
    "POST /api/admin/review-queue/:id/assign",
    "POST /api/admin/review-queue/:id/decision",
    "GET /api/developer/submissions/:id/feedback",
  ]) assert.ok(REVIEW_QUEUE_ROUTES.includes(r), r);
  const created = await handle({
    method: "POST", path: "/api/developer/review-queue", actor: dev, body: submission(),
  });
  assert.equal(created.status, 201);
  const id = created.body.id;
  const queue = await handle({ method: "GET", path: "/api/admin/review-queue", actor: rev });
  assert.equal(queue.body.total, 1);
  const claimed = await handle({
    method: "POST", path: `/api/admin/review-queue/${id}/claim`, actor: rev,
    body: { coiDeclaration: "none" },
  });
  assert.equal(claimed.status, 200);
  const decided = await handle({
    method: "POST", path: `/api/admin/review-queue/${id}/decision`, actor: rev,
    body: { decision: "approved", reason: "সব যাচাই পাস।", checklist: fullChecklist("theme") },
  });
  assert.equal(decided.body.state, "approved");
  const feedback = await handle({
    method: "GET", path: `/api/developer/submissions/${id}/feedback`, actor: dev,
  });
  assert.equal(feedback.body.state, "approved");
  const screen = await handle({
    method: "GET", path: "/api/admin/review-queue/screen", actor: rev, query: { locale: "en" },
  });
  assert.equal(screen.body.screen.headline, "Review queue");
});

test("সব ত্রুটি-বার্তা বাংলা ও ইংরেজি দুটোতেই আছে", () => {
  const codes = Object.keys(ERROR_TEXT);
  assert.equal(codes.length, 23);
  for (const c of codes) {
    assert.ok(ERROR_TEXT[c].bn.length > 0, c);
    assert.ok(ERROR_TEXT[c].en.length > 0, c);
  }
});

test("গণনা সৎ: আসল সংখ্যাই, গ্রাহক-আয়-পাইলট শূন্য", async () => {
  const s = svc();
  const a = s.enqueue(dev, submission());
  s.enqueue(dev2, submission({ kind: "plugin", submissionRef: "ekta-plugin" }));
  await s.claim(rev, a.id, { coiDeclaration: "none" });
  await s.decide(rev, a.id, {
    decision: "approved", reason: "ঠিক আছে।", checklist: fullChecklist("theme"),
  });
  const stats = await s.stats(senior);
  assert.equal(stats.total, 2);
  assert.equal(stats.byState.approved, 1);
  assert.equal(stats.byState.queued, 1);
  assert.equal(stats.byKind.plugin, 1);
  assert.equal(stats.decisions, 1);
  assert.equal(stats.notificationsNotSent, 1);
  assert.equal(stats.notificationsSent, 0);
  assert.equal(stats.customers, 0);
  assert.equal(stats.revenueMinor, 0);
  assert.equal(stats.pilotSites, 0);
  assert.equal(stats.auditChain, false);
});
