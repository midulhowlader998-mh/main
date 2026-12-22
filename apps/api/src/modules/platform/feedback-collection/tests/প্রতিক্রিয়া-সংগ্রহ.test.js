// ধাপ ৮১২–৮১৪ মূল প্রবাহ ও প্রান্তিক অবস্থা, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { FeedbackCollectionService } from "../service.js";
import { createFeedbackCollectionRoutes } from "../routes.js";
import { feedbackCollectionScreen } from "../screen.js";

const member = (id = "m-1", tenantId = "school-1", extra = {}) => ({
  tenantId, actorId: id, role: "member",
  membership: { tenantId, actorId: id, role: "member",
    status: "active", ...extra } });
const tenantAdmin = { tenantId: "school-1", actorId: "ta-1",
  role: "tenant_admin",
  membership: { tenantId: "school-1", actorId: "ta-1",
    role: "tenant_admin", status: "active" } };
const staff = (role, id) => ({ tenantId: "school-1", actorId: id, role,
  staffGrant: { bound: true, tenantId: "school-1", actorId: id, role,
    scopes: ["feedback_collection"] } });
const triage = staff("triage_ops", "ops-1");
const owner = staff("module_owner", "owner-1");
const admin = staff("super_admin", "admin-1");
const code = (fn, expected) => assert.throws(fn, (e) => e.code === expected);
const acode = async (fn, expected) =>
  assert.rejects(fn, (e) => e.code === expected);
const submitBody = (over = {}) => ({ category: "bug",
  screenKey: "dashboard", actionKey: "save-button",
  description: "সংরক্ষণ বোতামে চাপ দিলে পর্দা আটকে যায়।",
  locale: "bn", contactConsent: true, ...over });

test("মূল প্রবাহ: জমা, বাছাই, দায়িত্ব, উত্তর, আবার খোলা, বন্ধ", async () => {
  const svc = new FeedbackCollectionService();
  const item = svc.submit(member(), submitBody());
  assert.equal(item.status, "submitted");
  assert.equal(item.public, false);
  assert.equal(item.rating, null);
  const triaged = svc.triage(triage, item.id,
    { priority: "high", assignTo: "owner-1", note: "ড্যাশবোর্ড দলের কাজ।" });
  assert.equal(triaged.status, "in_progress");
  assert.equal(triaged.reporterId, "m-1");
  // সদস্যের দৃশ্যে অভ্যন্তরীণ নোট/দায়িত্বপ্রাপ্তের পরিচয় নেই।
  const mine = svc.getItem(member(), item.id);
  assert.equal(mine.triageNote, undefined);
  assert.equal(mine.assigneeId, undefined);
  assert.equal(mine.assigned, true);
  const answered = await svc.respond(owner, item.id,
    { text: "ত্রুটিটি পাওয়া গেছে, ঠিক করা হয়েছে।" });
  assert.equal(answered.status, "answered");
  // বিজ্ঞপ্তি পোর্ট অসংযুক্ত: sent দাবি নয়।
  assert.deepEqual(answered.responses[0].notification,
    { status: "not_sent", reason: "port_unbound" });
  const reopened = svc.reopen(member(), item.id, {});
  assert.equal(reopened.status, "reopened");
  await svc.respond(owner, item.id, { text: "আবার যাচাই করে দেখুন।" });
  const closed = svc.close(member(), item.id, { closeReason: "resolved" });
  assert.equal(closed.status, "closed");
  assert.equal(svc.myItems(member()).total, 1);
  assert.equal(svc.queue(triage).total, 1);
});

test("বিজ্ঞপ্তি পোর্ট delivered বললেই কেবল sent; সম্মতি না থাকলে নয়", async () => {
  const sent = [];
  const svc = new FeedbackCollectionService({
    notificationPort: async (p) => { sent.push(p); return { delivered: true }; } });
  const a = svc.submit(member(), submitBody());
  svc.triage(triage, a.id, { priority: "normal" });
  const r1 = await svc.respond(triage, a.id, { text: "দেখা হচ্ছে বিষয়টি।" });
  assert.equal(r1.responses[0].notification.status, "sent");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].description, undefined);
  const b = svc.submit(member("m-2"), submitBody(
    { contactConsent: false, description: "অন্য পর্দায় লেখা ছোট দেখায়।" }));
  svc.triage(triage, b.id, { priority: "low" });
  const r2 = await svc.respond(triage, b.id, { text: "ধন্যবাদ জানানোর জন্য।" });
  assert.deepEqual(r2.responses[0].notification,
    { status: "not_sent", reason: "no_consent" });
  assert.equal(sent.length, 1);
  const failing = new FeedbackCollectionService({
    notificationPort: async () => { throw new Error("down"); } });
  const c = failing.submit(member(), submitBody());
  failing.triage(triage, c.id, { priority: "low" });
  const r3 = await failing.respond(triage, c.id, { text: "উত্তর এখানেই আছে।" });
  assert.deepEqual(r3.responses[0].notification,
    { status: "not_sent", reason: "port_failed" });
});

