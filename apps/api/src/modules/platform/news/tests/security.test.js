// ধাপ ৮৯০ Security: আক্রমণকারীর চোখে যাচাই, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { NewsService } from "../service.js";
import { createNewsRoutes } from "../routes.js";
import { errorMessages } from "../errors.js";

const admin = { tenantId: "paper-1", actorId: "ce-1", role: "tenant_admin" };
const editor = { tenantId: "paper-1", actorId: "ed-1", role: "editor" };
const editor2 = { tenantId: "paper-1", actorId: "ed-2", role: "editor" };
const reporter = { tenantId: "paper-1", actorId: "rp-1", role: "reporter" };
const reporter2 = { tenantId: "paper-1", actorId: "rp-2", role: "reporter" };
const member = { tenantId: "paper-1", actorId: "m-1", role: "member" };
const otherAdmin = { tenantId: "paper-2", actorId: "ce-9", role: "tenant_admin" };
const otherMember = { tenantId: "paper-2", actorId: "m-9", role: "member" };
const code = (fn, expected) => assert.throws(fn,
  (e) => e.code === expected);
const rejects = async (fn, expected) => assert.rejects(fn,
  (e) => e.code === expected);
const section = (over = {}) => ({
  sectionKey: "national", titleBn: "জাতীয়", titleEn: "National",
  descriptionBn: "জাতীয় পর্যায়ের খবর",
  descriptionEn: "National news", ...over });
const article = (over = {}) => ({
  articleKey: "bridge-open", sectionKey: "national",
  headlineBn: "গোপন খসড়া শিরোনাম", headlineEn: "Secret draft headline",
  bodyBn: "গোপন খসড়ার মূল লেখা এখানে।",
  bodyEn: "Secret draft body here.",
  sources: [{ sourceKey: "doc-one", kind: "primary_document",
    labelBn: "সরকারি নথি", labelEn: "Official document",
    reference: "doc:secret-ref-1" }], ...over });
const publishPort = async ({ articleId, contentHash }) => ({
  published: true, articleId, contentHash,
  publicationRef: `pub:${articleId}` });
function seeded(svc) {
  svc.createSection(admin, section());
  svc.createArticle(reporter, article());
}

test("দেহে পরিচয়, অবস্থা, প্রকাশ, অনুমোদন বা পাঠক-সংখ্যার দাবি ঢোকালে প্রত্যাখ্যান", () => {
  const svc = new NewsService({ publishPort });
  for (const field of ["tenantId", "actorId", "role", "staffGrant",
    "status", "published", "publicVisible", "publicationRef",
    "approvedBy", "verifiedBy", "verification", "contentHash",
    "authorId", "reporterId", "readerCount", "views", "viewCount",
    "reach", "shares", "onBehalfOf", "auditChain", "isAdmin"])
    code(() => svc.createSection(admin, { ...section(), [field]: "x" }),
      "FORBIDDEN_FIELD");
  seeded(svc);
  for (const field of ["status", "authorId", "tenantId", "role",
    "publicationRef", "readerCount"])
    code(() => svc.createArticle(reporter,
      article({ articleKey: "second-story", [field]: "x" })),
    "FORBIDDEN_FIELD");
  assert.equal(svc.listArticles(editor).total, 1);
});

test("কর্মী ভূমিকা staffGrant থাকলেও denied; সদস্যের grant-এও ক্ষমতা নয়", async () => {
  const svc = new NewsService({ publishPort });
  seeded(svc);
  for (const role of ["staff", "super_admin", "qa", "verifier",
    "support", "platform_admin"]) {
    const staff = { tenantId: "paper-1", actorId: "s-1", role,
      staffGrant: true };
    code(() => svc.listSections(staff), "FORBIDDEN");
    code(() => svc.getSection(staff, "national"), "FORBIDDEN");
    code(() => svc.createSection(staff, section({
      sectionKey: "sports", titleBn: "খেলা", titleEn: "Sports" })),
    "FORBIDDEN");
    code(() => svc.getArticle(staff, "bridge-open"), "FORBIDDEN");
    code(() => svc.approveArticle(staff, "bridge-open", {}),
      "FORBIDDEN");
    await rejects(() => svc.publishArticle(staff, "bridge-open", {}),
      "FORBIDDEN");
    code(() => svc.auditTrail(staff), "FORBIDDEN");
    code(() => svc.stats(staff), "FORBIDDEN");
  }
  const granted = { ...member, staffGrant: true };
  code(() => svc.createArticle(granted,
    article({ articleKey: "second-story" })), "FORBIDDEN");
  code(() => svc.getArticle(granted, "bridge-open"), "NOT_FOUND");
});

