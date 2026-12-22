// ধাপ ৮৯৫ Security: আক্রমণকারীর চোখে যাচাই, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { MagazineService } from "../service.js";
import { createMagazineRoutes } from "../routes.js";
import { ERROR_TEXT, errorMessages } from "../errors.js";

const admin = { tenantId: "mag-1", actorId: "ce-1", role: "tenant_admin" };
const editor = { tenantId: "mag-1", actorId: "ed-1", role: "editor" };
const editor2 = { tenantId: "mag-1", actorId: "ed-2", role: "editor" };
const author = { tenantId: "mag-1", actorId: "au-1", role: "author" };
const author2 = { tenantId: "mag-1", actorId: "au-2", role: "author" };
const member = { tenantId: "mag-1", actorId: "m-1", role: "member" };
const otherAdmin = { tenantId: "mag-2", actorId: "ce-9", role: "tenant_admin" };
const otherMember = { tenantId: "mag-2", actorId: "m-9", role: "member" };
const code = (fn, expected) => assert.throws(fn,
  (e) => e.code === expected);
const rejects = async (fn, expected) => assert.rejects(fn,
  (e) => e.code === expected);
const issue = (over = {}) => ({
  issueKey: "issue-12", issueNumber: 12,
  titleBn: "গোপন খসড়া সংখ্যা", titleEn: "Secret draft issue",
  coverRef: "cover:secret-12",
  coverAltBn: "গোপন প্রচ্ছদের বর্ণনা",
  coverAltEn: "Secret cover description", ...over });
const article = (over = {}) => ({
  articleKey: "river-story", sectionKey: "features",
  titleBn: "গোপন খসড়া লেখা", titleEn: "Secret draft article",
  summaryBn: "গোপন সারাংশ এখানে", summaryEn: "Secret summary here",
  bodyBn: "গোপন খসড়ার মূল লেখা এখানে বিস্তারিতভাবে আছে।",
  bodyEn: "The secret draft body is written here in detail.",
  originalWork: true, ...over });
const publishPort = async ({ issueKey, contentHash }) => ({
  published: true, issueKey, contentHash,
  publicationRef: `pub:${issueKey}` });
function seeded(svc) {
  svc.createIssue(admin, issue());
  svc.createSection(editor, "issue-12", {
    sectionKey: "features", titleBn: "বিশেষ লেখা",
    titleEn: "Features" });
  svc.createArticle(author, "issue-12", article());
}

test("দেহে পরিচয়, অবস্থা, প্রকাশ, অধিকার, পাঠক/বিক্রি বা ছাপা-বিতরণের দাবি ঢোকালে প্রত্যাখ্যান", () => {
  const svc = new MagazineService({ publishPort });
  for (const field of ["tenantId", "actorId", "role", "staffGrant",
    "status", "published", "publicVisible", "publicationRef",
    "approvedBy", "contentHash", "authorId", "entitled",
    "entitlementRef", "readerCount", "views", "salesCount",
    "copiesSold", "printRun", "distribution", "shippingAddress",
    "contactEmail", "contactPhone", "copiedFrom", "importedFrom",
    "sourceUrl", "onBehalfOf", "auditChain", "isAdmin",
    "publishedAt"])
    code(() => svc.createIssue(admin, { ...issue(), [field]: "x" }),
      "FORBIDDEN_FIELD");
  seeded(svc);
  for (const field of ["status", "authorId", "tenantId", "role",
    "publicationRef", "readerCount", "position"])
    code(() => svc.createArticle(author, "issue-12",
      article({ articleKey: "second-story", [field]: "x" })),
    "FORBIDDEN_FIELD");
  assert.equal(svc.listIssues(editor).issues[0].articleCount, 1);
});

test("কর্মী ভূমিকা staffGrant থাকলেও denied; সদস্যের grant-এও ক্ষমতা নয়", async () => {
  const svc = new MagazineService({ publishPort });
  seeded(svc);
  for (const role of ["staff", "super_admin", "qa", "verifier",
    "support", "platform_admin"]) {
    const staff = { tenantId: "mag-1", actorId: "s-1", role,
      staffGrant: true };
    code(() => svc.listIssues(staff), "FORBIDDEN");
    await rejects(() => svc.getIssue(staff, "issue-12"), "FORBIDDEN");
    code(() => svc.createIssue(staff, issue({
      issueKey: "issue-13", issueNumber: 13 })), "FORBIDDEN");
    code(() => svc.approveIssue(staff, "issue-12", {}), "FORBIDDEN");
    await rejects(() => svc.publishIssue(staff, "issue-12", {}),
      "FORBIDDEN");
    code(() => svc.withdrawIssue(staff, "issue-12",
      { reason: "কারণ লেখা হলো" }), "FORBIDDEN");
    code(() => svc.auditTrail(staff), "FORBIDDEN");
    code(() => svc.stats(staff), "FORBIDDEN");
  }
  const granted = { ...member, staffGrant: true };
  code(() => svc.createArticle(granted, "issue-12", article({
    articleKey: "second-story" })), "FORBIDDEN");
  code(() => svc.createIssue(granted, issue({
    issueKey: "issue-13", issueNumber: 13 })), "FORBIDDEN");
});

