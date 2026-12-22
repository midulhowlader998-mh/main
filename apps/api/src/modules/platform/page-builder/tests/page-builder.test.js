// ধাপ ৮৬৬–৮৭০ QA: মূল প্রবাহের পরীক্ষা, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PageBuilderService, PAGE_ROLES, BLOCK_TYPES,
  AUDIENCE_CLASSES, ACCESS_CLASSES, PAGE_STATES, REVIEW_STATES,
  RESERVED_SLUGS } from "../service.js";
import { pageBuilderScreen } from "../screen.js";
import { createPageBuilderRoutes, PAGE_BUILDER_ROUTES }
  from "../routes.js";

const admin = { tenantId: "school-1", actorId: "ta-1", role: "tenant_admin" };
const editor = { tenantId: "school-1", actorId: "ed-1", role: "editor" };
const author = { tenantId: "school-1", actorId: "au-1", role: "author" };
const viewer = { tenantId: "school-1", actorId: "v-1", role: "viewer" };
const code = (fn, expected) => assert.throws(fn,
  (e) => e.code === expected);
const rejects = async (fn, expected) => assert.rejects(fn,
  (e) => e.code === expected);
const def = (over = {}) => ({
  slug: "about-us", titleBn: "আমাদের কথা", titleEn: "About us",
  audienceClass: "general", accessClass: "public", ...over });
const blocks = () => ([
  { blockId: "head-1", type: "heading", level: 1,
    textBn: "আমাদের কথা", textEn: "About us" },
  { blockId: "para-1", type: "paragraph",
    textBn: "আমরা একটি শিক্ষা প্রতিষ্ঠান।",
    textEn: "We are an education institution." },
]);
const publishPort = async ({ slug, version, contentHash }) => ({
  published: true, slug, version, contentHash,
  publicationRef: `pub:${slug}:${version}` });
const storagePort = async ({ tenantId, mediaRef }) => ({
  verified: true, tenantId, mediaRef, sizeBytes: 1024 });
const entitlementPort = async ({ slug }) => ({
  entitled: true, slug, entitlementRef: `ent:${slug}` });
function draft(svc, over = {}, blk = blocks()) {
  svc.createPage(author, def(over));
  if (blk) svc.saveBlocks(author, over.slug ?? "about-us",
    { blocks: blk });
}
async function published(svc, over = {}) {
  draft(svc, over);
  svc.submitPage(author, over.slug ?? "about-us", {});
  return svc.publishPage(editor, over.slug ?? "about-us", {});
}

test("গণনা বাঁধা: ভূমিকা ৪, খণ্ড-ধরন ৭, শ্রেণি ৪, প্রবেশ ৩, অবস্থা ৪+৩, পথ ১৫", () => {
  assert.equal(PAGE_ROLES.length, 4);
  assert.equal(BLOCK_TYPES.length, 7);
  assert.equal(AUDIENCE_CLASSES.length, 4);
  assert.equal(ACCESS_CLASSES.length, 3);
  assert.equal(PAGE_STATES.length, 4);
  assert.equal(REVIEW_STATES.length, 3);
  assert.equal(PAGE_BUILDER_ROUTES.length, 15);
  assert.ok(RESERVED_SLUGS.includes("admin"));
});

test("পুরো প্রবাহ: তৈরি, খণ্ড, মোবাইল-পূর্বদর্শন, জমা, প্রকাশ, দর্শকের পড়া", async () => {
  const svc = new PageBuilderService({ publishPort });
  const created = svc.createPage(author, def());
  assert.equal(created.status, "draft");
  assert.equal(created.currentVersion, 1);
  await rejects(() => svc.getPublished(viewer, "about-us"), "NOT_FOUND");
  const saved = svc.saveBlocks(author, "about-us", { blocks: blocks() });
  assert.equal(saved.currentVersion, 2);
  assert.equal(saved.blockCount, 2);
  const preview = svc.preview(author, "about-us",
    { viewport: "mobile" });
  assert.equal(preview.viewport, "mobile");
  assert.equal(preview.blocks.length, 2);
  code(() => svc.preview(viewer, "about-us", {}), "NOT_FOUND");
  svc.submitPage(author, "about-us", {});
  const pub = await svc.publishPage(editor, "about-us", {});
  assert.equal(pub.status, "published");
  assert.equal(pub.publishedVersion, 2);
  assert.ok(pub.publicationRef);
  const read = await svc.getPublished(viewer, "about-us");
  assert.equal(read.blocks.length, 2);
  assert.equal(read.publicVisible, true);
  const again = await svc.publishPage(editor, "about-us", {});
  assert.equal(again.alreadyPublished, true);
});