test("ভূমিকার সীমা: পাঠক লিখতে পারে না, প্রতিবেদক বিভাগ/অনুমোদন পারে না, সম্পাদক বিভাগ পারে না", () => {
  const svc = new NewsService({ publishPort });
  seeded(svc);
  code(() => svc.createArticle(member,
    article({ articleKey: "second-story" })), "FORBIDDEN");
  code(() => svc.createSection(reporter, section({
    sectionKey: "sports", titleBn: "খেলা", titleEn: "Sports" })),
  "FORBIDDEN");
  code(() => svc.createSection(editor, section({
    sectionKey: "sports", titleBn: "খেলা", titleEn: "Sports" })),
  "FORBIDDEN");
  svc.submitArticle(reporter, "bridge-open", {});
  code(() => svc.verifySource(reporter2, "bridge-open",
    { sourceKey: "doc-one", outcome: "verified" }), "FORBIDDEN");
  code(() => svc.approveArticle(reporter, "bridge-open", {}),
    "FORBIDDEN");
  code(() => svc.addCorrection(reporter, "bridge-open", {
    correctionBn: "সংশোধনীর লেখা এখানে।",
    correctionEn: "Correction text here.", reason: "কারণ লেখা" }),
  "FORBIDDEN");
  code(() => svc.auditTrail(editor), "FORBIDDEN");
  code(() => svc.stats(editor), "FORBIDDEN");
});

test("অন্য ভাড়াটের বিভাগ, খসড়া ও সূত্র সব পথে NOT_FOUND; তালিকায় আসে না", async () => {
  const svc = new NewsService({ publishPort });
  seeded(svc);
  code(() => svc.getSection(otherAdmin, "national"), "NOT_FOUND");
  code(() => svc.getArticle(otherAdmin, "bridge-open"), "NOT_FOUND");
  code(() => svc.getArticle(otherMember, "bridge-open"), "NOT_FOUND");
  code(() => svc.updateArticle(otherAdmin, "bridge-open",
    { headlineBn: "দখল" }), "NOT_FOUND");
  code(() => svc.verifySource(otherAdmin, "bridge-open",
    { sourceKey: "doc-one", outcome: "verified" }), "NOT_FOUND");
  code(() => svc.approveArticle(otherAdmin, "bridge-open", {}),
    "NOT_FOUND");
  await rejects(() => svc.publishArticle(otherAdmin, "bridge-open", {}),
    "NOT_FOUND");
  code(() => svc.withdrawArticle(otherAdmin, "bridge-open",
    { reason: "অন্যের খবর তোলা" }), "NOT_FOUND");
  code(() => svc.retireSection(otherAdmin, "national",
    { reason: "অন্যের বিভাগ বন্ধ" }), "NOT_FOUND");
  assert.equal(svc.listSections(otherAdmin).total, 0);
  assert.equal(svc.listArticles(otherAdmin).total, 0);
  // অন্য ভাড়াটে একই চাবিতে নিজের বিভাগ/খবর বানাতে পারে, প্রথমটি অক্ষত।
  svc.createSection(otherAdmin, section());
  svc.createArticle({ ...otherAdmin, role: "reporter",
    actorId: "rp-9" }, article());
  assert.equal(svc.getArticle(editor, "bridge-open").headlineBn,
    "গোপন খসড়া শিরোনাম");
  assert.equal(svc.stats(admin).articles, 1);
});

test("অন্য প্রতিবেদকের খসড়া দেখা, বদলানো বা তোলা যায় না; পাঠকের কাছে খসড়া নেই", () => {
  const svc = new NewsService({ publishPort });
  seeded(svc);
  code(() => svc.getArticle(reporter2, "bridge-open"), "NOT_FOUND");
  code(() => svc.updateArticle(reporter2, "bridge-open",
    { headlineBn: "দখল করা শিরোনাম" }), "NOT_FOUND");
  code(() => svc.withdrawArticle(reporter2, "bridge-open",
    { reason: "অন্যের খসড়া তোলা" }), "NOT_FOUND");
  code(() => svc.getArticle(member, "bridge-open"), "NOT_FOUND");
  assert.equal(svc.listArticles(member).total, 0);
  assert.equal(svc.listArticles(reporter2).total, 0);
  // বিভাগের গণনায় পাঠকের কাছে খসড়ার সংখ্যা ফাঁস হয় না।
  const view = svc.getSection(member, "national");
  assert.equal(view.articleCount, 0);
  assert.deepEqual(view.articlesByStatus, { published: 0 });
});

