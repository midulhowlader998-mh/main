import { test } from "node:test";
import assert from "node:assert/strict";
import { MiniAppStructureService } from "../service.js";
import { validateMiniAppManifest, miniAppFingerprint } from "../manifest.js";
import { miniAppScreen } from "../screen.js";
import { createMiniAppStructureRoutes, MINI_APP_STRUCTURE_ROUTES } from "../routes.js";
import { ERROR_TEXT } from "../errors.js";

const dev = { tenantId: "t-dev", actorId: "dev-1", role: "mini_app_developer" };
const dev2 = { tenantId: "t-dev2", actorId: "dev-2", role: "mini_app_developer" };
const user = { tenantId: "t-school", actorId: "user-1", role: "tenant_user" };
const mate = { tenantId: "t-dev", actorId: "mate-1", role: "tenant_user" };
const reviewer = { tenantId: "t-ops", actorId: "rev-1", role: "reviewer" };
const admin = { tenantId: "t-ops", actorId: "root-1", role: "super_admin" };

const manifest = (over = {}) => ({
  slug: "notice-board", nameBn: "নোটিশ বোর্ড", nameEn: "Notice Board",
  version: "1.0.0", visibility: "public",
  originalWorkAttestation: true,
  sourceDeclaration: "নিজের হাতে নতুন করে পৃষ্ঠা ও উপাদান সাজিয়ে তৈরি করা হয়েছে।",
  license: "proprietary", entryPageId: "home",
  pages: [
    { id: "home", titleBn: "প্রথম পৃষ্ঠা", componentIds: ["title", "notice", "open-btn"] },
    { id: "detail", titleBn: "বিবরণ", componentIds: ["body", "items"] },
  ],
  components: [
    { id: "title", type: "heading", labelBn: "নোটিশ" },
    { id: "notice", type: "card", labelBn: "আজকের নোটিশ", bindingId: "saved" },
    { id: "open-btn", type: "button", labelBn: "খুলুন", actionId: "open" },
    { id: "body", type: "text", labelBn: "বিবরণ লেখা" },
    { id: "items", type: "list", bindingId: "catalog" },
  ],
  actions: [
    { id: "open", type: "navigate", targetPageId: "detail" },
    { id: "reload", type: "refresh_binding", bindingId: "saved" },
  ],
  dataBindings: [
    { id: "saved", source: "app_storage", mode: "read" },
    { id: "catalog", source: "catalog_items", mode: "read" },
  ],
  ...over,
});
// ভিন্ন কাঠামো (বাড়তি বিভাজক) — আঙুলছাপ আলাদা হবে।
const distinct = (over = {}) => {
  const m = manifest(over);
  m.components.push({ id: "sep", type: "divider" });
  m.pages[0].componentIds.push("sep");
  return m;
};
function published(s, over = {}, actor = dev) {
  const m = manifest(over);
  s.createDraft(actor, m);
  s.submit(actor, m.slug, m.version);
  s.review(reviewer, m.slug, m.version, { decision: "approved" });
  s.publish(actor, m.slug, m.version);
  return m;
}
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };
const acode = async (fn) => { try { await fn(); } catch (e) { return e.code; } return null; };

test("মূল প্রবাহ: খসড়া থেকে জমা, অনুমোদন, প্রকাশ — অবস্থা ক্রমে বদলায়", () => {
  const s = new MiniAppStructureService();
  const m = manifest();
  assert.equal(s.createDraft(dev, m).versions[0].status, "draft");
  assert.equal(s.submit(dev, m.slug, m.version).versions[0].status, "submitted");
  assert.equal(s.review(reviewer, m.slug, m.version, { decision: "approved" })
    .versions[0].status, "approved");
  const pub = s.publish(dev, m.slug, m.version);
  assert.equal(pub.versions[0].status, "published");
  assert.equal(pub.currentPublished, "1.0.0");
  assert.equal(s.get(user, m.slug).versions[0].status, "published");
});

test("খসড়া বদলানো যায়, জমার পর বদল নয় — নতুন সংস্করণ লাগে", () => {
  const s = new MiniAppStructureService();
  const m = manifest();
  s.createDraft(dev, m);
  const changed = manifest({ nameBn: "নতুন নাম" });
  assert.equal(s.updateDraft(dev, m.slug, m.version, changed).versions[0].nameBn, "নতুন নাম");
  s.submit(dev, m.slug, m.version);
  assert.equal(code(() => s.updateDraft(dev, m.slug, m.version, changed)), "INVALID_STATE");
  const v2 = distinct({ version: "2.0.0" });
  s.createVersionDraft(dev, m.slug, v2);
  assert.equal(code(() => s.createVersionDraft(dev, m.slug, manifest({ version: "1.5.0" }))),
    "VERSION_NOT_NEWER");
  assert.equal(code(() => s.createVersionDraft(dev, m.slug, manifest({ version: "2.0.0" }))),
    "VERSION_IMMUTABLE");
});

