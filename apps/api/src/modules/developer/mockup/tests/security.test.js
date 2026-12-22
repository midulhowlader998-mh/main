import test from "node:test";
import assert from "node:assert/strict";
import { MockupService, createMockupRoutes } from "../index.js";

const dev = { tenantId: "t-1", actorId: "dev-1", role: "developer" };
const otherDev = { tenantId: "t-2", actorId: "dev-9", role: "developer" };
const member = { tenantId: "t-1", actorId: "mem-1", role: "member" };
const reviewer = { tenantId: "t-1", actorId: "rev-1", role: "reviewer" };
const otherReviewer = { tenantId: "t-2", actorId: "rev-9", role: "reviewer" };
const admin = { tenantId: "t-1", actorId: "adm-1", role: "super_admin" };
const otherAdmin = { tenantId: "t-2", actorId: "adm-9", role: "super_admin" };
let seq = 0;
const svc = (opts = {}) => new MockupService({
  now: () => "t", idGen: () => `id-${++seq}`, ...opts,
});
const spec = (over = {}) => ({
  slug: "checkout-screen", version: "1.0.0",
  titleBn: "পরিশোধ পর্দা", titleEn: "Checkout screen",
  changeKind: "new_screen", targetKey: "shop/checkout",
  screens: [{
    id: "checkout", titleBn: "পরিশোধ", titleEn: "Checkout",
    viewports: [
      { kind: "mobile", widthPx: 360, mobileStack: true },
      { kind: "desktop", widthPx: 1280 },
    ],
    states: ["ready", "empty", "loading", "error"],
    components: [
      { id: "pay", type: "button", labelBn: "পরিশোধ করুন", labelEn: "Pay now", touchTargetPx: 48 },
    ],
  }],
  ...over,
});
function approved(s) {
  s.createMockup(dev, spec());
  s.submitForReview(dev, "checkout-screen", "1.0.0");
  s.reviewMockup(reviewer, "checkout-screen", "1.0.0", { decision: "approved" });
}
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };
const acode = async (p) => { try { await p; } catch (e) { return e.code; } return null; };

test("ভাড়াটে, অভিনেতা, ভূমিকা বা অনুমোদন দেহে পাঠালে প্রত্যাখ্যান", () => {
  const s = svc();
  for (const field of ["tenantId", "actorId", "role", "ownerId", "status", "approved", "screenshot"])
    assert.equal(code(() => s.createMockup(dev, spec({ [field]: "x" }))), "FORBIDDEN_FIELD", field);
  assert.equal(s.listMockups(dev).total, 0);
  s.createMockup(dev, spec());
  s.submitForReview(dev, "checkout-screen", "1.0.0");
  assert.equal(code(() => s.reviewMockup(reviewer, "checkout-screen", "1.0.0",
    { decision: "approved", approved: true })), "FORBIDDEN_FIELD");
  assert.equal(s.getMockup(dev, "checkout-screen").versions[0].status, "in_review");
});

test("অধিবেশন ছাড়া বা ভুল ভূমিকায় সব কাজ আটকায়", () => {
  const s = svc();
  approved(s);
  assert.equal(code(() => s.listMockups({})), "FORBIDDEN");
  assert.equal(code(() => s.listMockups({ tenantId: "t-1", actorId: "a", role: "owner" })), "FORBIDDEN");
  assert.equal(code(() => s.createMockup(member, spec({ slug: "member-made" }))), "FORBIDDEN");
  assert.equal(code(() => s.createMockup(reviewer, spec({ slug: "reviewer-made" }))), "FORBIDDEN");
  assert.equal(code(() => s.reviewMockup(member, "checkout-screen", "1.0.0",
    { decision: "approved" })), "FORBIDDEN");
  assert.equal(code(() => s.auditTrail(reviewer)), "FORBIDDEN");
  assert.equal(code(() => s.stats(dev)), "FORBIDDEN");
});

test("অন্য ভাড়াটের খসড়া, মন্তব্য, গেট ও অডিটের অস্তিত্ব ফাঁস হয় না", async () => {
  const s = svc();
  approved(s);
  const c = s.addComment(reviewer, "checkout-screen", "1.0.0",
    { screenId: "checkout", body: "মন্তব্য" });
  assert.equal(s.listMockups(otherDev).total, 0);
  assert.equal(code(() => s.getMockup(otherDev, "checkout-screen")), "NOT_FOUND");
  assert.equal(code(() => s.getMockup(otherAdmin, "checkout-screen")), "NOT_FOUND");
  assert.equal(code(() => s.gateCheck(otherDev, { slug: "checkout-screen" })), "NOT_FOUND");
  assert.equal(code(() => s.gateCheck(otherDev, { targetKey: "shop/checkout" })),
    "MOCKUP_NOT_APPROVED");
  assert.equal(code(() => s.listComments(otherReviewer, "checkout-screen", "1.0.0")), "NOT_FOUND");
  assert.equal(code(() => s.resolveComment(otherReviewer, "checkout-screen", "1.0.0", c.id)),
    "NOT_FOUND");
  assert.equal(code(() => s.archiveMockup(otherAdmin, "checkout-screen")), "NOT_FOUND");
  assert.equal(await acode(s.attachImage(otherDev, "checkout-screen", "1.0.0", {})), "NOT_FOUND");
  assert.equal(s.auditTrail(otherAdmin).total, 0);
  assert.ok(s.auditTrail(admin).total > 0);
});