test("অন্য ভাড়াটের সংখ্যা, খসড়া ও লেখা সব পথে NOT_FOUND; তালিকায় আসে না", async () => {
  const svc = new MagazineService({ publishPort });
  seeded(svc);
  svc.submitIssue(editor, "issue-12", {});
  svc.approveIssue(editor2, "issue-12", {});
  await svc.publishIssue(editor2, "issue-12", {});
  assert.equal(svc.listIssues(otherAdmin).total, 0);
  assert.equal(svc.listIssues(otherMember).total, 0);
  await rejects(() => svc.getIssue(otherAdmin, "issue-12"),
    "NOT_FOUND");
  await rejects(() => svc.getArticle(otherMember, "issue-12",
    "river-story"), "NOT_FOUND");
  code(() => svc.updateIssue(otherAdmin, "issue-12",
    { titleBn: "দখল করা শিরোনাম" }), "NOT_FOUND");
  code(() => svc.createSection(otherAdmin, "issue-12", {
    sectionKey: "culture", titleBn: "সংস্কৃতি",
    titleEn: "Culture" }), "NOT_FOUND");
  code(() => svc.addCorrection(otherAdmin, "issue-12", {
    correctionBn: "ভুয়া সংশোধনী যোগের চেষ্টা করা হলো।",
    correctionEn: "Attempted fake correction.",
    reason: "দখলের চেষ্টা" }), "NOT_FOUND");
  code(() => svc.withdrawIssue(otherAdmin, "issue-12",
    { reason: "দখলের চেষ্টা করা হলো" }), "NOT_FOUND");
  assert.equal(svc.stats(otherAdmin).issues, 0);
  assert.equal(svc.auditTrail(otherAdmin).total, 0);
});

test("লেখক অন্যের লেখা বদলাতে, সরাতে বা অন্যের নামে ঢোকাতে পারে না; পাঠক কিছুই বানাতে পারে না", () => {
  const svc = new MagazineService({ publishPort });
  seeded(svc);
  code(() => svc.updateArticle(author2, "issue-12", "river-story",
    { titleBn: "বদলে দিলাম শিরোনাম", originalWork: true }),
    "NOT_FOUND");
  code(() => svc.removeArticle(author2, "issue-12", "river-story",
    {}), "NOT_FOUND");
  code(() => svc.createArticle(author2, "issue-12", article({
    articleKey: "on-behalf", authorId: "au-1" })), "FORBIDDEN_FIELD");
  code(() => svc.createArticle(member, "issue-12", article({
    articleKey: "member-story" })), "FORBIDDEN");
  code(() => svc.createIssue(author, issue({
    issueKey: "issue-13", issueNumber: 13 })), "FORBIDDEN");
  code(() => svc.reorderSections(author, "issue-12",
    { sectionKeys: ["features"] }), "FORBIDDEN");
  code(() => svc.addContributor(author, "issue-12", {
    contributorKey: "photo-one", nameBn: "রফিক হাসান",
    nameEn: "Rafiq Hasan", creditRole: "photographer",
    consentConfirmed: true }), "FORBIDDEN");
});

test("স্ক্রিপ্ট, HTML, বাইরের লিংক, গোপন তথ্য ও ভাঙা প্রচ্ছদ ঢোকে না", () => {
  const svc = new MagazineService({ publishPort });
  code(() => svc.createIssue(admin, issue({
    titleBn: "<script>alert(1)</script>" })), "PLAIN_TEXT_ONLY");
  code(() => svc.createIssue(admin, issue({
    coverRef: "https://example.com/cover.png" })), "VALIDATION");
  code(() => svc.createIssue(admin, issue({
    coverRef: "cover with spaces" })), "VALIDATION");
  svc.createIssue(admin, issue());
  svc.createSection(editor, "issue-12", {
    sectionKey: "features", titleBn: "বিশেষ লেখা",
    titleEn: "Features" });
  code(() => svc.createArticle(author, "issue-12", article({
    bodyBn: "বিস্তারিত জানতে https://example.com দেখুন সবাই।" })),
    "PLAIN_TEXT_ONLY");
  code(() => svc.createArticle(author, "issue-12", article({
    bodyEn: "The password: hunter2 is written in this body." })),
    "SECRET_IN_CONTENT");
  code(() => svc.addContributor(editor, "issue-12", {
    contributorKey: "photo-one",
    nameBn: "রফিক rafiq@example.com", nameEn: "Rafiq Hasan",
    creditRole: "photographer", consentConfirmed: true }),
    "CONTACT_NOT_ALLOWED");
});