test("খসড়া ও প্রকাশিত আলাদা: খসড়া বদলালে দর্শক পুরোনো রূপই দেখে", async () => {
  const svc = new PageBuilderService({ publishPort });
  await published(svc);
  svc.saveBlocks(author, "about-us", { blocks: [
    { blockId: "head-1", type: "heading", level: 1,
      textBn: "নতুন শিরোনাম", textEn: "New heading" }] });
  const page = svc.getPage(author, "about-us");
  assert.equal(page.hasUnpublishedChanges, true);
  assert.equal(page.status, "published");
  const read = await svc.getPublished(viewer, "about-us");
  assert.equal(read.blocks[0].textBn, "আমাদের কথা");
  svc.submitPage(author, "about-us", {});
  await svc.publishPage(editor, "about-us", {});
  const reread = await svc.getPublished(viewer, "about-us");
  assert.equal(reread.blocks[0].textBn, "নতুন শিরোনাম");
  assert.equal(reread.blocks.length, 1);
});

test("প্রকাশ-পোর্ট অসংযুক্ত: publish_pending, দর্শকের কাছে অস্তিত্বহীন", async () => {
  const svc = new PageBuilderService();
  draft(svc);
  svc.submitPage(author, "about-us", {});
  const pub = await svc.publishPage(editor, "about-us", {});
  assert.equal(pub.status, "publish_pending");
  assert.equal(pub.publicationStatus, "pending_port_unbound");
  assert.equal(pub.publicationRef, null);
  assert.equal(pub.publishedVersion, null);
  await rejects(() => svc.getPublished(viewer, "about-us"), "NOT_FOUND");
  const stats = svc.stats(admin);
  assert.equal(stats.publishPending, 1);
  assert.equal(stats.published, 0);
  assert.equal(stats.customers, 0);
  assert.equal(stats.revenue, 0);
  assert.equal(stats.pilot, 0);
});

test("পোর্টের অস্বীকার, ব্যর্থতা ও অমিল — সব ক্ষেত্রে pending", async () => {
  for (const port of [
    async () => ({ published: false }),
    async () => { throw new Error("down"); },
    async () => ({ published: true, slug: "other-page",
      publicationRef: "pub:other" }),
    async () => ({ published: true }),
  ]) {
    const svc = new PageBuilderService({ publishPort: port });
    draft(svc);
    svc.submitPage(author, "about-us", {});
    const pub = await svc.publishPage(editor, "about-us", {});
    assert.equal(pub.status, "publish_pending");
    assert.equal(pub.publicationRef, null);
  }
});

test("ছবিসহ পৃষ্ঠা: storage পোর্ট অসংযুক্ত বা অন্য ভাড়াটের ফাইলে pending", async () => {
  const imageBlocks = [{ blockId: "img-1", type: "image",
    mediaRef: "media:hero-1", altBn: "প্রাঙ্গণের ছবি",
    altEn: "Campus photo", sizeBytes: 1024 }];
  const unbound = new PageBuilderService({ publishPort });
  draft(unbound, {}, imageBlocks);
  unbound.submitPage(author, "about-us", {});
  const pending = await unbound.publishPage(editor, "about-us", {});
  assert.equal(pending.publicationStatus, "pending_storage_unbound");
  const foreign = new PageBuilderService({ publishPort,
    storagePort: async ({ mediaRef }) => ({ verified: true,
      tenantId: "school-2", mediaRef, sizeBytes: 1024 }) });
  draft(foreign, {}, imageBlocks);
  foreign.submitPage(author, "about-us", {});
  const mismatch = await foreign.publishPage(editor, "about-us", {});
  assert.equal(mismatch.publicationStatus, "pending_storage_mismatch");
  const bound = new PageBuilderService({ publishPort, storagePort });
  draft(bound, {}, imageBlocks);
  bound.submitPage(author, "about-us", {});
  const ok = await bound.publishPage(editor, "about-us", {});
  assert.equal(ok.status, "published");
});

