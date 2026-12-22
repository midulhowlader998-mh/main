import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  MockupService, CHANGE_KINDS, COMPONENT_TYPES, MOCKUP_ROUTES,
  validateMockupSpec, diffSpecs, createMockupRoutes,
  mockupListScreen, mockupDetailScreen,
} from "../index.js";

const dev = { tenantId: "t-1", actorId: "dev-1", role: "developer" };
const dev2 = { tenantId: "t-1", actorId: "dev-2", role: "developer" };
const member = { tenantId: "t-1", actorId: "mem-1", role: "member" };
const reviewer = { tenantId: "t-1", actorId: "rev-1", role: "reviewer" };
const admin = { tenantId: "t-1", actorId: "adm-1", role: "super_admin" };
let seq = 0;
const svc = (opts = {}) => new MockupService({
  now: () => "t", idGen: () => `id-${++seq}`, ...opts,
});
const spec = (over = {}) => ({
  slug: "checkout-screen", version: "1.0.0",
  titleBn: "পরিশোধ পর্দা", titleEn: "Checkout screen",
  purposeBn: "কোডের আগে বিন্যাস অনুমোদন", purposeEn: "Approve layout before code",
  changeKind: "new_screen", targetKey: "shop/checkout",
  screens: [{
    id: "checkout", titleBn: "পরিশোধ", titleEn: "Checkout",
    viewports: [
      { kind: "mobile", widthPx: 360, mobileStack: true },
      { kind: "desktop", widthPx: 1280 },
    ],
    states: ["ready", "empty", "loading", "error"],
    components: [
      { id: "head", type: "header", labelBn: "শিরোনাম", labelEn: "Heading" },
      { id: "pay", type: "button", labelBn: "পরিশোধ করুন", labelEn: "Pay now", touchTargetPx: 48 },
      { id: "empty", type: "empty_state", labelBn: "ঝুড়ি খালি", labelEn: "Basket is empty" },
    ],
  }],
  ...over,
});
function approved(s, over = {}, actor = dev) {
  const m = spec(over);
  s.createMockup(actor, m);
  s.submitForReview(actor, m.slug, m.version);
  s.reviewMockup(reviewer, m.slug, m.version, { decision: "approved" });
  return m;
}
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };
const acode = async (p) => { try { await p; } catch (e) { return e.code; } return null; };

test("মানদণ্ড, উপাদান, পথ ও ভূমিকা গণনায় বাঁধা", () => {
  assert.equal(CHANGE_KINDS.length, 5);
  assert.equal(CHANGE_KINDS.filter((c) => c.mockupRequired).length, 4);
  assert.equal(COMPONENT_TYPES.length, 21);
  assert.equal(MOCKUP_ROUTES.length, 19);
  assert.equal(new Set(MOCKUP_ROUTES).size, 19);
  const s = svc();
  const c = s.criteria(member);
  assert.deepEqual(c.requiredViewports, ["mobile", "desktop"]);
  assert.deepEqual(c.requiredStates, ["ready", "empty", "loading", "error"]);
  assert.equal(c.imagePort, "unbound_pending");
  assert.equal(c.screenshotAvailable, false);
});

test("ভালো ঘোষণা পাস করে, অনুলিপি বদলালে ভিতরেরটা বদলায় না", () => {
  assert.equal(validateMockupSpec(spec()).ok, true);
  const s = svc();
  const view = s.createMockup(dev, spec());
  assert.equal(view.versions[0].status, "draft");
  assert.equal(view.gateAllowed, false);
  view.versions[0].screens[0].id = "changed";
  assert.equal(s.getMockup(dev, "checkout-screen").versions[0].screens[0].id, "checkout");
});

test("মোবাইল বা ডেস্কটপ রূপ, চার অবস্থা বা দুই ভাষার লেবেল ছাড়া জমা হয় না", () => {
  const s = svc();
  const noDesktop = spec(); noDesktop.screens[0].viewports = [{ kind: "mobile", widthPx: 360, mobileStack: true }];
  assert.equal(code(() => s.createMockup(dev, noDesktop)), "INVALID_SPEC");
  const noStack = spec(); noStack.screens[0].viewports[0].mobileStack = false;
  assert.equal(code(() => s.createMockup(dev, noStack)), "INVALID_SPEC");
  const noError = spec(); noError.screens[0].states = ["ready", "empty", "loading"];
  assert.equal(code(() => s.createMockup(dev, noError)), "INVALID_SPEC");
  const noBn = spec(); delete noBn.screens[0].components[0].labelBn;
  assert.equal(code(() => s.createMockup(dev, noBn)), "INVALID_SPEC");
  const noTitleEn = spec(); delete noTitleEn.titleEn;
  assert.equal(code(() => s.createMockup(dev, noTitleEn)), "INVALID_SPEC");
  assert.equal(s.listMockups(dev).total, 0);
});

