import test from "node:test";
import assert from "node:assert/strict";
import { createReportSystemService } from "../service.js";

const T = "tenant-a";
const reporter = { tenantId: T, actorId: "reporter-1", ageBand: "adult" };
const reporter2 = { tenantId: T, actorId: "reporter-2", ageBand: "adult" };
const owner = { tenantId: T, actorId: "owner-1", ageBand: "adult" };
const reviewer = { tenantId: T, actorId: "rev-1", isReviewer: true, ageBand: "adult" };
const reviewer2 = { tenantId: T, actorId: "rev-2", isReviewer: true, ageBand: "adult" };
const code = async (p) => { try { await p; return null; } catch (e) { return e.code; } };

function setup(options = {}) {
  return createReportSystemService({
    targetResolver: async ({ tenantId, targetType, targetId }) => {
      if (tenantId !== T) return null;
      const all = { "course:c1": "owner-1", "book:b1": "owner-1", "theme:t1": "owner-1",
        "plugin:p1": "owner-1", "course:c2": "owner-1" };
      const ownerId = all[`${targetType}:${targetId}`];
      return ownerId ? { ownerId, titleBn: "বস্তু", titleEn: "Item", state: "active" } : null;
    },
    actionExecutor: async () => ({ applied: true }),
    ...options,
  });
}
const file = (s, who = reporter, over = {}) => s.fileReport({ ...who, targetType: "course",
  targetId: "c1", category: "harassment", description: "হয়রানিমূলক লেখা আছে এখানে।", ...over });

test("অভিযোগকারীর পরিচয় মালিকের কাছে কোনোভাবেই যায় না", async () => {
  const s = setup();
  const r1 = await file(s); await file(s, reporter2);
  await s.claimCluster({ ...reviewer, reportId: r1.id });
  await s.decideReport({ ...reviewer, reportId: r1.id, action: "warn_owner",
    reason: "হয়রানি প্রমাণিত।" });
  const notices = await s.ownerNotices(owner);
  assert.equal(notices.total, 1); // দুই অভিযোগেও এক নোটিশ, সংখ্যা ফাঁস নয়
  const text = JSON.stringify(notices);
  for (const leak of ["reporter-1", "reporter-2", "হয়রানিমূলক লেখা", "evidence", "reportCount"])
    assert.ok(!text.includes(leak), leak);
});

test("অন্য অভিযোগকারী ও বাইরের কেউ অন্যের অভিযোগ দেখে না", async () => {
  const s = setup();
  const r = await file(s);
  assert.equal((await s.myReports(reporter2)).total, 0);
  assert.equal(await code(s.appealReport({ ...reporter2, reportId: r.id,
    grounds: "আমি আপিল করতে চাই।" })), "NOT_FOUND");
  assert.equal(await code(s.evidenceAccess({ ...owner, reportId: r.id, evidenceId: "x" })), "NOT_FOUND");
});

test("ভাড়াটে বিচ্ছিন্নতা: অন্য tenant-এ অস্তিত্বও ফাঁস নয়", async () => {
  const s = setup();
  const r = await file(s);
  const other = { tenantId: "tenant-b", actorId: "rev-9", isReviewer: true, ageBand: "adult" };
  assert.equal((await s.reviewQueue(other)).total, 0);
  assert.equal(await code(s.claimCluster({ ...other, reportId: r.id })), "NOT_FOUND");
  assert.equal(await code(s.fileReport({ tenantId: "tenant-b", actorId: "x", ageBand: "adult",
    targetType: "course", targetId: "c1", category: "spam",
    description: "অন্য tenant-এর বস্তুতে অভিযোগ।" })), "TARGET_NOT_FOUND");
  assert.equal((await s.listAudit(other)).total, 0);
});

