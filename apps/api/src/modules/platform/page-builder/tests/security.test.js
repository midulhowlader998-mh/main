// ধাপ ৮৭০ Security যাচাই: আক্রমণ-পরীক্ষা, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { PageBuilderService } from "../service.js";
import { createPageBuilderRoutes } from "../routes.js";
import { errorMessages } from "../errors.js";

const admin = { tenantId: "school-1", actorId: "ta-1", role: "tenant_admin" };
const editor = { tenantId: "school-1", actorId: "ed-1", role: "editor" };
const author = { tenantId: "school-1", actorId: "au-1", role: "author" };
const author2 = { tenantId: "school-1", actorId: "au-2", role: "author" };
const viewer = { tenantId: "school-1", actorId: "v-1", role: "viewer" };
const otherAdmin = { tenantId: "school-2", actorId: "ta-9", role: "tenant_admin" };
const otherViewer = { tenantId: "school-2", actorId: "v-9", role: "viewer" };
const code = (fn, expected) => assert.throws(fn,
  (e) => e.code === expected);
const rejects = async (fn, expected) => assert.rejects(fn,
  (e) => e.code === expected);
const def = (over = {}) => ({
  slug: "about-us", titleBn: "আমাদের কথা", titleEn: "About us",
  audienceClass: "general", accessClass: "public", ...over });
const blocks = () => ([
  { blockId: "para-1", type: "paragraph",
    textBn: "গোপন খসড়া লেখা", textEn: "Secret draft text" }]);
const publishPort = async ({ slug, version, contentHash }) => ({
  published: true, slug, version, contentHash,
  publicationRef: `pub:${slug}:${version}` });
function draft(svc) {
  svc.createPage(author, def());
  svc.saveBlocks(author, "about-us", { blocks: blocks() });
}
async function published(svc) {
  draft(svc);
  svc.submitPage(author, "about-us", {});
  await svc.publishPage(editor, "about-us", {});
}

test("কর্মী ভূমিকা grant-সহ সব পথে denied", async () => {
  const svc = new PageBuilderService({ publishPort });
  await published(svc);
  for (const role of ["staff", "super_admin", "qa", "verifier",
    "support", "platform_admin"]) {
    const staff = { tenantId: "school-1", actorId: "s-1", role,
      staffGrant: true };
    code(() => svc.createPage(staff, def({ slug: "other-page" })),
      "FORBIDDEN");
    code(() => svc.listPages(staff), "FORBIDDEN");
    code(() => svc.getPage(staff, "about-us"), "FORBIDDEN");
    code(() => svc.auditTrail(staff), "FORBIDDEN");
    code(() => svc.stats(staff), "FORBIDDEN");
    await rejects(() => svc.getPublished(staff, "about-us"),
      "FORBIDDEN");
  }
  const grantedViewer = { ...viewer, staffGrant: true };
  code(() => svc.createPage(grantedViewer, def({ slug: "x-page" })),
    "FORBIDDEN");
});

test("অন্য ভাড়াটের পৃষ্ঠা সব পথে NOT_FOUND, তালিকায় আসে না", async () => {
  const svc = new PageBuilderService({ publishPort });
  await published(svc);
  code(() => svc.getPage(otherAdmin, "about-us"), "NOT_FOUND");
  code(() => svc.saveBlocks(otherAdmin, "about-us",
    { blocks: blocks() }), "NOT_FOUND");
  code(() => svc.preview(otherAdmin, "about-us", {}), "NOT_FOUND");
  code(() => svc.withdrawPage(otherAdmin, "about-us",
    { reason: "অন্যের পৃষ্ঠা" }), "NOT_FOUND");
  code(() => svc.tightenPage(otherAdmin, "about-us",
    { accessClass: "members" }), "NOT_FOUND");
  await rejects(() => svc.publishPage(otherAdmin, "about-us", {}),
    "NOT_FOUND");
  await rejects(() => svc.getPublished(otherViewer, "about-us"),
    "NOT_FOUND");
  assert.equal(svc.listPages(otherAdmin).total, 0);
  // অন্য ভাড়াটে একই slug-এ নিজের পৃষ্ঠা বানাতে পারে, প্রথমটি অক্ষত।
  svc.createPage(otherAdmin, def());
  assert.equal(svc.getPage(admin, "about-us").status, "published");
});