test("ছোট স্পর্শ-লক্ষ্য ও অজানা উপাদান প্রত্যাখ্যান", () => {
  const s = svc();
  const small = spec(); small.screens[0].components[1].touchTargetPx = 32;
  assert.equal(code(() => s.createMockup(dev, small)), "INVALID_SPEC");
  const unknown = spec(); unknown.screens[0].components[0].type = "canvas_game";
  assert.equal(code(() => s.createMockup(dev, unknown)), "INVALID_SPEC");
});

test("স্ক্রিপ্ট, ছবি, বাইরের ঠিকানা ও ভুয়া সাফল্যের দাবি প্রত্যাখ্যান", () => {
  const s = svc();
  assert.equal(code(() => s.createMockup(dev, spec({ script: "x" }))), "DECLARATIVE_ONLY");
  assert.equal(code(() => s.createMockup(dev, spec({ screenshot: "shot.png" }))), "FORBIDDEN_FIELD");
  const nestedShot = spec(); nestedShot.screens[0].components[0].screenshot = "shot.png";
  assert.equal(code(() => s.createMockup(dev, nestedShot)), "DECLARATIVE_ONLY");
  const withUrl = spec(); withUrl.screens[0].components[0].labelEn = "see https://example.com";
  assert.equal(code(() => s.createMockup(dev, withUrl)), "DECLARATIVE_ONLY");
  const fake = spec(); fake.screens[0].components[0].sampleEn = "payment successful for everyone";
  assert.equal(code(() => s.createMockup(dev, fake)), "DECLARATIVE_ONLY");
  assert.equal(code(() => s.createMockup(dev, spec({ surprise: 1 }))), "INVALID_SPEC");
  assert.equal(s.listMockups(dev).total, 0);
});

test("অনুমোদন ছাড়া গেট বন্ধ, অনুমোদনের পর খোলে ও অনুমোদনকারী লেখা থাকে", () => {
  const s = svc();
  assert.equal(code(() => s.gateCheck(dev, { targetKey: "shop/checkout" })), "MOCKUP_NOT_APPROVED");
  s.createMockup(dev, spec());
  assert.equal(code(() => s.gateCheck(dev, { slug: "checkout-screen" })), "MOCKUP_NOT_APPROVED");
  s.submitForReview(dev, "checkout-screen", "1.0.0");
  assert.equal(code(() => s.gateCheck(dev, { slug: "checkout-screen" })), "MOCKUP_NOT_APPROVED");
  s.reviewMockup(reviewer, "checkout-screen", "1.0.0", { decision: "approved" });
  const gate = s.gateCheck(dev, { targetKey: "shop/checkout" });
  assert.equal(gate.allowed, true);
  assert.equal(gate.approvedVersion, "1.0.0");
  assert.equal(gate.approvedBy, "rev-1");
  assert.equal(gate.screenshot, null);
  assert.equal(gate.isScreenshot, false);
});

test("নিজের অনুমোদন নয়, কারণ ছাড়া প্রত্যাখ্যান নয়, প্রত্যাখ্যাত আবার জমা চলে", () => {
  const s = svc();
  s.createMockup(dev, spec());
  s.submitForReview(dev, "checkout-screen", "1.0.0");
  const selfReviewer = { tenantId: "t-1", actorId: "dev-1", role: "reviewer" };
  assert.equal(code(() => s.reviewMockup(selfReviewer, "checkout-screen", "1.0.0",
    { decision: "approved" })), "SELF_REVIEW");
  assert.equal(code(() => s.reviewMockup(reviewer, "checkout-screen", "1.0.0",
    { decision: "rejected" })), "REASON_REQUIRED");
  const rejected = s.reviewMockup(reviewer, "checkout-screen", "1.0.0",
    { decision: "rejected", reason: "মোবাইলে বোতাম নিচে সরান" });
  assert.equal(rejected.versions[0].status, "rejected");
  assert.equal(rejected.versions[0].review.reason, "মোবাইলে বোতাম নিচে সরান");
  s.submitForReview(dev, "checkout-screen", "1.0.0");
  assert.equal(s.getMockup(dev, "checkout-screen").versions[0].status, "in_review");
});