test("গেট এড়ানো যায় না: অনুমোদন ছাড়া প্রকাশ নয়, নিজের পর্যালোচনা নয়", () => {
  const s = new MiniAppStructureService();
  const m = manifest();
  s.createDraft(dev, m);
  assert.equal(code(() => s.publish(dev, m.slug, m.version)), "INVALID_STATE");
  s.submit(dev, m.slug, m.version);
  assert.equal(code(() => s.publish(dev, m.slug, m.version)), "INVALID_STATE");
  const selfReviewer = { tenantId: "t-dev", actorId: "dev-1", role: "reviewer" };
  assert.equal(code(() => s.review(selfReviewer, m.slug, m.version, { decision: "approved" })),
    "SELF_REVIEW");
  assert.equal(code(() => s.review(reviewer, m.slug, m.version, { decision: "rejected" })),
    "REASON_REQUIRED");
  assert.equal(s.review(reviewer, m.slug, m.version,
    { decision: "rejected", note: "বিবরণ অসম্পূর্ণ" }).versions[0].status, "rejected");
});

test("রানটাইম অযুক্ত: প্রকাশিত অ্যাপ চালু সৎ ৫০৩, ভুয়া চলছে নয়", async () => {
  const s = new MiniAppStructureService();
  const m = published(s);
  let err;
  try { await s.launch(user, m.slug); } catch (e) { err = e; }
  assert.equal(err.code, "RUNTIME_UNBOUND");
  assert.equal(err.status, 503);
  assert.equal(s.stats(admin).launches, 1);
  assert.equal(s.list(user).runtimeBound, false);
});

test("রানটাইম যুক্ত হলে চালু হয়, দ্বৈত অনুরোধ একবারই পোর্টে যায়", async () => {
  let calls = 0;
  const s = new MiniAppStructureService({
    runtimePort: { launch: async (req) => { calls += 1;
      assert.equal(req.tenantId, "t-school");
      assert.equal(req.entryPageId, "home");
      return { sessionId: "sess-1" }; } },
  });
  const m = published(s);
  const a = await s.launch(user, m.slug, { idempotencyKey: "k1" });
  const b = await s.launch(user, m.slug, { idempotencyKey: "k1" });
  assert.equal(a.state, "launched");
  assert.deepEqual(a, b);
  assert.equal(calls, 1);
  const other = distinct({ slug: "onno-board" });
  s.createDraft(dev, other);
  s.submit(dev, other.slug, other.version);
  s.review(reviewer, other.slug, other.version, { decision: "approved" });
  s.publish(dev, other.slug, other.version);
  assert.equal(await acode(() => s.launch(user, other.slug,
    { idempotencyKey: "k1" })), "IDEMPOTENCY_CONFLICT");
});

test("রানটাইম ব্যর্থ বা অধিবেশনহীন উত্তরে সৎ ত্রুটি, ভিতরের বিবরণ ফাঁস নয়", async () => {
  const boom = new MiniAppStructureService({
    runtimePort: { launch: async () => { throw new Error("secret-internal-detail"); } },
  });
  const m = published(boom);
  let err;
  try { await boom.launch(user, m.slug); } catch (e) { err = e; }
  assert.equal(err.code, "RUNTIME_FAILED");
  assert.ok(!err.message.includes("secret-internal-detail"));
  const empty = new MiniAppStructureService({
    runtimePort: { launch: async () => ({}) },
  });
  published(empty);
  assert.equal(await acode(() => empty.launch(user, m.slug)), "RUNTIME_FAILED");
});

test("অপ্রকাশিত চালু নয়, প্রত্যাহারের পর চালু নয়, কারণ বাধ্যতামূলক", async () => {
  const s = new MiniAppStructureService({
    runtimePort: { launch: async () => ({ sessionId: "sess-1" }) },
  });
  const m = manifest();
  s.createDraft(dev, m);
  assert.equal(await acode(() => s.launch(dev, m.slug)), "NOT_PUBLISHED");
  s.submit(dev, m.slug, m.version);
  s.review(reviewer, m.slug, m.version, { decision: "approved" });
  s.publish(dev, m.slug, m.version);
  assert.equal((await s.launch(user, m.slug)).state, "launched");
  assert.equal(code(() => s.yank(dev, m.slug, m.version, {})), "REASON_REQUIRED");
  s.yank(dev, m.slug, m.version, { reason: "নিরাপত্তা সমস্যা" });
  assert.equal(await acode(() => s.launch(user, m.slug)), "MINI_APP_YANKED");
});