test("সূত্রের ব্যক্তিগত তথ্য সংগ্রহ নয়; গোপন সূত্রের পরিচয়-সূত্র নয়; পাঠক ভেতরের চাবি দেখে না", async () => {
  const svc = new NewsService({ publishPort });
  svc.createSection(admin, section());
  for (const field of ["name", "phone", "email", "address", "contact",
    "verifiedBy", "verification"])
    code(() => svc.createArticle(reporter, article({
      sources: [{ sourceKey: "src-one", kind: "interview",
        labelBn: "সাক্ষাৎকার", labelEn: "Interview",
        reference: "interview:one", [field]: "x" }] })),
    "FORBIDDEN_FIELD");
  code(() => svc.createArticle(reporter, article({
    sources: [{ sourceKey: "src-one", kind: "confidential",
      labelBn: "গোপন সূত্র", labelEn: "Confidential source",
      reference: "person:secret-1" }] })), "FORBIDDEN_FIELD");
  svc.createArticle(reporter, article({
    sources: [{ sourceKey: "src-one", kind: "confidential",
      labelBn: "গোপন সূত্র", labelEn: "Confidential source" },
    { sourceKey: "doc-one", kind: "primary_document",
      labelBn: "সরকারি নথি", labelEn: "Official document",
      reference: "doc:secret-ref-1" }] }));
  svc.submitArticle(reporter, "bridge-open", {});
  svc.verifySource(editor, "bridge-open",
    { sourceKey: "src-one", outcome: "verified" });
  svc.verifySource(editor, "bridge-open",
    { sourceKey: "doc-one", outcome: "verified" });
  svc.approveArticle(editor, "bridge-open", {});
  await svc.publishArticle(editor, "bridge-open", {});
  const read = svc.getArticle(member, "bridge-open");
  const text = JSON.stringify(read);
  assert.doesNotMatch(text, /secret-ref-1|verifiedBy|verificationNote/);
  assert.equal(read.sources[0].labelBn, "গোপন সূত্র");
});

test("শেষ সম্পাদক নিজের সম্পাদনা অনুমোদন করতে পারে না; অন্য সম্পাদক পারে", async () => {
  const svc = new NewsService({ publishPort });
  seeded(svc);
  // সম্পাদক প্রতিবেদকের খসড়া বদলে দিলে তিনি আর যাচাইকারী নন।
  svc.updateArticle(editor, "bridge-open",
    { bodyBn: "সম্পাদকের বদলে দেওয়া মূল লেখা।" });
  svc.submitArticle(reporter, "bridge-open", {});
  code(() => svc.verifySource(editor, "bridge-open",
    { sourceKey: "doc-one", outcome: "verified" }), "SELF_APPROVAL");
  svc.verifySource(editor2, "bridge-open",
    { sourceKey: "doc-one", outcome: "verified" });
  code(() => svc.approveArticle(editor, "bridge-open", {}),
    "SELF_APPROVAL");
  svc.approveArticle(editor2, "bridge-open", {});
  await rejects(() => svc.publishArticle(editor, "bridge-open", {}),
    "SELF_APPROVAL");
  const published = await svc.publishArticle(editor2, "bridge-open", {});
  assert.equal(published.status, "published");
});

test("স্ক্রিপ্ট, লিংক ও গোপন তথ্য খবরে ঢোকে না; বড় ইনপুট ও সীমা আটকায়", () => {
  const svc = new NewsService({ publishPort, maxArticlesPerTenant: 1 });
  svc.createSection(admin, section());
  code(() => svc.createArticle(reporter,
    article({ headlineBn: "<script>alert(1)</script>" })),
  "PLAIN_TEXT_ONLY");
  code(() => svc.createArticle(reporter,
    article({ bodyBn: "বিস্তারিত https://example.com এখানে" })),
  "PLAIN_TEXT_ONLY");
  code(() => svc.createArticle(reporter,
    article({ bodyBn: "password: hunter2 লেখা আছে" })),
  "SECRET_IN_CONTENT");
  code(() => svc.createArticle(reporter,
    article({ headlineBn: "ক".repeat(301) })), "VALIDATION");
  svc.createArticle(reporter, article());
  code(() => svc.createArticle(reporter, article({
    articleKey: "second-story", headlineBn: "দ্বিতীয় শিরোনাম",
    headlineEn: "Second headline",
    bodyBn: "দ্বিতীয় খবরের মূল লেখা।",
    bodyEn: "Second story body." })), "LIMIT_REACHED");
});

test("পথ-স্তরে দাবি ঢোকানো ও ত্রুটিতে খসড়া/সূত্র ফাঁস হয় না; ফেরত কপি বদলালে মূল অক্ষত", async () => {
  const svc = new NewsService({ publishPort });
  seeded(svc);
  const handle = createNewsRoutes(svc);
  let r = await handle({ method: "POST",
    path: "/api/platform/news/articles/bridge-open/publish",
    actor: member, body: { status: "published", role: "editor" } });
  assert.equal(r.status, 403);
  assert.doesNotMatch(JSON.stringify(r), /গোপন খসড়া|secret-ref/);
  r = await handle({ method: "GET",
    path: "/api/platform/news/articles/bridge-open", actor: member });
  assert.equal(r.status, 404);
  assert.doesNotMatch(JSON.stringify(r), /গোপন খসড়া|secret-ref/);
  assert.ok(errorMessages("NOT_FOUND").bn.length > 3);
  const view = svc.getArticle(editor, "bridge-open");
  view.headlineBn = "বদলে দেওয়া";
  view.sources[0].verification = "verified";
  view.corrections.push({ seq: 99 });
  const fresh = svc.getArticle(editor, "bridge-open");
  assert.equal(fresh.headlineBn, "গোপন খসড়া শিরোনাম");
  assert.equal(fresh.sources[0].verification, "unverified");
  assert.equal(fresh.correctionCount, 0);
});