test("মন্তব্য পর্দা ও উপাদানে আটকানো, অসমাধান থাকলে অনুমোদন বন্ধ", () => {
  const s = svc();
  s.createMockup(dev, spec());
  s.submitForReview(dev, "checkout-screen", "1.0.0");
  const c = s.addComment(reviewer, "checkout-screen", "1.0.0",
    { screenId: "checkout", componentId: "pay", body: "বোতামটি আরও বড় করুন" });
  assert.equal(c.resolved, false);
  assert.equal(code(() => s.addComment(reviewer, "checkout-screen", "1.0.0",
    { screenId: "nope", body: "x" })), "VALIDATION");
  assert.equal(code(() => s.addComment(reviewer, "checkout-screen", "1.0.0",
    { screenId: "checkout", componentId: "nope", body: "x" })), "VALIDATION");
  assert.equal(code(() => s.reviewMockup(reviewer, "checkout-screen", "1.0.0",
    { decision: "approved" })), "COMMENTS_UNRESOLVED");
  s.resolveComment(dev, "checkout-screen", "1.0.0", c.id);
  const ok = s.reviewMockup(reviewer, "checkout-screen", "1.0.0", { decision: "approved" });
  assert.equal(ok.versions[0].status, "approved");
  assert.equal(s.listComments(dev, "checkout-screen", "1.0.0").unresolved, 0);
});

test("মন্তব্য সরালে লেখা মুছে যায় কিন্তু ইতিহাস থাকে", () => {
  const s = svc();
  s.createMockup(dev, spec());
  const c = s.addComment(reviewer, "checkout-screen", "1.0.0",
    { screenId: "checkout", body: "গোপন মন্তব্য" });
  const removed = s.deleteComment(reviewer, "checkout-screen", "1.0.0", c.id);
  assert.equal(removed.deleted, true);
  assert.equal(removed.body, null);
  const list = s.listComments(dev, "checkout-screen", "1.0.0");
  assert.equal(list.total, 1);
  assert.equal(list.comments[0].body, null);
  assert.equal(JSON.stringify(list).includes("গোপন মন্তব্য"), false);
});

test("অনুমোদনের পর নতুন সংস্করণ এলে গেট আবার বন্ধ, নতুন অনুমোদনে খোলে", () => {
  const s = svc();
  approved(s);
  assert.equal(s.gateCheck(dev, { slug: "checkout-screen" }).allowed, true);
  s.addVersion(dev, "checkout-screen", spec({ version: "2.0.0" }));
  assert.equal(code(() => s.gateCheck(dev, { slug: "checkout-screen" })), "REQUIREMENTS_CHANGED");
  s.submitForReview(dev, "checkout-screen", "2.0.0");
  s.reviewMockup(reviewer, "checkout-screen", "2.0.0", { decision: "approved" });
  const view = s.getMockup(dev, "checkout-screen");
  assert.equal(view.versions[0].status, "superseded");
  assert.equal(view.approvedVersion, "2.0.0");
  assert.equal(s.gateCheck(dev, { slug: "checkout-screen" }).approvedVersion, "2.0.0");
});

test("সংস্করণ অপরিবর্তনীয় ও ঊর্ধ্বক্রমী, লক্ষ্য বদলানো যায় না", () => {
  const s = svc();
  s.createMockup(dev, spec());
  assert.equal(code(() => s.addVersion(dev, "checkout-screen", spec())), "VERSION_IMMUTABLE");
  s.addVersion(dev, "checkout-screen", spec({ version: "2.0.0" }));
  assert.equal(code(() => s.addVersion(dev, "checkout-screen",
    spec({ version: "1.5.0" }))), "VERSION_NOT_NEWER");
  assert.equal(code(() => s.addVersion(dev, "checkout-screen",
    spec({ version: "3.0.0", targetKey: "shop/cart" }))), "INVALID_SPEC");
  assert.equal(code(() => s.addVersion(dev2, "checkout-screen",
    spec({ version: "3.0.0" }))), "NOT_FOUND");
});

test("একই লক্ষ্যের দুই খসড়ায় নতুন অনুমোদনে আগেরটি প্রতিস্থাপিত", () => {
  const s = svc();
  approved(s);
  approved(s, { slug: "checkout-alt" }, dev2);
  assert.equal(s.getMockup(dev, "checkout-screen").versions[0].status, "superseded");
  const gate = s.gateCheck(dev, { targetKey: "shop/checkout" });
  assert.equal(gate.slug, "checkout-alt");
  assert.equal(code(() => s.gateCheck(dev, { slug: "checkout-screen" })), "MOCKUP_NOT_APPROVED");
});