test("খালি পৃষ্ঠা প্রকাশ নয়; একই slug-এ ভিন্ন বিবরণ সংঘর্ষ, হুবহু দ্বৈতে একই ফল", async () => {
  const svc = new PageBuilderService({ publishPort });
  svc.createPage(author, def());
  code(() => svc.submitPage(author, "about-us", {}), "EMPTY_PAGE");
  const dup = svc.createPage(author, def());
  assert.equal(dup.alreadyExists, true);
  code(() => svc.createPage(author, def({ titleBn: "অন্য শিরোনাম" })),
    "SLUG_EXISTS");
  code(() => svc.createPage(editor, def()), "SLUG_EXISTS");
  code(() => svc.createPage(author, def({ slug: "admin" })),
    "SLUG_RESERVED");
  code(() => svc.createPage(author, def({ slug: "About Us" })),
    "VALIDATION");
});

test("অতিবড় ছবি ও ভাঙা খণ্ড সার্ভারেই আটকায়, অর্ধেক লেখা হয় না", () => {
  const svc = new PageBuilderService();
  svc.createPage(author, def());
  code(() => svc.saveBlocks(author, "about-us", { blocks: [
    { blockId: "img-1", type: "image", mediaRef: "media:big-1",
      altBn: "বড় ছবি", altEn: "Big image",
      sizeBytes: 6 * 1024 * 1024 }] }), "IMAGE_TOO_LARGE");
  code(() => svc.saveBlocks(author, "about-us", { blocks: [
    { blockId: "x-1", type: "script", textBn: "ক", textEn: "a" }] }),
  "VALIDATION");
  code(() => svc.saveBlocks(author, "about-us", { blocks: [
    { blockId: "p-1", type: "paragraph", textBn: "লেখা",
      textEn: "Text", html: "<b>x</b>" }] }), "FORBIDDEN_FIELD");
  assert.equal(svc.getPage(author, "about-us").blockCount, 0);
  assert.equal(svc.getPage(author, "about-us").currentVersion, 1);
});

test("আগের সংস্করণে ফেরা নতুন সংস্করণ; ভাঙা সংস্করণে ফেরা নয়", async () => {
  const svc = new PageBuilderService({ publishPort });
  draft(svc);
  svc.saveBlocks(author, "about-us", { blocks: [
    { blockId: "head-1", type: "heading", level: 2,
      textBn: "দ্বিতীয় রূপ", textEn: "Second form" }] });
  const back = svc.rollback(author, "about-us", { version: 2 });
  assert.equal(back.blocks.length, 2);
  assert.equal(back.currentVersion, 4);
  assert.equal(back.versions.length, 4);
  code(() => svc.rollback(author, "about-us", { version: 99 }),
    "NOT_FOUND");
  // ছবিসহ সংস্করণের পর শ্রেণি শিশু-নির্দেশিতে কড়া হলে সেই
  // সংস্করণ এখন নিষিদ্ধ — ফেরা আটকায়, বর্তমান খসড়া অক্ষত।
  const svc2 = new PageBuilderService({ publishPort, storagePort });
  draft(svc2, {}, [{ blockId: "img-1", type: "image",
    mediaRef: "media:hero-1", altBn: "ছবি", altEn: "Photo",
    sizeBytes: 1024 }]);
  svc2.saveBlocks(author, "about-us", { blocks: blocks() });
  svc2.tightenPage(editor, "about-us", {
    audienceClass: "child_directed", accessClass: "members",
    safeguardingNoteBn: "শিশুদের জন্য নিরাপদ পৃষ্ঠা, যোগাযোগের তথ্য নেই।",
    safeguardingNoteEn: "A safe page for children, no contact details." });
  code(() => svc2.rollback(author, "about-us", { version: 2 }),
    "BROKEN_VERSION");
  assert.equal(svc2.getPage(author, "about-us").blocks[0].type,
    "heading");
});

