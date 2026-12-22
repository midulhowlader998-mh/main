import { test } from "node:test";
import assert from "node:assert/strict";
import { ReviewQueueService, CHECKLISTS } from "../service.js";
import { createReviewQueueRoutes } from "../routes.js";

const dev = { tenantId: "t-dev", actorId: "dev-1", role: "developer" };
const dev2 = { tenantId: "t-dev2", actorId: "dev-2", role: "developer" };
const rev = { tenantId: "t-ops", actorId: "rev-1", role: "reviewer" };
const rev2 = { tenantId: "t-ops", actorId: "rev-2", role: "reviewer" };
const senior = { tenantId: "t-ops", actorId: "senior-1", role: "senior_reviewer" };
const admin = { tenantId: "t-ops", actorId: "root-1", role: "super_admin" };
const impostor = { tenantId: "t-ops", actorId: "rev-fake", role: "reviewer" };

const grantFor = (table) => async ({ actorId }) => {
  const kinds = table[actorId];
  if (!kinds) return { granted: false };
  return { granted: true, actorId, kinds };
};
const allGrants = () => grantFor({
  "rev-1": ["theme", "plugin", "vendor_application"],
  "rev-2": ["theme", "plugin", "vendor_application"],
  "senior-1": ["theme", "plugin", "vendor_application"],
  "dev-1": ["theme", "plugin", "vendor_application"],
});
const svc = (opts = {}) => new ReviewQueueService({ reviewerGrantVerifier: allGrants(), ...opts });
const submission = (over = {}) => ({
  kind: "theme", submissionRef: "sobuj-campus", versionRef: "1.0.0",
  titleBn: "সবুজ ক্যাম্পাস", titleEn: "Green Campus",
  automatedCheck: { result: "passed", reportRef: "auto-check-1" },
  ...over,
});
const fullChecklist = (kind) => Object.fromEntries(CHECKLISTS[kind].map((c) => [c.key, "pass"]));
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };
const acode = async (fn) => { try { await fn(); } catch (e) { return e.code; } return null; };

test("অনুমতি-পোর্ট অযুক্ত থাকলে পর্যালোচকের সব কাজ সৎভাবে প্রত্যাখ্যাত; জমা তবু সারিতে থাকে", async () => {
  const s = new ReviewQueueService(); // কোনো পোর্ট যুক্ত নয়
  const item = s.enqueue(dev, submission());
  assert.equal(item.state, "queued");
  assert.equal(await acode(() => s.listQueue(rev)), "REVIEWER_GRANT_UNBOUND");
  assert.equal(await acode(() => s.claim(rev, item.id, { coiDeclaration: "none" })),
    "REVIEWER_GRANT_UNBOUND");
  assert.equal(await acode(() => s.assign(senior, item.id, { assigneeId: "rev-1" })),
    "REVIEWER_GRANT_UNBOUND");
  assert.equal(await acode(() => s.decide(rev, item.id, {
    decision: "approved", reason: "ঠিক।", checklist: fullChecklist("theme"),
  })), "REVIEWER_GRANT_UNBOUND");
  assert.equal(s.feedback(dev, item.id).state, "queued");
});

test("নিজে নিজেকে পর্যালোচক বানানো যায় না: অনুমতি ছাড়া ভূমিকার দাবি অচল", async () => {
  const s = svc();
  const item = s.enqueue(dev, submission());
  assert.equal(await acode(() => s.listQueue(impostor)), "REVIEWER_NOT_GRANTED");
  assert.equal(await acode(() => s.claim(impostor, item.id, { coiDeclaration: "none" })),
    "REVIEWER_NOT_GRANTED");
  // মূল অংশে অনুমতির দাবি বসালেও প্রত্যাখ্যান।
  assert.equal(await acode(() => s.claim(impostor, item.id, {
    coiDeclaration: "none", granted: true,
  })), "FORBIDDEN_FIELD");
  // অনুমতিহীন কাউকে বণ্টনও করা যায় না।
  assert.equal(await acode(() => s.assign(senior, item.id, { assigneeId: "rev-fake" })),
    "ASSIGNEE_NOT_GRANTED");
});

test("ধরন অনুযায়ী অনুমতি সীমিত: থিমের পর্যালোচক প্লাগইন দেখেনও না, নেনও না", async () => {
  const s = new ReviewQueueService({
    reviewerGrantVerifier: grantFor({ "rev-1": ["theme"], "senior-1": ["theme", "plugin"] }),
  });
  s.enqueue(dev, submission());
  const plugin = s.enqueue(dev, submission({ kind: "plugin", submissionRef: "ekta-plugin" }));
  const queue = await s.listQueue(rev);
  assert.equal(queue.total, 1);
  assert.equal(queue.items[0].kind, "theme");
  assert.equal(await acode(() => s.getQueueItem(rev, plugin.id)), "REVIEWER_NOT_GRANTED");
  assert.equal(await acode(() => s.claim(rev, plugin.id, { coiDeclaration: "none" })),
    "REVIEWER_NOT_GRANTED");
});