test("দুই সংস্করণের তুলনা ঘোষণার পার্থক্য মাত্র, ছবি নয়", () => {
  const s = svc();
  s.createMockup(dev, spec());
  const v2 = spec({ version: "2.0.0", titleBn: "নতুন পরিশোধ পর্দা" });
  v2.screens[0].components.push(
    { id: "note", type: "text", labelBn: "নোট", labelEn: "Note" });
  s.addVersion(dev, "checkout-screen", v2);
  const diff = s.compareVersions(dev, "checkout-screen", "1.0.0", "2.0.0");
  assert.equal(diff.titleChanged, true);
  assert.deepEqual(diff.screensChanged[0].componentsAdded, ["note"]);
  assert.equal(diff.isScreenshot, false);
  assert.equal(diffSpecs(spec(), spec()).screensChanged.length, 0);
});

test("ছবির পোর্ট অসংযুক্ত: সৎ ৫০৩, কিছু সংরক্ষণ হয় না, ভুয়া ছবি নয়", async () => {
  const s = svc();
  approved(s);
  let err;
  try { await s.attachImage(dev, "checkout-screen", "1.0.0", {}); } catch (e) { err = e; }
  assert.equal(err.code, "IMAGE_PORT_UNBOUND");
  assert.equal(err.status, 503);
  assert.equal(err.details.screenshot, null);
  const view = s.getMockup(dev, "checkout-screen");
  assert.equal(view.versions[0].screenshot, null);
  assert.equal(view.versions[0].screenshotState, "unbound_pending");
  assert.equal(view.versions[0].isScreenshot, false);
  assert.equal(s.stats(admin).screenshotsStored, 0);
  assert.equal(s.stats(admin).imagePort, "unbound_pending");
});

test("পোর্ট যুক্ত হলেও ছাপ না মিললে ছবি বসে না, মিললে বসে", async () => {
  const wrong = svc({ imagePort: async () => ({ stored: true, fingerprint: "x", imageRef: "img-1" }) });
  approved(wrong);
  assert.equal(await acode(wrong.attachImage(dev, "checkout-screen", "1.0.0", {})),
    "IMAGE_PORT_UNBOUND");
  assert.equal(wrong.getMockup(dev, "checkout-screen").versions[0].screenshot, null);
  let seen;
  const right = svc({ imagePort: async (req) => {
    seen = req;
    return { stored: true, fingerprint: req.fingerprint, imageRef: "img-1" };
  } });
  approved(right);
  const attached = await right.attachImage(dev, "checkout-screen", "1.0.0", {});
  assert.equal(attached.screenshot, "img-1");
  assert.equal(seen.slug, "checkout-screen");
});

test("সদস্য শুধু অনুমোদিত দেখেন, খসড়া দেখেন না", () => {
  const s = svc();
  s.createMockup(dev, spec());
  assert.equal(s.listMockups(member).total, 0);
  assert.equal(code(() => s.getMockup(member, "checkout-screen")), "NOT_FOUND");
  s.submitForReview(dev, "checkout-screen", "1.0.0");
  s.reviewMockup(reviewer, "checkout-screen", "1.0.0", { decision: "approved" });
  assert.equal(s.listMockups(member).total, 1);
  const c = s.addComment(member, "checkout-screen", "1.0.0",
    { screenId: "checkout", body: "ভালো হয়েছে" });
  assert.equal(c.role, "member");
});

test("সংরক্ষণাগারে গেলে গেট বন্ধ, নতুন সংস্করণও নয়", () => {
  const s = svc();
  approved(s);
  const view = s.archiveMockup(dev, "checkout-screen");
  assert.equal(view.archived, true);
  assert.equal(view.gateAllowed, false);
  assert.equal(code(() => s.gateCheck(dev, { slug: "checkout-screen" })), "MOCKUP_NOT_APPROVED");
  assert.equal(code(() => s.addVersion(dev, "checkout-screen",
    spec({ version: "2.0.0" }))), "INVALID_STATE");
});

test("একই অনুরোধ-চাবিতে একই ফল, ভিন্ন তথ্যে সংঘর্ষ", () => {
  const s = svc();
  const first = s.createMockup(dev, { ...spec(), idempotencyKey: "k-1" });
  const again = s.createMockup(dev, { ...spec(), idempotencyKey: "k-1" });
  assert.deepEqual(again, first);
  assert.equal(s.listMockups(dev).total, 1);
  assert.equal(code(() => s.createMockup(dev,
    { ...spec({ titleBn: "অন্য শিরোনাম" }), idempotencyKey: "k-1" })),
  "IDEMPOTENCY_CONFLICT");
  assert.equal(code(() => s.createMockup(dev, spec())), "DUPLICATE_SLUG");
});