test("শিশু সুরক্ষা শ্রেণি: public নয়, নোট ছাড়া নয়, ছবি নয়; প্রাপ্তবয়স্ক শুধু entitled", () => {
  const svc = new PageBuilderService();
  const note = {
    safeguardingNoteBn: "শিশুদের জন্য নিরাপদ পৃষ্ঠা, যোগাযোগের তথ্য নেই।",
    safeguardingNoteEn: "A safe page for children, no contact details." };
  code(() => svc.createPage(author, def({
    audienceClass: "child_directed", accessClass: "public", ...note })),
  "CHILD_SAFETY");
  code(() => svc.createPage(author, def({
    audienceClass: "child_directed", accessClass: "members" })),
  "CHILD_SAFETY");
  code(() => svc.createPage(author, def({
    audienceClass: "teen", accessClass: "public" })), "CHILD_SAFETY");
  code(() => svc.createPage(author, def({
    audienceClass: "adult_only", accessClass: "members" })),
  "CHILD_SAFETY");
  svc.createPage(author, def({ audienceClass: "child_directed",
    accessClass: "members", ...note }));
  code(() => svc.saveBlocks(author, "about-us", { blocks: [
    { blockId: "img-1", type: "image", mediaRef: "media:kid-1",
      altBn: "ছবি", altEn: "Photo", sizeBytes: 100 }] }),
  "CHILD_SAFETY");
});

test("entitled পৃষ্ঠা: পোর্ট অসংযুক্ত থাকলে খণ্ড আটকানো, বাঁধা থাকলে পড়া যায়", async () => {
  const over = { audienceClass: "adult_only", accessClass: "entitled" };
  const unbound = new PageBuilderService({ publishPort });
  await published(unbound, over);
  const withheld = await unbound.getPublished(viewer, "about-us");
  assert.equal(withheld.blocks, null);
  assert.equal(withheld.blocksWithheld, true);
  assert.equal(withheld.entitlementStatus, "pending_port_unbound");
  const bound = new PageBuilderService({ publishPort, entitlementPort });
  await published(bound, over);
  const read = await bound.getPublished(viewer, "about-us");
  assert.equal(read.blocks.length, 2);
  assert.equal(read.entitlementStatus, "entitled");
});

test("নিজের পৃষ্ঠা নিজে প্রকাশ নয়; পর্যালোচনা ছাড়া প্রকাশ নয়; পরিবর্তন-চাওয়া চলে", async () => {
  const svc = new PageBuilderService({ publishPort });
  svc.createPage(editor, def());
  svc.saveBlocks(editor, "about-us", { blocks: blocks() });
  await rejects(() => svc.publishPage(admin, "about-us", {}),
    "INVALID_STATE");
  svc.submitPage(editor, "about-us", {});
  await rejects(() => svc.publishPage(editor, "about-us", {}),
    "SELF_PUBLISH");
  const changes = svc.requestChanges(admin, "about-us",
    { reason: "শিরোনাম আরও স্পষ্ট করুন" });
  assert.equal(changes.reviewStatus, "changes_requested");
  svc.submitPage(editor, "about-us", {});
  const pub = await svc.publishPage(admin, "about-us", {});
  assert.equal(pub.status, "published");
});

test("প্রত্যাহারে দর্শকের কাছে অস্তিত্বহীন, ব্যবস্থাপকের কাছে ইতিহাস অক্ষত", async () => {
  const svc = new PageBuilderService({ publishPort });
  await published(svc);
  const withdrawn = svc.withdrawPage(editor, "about-us",
    { reason: "তথ্য হালনাগাদ বাকি" });
  assert.equal(withdrawn.status, "withdrawn");
  await rejects(() => svc.getPublished(viewer, "about-us"), "NOT_FOUND");
  assert.equal(svc.getPage(editor, "about-us").versions.length, 2);
  assert.equal(typeof svc.deletePage, "undefined");
});

test("বন্ধ অবস্থা ও কিল-সুইচ: লেখা আটকায়, প্রত্যাহার ও কড়া করা চলে", async () => {
  const svc = new PageBuilderService({ publishPort,
    writesEnabled: false });
  code(() => svc.createPage(author, def()), "MODULE_DISABLED");
  const live = new PageBuilderService({ publishPort });
  await published(live);
  live.writesEnabled = false;
  code(() => live.saveBlocks(author, "about-us",
    { blocks: blocks() }), "MODULE_DISABLED");
  await rejects(() => live.publishPage(editor, "about-us", {}),
    "MODULE_DISABLED");
  const tight = live.tightenPage(editor, "about-us",
    { accessClass: "members" });
  assert.equal(tight.accessClass, "members");
  code(() => live.tightenPage(editor, "about-us",
    { accessClass: "public" }), "LOOSENING_FORBIDDEN");
  const withdrawn = live.withdrawPage(editor, "about-us",
    { reason: "বন্ধ অবস্থায়ও প্রত্যাহার" });
  assert.equal(withdrawn.status, "withdrawn");
  const killed = new PageBuilderService({ publishPort,
    killSwitch: { isEnabled: (flag) => flag !== "page_builder" } });
  code(() => killed.createPage(author, def()), "MODULE_DISABLED");
  const broken = new PageBuilderService({
    killSwitch: { isEnabled: () => { throw new Error("x"); } } });
  code(() => broken.createPage(author, def()), "MODULE_DISABLED");
});