test("স্বার্থের সংঘাত: নিজের অভিযোগ/বস্তু/সিদ্ধান্ত নিজে নয়", async () => {
  const s = setup();
  const r = await file(s, { ...reviewer }); // পর্যালোচক নিজে অভিযোগকারী
  assert.equal(await code(s.claimCluster({ ...reviewer, reportId: r.id })), "CONFLICT_OF_INTEREST");
  const s2 = setup();
  const r2 = await file(s2);
  const ownerReviewer = { ...owner, isReviewer: true };
  assert.equal(await code(s2.claimCluster({ ...ownerReviewer, reportId: r2.id })), "CONFLICT_OF_INTEREST");
  await s2.claimCluster({ ...reviewer, reportId: r2.id });
  await s2.decideReport({ ...reviewer, reportId: r2.id, action: "dismiss_no_violation",
    reason: "নিয়ম ভাঙা হয়নি।" });
  const appeal = await s2.appealReport({ ...reporter, reportId: r2.id, grounds: "আবার দেখুন দয়া করে।" });
  assert.equal(await code(s2.decideAppeal({ ...reviewer, appealId: appeal.appealId,
    outcome: "uphold", reason: "আমার সিদ্ধান্ত ঠিক।" })), "CONFLICT_OF_INTEREST");
  const ok = await s2.decideAppeal({ ...reviewer2, appealId: appeal.appealId,
    outcome: "uphold", reason: "সিদ্ধান্ত সঠিক ছিল।" });
  assert.equal(ok.reportStatus, "dismissed");
});

test("ভূমিকা: সাধারণ ব্যবহারকারী ও অপ্রাপ্তবয়স্ক পর্যালোচক নয়, কিন্তু অভিযোগ সবাই পারে", async () => {
  const s = setup();
  const minor = { tenantId: T, actorId: "minor-1", ageBand: "minor" };
  const r = await file(s, minor, { category: "child_safety",
    description: "আমার নিরাপত্তা নিয়ে উদ্বেগ আছে।" });
  assert.equal(r.status, "submitted");
  assert.equal(await code(s.reviewQueue(reporter)), "FORBIDDEN");
  assert.equal(await code(s.reviewQueue({ ...minor, isReviewer: true })), "AGE_RESTRICTED");
  assert.equal(await code(s.claimCluster({ ...reporter2, reportId: r.id })), "FORBIDDEN");
});

test("নিষিদ্ধ ক্ষেত্র: অবস্থা, অগ্রাধিকার, সংখ্যা, পরিচয় বসানো যায় না", async () => {
  const s = setup();
  for (const field of ["status", "priority", "reporterId", "ownerId", "reportCount", "badFaith", "decision"])
    assert.equal(await code(file(s, reporter, { [field]: "x" })), "FORBIDDEN_FIELD", field);
});

test("প্রমাণ: বড় ফাইল, খারাপ ধরন, প্রকাশ্য ঠিকানা আটকায়; প্রবেশ শুধু অনুমতিতে", async () => {
  const s = setup({ evidenceStore: async () => ({ url: "https://files.example.test/grant" }) });
  assert.equal(await code(file(s, reporter, { evidence: [{ name: "x.exe",
    mime: "application/octet-stream", sizeBytes: 10 }] })), "EVIDENCE_INVALID");
  assert.equal(await code(file(s, reporter, { evidence: [{ name: "big.png",
    mime: "image/png", sizeBytes: 11 * 1024 * 1024 }] })), "EVIDENCE_INVALID");
  assert.equal(await code(file(s, reporter, { evidence: [{ name: "a.png", mime: "image/png",
    sizeBytes: 10, url: "https://public.example.test/a.png" }] })), "EVIDENCE_INVALID");
  const r = await file(s, reporter, { evidence: [{ name: "a.png", mime: "image/png", sizeBytes: 10 }] });
  const grant = await s.evidenceAccess({ ...reporter, reportId: r.id, evidenceId: r.evidence[0].id });
  assert.equal(grant.accessStatus, "granted");
  assert.equal(await code(s.evidenceAccess({ ...reporter2, reportId: r.id,
    evidenceId: r.evidence[0].id })), "NOT_FOUND");
  assert.equal(await code(s.evidenceAccess({ ...owner, reportId: r.id,
    evidenceId: r.evidence[0].id })), "NOT_FOUND");
});

test("ব্যক্তিগত তথ্য অভিযোগের লেখায় ঢোকে না", async () => {
  const s = setup();
  assert.equal(await code(file(s, reporter, {
    description: "আমার নম্বর 01712345678 এ যোগাযোগ করুন।" })), "PERSONAL_INFO");
  assert.equal(await code(file(s, reporter, {
    description: "মেইল করুন someone@example.com ঠিকানায়।" })), "PERSONAL_INFO");
});