test("চার-চোখ: জমাদাতা নিজের বস্তুর দায়িত্ব নিতে, পেতে বা সিদ্ধান্ত দিতে পারেন না", async () => {
  const s = svc();
  const item = s.enqueue(dev, submission());
  const devAsReviewer = { tenantId: "t-ops", actorId: "dev-1", role: "reviewer" };
  assert.equal(await acode(() => s.claim(devAsReviewer, item.id, { coiDeclaration: "none" })),
    "SELF_REVIEW");
  assert.equal(await acode(() => s.assign(senior, item.id, { assigneeId: "dev-1" })), "SELF_REVIEW");
  // সুপার-অ্যাডমিন নিজে জমা দিলেও নিজে পর্যালোচনা নয়।
  const ownAdmin = { tenantId: "t-ops", actorId: "root-1", role: "developer" };
  const adminItem = s.enqueue(ownAdmin, submission({ submissionRef: "adminer-theme" }));
  assert.equal(await acode(() => s.claim(admin, adminItem.id, { coiDeclaration: "none" })),
    "SELF_REVIEW");
});

test("স্বার্থের সংঘাত: ঘোষণা ছাড়া দায়িত্ব বা সিদ্ধান্ত নয়; সংঘাত ঘোষণায় সরে যাওয়া বাধ্যতামূলক", async () => {
  const s = svc();
  const item = s.enqueue(dev, submission());
  assert.equal(await acode(() => s.claim(rev, item.id, {})), "COI_DECLARATION_REQUIRED");
  assert.equal(await acode(() => s.claim(rev, item.id, {
    coiDeclaration: "conflict", coiDetail: "জমাদাতা আমার আত্মীয়।",
  })), "COI_CONFLICT");
  assert.equal(s.feedback(dev, item.id).state, "queued");
  // একবার সংঘাত ঘোষণা করলে পরে মন বদলে দায়িত্ব নেওয়া যায় না।
  assert.equal(await acode(() => s.claim(rev, item.id, { coiDeclaration: "none" })), "COI_CONFLICT");
  assert.equal(await acode(() => s.assign(senior, item.id, { assigneeId: "rev-1" })), "COI_CONFLICT");
  // বণ্টন পেলেও ঘোষণা ছাড়া সিদ্ধান্ত নয়।
  await s.assign(senior, item.id, { assigneeId: "rev-2" });
  assert.equal(await acode(() => s.decide(rev2, item.id, {
    decision: "approved", reason: "ঠিক।", checklist: fullChecklist("theme"),
  })), "COI_DECLARATION_REQUIRED");
  // দায়িত্বে থাকা অবস্থায় সংঘাত ঘোষণা করলে বস্তু সারিতে ফেরে।
  await s.declareCoi(rev2, item.id, { declaration: "none" });
  const recused = await s.declareCoi(rev2, item.id, {
    declaration: "conflict", detail: "জমাদাতার সঙ্গে ব্যবসায়িক সম্পর্ক আছে।",
  });
  assert.equal(recused.state, "queued");
  assert.equal(recused.assigneeId, null);
});

test("একই বস্তু দুইজনের হাতে যায় না; দায়িত্বহীন পর্যালোচক সিদ্ধান্ত দিতে পারেন না", async () => {
  const s = svc();
  const item = s.enqueue(dev, submission());
  await s.claim(rev, item.id, { coiDeclaration: "none" });
  assert.equal(await acode(() => s.claim(rev2, item.id, { coiDeclaration: "none" })),
    "ALREADY_CLAIMED");
  assert.equal(await acode(() => s.decide(rev2, item.id, {
    decision: "approved", reason: "আমিই দিয়ে দিই।", checklist: fullChecklist("theme"),
  })), "NOT_ASSIGNEE");
  // একই পর্যালোচকের দ্বৈত দায়িত্ব-নেওয়া একই ফল দেয়।
  const again = await s.claim(rev, item.id, { coiDeclaration: "none" });
  assert.equal(again.alreadyClaimed, true);
});

test("ভাড়াটে বিচ্ছিন্নতা: অন্য ডেভেলপারের কাছে বস্তু নেই বলেই উত্তর", async () => {
  const s = svc();
  const item = s.enqueue(dev, submission());
  assert.equal(code(() => s.feedback(dev2, item.id)), "NOT_FOUND");
  assert.equal(code(() => s.withdraw(dev2, item.id)), "NOT_FOUND");
  assert.equal(code(() => s.resubmit(dev2, item.id, {
    versionRef: "1.0.1", note: "আমি ঠিক করি।",
    automatedCheck: { result: "passed", reportRef: "x" },
  })), "NOT_FOUND");
  assert.equal(s.myItems(dev2).total, 0);
  // পর্যালোচকের দৃশ্যে জমাদাতার পরিচয় ও ভাড়াটে থাকে না।
  const queue = await s.listQueue(rev);
  assert.ok(!JSON.stringify(queue).includes("dev-1"));
  assert.ok(!JSON.stringify(queue).includes("t-dev"));
});