test("অন্য লেখক ও দর্শকের কাছে খসড়া অস্তিত্বহীন, slug অনুমানেও নয়", async () => {
  const svc = new PageBuilderService({ publishPort });
  draft(svc);
  for (const actor of [author2, viewer]) {
    code(() => svc.getPage(actor, "about-us"), "NOT_FOUND");
    code(() => svc.preview(actor, "about-us", {}), "NOT_FOUND");
    await rejects(() => svc.getPublished(actor, "about-us"),
      "NOT_FOUND");
  }
  code(() => svc.saveBlocks(author2, "about-us", { blocks: blocks() }),
    "NOT_FOUND");
  code(() => svc.rollback(author2, "about-us", { version: 1 }),
    "NOT_FOUND");
  assert.equal(svc.listPages(viewer).total, 0);
  assert.equal(svc.listPages(author2).total, 0);
});

test("দেহে দাবি ঢোকানো যায় না: ভূমিকা, অবস্থা, প্রকাশ, দর্শক-সংখ্যা", () => {
  const svc = new PageBuilderService({ publishPort });
  for (const field of ["tenantId", "actorId", "role", "staffGrant",
    "status", "published", "publicVisible", "publicationRef",
    "publishedVersion", "authorId", "viewCount", "visitorCount",
    "auditChain", "killSwitch", "publishPortBound"]) {
    code(() => svc.createPage(author, { ...def(), [field]: true }),
      "FORBIDDEN_FIELD");
  }
  draft(svc);
  code(() => svc.saveBlocks(author, "about-us",
    { blocks: blocks(), published: true }), "FORBIDDEN_FIELD");
});

test("স্ক্রিপ্ট, HTML, বাইরের লিংক ও গোপন তথ্য খণ্ডে ঢোকে না", () => {
  const svc = new PageBuilderService({ publishPort });
  svc.createPage(author, def());
  const bad = [
    "<script>alert(1)</script>",
    "দেখুন https://evil.example/x",
    "যোগাযোগ www.evil.example",
    "password: hunter2",
    "api_key=abc123",
  ];
  for (const text of bad) {
    assert.throws(() => svc.saveBlocks(author, "about-us",
      { blocks: [{ blockId: "p-1", type: "paragraph",
        textBn: text, textEn: "Text" }] }),
    (e) => ["PLAIN_TEXT_ONLY", "SECRET_IN_CONTENT"].includes(e.code));
  }
  code(() => svc.saveBlocks(author, "about-us", { blocks: [
    { blockId: "img-1", type: "image",
      mediaRef: "https://evil.example/x.png", altBn: "ছবি",
      altEn: "Photo", sizeBytes: 100 }] }), "VALIDATION");
  code(() => svc.saveBlocks(author, "about-us", { blocks: [
    { blockId: "lnk-1", type: "internal_link",
      targetSlug: "no-such-page", labelBn: "যান", labelEn: "Go" }] }),
  "VALIDATION");
  assert.equal(svc.getPage(author, "about-us").blockCount, 0);
});

test("অভ্যন্তরীণ লিংক শুধু নিজের ভাড়াটের জীবন্ত পৃষ্ঠায়", () => {
  const svc = new PageBuilderService({ publishPort });
  svc.createPage(author, def({ slug: "target-page" }));
  svc.createPage(author, def());
  const saved = svc.saveBlocks(author, "about-us", { blocks: [
    { blockId: "lnk-1", type: "internal_link",
      targetSlug: "target-page", labelBn: "লক্ষ্য পৃষ্ঠা",
      labelEn: "Target page" }] });
  assert.equal(saved.blockCount, 1);
  code(() => svc.saveBlocks(author, "about-us", { blocks: [
    { blockId: "lnk-1", type: "internal_link",
      targetSlug: "about-us", labelBn: "নিজে", labelEn: "Self" }] }),
  "VALIDATION");
  svc.withdrawPage(editor, "target-page", { reason: "লক্ষ্য বন্ধ" });
  code(() => svc.submitPage(author, "about-us", {}), "VALIDATION");
});