test("ভিত্তিহীন অভিযোগ: সৎ ভুল আর ভিত্তিহীন আলাদা, সীমা পেরোলে সাধারণ অভিযোগ বন্ধ", async () => {
  const s = setup();
  const targets = [["course", "c1"], ["book", "b1"], ["theme", "t1"]];
  for (const [targetType, targetId] of targets) {
    const r = await file(s, reporter, { targetType, targetId, category: "spam",
      description: "প্রতিদ্বন্দ্বীর বস্তু চাপা দিতে অভিযোগ।" });
    await s.claimCluster({ ...reviewer, reportId: r.id });
    await s.decideReport({ ...reviewer, reportId: r.id, action: "dismiss_no_violation",
      reason: "ভিত্তিহীন অভিযোগ।", badFaithReportIds: [r.id] });
  }
  const mine = await s.myReports(reporter);
  assert.equal(mine.reporterWarning.badFaithCount, 3);
  assert.equal(await code(file(s, reporter, { targetType: "plugin", targetId: "p1",
    category: "spam", description: "আবার ভিত্তিহীন অভিযোগ করছি।" })), "REPORTER_RESTRICTED");
  const safety = await file(s, reporter, { targetType: "plugin", targetId: "p1",
    category: "child_safety", description: "শিশু-নিরাপত্তার আসল উদ্বেগ আছে।" });
  assert.equal(safety.status, "submitted"); // নিরাপত্তা কখনো বন্ধ নয়
  // সৎ ভুলে খারিজ হলে সতর্কতা আসে না
  const s2 = setup();
  const r2 = await file(s2, reporter2);
  await s2.claimCluster({ ...reviewer, reportId: r2.id });
  await s2.decideReport({ ...reviewer, reportId: r2.id, action: "dismiss_no_violation",
    reason: "ভুল বোঝাবুঝি ছিল।" });
  assert.equal((await s2.myReports(reporter2)).reporterWarning, null);
});

test("অবস্থা-যন্ত্র: দাবি ছাড়া সিদ্ধান্ত নয়, সিদ্ধান্তের পর আবার সিদ্ধান্ত নয়", async () => {
  const s = setup();
  const r = await file(s);
  assert.equal(await code(s.decideReport({ ...reviewer, reportId: r.id,
    action: "hide_content", reason: "দাবি ছাড়া সিদ্ধান্ত।" })), "INVALID_STATE");
  await s.claimCluster({ ...reviewer, reportId: r.id });
  assert.equal(await code(s.decideReport({ ...reviewer2, reportId: r.id,
    action: "hide_content", reason: "অন্যের দাবি করা গুচ্ছ।" })), "FORBIDDEN");
  await s.decideReport({ ...reviewer, reportId: r.id, action: "hide_content", reason: "প্রমাণিত।" });
  assert.equal(await code(s.decideReport({ ...reviewer, reportId: r.id,
    action: "hide_content", reason: "আবার সিদ্ধান্ত নয়।" })), "INVALID_STATE");
  assert.equal(await code(s.claimCluster({ ...reviewer, reportId: r.id })), "INVALID_STATE");
});

test("শিশু-নিরাপত্তায় হালকা ব্যবস্থা নয়, escalate বা কারণসহ খারিজ", async () => {
  const s = setup();
  const r = await file(s, reporter, { category: "child_safety",
    description: "শিশু-নিরাপত্তার গুরুতর বিষয় আছে।" });
  await s.claimCluster({ ...reviewer, reportId: r.id });
  assert.equal(await code(s.decideReport({ ...reviewer, reportId: r.id,
    action: "warn_owner", reason: "শুধু সতর্ক করি।" })), "VALIDATION");
  const d = await s.decideReport({ ...reviewer, reportId: r.id,
    action: "escalate_child_safety", reason: "নিরাপত্তা দলে পাঠানো হলো।" });
  assert.equal(d.status, "action_taken");
});

test("হার-সীমা ও সংস্করণ সংঘাত", async () => {
  const s = setup({ limits: { reportsPerReporter: 1 } });
  const r = await file(s);
  assert.equal(await code(file(s, reporter, { targetType: "book", targetId: "b1",
    category: "spam", description: "সীমা পেরিয়ে অভিযোগ।" })), "RATE_LIMITED");
  const queue = await s.reviewQueue(reviewer);
  assert.equal(await code(s.claimCluster({ ...reviewer, reportId: r.id,
    expectedVersion: queue.clusters[0].version + 5 })), "VERSION_CONFLICT");
});

test("পর্যালোচক নিজে অভিযোগকারী হলে সারিতে অন্যের পরিচয় দেখেন না", async () => {
  const s = setup();
  await file(s);
  await file(s, { ...reviewer });
  assert.equal((await s.reviewQueue(reviewer)).total, 0);
  assert.equal((await s.reviewQueue(reviewer2)).total, 1);
});