test("পর্দা: একটিমাত্র ভাষা-বদল, মোবাইল-প্রথম, pending-এর সৎ লেবেল দুই ভাষায়", async () => {
  const svc = new PageBuilderService();
  draft(svc);
  svc.submitPage(author, "about-us", {});
  await svc.publishPage(editor, "about-us", {});
  for (const locale of ["bn", "en"]) {
    const screen = pageBuilderScreen(svc.screenData(editor), locale);
    assert.equal(screen.languageToggle.count, 1);
    assert.equal(screen.layout, "mobile_first_cards");
    assert.equal(screen.minTouchTargetPx, 44);
    assert.equal(screen.live, false);
    assert.equal(screen.auditChain, false);
    assert.equal(screen.status, "publish_pending");
    assert.ok(screen.statusLabel.length > 0);
    assert.ok(screen.publishPortLabel.length > 0);
    assert.ok(screen.storagePortLabel.length > 0);
    assert.equal(screen.blockCards.length, 2);
  }
  const empty = pageBuilderScreen(
    new PageBuilderService().screenData(viewer), "bn");
  assert.equal(empty.state, "empty");
  assert.ok(empty.emptyLabel.length > 0);
});

test("পথ-কারখানা HTTP আকারে পুরো প্রবাহ; ভুল পদ্ধতিতে ৪০৫, অজানা পথে ৪০৪", async () => {
  const svc = new PageBuilderService({ publishPort });
  const handle = createPageBuilderRoutes(svc);
  const base = "/api/platform/page-builder";
  const created = await handle({ method: "POST", path: `${base}/pages`,
    actor: author, body: def() });
  assert.equal(created.status, 201);
  const saved = await handle({ method: "PUT",
    path: `${base}/pages/about-us/blocks`, actor: author,
    body: { blocks: blocks() } });
  assert.equal(saved.status, 200);
  await handle({ method: "POST", path: `${base}/pages/about-us/submit`,
    actor: author, body: {} });
  const pub = await handle({ method: "POST",
    path: `${base}/pages/about-us/publish`, actor: editor, body: {} });
  assert.equal(pub.body.status, "published");
  const read = await handle({ method: "GET",
    path: `${base}/published/about-us`, actor: viewer });
  assert.equal(read.body.blocks.length, 2);
  const wrong = await handle({ method: "DELETE",
    path: `${base}/pages`, actor: admin });
  assert.equal(wrong.status, 405);
  const unknown = await handle({ method: "GET", path: "/nope",
    actor: admin });
  assert.equal(unknown.status, 404);
  assert.ok(unknown.body.error.messages.bn.length > 0);
  assert.ok(unknown.body.error.messages.en.length > 0);
});

test("মাইগ্রেশন পাঠে যাচাই: ৫ টেবিলে RLS ও down, তারিখ/সময় কলাম নেই", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_page_builder.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_page_builder.down.sql", import.meta.url),
  "utf8");
  for (const table of ["page_builder_pages", "page_builder_blocks",
    "page_builder_versions", "page_builder_publications",
    "page_builder_audit"]) {
    assert.match(sql, new RegExp(`CREATE TABLE ${table}`));
    assert.match(sql, new RegExp(
      `ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`));
    assert.match(down, new RegExp(`DROP TABLE IF EXISTS ${table}`));
  }
  assert.doesNotMatch(sql,
    /\b(timestamp|timestamptz|date|time|created_at|updated_at)\b/i);
  assert.match(sql, /NOT applied to any live database/);
  assert.match(sql, /published_by <> author_id/);
});