test("একই সমস্যা আবার এলে নতুন সারি নয়, গণনা বাড়ে; idempotency", () => {
  const svc = new FeedbackCollectionService();
  const first = svc.submit(member(), submitBody({ idempotencyKey: "k-1" }));
  const replay = svc.submit(member(), submitBody({ idempotencyKey: "k-1" }));
  assert.equal(replay.id, first.id);
  assert.equal(replay.occurrenceCount, 1);
  code(() => svc.submit(member(), submitBody(
    { idempotencyKey: "k-1", category: "suggestion" })),
    "IDEMPOTENCY_CONFLICT");
  const again = svc.submit(member(), submitBody());
  assert.equal(again.id, first.id);
  assert.equal(again.duplicate, true);
  assert.equal(again.occurrenceCount, 2);
  assert.equal(svc.myItems(member()).total, 1);
  // অন্য ব্যক্তির একই বর্ণনা আলাদা সারি; বাছাইকারী যুক্ত করতে পারেন।
  const other = svc.submit(member("m-2"), submitBody());
  assert.notEqual(other.id, first.id);
  const linked = svc.linkDuplicate(triage, other.id,
    { duplicateOfId: first.id });
  assert.equal(linked.status, "duplicate");
  assert.equal(svc.getItem(triage, first.id).linkedDuplicates, 1);
  const unlinked = svc.reopen(triage, other.id, {});
  assert.equal(unlinked.status, "reopened");
  assert.equal(unlinked.duplicateOfId, null);
});

test("k=5 suppression: শূন্য সৎ, ১–৪ চাপা, ৫ হলে গণনা", () => {
  const svc = new FeedbackCollectionService();
  const empty = svc.stats(tenantAdmin);
  assert.equal(empty.total, 0);
  assert.equal(empty.suppressed, false);
  assert.equal(empty.customers, 0);
  assert.equal(empty.pilot, 0);
  assert.equal(empty.successClaim, false);
  for (let i = 1; i <= 4; i++)
    svc.submit(member(`m-${i}`), submitBody(
      { description: `সমস্যার বর্ণনা নম্বর ${i} এখানে।` }));
  const small = svc.stats(tenantAdmin);
  assert.equal(small.total, null);
  assert.equal(small.suppressed, true);
  assert.equal(small.byCategory.bug.count, null);
  assert.equal(small.byCategory.bug.suppressed, true);
  svc.submit(member("m-5"), submitBody(
    { description: "সমস্যার বর্ণনা নম্বর ৫ এখানে।" }));
  const big = svc.stats(tenantAdmin);
  assert.equal(big.total, 5);
  assert.equal(big.distinctReporters, 5);
  assert.equal(big.byCategory.bug.count, 5);
  code(() => svc.stats(member()), "FORBIDDEN");
});

test("প্রান্তিক: খালি/অতিদীর্ঘ লেখা, ভুল ধরন, ক্ষতিকর সংযুক্তি, হার-সীমা", () => {
  const svc = new FeedbackCollectionService(
    { rateLimit: { limit: 3, windowSec: 3600 } });
  code(() => svc.submit(member(), submitBody({ description: "ছোট" })),
    "VALIDATION");
  code(() => svc.submit(member(),
    submitBody({ description: "ক".repeat(2001) })), "VALIDATION");
  code(() => svc.submit(member(), submitBody({ category: "praise" })),
    "VALIDATION");
  code(() => svc.submit(member(), submitBody({ screenKey: "Bad Key!" })),
    "VALIDATION");
  code(() => svc.submit(member(), submitBody({ attachments: [
    { attachmentId: "a-1", mime: "application/x-msdownload",
      sizeBytes: 100 }] })), "ATTACHMENT_REJECTED");
  code(() => svc.submit(member(), submitBody({ attachments: [
    { attachmentId: "a-1", mime: "image/png", sizeBytes: 99999999 }] })),
    "ATTACHMENT_REJECTED");
  const ok = svc.submit(member(), submitBody({ attachments: [
    { attachmentId: "a-1", mime: "image/png", sizeBytes: 2048 }] }));
  assert.equal(ok.attachments[0].private, true);
  assert.equal(ok.attachments[0].viewable, false);
  assert.equal(ok.attachments[0].scanStatus, "unverified");
  svc.submit(member(), submitBody({ description: "দ্বিতীয় আলাদা সমস্যা এখানে।" }));
  svc.submit(member(), submitBody({ description: "তৃতীয় আলাদা সমস্যা এখানে।" }));
  code(() => svc.submit(member(),
    submitBody({ description: "চতুর্থ আলাদা সমস্যা এখানে।" })),
    "RATE_LIMITED");
});