test("শিথিলের পথ নেই: শ্রেণি ও প্রবেশাধিকার শুধু কড়া হয়", () => {
  const svc = new PageBuilderService({ publishPort });
  const note = {
    safeguardingNoteBn: "কিশোরদের জন্য নিরাপদ পৃষ্ঠা, যোগাযোগের তথ্য নেই।",
    safeguardingNoteEn: "A safe page for teens, no contact details." };
  svc.createPage(author, def({ audienceClass: "teen",
    accessClass: "members", ...note }));
  code(() => svc.tightenPage(editor, "about-us",
    { audienceClass: "general" }), "LOOSENING_FORBIDDEN");
  code(() => svc.tightenPage(editor, "about-us",
    { accessClass: "public" }), "LOOSENING_FORBIDDEN");
  const tight = svc.tightenPage(editor, "about-us",
    { accessClass: "entitled" });
  assert.equal(tight.accessClass, "entitled");
  assert.equal(typeof svc.loosenPage, "undefined");
});

test("পথ-স্তরে দাবি ঢোকানো ও ত্রুটিতে খসড়া ফাঁস হয় না", async () => {
  const svc = new PageBuilderService({ publishPort });
  draft(svc);
  const handle = createPageBuilderRoutes(svc);
  const base = "/api/platform/page-builder";
  const staff = await handle({ method: "GET",
    path: `${base}/pages/about-us`,
    actor: { tenantId: "school-1", actorId: "s-1",
      role: "super_admin", staffGrant: true } });
  assert.equal(staff.status, 403);
  const forged = await handle({ method: "POST", path: `${base}/pages`,
    actor: author,
    body: { ...def({ slug: "forged-page" }), tenantId: "school-2",
      published: true, viewCount: 9999 } });
  assert.equal(forged.status, 400);
  assert.equal(forged.body.error.code, "FORBIDDEN_FIELD");
  const other = await handle({ method: "GET",
    path: `${base}/published/about-us`, actor: otherViewer });
  assert.equal(other.status, 404);
  assert.doesNotMatch(JSON.stringify(other.body), /গোপন খসড়া/);
  for (const codeName of ["FORBIDDEN", "NOT_FOUND", "CHILD_SAFETY",
    "EMPTY_PAGE", "MODULE_DISABLED", "IMAGE_TOO_LARGE",
    "BROKEN_VERSION"]) {
    const messages = errorMessages(codeName);
    assert.ok(messages.bn.length > 0);
    assert.ok(messages.en.length > 0);
  }
});

test("ফেরত কপি বদলালে মূল রেকর্ড অক্ষত; বড় ইনপুট ও সীমা কার্যকর", async () => {
  const svc = new PageBuilderService({ publishPort,
    maxPagesPerTenant: 1 });
  draft(svc);
  const view = svc.getPage(author, "about-us");
  view.blocks[0].textBn = "বদলে দিলাম";
  view.titleBn = "বদলে দিলাম";
  assert.equal(svc.getPage(author, "about-us").blocks[0].textBn,
    "গোপন খসড়া লেখা");
  code(() => svc.createPage(author, def({ slug: "second-page" })),
    "LIMIT_REACHED");
  code(() => svc.saveBlocks(author, "about-us", { blocks: [
    { blockId: "p-1", type: "paragraph",
      textBn: "ক".repeat(5001), textEn: "Text" }] }), "VALIDATION");
  const many = Array.from({ length: 101 }, (_, i) => ({
    blockId: `d-${i}`, type: "divider" }));
  code(() => svc.saveBlocks(author, "about-us", { blocks: many }),
    "VALIDATION");
  const audit = svc.auditTrail(admin);
  assert.equal(audit.auditChain, false);
  assert.doesNotMatch(JSON.stringify(audit), /গোপন খসড়া/);
});