test("পাঠকের উত্তরে ভেতরের তথ্য ফাঁস হয় না: লেখক-পরিচয়, সুরক্ষা-নোট, সংশোধনীর কারণ নয়", async () => {
  const svc = new MagazineService({ publishPort });
  seeded(svc);
  svc.addContributor(editor, "issue-12", {
    contributorKey: "photo-one", nameBn: "রফিক হাসান",
    nameEn: "Rafiq Hasan", creditRole: "photographer",
    articleKey: "river-story", consentConfirmed: true });
  svc.submitIssue(editor, "issue-12", {});
  svc.approveIssue(editor2, "issue-12", {});
  await svc.publishIssue(editor2, "issue-12", {});
  svc.addCorrection(editor, "issue-12", {
    articleKey: "river-story",
    correctionBn: "একটি তথ্য সংশোধন করা হলো এখানে।",
    correctionEn: "One fact is corrected here.",
    reason: "ভেতরের কারণ এখানে" });
  const read = await svc.getIssue(member, "issue-12");
  const text = JSON.stringify(read);
  assert.equal(text.includes("au-1"), false);
  assert.equal(text.includes("ce-1"), false);
  assert.equal(text.includes("ভেতরের কারণ"), false);
  assert.equal(read.contributors[0].nameBn, "রফিক হাসান");
  assert.equal("consentConfirmed" in read.contributors[0], false);
  assert.equal("revisions" in read, false);
});

test("খসড়ার শিরোনাম পাঠকের পর্দা বা ত্রুটি-বার্তায় ফাঁস হয় না", async () => {
  const svc = new MagazineService({ publishPort });
  seeded(svc);
  const handle = createMagazineRoutes(svc);
  const r = await handle({ method: "GET",
    path: "/api/platform/magazine/screen", actor: member,
    body: {}, query: {} });
  assert.equal(r.status, 200);
  assert.equal(JSON.stringify(r.body).includes("গোপন"), false);
  const denied = await handle({ method: "GET",
    path: "/api/platform/magazine/issues/issue-12", actor: member,
    body: {}, query: {} });
  assert.equal(denied.status, 404);
  assert.equal(JSON.stringify(denied.body).includes("গোপন"), false);
  const staff = await handle({ method: "GET",
    path: "/api/platform/magazine/issues",
    actor: { tenantId: "mag-1", actorId: "s-1", role: "staff",
      staffGrant: true }, body: {}, query: {} });
  assert.equal(staff.status, 403);
});

test("সব ত্রুটি-বার্তা বাংলা ও ইংরেজি দুই ভাষাতেই আছে", () => {
  const codes = Object.keys(ERROR_TEXT);
  assert.equal(codes.length >= 20, true);
  for (const c of codes) {
    const m = errorMessages(c);
    assert.equal(typeof m.bn, "string", c);
    assert.equal(m.bn.length > 0, true, c);
    assert.equal(typeof m.en, "string", c);
    assert.equal(m.en.length > 0, true, c);
  }
});

test("সীমা কার্যকর: সংখ্যা, বিভাগ, লেখা ও সংশোধনীর সীমা পেরোলে প্রত্যাখ্যান", async () => {
  const svc = new MagazineService({ publishPort,
    maxIssuesPerTenant: 1, maxSectionsPerIssue: 1,
    maxArticlesPerIssue: 1, maxCorrectionsPerIssue: 1 });
  seeded(svc);
  code(() => svc.createIssue(admin, issue({
    issueKey: "issue-13", issueNumber: 13 })), "LIMIT_REACHED");
  code(() => svc.createSection(editor, "issue-12", {
    sectionKey: "culture", titleBn: "সংস্কৃতি",
    titleEn: "Culture" }), "LIMIT_REACHED");
  code(() => svc.createArticle(author2, "issue-12", article({
    articleKey: "second-story",
    titleBn: "দ্বিতীয় লেখার শিরোনাম",
    titleEn: "Title of the second article",
    bodyBn: "দ্বিতীয় লেখার মূল অংশ এখানে বিস্তারিতভাবে আছে।",
    bodyEn: "The second article body is written here in detail." })),
    "LIMIT_REACHED");
  svc.submitIssue(editor, "issue-12", {});
  svc.approveIssue(editor2, "issue-12", {});
  await svc.publishIssue(editor2, "issue-12", {});
  svc.addCorrection(editor, "issue-12", {
    correctionBn: "প্রথম সংশোধনী যোগ করা হলো এখানে।",
    correctionEn: "The first correction is added here.",
    reason: "ভুল ধরা পড়েছে" });
  code(() => svc.addCorrection(editor, "issue-12", {
    correctionBn: "দ্বিতীয় সংশোধনী যোগের চেষ্টা করা হলো।",
    correctionEn: "Attempted second correction.",
    reason: "আবার ভুল" }), "LIMIT_REACHED");
});