test("একই নাম অন্য ভাড়াটেতে চলতে পারে, নিজের ভাড়াটেতে নয়", () => {
  const s = svc();
  s.createMockup(dev, spec());
  assert.equal(s.createMockup(otherDev, spec()).slug, "checkout-screen");
  assert.equal(code(() => s.createMockup(dev, spec())), "DUPLICATE_SLUG");
});

test("লুকানো বোতাম এড়িয়ে সরাসরি ডাকলেও গেট ও পর্যালোচনা একই", async () => {
  const s = svc();
  const handle = createMockupRoutes(s);
  await handle({ method: "POST", path: "/api/developer/mockup", actor: dev, body: spec() });
  const gate = await handle({ method: "POST", path: "/api/developer/mockup/gate-check",
    actor: dev, body: { slug: "checkout-screen", approved: true } });
  assert.equal(gate.body.error.code, "FORBIDDEN_FIELD");
  const review = await handle({ method: "POST",
    path: "/api/developer/mockup/checkout-screen/versions/1.0.0/review",
    actor: reviewer, body: { decision: "approved" } });
  assert.equal(review.body.error.code, "INVALID_STATE");
  const image = await handle({ method: "POST",
    path: "/api/developer/mockup/checkout-screen/versions/1.0.0/image",
    actor: dev, body: { imageUrl: "https://example.com/shot.png" } });
  assert.equal(image.body.error.code, "FORBIDDEN_FIELD");
  assert.equal(s.getMockup(dev, "checkout-screen").versions[0].screenshot, null);
});

test("মন্তব্য সমাধান ও সরানোয় অন্যের হাত নেই", () => {
  const s = svc();
  s.createMockup(dev, spec());
  const c = s.addComment(reviewer, "checkout-screen", "1.0.0",
    { screenId: "checkout", body: "মন্তব্য" });
  assert.equal(code(() => s.resolveComment(member, "checkout-screen", "1.0.0", c.id)), "NOT_FOUND");
  const stranger = { tenantId: "t-1", actorId: "dev-7", role: "developer" };
  assert.equal(code(() => s.resolveComment(stranger, "checkout-screen", "1.0.0", c.id)), "FORBIDDEN");
  assert.equal(code(() => s.deleteComment(stranger, "checkout-screen", "1.0.0", c.id)), "FORBIDDEN");
  assert.equal(s.listComments(dev, "checkout-screen", "1.0.0").comments[0].body, "মন্তব্য");
});

test("লেখা বন্ধে তৈরি, জমা, অনুমোদন ও মন্তব্য আটকায়, নিরাপত্তার পথ চলে", () => {
  const s = svc();
  s.createMockup(dev, spec());
  s.submitForReview(dev, "checkout-screen", "1.0.0");
  const c = s.addComment(reviewer, "checkout-screen", "1.0.0",
    { screenId: "checkout", body: "মন্তব্য" });
  s.writesEnabled = false;
  assert.equal(code(() => s.createMockup(dev, spec({ slug: "another-one" }))), "MODULE_DISABLED");
  assert.equal(code(() => s.reviewMockup(reviewer, "checkout-screen", "1.0.0",
    { decision: "approved" })), "MODULE_DISABLED");
  assert.equal(code(() => s.addComment(reviewer, "checkout-screen", "1.0.0",
    { screenId: "checkout", body: "আরেকটি" })), "MODULE_DISABLED");
  assert.equal(s.deleteComment(reviewer, "checkout-screen", "1.0.0", c.id).deleted, true);
  const rejected = s.reviewMockup(reviewer, "checkout-screen", "1.0.0",
    { decision: "rejected", reason: "এখন নয়" });
  assert.equal(rejected.versions[0].status, "rejected");
  assert.equal(s.archiveMockup(admin, "checkout-screen").archived, true);
});

test("সীমা ছাড়ালে প্রত্যাখ্যান, কেটে ছোট করা হয় না", () => {
  const s = svc({ maxMockupsPerTenant: 1, maxCommentsPerVersion: 1 });
  s.createMockup(dev, spec());
  assert.equal(code(() => s.createMockup(dev, spec({ slug: "second-one" }))), "LIMIT_REACHED");
  s.addComment(reviewer, "checkout-screen", "1.0.0", { screenId: "checkout", body: "এক" });
  assert.equal(code(() => s.addComment(reviewer, "checkout-screen", "1.0.0",
    { screenId: "checkout", body: "দুই" })), "LIMIT_REACHED");
  assert.equal(code(() => s.addComment(reviewer, "checkout-screen", "1.0.0",
    { screenId: "checkout", body: "x".repeat(2001) })), "VALIDATION");
});

test("সদস্যের কাছে অনুমোদনহীন খসড়ার গেটেও অস্তিত্ব ফাঁস হয় না", () => {
  const s = svc();
  s.createMockup(dev, spec());
  assert.equal(code(() => s.gateCheck(member, { slug: "checkout-screen" })), "NOT_FOUND");
  assert.equal(code(() => s.gateCheck(dev, { slug: "checkout-screen" })), "MOCKUP_NOT_APPROVED");
});

test("অডিটে মন্তব্যের লেখা থাকে না", () => {
  const s = svc();
  approved(s);
  s.addComment(reviewer, "checkout-screen", "1.0.0",
    { screenId: "checkout", body: "গোপন মন্তব্য লেখা" });
  const audit = s.auditTrail(admin);
  assert.equal(JSON.stringify(audit).includes("গোপন মন্তব্য লেখা"), false);
  assert.equal(audit.auditChain, false);
});