test("ব্যক্তিগত অ্যাপ: একই গেট, শুধু মালিক-ভাড়াটে দেখে ও চালু করে", async () => {
  const s = new MiniAppStructureService({
    runtimePort: { launch: async () => ({ sessionId: "sess-1" }) },
  });
  const m = manifest({ slug: "amar-note", visibility: "private" });
  s.createDraft(dev, m);
  assert.equal(code(() => s.publish(dev, m.slug, m.version)), "INVALID_STATE");
  s.submit(dev, m.slug, m.version);
  s.review(reviewer, m.slug, m.version, { decision: "approved" });
  s.publish(dev, m.slug, m.version);
  assert.equal(code(() => s.get(user, m.slug)), "NOT_FOUND");
  assert.equal(await acode(() => s.launch(user, m.slug)), "NOT_FOUND");
  assert.equal(await acode(() => s.launch(reviewer, m.slug)), "NOT_FOUND");
  assert.equal(s.get(mate, m.slug).slug, m.slug);
  assert.equal((await s.launch(mate, m.slug)).state, "launched");
  assert.equal(s.list(user).total, 0);
});

test("নকল-সন্দেহ: নাম/আইডি বদলেও হুবহু কাঠামো আটকে যায়, ছাড়ে এগোয়", () => {
  const s = new MiniAppStructureService();
  published(s);
  const copy = manifest({ slug: "notice-copy", nameBn: "অন্য নাম", nameEn: "Other" });
  copy.pages = [
    { id: "main", componentIds: ["aa", "bb", "cc"] },
    { id: "more", componentIds: ["dd", "ee"] },
  ];
  copy.entryPageId = "main";
  copy.components = [
    { id: "aa", type: "heading", labelBn: "শিরোনাম" },
    { id: "bb", type: "card", bindingId: "xx" },
    { id: "cc", type: "button", actionId: "go" },
    { id: "dd", type: "text" },
    { id: "ee", type: "list", bindingId: "yy" },
  ];
  copy.actions = [
    { id: "go", type: "navigate", targetPageId: "more" },
    { id: "again", type: "refresh_binding", bindingId: "xx" },
  ];
  copy.dataBindings = [
    { id: "xx", source: "app_storage", mode: "read" },
    { id: "yy", source: "catalog_items", mode: "read" },
  ];
  assert.equal(miniAppFingerprint(copy), miniAppFingerprint(manifest()));
  s.createDraft(dev2, copy);
  const submitted = s.submit(dev2, copy.slug, copy.version);
  assert.equal(submitted.versions[0].copyHold, true);
  assert.equal(submitted.versions[0].copySuspectOf, "notice-board");
  assert.equal(code(() => s.review(reviewer, copy.slug, copy.version,
    { decision: "approved" })), "COPY_REVIEW_REQUIRED");
  assert.equal(code(() => s.clearCopyHold(reviewer, copy.slug, copy.version, {})),
    "REASON_REQUIRED");
  s.clearCopyHold(reviewer, copy.slug, copy.version,
    { note: "নিজের কাজ বলে যাচাই হয়েছে" });
  assert.equal(s.review(reviewer, copy.slug, copy.version,
    { decision: "approved" }).versions[0].status, "approved");
});

test("ভিন্ন কাঠামো আটকায় না; নিজের অ্যাপের মিলও আটকায় না", () => {
  const s = new MiniAppStructureService();
  published(s);
  const other = distinct({ slug: "onno-app" });
  s.createDraft(dev2, other);
  assert.equal(s.submit(dev2, other.slug, other.version).versions[0].copyHold, false);
  const mine = manifest({ slug: "amar-dwitiyo" });
  s.createDraft(dev, mine);
  assert.equal(s.submit(dev, mine.slug, mine.version).versions[0].copyHold, false);
});

test("ম্যানিফেস্ট যাচাই: অজানা চাবি, ভাঙা ইশারা, অজানা ধরন প্রত্যাখ্যাত", () => {
  assert.equal(validateMiniAppManifest(manifest()).ok, true);
  assert.equal(validateMiniAppManifest(manifest({ extra: 1 })).ok, false);
  const broken = manifest();
  broken.pages[0].componentIds = ["nai"];
  assert.equal(validateMiniAppManifest(broken).ok, false);
  const badType = manifest();
  badType.components[0].type = "iframe";
  assert.equal(validateMiniAppManifest(badType).ok, false);
  const badBinding = manifest();
  badBinding.dataBindings[0] = { id: "saved", source: "other_tenant_data", mode: "read" };
  assert.equal(validateMiniAppManifest(badBinding).ok, false);
  const writeCatalog = manifest();
  writeCatalog.dataBindings[1] = { id: "catalog", source: "catalog_items", mode: "write_own" };
  assert.equal(validateMiniAppManifest(writeCatalog).ok, false);
  assert.equal(validateMiniAppManifest(manifest({ entryPageId: "nai" })).ok, false);
});