test("জমাদাতার দৃশ্যে পর্যালোচকের পরিচয় ও ভিতরের মন্তব্য ফাঁস হয় না", async () => {
  const s = svc();
  const item = s.enqueue(dev, submission());
  await s.claim(rev, item.id, { coiDeclaration: "none" });
  await s.comment(rev, item.id, { text: "ভিতরের সন্দেহ: নকল হতে পারে।", visibility: "internal" });
  await s.comment(rev, item.id, { text: "বিবরণ যোগ করুন।", visibility: "developer" });
  await s.decide(rev, item.id, {
    decision: "changes_requested", reason: "বিবরণ অসম্পূর্ণ।",
    checklist: { ...fullChecklist("theme"), accessibility_labels: "fail" },
  });
  const feedback = s.feedback(dev, item.id);
  const raw = JSON.stringify(feedback);
  assert.ok(!raw.includes("rev-1"));
  assert.ok(!raw.includes("ভিতরের সন্দেহ"));
  assert.equal(feedback.feedback.length, 1);
});

test("ভূমিকা বাড়ানো ও মূল অংশে পরিচয় বসানো — সব প্রত্যাখ্যান", async () => {
  const s = svc();
  const item = s.enqueue(dev, submission());
  assert.equal(await acode(() => s.listQueue(dev)), "FORBIDDEN");
  assert.equal(await acode(() => s.assign(rev, item.id, { assigneeId: "rev-2" })), "FORBIDDEN");
  assert.equal(code(() => s.enqueue(rev, submission({ submissionRef: "onno-theme" }))), "FORBIDDEN");
  assert.equal(code(() => s.enqueue(dev, submission({
    submissionRef: "onno-theme", tenantId: "t-other",
  }))), "FORBIDDEN_FIELD");
  assert.equal(code(() => s.enqueue(dev, submission({
    submissionRef: "onno-theme", state: "approved",
  }))), "FORBIDDEN_FIELD");
  const handle = createReviewQueueRoutes(s);
  const forged = await handle({
    method: "POST", path: `/api/admin/review-queue/${item.id}/decision`, actor: dev,
    body: { decision: "approved", reason: "নিজেই অনুমোদন।", checklist: fullChecklist("theme") },
  });
  assert.equal(forged.status, 403);
  assert.equal(s.feedback(dev, item.id).state, "queued");
});

test("সিদ্ধান্তের পর অবস্থা বদলানো যায় না; ইতিহাস মুছা বা বদলানোর পথ নেই", async () => {
  const s = svc();
  const item = s.enqueue(dev, submission());
  await s.claim(rev, item.id, { coiDeclaration: "none" });
  await s.decide(rev, item.id, {
    decision: "approved", reason: "সব ঠিক।", checklist: fullChecklist("theme"),
  });
  assert.equal(await acode(() => s.decide(rev, item.id, {
    decision: "rejected", reason: "মন বদলাল।", checklist: fullChecklist("theme"),
  })), "INVALID_STATE");
  assert.equal(code(() => s.withdraw(dev, item.id)), "INVALID_STATE");
  const feedback = s.feedback(dev, item.id);
  feedback.decisions[0].decision = "rejected"; // বাইরে বদলালে ভিতরে বদলায় না
  assert.equal(s.feedback(dev, item.id).decisions[0].decision, "approved");
});

test("লেখা বন্ধ থাকলে নতুন কাজ বন্ধ, কিন্তু দায়িত্ব ছাড়া ও প্রত্যাহার চলে", async () => {
  const s = svc();
  const item = s.enqueue(dev, submission());
  await s.claim(rev, item.id, { coiDeclaration: "none" });
  s.writesEnabled = false;
  assert.equal(code(() => s.enqueue(dev2, submission({ submissionRef: "notun-theme" }))),
    "MODULE_DISABLED");
  assert.equal(await acode(() => s.decide(rev, item.id, {
    decision: "approved", reason: "ঠিক।", checklist: fullChecklist("theme"),
  })), "MODULE_DISABLED");
  const released = await s.release(rev, item.id, { reason: "ব্যবস্থা বন্ধ হচ্ছে।" });
  assert.equal(released.state, "queued");
  assert.equal(s.withdraw(dev, item.id).state, "withdrawn");
});

test("অডিট খাতা: প্রতিটি অবস্থা-বদল লেখা থাকে, পুরো খাতা শুধু সুপার-অ্যাডমিনের", async () => {
  const s = svc();
  const item = s.enqueue(dev, submission());
  await s.claim(rev, item.id, { coiDeclaration: "none" });
  await s.decide(rev, item.id, {
    decision: "approved", reason: "সব ঠিক।", checklist: fullChecklist("theme"),
  });
  const audit = s.auditTrail(admin);
  assert.deepEqual(audit.entries.map((e) => e.action),
    ["review.enqueued", "review.claimed", "review.approved"]);
  assert.equal(audit.auditChain, false);
  assert.equal(code(() => s.auditTrail(rev)), "FORBIDDEN");
  assert.equal(s.myAudit(dev).total, 1);
});