test("অবস্থা-যন্ত্র: ভুল অবস্থায় উত্তর/বন্ধ নয়, কারণ ছাড়া বন্ধ নয়", async () => {
  const svc = new FeedbackCollectionService();
  const item = svc.submit(member(), submitBody());
  code(() => svc.close(triage, item.id, { closeReason: "resolved" }),
    "INVALID_STATE");
  svc.triage(triage, item.id, { priority: "normal" });
  code(() => svc.close(triage, item.id, {}), "REASON_REQUIRED");
  code(() => svc.reopen(member(), item.id, {}), "INVALID_STATE");
  await svc.respond(triage, item.id, { text: "উত্তর দেওয়া হলো এখানে।" });
  code(() => svc.triage(triage, item.id, { priority: "low" }),
    "INVALID_STATE");
  svc.close(triage, item.id, { closeReason: "resolved" });
  await acode(() => svc.respond(triage, item.id,
    { text: "বন্ধের পর উত্তর নয়।" }), "INVALID_STATE");
  code(() => svc.withdraw(member(), item.id, {}), "INVALID_STATE");
});

test("revision সংঘর্ষে আংশিক বদল থাকে না", () => {
  const svc = new FeedbackCollectionService();
  const item = svc.submit(member(), submitBody());
  code(() => svc.triage(triage, item.id,
    { priority: "urgent", expectedRevision: 99 }), "REVISION_CONFLICT");
  assert.equal(svc.getItem(triage, item.id).priority, null);
  assert.equal(svc.getItem(triage, item.id).status, "submitted");
});

test("পর্দা: একটিমাত্র বাংলা|EN, সৎ শূন্য, চাপা গণনার লেবেল", () => {
  const svc = new FeedbackCollectionService();
  const empty = feedbackCollectionScreen(svc.screenData(member()), "bn");
  assert.equal(empty.state, "empty");
  assert.equal(empty.mineTotal, 0);
  assert.equal(empty.languageToggle.count, 1);
  assert.equal(empty.layout, "mobile_first_cards");
  assert.equal(empty.rating, null);
  assert.equal(empty.publicWall, false);
  svc.submit(member(), submitBody());
  const bn = feedbackCollectionScreen(svc.screenData(tenantAdmin), "bn");
  assert.equal(bn.stats.suppressed, true);
  assert.ok(bn.stats.suppressedLabel.length > 0);
  const en = feedbackCollectionScreen(svc.screenData(member()), "en");
  assert.equal(en.headline, "Feedback");
  assert.equal(en.mineCards[0].statusLabel, "Submitted");
  assert.equal(en.languageToggle.selected, "en");
});

test("পথ-কারখানা: জমা থেকে উত্তর পর্যন্ত, ত্রুটিতে দ্বিভাষিক বার্তা", async () => {
  const svc = new FeedbackCollectionService();
  const handle = createFeedbackCollectionRoutes(svc);
  const created = await handle({ method: "POST",
    path: "/api/platform/feedback-collection/items",
    actor: member(), body: submitBody() });
  assert.equal(created.status, 201);
  const id = created.body.id;
  const mine = await handle({ method: "GET",
    path: "/api/platform/feedback-collection/items/mine", actor: member() });
  assert.equal(mine.body.total, 1);
  const triaged = await handle({ method: "POST",
    path: `/api/platform/feedback-collection/items/${id}/triage`,
    actor: triage, body: { priority: "normal", assignTo: "owner-1" } });
  assert.equal(triaged.body.status, "in_progress");
  const answered = await handle({ method: "POST",
    path: `/api/platform/feedback-collection/items/${id}/responses`,
    actor: owner, body: { text: "ঠিক করা হয়েছে, দেখে নিন।" } });
  assert.equal(answered.body.status, "answered");
  const screen = await handle({ method: "GET",
    path: "/api/platform/feedback-collection/screen?locale=en",
    actor: member(), query: { locale: "en" } });
  assert.equal(screen.body.screen.languageToggle.count, 1);
  const bad = await handle({ method: "DELETE",
    path: "/api/platform/feedback-collection/items", actor: member() });
  assert.equal(bad.status, 405);
  assert.ok(bad.body.error.messages.bn.length > 0);
  assert.ok(bad.body.error.messages.en.length > 0);
  const audit = await handle({ method: "GET",
    path: "/api/admin/platform/feedback-collection/audit", actor: admin });
  assert.equal(audit.body.auditChain, false);
  assert.ok(audit.body.total >= 3);
});