test("পর্দা: সৎ খালি, একটিমাত্র ভাষা-বদল, গেট ও ছবির সৎ অবস্থা", () => {
  const empty = mockupListScreen({ mockups: [], total: 0 }, "bn");
  assert.equal(empty.state, "empty");
  assert.equal(empty.languageToggle.count, 1);
  assert.equal(empty.layout, "mobile_first_cards");
  const s = svc();
  s.createMockup(dev, spec());
  const bn = mockupListScreen(s.listMockups(dev), "bn");
  assert.equal(bn.cards[0].gateAllowed, false);
  assert.ok(bn.cards[0].gateLabel.includes("যাবে না"));
  assert.equal(bn.cards[0].screenshot, null);
  assert.ok(bn.cards[0].screenshotLabel.includes("নেই"));
  const en = mockupDetailScreen(s.getMockup(dev, "checkout-screen"), "en");
  assert.equal(en.screens[0].title, "Checkout");
  assert.deepEqual(en.screens[0].viewports, ["mobile", "desktop"]);
  assert.equal(en.languageToggle.count, 1);
});

test("পথ-কারখানা HTTP আকারে পুরো প্রবাহ, ভুল পদ্ধতিতে ৪০৫ অজানায় ৪০৪", async () => {
  const s = svc();
  const handle = createMockupRoutes(s);
  const created = await handle({ method: "POST", path: "/api/developer/mockup", actor: dev, body: spec() });
  assert.equal(created.status, 201);
  const gateBefore = await handle({ method: "POST", path: "/api/developer/mockup/gate-check",
    actor: dev, body: { slug: "checkout-screen" } });
  assert.equal(gateBefore.status, 409);
  assert.equal(gateBefore.body.error.code, "MOCKUP_NOT_APPROVED");
  assert.ok(gateBefore.body.error.messages.bn.length > 0);
  await handle({ method: "POST", path: "/api/developer/mockup/checkout-screen/versions/1.0.0/submit", actor: dev });
  const reviewed = await handle({ method: "POST",
    path: "/api/developer/mockup/checkout-screen/versions/1.0.0/review",
    actor: reviewer, body: { decision: "approved" } });
  assert.equal(reviewed.status, 200);
  const gateAfter = await handle({ method: "POST", path: "/api/developer/mockup/gate-check",
    actor: dev, body: { slug: "checkout-screen" } });
  assert.equal(gateAfter.body.allowed, true);
  const image = await handle({ method: "POST",
    path: "/api/developer/mockup/checkout-screen/versions/1.0.0/image", actor: dev, body: {} });
  assert.equal(image.status, 503);
  assert.equal(image.body.error.code, "IMAGE_PORT_UNBOUND");
  const screen = await handle({ method: "GET", path: "/api/developer/mockup/screen",
    actor: dev, query: { locale: "en" } });
  assert.equal(screen.body.screen.cards[0].gateAllowed, true);
  assert.equal((await handle({ method: "PUT", path: "/api/developer/mockup", actor: dev })).status, 405);
  assert.equal((await handle({ method: "GET", path: "/api/other", actor: dev })).status, 404);
});

test("মাইগ্রেশন পাঠে যাচাই: ৫ টেবিলে বাধ্যতামূলক সারি-নিরাপত্তা ও down", () => {
  const sql = readFileSync(new URL("../migrations/0001_mockup.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL("../migrations/0001_mockup.down.sql", import.meta.url), "utf8");
  for (const t of ["mockup_mockups", "mockup_versions", "mockup_comments",
    "mockup_approvals", "mockup_audit"]) {
    assert.ok(sql.includes(`CREATE TABLE ${t}`), t);
    assert.ok(sql.includes(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`), t);
    assert.ok(down.includes(`DROP TABLE IF EXISTS ${t}`), t);
  }
  assert.ok(sql.includes("NOT applied"));
  assert.ok(sql.includes("is_screenshot = false"));
  assert.ok(sql.includes("screenshot_ref IS NULL"));
  assert.ok(sql.includes("reviewer_id <> author_id"));
  assert.equal(/image_url|raw_html|script_url/.test(sql), false);
});

test("পরিসংখ্যানে গ্রাহক ০, আয় ০, পাইলট ০ ও পোর্টের সৎ অবস্থা", () => {
  const s = svc();
  approved(s);
  const stats = s.stats(admin);
  assert.equal(stats.mockups, 1);
  assert.equal(stats.approvedVersions, 1);
  assert.equal(stats.customers, 0);
  assert.equal(stats.revenueMinor, 0);
  assert.equal(stats.pilotSites, 0);
  assert.equal(stats.auditChain, false);
});