test("মৌলিকতার ঘোষণা ছাড়া খসড়াই তৈরি হয় না", () => {
  const s = new MiniAppStructureService();
  assert.equal(code(() => s.createDraft(dev,
    manifest({ originalWorkAttestation: false }))), "ORIGINALITY_REQUIRED");
  assert.equal(code(() => s.createDraft(dev,
    manifest({ sourceDeclaration: "ছোট" }))), "ORIGINALITY_REQUIRED");
  assert.equal(s.list(dev).total, 0);
});

test("পর্দা: বাংলা/ইংরেজি, একটি নিয়ন্ত্রণ, সৎ খালি ও রানটাইম-অযুক্ত লেখা", () => {
  const s = new MiniAppStructureService();
  const emptyBn = miniAppScreen(s.list(user), "bn");
  assert.equal(emptyBn.state, "empty");
  assert.ok(emptyBn.emptyLabel.includes("কোনো মিনি-অ্যাপ নেই"));
  assert.equal(emptyBn.languageToggle.count, 1);
  assert.ok(emptyBn.runtimeNote.includes("যুক্ত নয়"));
  published(s);
  const bn = miniAppScreen(s.list(user), "bn");
  const en = miniAppScreen(s.list(user), "en");
  assert.equal(bn.cards[0].statusLabel, "প্রকাশিত");
  assert.equal(en.cards[0].statusLabel, "Published");
  assert.equal(bn.cards[0].canLaunch, false);
  assert.equal(bn.layout, "mobile_first_cards");
});

test("রুট: পুরো প্রবাহ কারখানা দিয়ে, অন্য ভাড়াটের ব্যক্তিগত অ্যাপ ৪০৪", async () => {
  const s = new MiniAppStructureService();
  const handle = createMiniAppStructureRoutes(s);
  const m = manifest({ slug: "route-app", visibility: "private" });
  assert.equal((await handle({ method: "POST", path: "/api/developer/mini-apps",
    actor: dev, body: m })).status, 201);
  await handle({ method: "POST",
    path: "/api/developer/mini-apps/route-app/versions/1.0.0/submit", actor: dev });
  await handle({ method: "POST",
    path: "/api/developer/mini-apps/route-app/versions/1.0.0/review",
    actor: reviewer, body: { decision: "approved" } });
  await handle({ method: "POST",
    path: "/api/developer/mini-apps/route-app/versions/1.0.0/publish", actor: dev });
  const launch = await handle({ method: "POST", path: "/api/mini-apps/route-app/launch",
    actor: mate });
  assert.equal(launch.status, 503);
  assert.equal(launch.body.error.code, "RUNTIME_UNBOUND");
  assert.ok(launch.body.error.messages.bn.length > 0);
  const other = await handle({ method: "GET", path: "/api/mini-apps/route-app", actor: user });
  assert.equal(other.status, 404);
  assert.equal(other.body.error.code, "NOT_FOUND");
  assert.ok(MINI_APP_STRUCTURE_ROUTES.length >= 12);
});

test("লেখা বন্ধ থাকলে জমা/প্রকাশ বন্ধ, প্রত্যাহার তবু চলে", () => {
  const s = new MiniAppStructureService();
  const m = published(s);
  s.setWrites(admin, { enabled: false });
  assert.equal(code(() => s.createDraft(dev, distinct({ slug: "notun-app" }))),
    "MODULE_DISABLED");
  assert.equal(s.yank(admin, m.slug, m.version, { reason: "জরুরি বন্ধ" })
    .versions[0].status, "yanked");
});

test("সব ত্রুটি-কোডের বাংলা ও ইংরেজি বার্তা; পরিসংখ্যানে শূন্য সৎভাবে", () => {
  for (const [c, text] of Object.entries(ERROR_TEXT)) {
    assert.ok(text.bn.length > 0, c);
    assert.ok(text.en.length > 0, c);
  }
  const s = new MiniAppStructureService();
  published(s);
  const stats = s.stats(admin);
  assert.equal(stats.customers, 0);
  assert.equal(stats.revenue, 0);
  assert.equal(stats.pilot, 0);
  assert.equal(stats.byStatus.published, 1);
});
