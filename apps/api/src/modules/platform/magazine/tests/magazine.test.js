// ধাপ ৮৯১–৮৯৫ QA: মূল প্রবাহের পরীক্ষা, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MagazineService, MAGAZINE_ROLES, ISSUE_STATES,
  AUDIENCE_CLASSES, ACCESS_CLASSES, ARTICLE_ORIGINS, CREDIT_ROLES,
  MINOR_IDENTIFICATIONS } from "../service.js";
import { magazineScreen } from "../screen.js";
import { createMagazineRoutes, MAGAZINE_ROUTES } from "../routes.js";

const admin = { tenantId: "mag-1", actorId: "ce-1", role: "tenant_admin" };
const editor = { tenantId: "mag-1", actorId: "ed-1", role: "editor" };
const editor2 = { tenantId: "mag-1", actorId: "ed-2", role: "editor" };
const author = { tenantId: "mag-1", actorId: "au-1", role: "author" };
const author2 = { tenantId: "mag-1", actorId: "au-2", role: "author" };
const member = { tenantId: "mag-1", actorId: "m-1", role: "member" };
const code = (fn, expected) => assert.throws(fn,
  (e) => e.code === expected);
const rejects = async (fn, expected) => assert.rejects(fn,
  (e) => e.code === expected);
const issue = (over = {}) => ({
  issueKey: "issue-12", issueNumber: 12,
  titleBn: "নদীর সংখ্যা", titleEn: "The River Issue",
  subtitleBn: "নদী ও মানুষের গল্প",
  subtitleEn: "Stories of rivers and people",
  coverRef: "cover:river-12",
  coverAltBn: "নদীর ধারে নৌকার প্রচ্ছদ",
  coverAltEn: "Cover with a boat by the river", ...over });
const section = (over = {}) => ({
  sectionKey: "features", titleBn: "বিশেষ লেখা",
  titleEn: "Features", ...over });
const article = (over = {}) => ({
  articleKey: "river-story", sectionKey: "features",
  titleBn: "নদীর গল্প", titleEn: "Story of the river",
  summaryBn: "নদীপাড়ের মানুষের জীবন",
  summaryEn: "Life of the people by the river",
  bodyBn: "নদীর ধারে বসবাস করা মানুষের প্রতিদিনের জীবনের গল্প।",
  bodyEn: "The everyday life of people living beside the river.",
  originalWork: true, ...over });
const publishPort = async ({ issueKey, contentHash }) => ({
  published: true, issueKey, contentHash,
  publicationRef: `pub:${issueKey}` });
function seeded(svc) {
  svc.createIssue(admin, issue());
  svc.createSection(editor, "issue-12", section());
  svc.createSection(editor, "issue-12", section({
    sectionKey: "culture", titleBn: "সংস্কৃতি", titleEn: "Culture" }));
  svc.createArticle(author, "issue-12", article());
  svc.createArticle(author2, "issue-12", article({
    articleKey: "song-story", sectionKey: "culture",
    titleBn: "গানের গল্প", titleEn: "Story of the song",
    summaryBn: "লোকগানের ইতিহাস", summaryEn: "History of folk songs",
    bodyBn: "লোকগান কীভাবে প্রজন্ম থেকে প্রজন্মে বেঁচে থাকে তার গল্প।",
    bodyEn: "How folk songs survive from generation to generation." }));
  return svc;
}
function approved(svc) {
  seeded(svc);
  svc.submitIssue(editor, "issue-12", {});
  return svc.approveIssue(editor2, "issue-12", {});
}

test("গণনা বাঁধা: ভূমিকা ৪, সংখ্যা-অবস্থা ৮, শ্রেণি ৪, প্রবেশ ৩, উৎস ৩, কৃতিত্ব ৫, শনাক্তকরণ ৫, পথ ২৩", () => {
  assert.equal(MAGAZINE_ROLES.length, 4);
  assert.equal(ISSUE_STATES.length, 8);
  assert.equal(AUDIENCE_CLASSES.length, 4);
  assert.equal(ACCESS_CLASSES.length, 3);
  assert.equal(ARTICLE_ORIGINS.length, 3);
  assert.equal(CREDIT_ROLES.length, 5);
  assert.equal(MINOR_IDENTIFICATIONS.length, 5);
  assert.equal(MAGAZINE_ROUTES.length, 23);
  assert.equal(new Set(MAGAZINE_ROUTES).size, 23);
});

test("পুরো প্রবাহ: খসড়া, বিভাগ, লেখা, জমা, অনুমোদন, প্রকাশ, পাঠকের পড়া, সংরক্ষণ", async () => {
  const svc = new MagazineService({ publishPort });
  seeded(svc);
  // পাঠকের কাছে খসড়া অস্তিত্বহীন।
  await rejects(() => svc.getIssue(member, "issue-12"), "NOT_FOUND");
  assert.equal(svc.listIssues(member).total, 0);
  svc.submitIssue(editor, "issue-12", {});
  const ok = svc.approveIssue(editor2, "issue-12", {});
  assert.equal(ok.status, "approved");
  assert.equal(ok.publicVisible, false);
  const published = await svc.publishIssue(editor2, "issue-12", {});
  assert.equal(published.status, "published");
  assert.equal(published.publicationRef, "pub:issue-12");
  assert.equal(published.publicVisible, true);
  assert.equal(published.readerCount, null);
  assert.equal(published.salesCount, null);
  const read = await svc.getIssue(member, "issue-12");
  assert.equal(read.sections.length, 2);
  assert.equal(read.articles.length, 2);
  assert.equal(read.articles[0].bodyBn.includes("নদীর ধারে"), true);
  assert.equal("authorId" in read.articles[0], false);
  assert.equal("createdBy" in read, false);
  const again = await svc.publishIssue(editor2, "issue-12", {});
  assert.equal(again.alreadyPublished, true);
  const archived = svc.archiveIssue(admin, "issue-12", {});
  assert.equal(archived.status, "archived");
  // সংরক্ষিত পুরোনো সংখ্যা পাঠক পড়তে পারে।
  const old = await svc.getIssue(member, "issue-12");
  assert.equal(old.status, "archived");
  assert.equal(svc.stats(admin).archived, 1);
});

test("প্রকাশ-পোর্ট অসংযুক্ত: publish_pending, প্রকাশিত নয়, পাঠকের কাছে নয়", async () => {
  const svc = new MagazineService();
  approved(svc);
  const pending = await svc.publishIssue(editor2, "issue-12", {});
  assert.equal(pending.status, "publish_pending");
  assert.equal(pending.publicationStatus, "pending_port_unbound");
  assert.equal(pending.publicationRef, null);
  assert.equal(pending.publicVisible, false);
  assert.equal(pending.publishPortBound, false);
  await rejects(() => svc.getIssue(member, "issue-12"), "NOT_FOUND");
  assert.equal(svc.stats(admin).publishPending, 1);
  assert.equal(svc.stats(admin).published, 0);
});

test("প্রকাশ-পোর্ট অস্বীকার, ব্যর্থতা, অমিল — সব publish_pending", async () => {
  const ports = [
    async () => ({ published: false }),
    async () => { throw new Error("down"); },
    async () => ({ published: true, issueKey: "other",
      contentHash: "x", publicationRef: "pub:x" }),
    async ({ issueKey, contentHash }) => ({ published: true,
      issueKey, contentHash }),
  ];
  for (const port of ports) {
    const svc = new MagazineService({ publishPort: port });
    approved(svc);
    const pending = await svc.publishIssue(editor2, "issue-12", {});
    assert.equal(pending.status, "publish_pending");
    assert.equal(pending.publicationRef, null);
    assert.equal(pending.publicVisible, false);
  }
});

test("খালি সংখ্যা, খালি বিভাগ, প্রচ্ছদহীন ও অসম্পূর্ণ লেখায় পর্যালোচনা নয়", () => {
  const svc = new MagazineService({ publishPort });
  svc.createIssue(admin, issue({ coverRef: null,
    coverAltBn: null, coverAltEn: null }));
  code(() => svc.submitIssue(editor, "issue-12", {}),
    "COVER_REQUIRED");
  svc.updateIssue(editor, "issue-12", { coverRef: "cover:river-12",
    coverAltBn: "নদীর প্রচ্ছদ", coverAltEn: "River cover" });
  code(() => svc.submitIssue(editor, "issue-12", {}), "EMPTY_ISSUE");
  svc.createSection(editor, "issue-12", section());
  svc.createSection(editor, "issue-12", section({
    sectionKey: "culture", titleBn: "সংস্কৃতি", titleEn: "Culture" }));
  svc.createArticle(author, "issue-12", article({ bodyBn: null,
    bodyEn: null, summaryBn: null, summaryEn: null }));
  code(() => svc.submitIssue(editor, "issue-12", {}),
    "EMPTY_SECTION");
  svc.createArticle(author2, "issue-12", article({
    articleKey: "song-story", sectionKey: "culture",
    titleBn: "গানের গল্প", titleEn: "Story of the song",
    bodyBn: "লোকগানের গল্প এখানে বিস্তারিতভাবে লেখা হয়েছে।",
    bodyEn: "The folk song story is written in detail here." }));
  code(() => svc.submitIssue(editor, "issue-12", {}),
    "INCOMPLETE_ARTICLE");
});

test("একই লেখা দুই বিভাগে নয়; সরানো যায়; দ্বৈত লেখা নয়; হুবহু দ্বৈত জমায় একই ফল", () => {
  const svc = new MagazineService({ publishPort });
  seeded(svc);
  code(() => svc.createArticle(author, "issue-12",
    article({ sectionKey: "culture" })), "ARTICLE_EXISTS");
  const again = svc.createArticle(author, "issue-12", article());
  assert.equal(again.alreadyExists, true);
  code(() => svc.createArticle(author2, "issue-12", article({
    articleKey: "river-copy", sectionKey: "culture" })),
    "DUPLICATE_ARTICLE");
  const moved = svc.updateArticle(editor, "issue-12", "river-story",
    { sectionKey: "culture", originalWork: true });
  assert.equal(moved.sectionKey, "culture");
  const view = svc.listIssues(editor).issues[0];
  assert.equal(view.articleCount, 2);
  assert.equal(view.sections
    .find((s) => s.sectionKey === "features").articleCount, 0);
  assert.equal(view.sections
    .find((s) => s.sectionKey === "culture").articleCount, 2);
});

test("বিভাগ ও লেখার ক্রম বদল: হুবহু সেটের ক্রমবদলই চলবে", async () => {
  const svc = new MagazineService({ publishPort });
  seeded(svc);
  svc.createArticle(author, "issue-12", article({
    articleKey: "boat-story",
    titleBn: "নৌকার গল্প", titleEn: "Story of the boat",
    summaryBn: "নৌকার জীবন", summaryEn: "Life on a boat",
    bodyBn: "নৌকায় বসবাস করা মানুষের প্রতিদিনের জীবনের বিবরণ।",
    bodyEn: "An account of everyday life living on a boat." }));
  code(() => svc.reorderSections(editor, "issue-12",
    { sectionKeys: ["culture"] }), "VALIDATION");
  code(() => svc.reorderSections(editor, "issue-12",
    { sectionKeys: ["culture", "culture"] }), "VALIDATION");
  const reordered = svc.reorderSections(editor, "issue-12",
    { sectionKeys: ["culture", "features"] });
  assert.equal(reordered.sections[0].sectionKey, "culture");
  code(() => svc.reorderArticles(editor, "issue-12",
    { sectionKey: "features",
      articleKeys: ["river-story", "song-story"] }), "VALIDATION");
  const articles = svc.reorderArticles(editor, "issue-12",
    { sectionKey: "features",
      articleKeys: ["boat-story", "river-story"] });
  assert.equal(articles.articles
    .find((a) => a.sectionKey === "features").articleKey,
    "boat-story");
});

test("অন্যের লেখা নকল নয়; public domain-এ অধিকারের নোট; অবদানকারীর সম্মতি লাগবে", () => {
  const svc = new MagazineService({ publishPort });
  svc.createIssue(admin, issue());
  svc.createSection(editor, "issue-12", section());
  code(() => svc.createArticle(author, "issue-12",
    article({ originalWork: false })), "COPIED_CONTENT");
  const noFlag = article(); delete noFlag.originalWork;
  code(() => svc.createArticle(author, "issue-12", noFlag),
    "COPIED_CONTENT");
  code(() => svc.createArticle(author, "issue-12",
    article({ origin: "public_domain" })), "RIGHTS_NOTE_REQUIRED");
  const ok = svc.createArticle(author, "issue-12", article({
    origin: "public_domain",
    rightsNoteBn: "লেখক মারা গেছেন একশো বছর আগে, লেখা জনসম্পদ।",
    rightsNoteEn: "The author died a century ago; public domain." }));
  assert.equal(ok.origin, "public_domain");
  code(() => svc.addContributor(editor, "issue-12", {
    contributorKey: "photo-one", nameBn: "রফিক হাসান",
    nameEn: "Rafiq Hasan", creditRole: "photographer",
    consentConfirmed: false }), "CONSENT_REQUIRED");
  const withCredit = svc.addContributor(editor, "issue-12", {
    contributorKey: "photo-one", nameBn: "রফিক হাসান",
    nameEn: "Rafiq Hasan", creditRole: "photographer",
    articleKey: "river-story", consentConfirmed: true });
  assert.equal(withCredit.contributors.length, 1);
  assert.equal("contactEmail" in withCredit.contributors[0], false);
});

test("নিজের সংখ্যা নিজে অনুমোদন নয়: স্রষ্টা, শেষ সম্পাদক ও লেখক-সম্পাদক আটকায়", async () => {
  const svc = new MagazineService({ publishPort });
  seeded(svc);
  svc.submitIssue(editor, "issue-12", {});
  code(() => svc.approveIssue(admin, "issue-12", {}),
    "SELF_APPROVAL");
  code(() => svc.approveIssue(editor, "issue-12", {}),
    "SELF_APPROVAL");
  code(() => svc.approveIssue(author, "issue-12", {}), "FORBIDDEN");
  svc.approveIssue(editor2, "issue-12", {});
  await rejects(() => svc.publishIssue(admin, "issue-12", {}),
    "SELF_APPROVAL");
  const svc2 = new MagazineService({ publishPort });
  svc2.createIssue(admin, issue());
  svc2.createSection(editor, "issue-12", section());
  svc2.createArticle(editor2, "issue-12", article());
  svc2.submitIssue(editor, "issue-12", {});
  code(() => svc2.approveIssue(editor2, "issue-12", {}),
    "SELF_APPROVAL");
});

test("প্রকাশিত সংখ্যা চুপচাপ বদল বা মোছা নয়; সংশোধনী দৃশ্যমান, মূল অপরিবর্তিত", async () => {
  const svc = new MagazineService({ publishPort });
  approved(svc);
  await svc.publishIssue(editor2, "issue-12", {});
  code(() => svc.updateIssue(editor, "issue-12",
    { titleBn: "বদলে দেওয়া শিরোনাম" }), "SILENT_EDIT_FORBIDDEN");
  code(() => svc.removeArticle(editor, "issue-12", "river-story", {}),
    "SILENT_EDIT_FORBIDDEN");
  code(() => svc.createArticle(author, "issue-12", article({
    articleKey: "late-story" })), "SILENT_EDIT_FORBIDDEN");
  const corrected = svc.addCorrection(editor, "issue-12", {
    articleKey: "river-story",
    correctionBn: "নদীর নামের বানান সংশোধন করা হলো।",
    correctionEn: "The spelling of the river name is corrected.",
    reason: "বানান ভুল ধরা পড়েছে" });
  assert.equal(corrected.correctionCount, 1);
  const read = await svc.getIssue(member, "issue-12");
  assert.equal(read.titleBn, "নদীর সংখ্যা");
  assert.equal(read.corrections[0].correctionBn
    .includes("সংশোধন"), true);
  assert.equal("reason" in read.corrections[0], false);
  assert.equal(svc.stats(admin).corrections, 1);
});

test("প্রত্যাহারের পর পুরোনো লিংক পাঠকের কাছে মৃত, ব্যবস্থাপকের কাছে ইতিহাস অক্ষত", async () => {
  const svc = new MagazineService({ publishPort });
  approved(svc);
  await svc.publishIssue(editor2, "issue-12", {});
  code(() => svc.withdrawIssue(editor, "issue-12", {}),
    "REASON_REQUIRED");
  svc.withdrawIssue(editor, "issue-12",
    { reason: "গুরুতর ভুল পাওয়া গেছে" });
  await rejects(() => svc.getIssue(member, "issue-12"), "NOT_FOUND");
  assert.equal(svc.listIssues(member).total, 0);
  const manager = await svc.getIssue(editor, "issue-12");
  assert.equal(manager.status, "withdrawn");
  assert.equal(manager.withdrawReason, "গুরুতর ভুল পাওয়া গেছে");
  assert.equal(manager.publicVisible, false);
});

test("পরিবর্তন-চাওয়া ও আবার জমা: অনুমোদন বাতিল হয়ে নতুন করে হয়", async () => {
  const svc = new MagazineService({ publishPort });
  approved(svc);
  const back = svc.requestChanges(editor, "issue-12",
    { reason: "প্রচ্ছদ বদলাতে হবে" });
  assert.equal(back.status, "changes_requested");
  assert.equal(back.approvedBy, null);
  svc.updateIssue(editor, "issue-12", { coverRef: "cover:river-13" });
  svc.submitIssue(editor, "issue-12", {});
  svc.approveIssue(editor2, "issue-12", {});
  const published = await svc.publishIssue(editor2, "issue-12", {});
  assert.equal(published.status, "published");
  assert.equal(published.coverRef, "cover:river-13");
});

test("শিশু সুরক্ষা: শ্রেণি, প্রচ্ছদ, অপ্রাপ্তবয়স্ক লেখা ও অবদানকারী", async () => {
  const svc = new MagazineService({ publishPort });
  code(() => svc.createIssue(admin, issue({
    audienceClass: "child_directed", accessClass: "public",
    safeguardingNoteBn: "শিশুদের জন্য নিরাপদ বিষয়বস্তু রাখা হয়েছে।",
    safeguardingNoteEn: "Content is kept safe for children." })),
    "CHILD_SAFETY");
  code(() => svc.createIssue(admin, issue({
    audienceClass: "teen" })), "CHILD_SAFETY");
  code(() => svc.createIssue(admin, issue({
    audienceClass: "adult_only", accessClass: "members" })),
    "CHILD_SAFETY");
  code(() => svc.createIssue(admin, issue({
    coverMinorDepicted: true })), "CHILD_SAFETY");
  svc.createIssue(admin, issue());
  svc.createSection(editor, "issue-12", section());
  code(() => svc.createArticle(author, "issue-12",
    article({ minorInvolved: true })), "CHILD_SAFETY");
  code(() => svc.createArticle(author, "issue-12", article({
    minorInvolved: true, minorIdentification: "named",
    safeguardingNoteBn: "শিশুর পরিচয় গোপন রাখা হয়েছে সবসময়।",
    safeguardingNoteEn: "The minor's identity is always withheld." })),
    "CHILD_SAFETY");
  code(() => svc.createArticle(author, "issue-12", article({
    minorInvolved: true, mediaRef: "media:kid-1",
    mediaAltBn: "শিশুর ছবি", mediaAltEn: "Photo of a child",
    safeguardingNoteBn: "শিশুর পরিচয় গোপন রাখা হয়েছে সবসময়।",
    safeguardingNoteEn: "The minor's identity is always withheld." })),
    "CHILD_SAFETY");
  const ok = svc.createArticle(author, "issue-12", article({
    minorInvolved: true,
    safeguardingNoteBn: "শিশুর পরিচয় গোপন রাখা হয়েছে সবসময়।",
    safeguardingNoteEn: "The minor's identity is always withheld." }));
  assert.equal(ok.minorInvolved, true);
  code(() => svc.addContributor(editor, "issue-12", {
    contributorKey: "young-artist", nameBn: "ছোট শিল্পী",
    nameEn: "Young Artist", creditRole: "illustrator",
    consentConfirmed: true, isMinor: true }), "CHILD_SAFETY");
  const withMinor = svc.addContributor(editor, "issue-12", {
    contributorKey: "young-artist", nameBn: "ছোট শিল্পী",
    nameEn: "Young Artist", creditRole: "illustrator",
    consentConfirmed: true, isMinor: true,
    safeguardingNoteBn: "অভিভাবকের সম্মতি ও সুরক্ষা নিশ্চিত করা হয়েছে।",
    safeguardingNoteEn: "Guardian consent and safeguarding confirmed." });
  assert.equal(withMinor.contributors[0].isMinor, true);
  // শ্রেণি পরে শিশু-নির্দেশিত করলে পুরোনো লেখার শর্তও যাচাই হয়।
  const svc2 = new MagazineService({ publishPort });
  svc2.createIssue(admin, issue());
  svc2.createSection(editor, "issue-12", section());
  svc2.createArticle(author, "issue-12", article({
    mediaRef: "media:river-1", mediaAltBn: "নদীর ছবি",
    mediaAltEn: "Photo of the river" }));
  code(() => svc2.updateIssue(editor, "issue-12", {
    audienceClass: "child_directed", accessClass: "members",
    safeguardingNoteBn: "শিশুদের জন্য নিরাপদ বিষয়বস্তু রাখা হয়েছে।",
    safeguardingNoteEn: "Content is kept safe for children." }),
    "CHILD_SAFETY");
});

test("অপ্রাপ্তবয়স্ক অবদানকারীর নাম পাঠকের কাছে দেখানো হয় না", async () => {
  const svc = new MagazineService({ publishPort });
  seeded(svc);
  svc.addContributor(editor, "issue-12", {
    contributorKey: "young-artist", nameBn: "ছোট শিল্পী",
    nameEn: "Young Artist", creditRole: "illustrator",
    consentConfirmed: true, isMinor: true,
    safeguardingNoteBn: "অভিভাবকের সম্মতি ও সুরক্ষা নিশ্চিত করা হয়েছে।",
    safeguardingNoteEn: "Guardian consent and safeguarding confirmed." });
  svc.submitIssue(editor, "issue-12", {});
  svc.approveIssue(editor2, "issue-12", {});
  await svc.publishIssue(editor2, "issue-12", {});
  const read = await svc.getIssue(member, "issue-12");
  assert.equal(read.contributors[0].nameBn, null);
  assert.equal(read.contributors[0].nameWithheld, true);
  assert.equal("safeguardingNoteBn" in read.contributors[0], false);
});

test("অধিকার-পোর্ট অসংযুক্ত: entitled সংখ্যার মূল লেখা আটকানো (pending), শিরোনাম দেখা যায়", async () => {
  const svc = new MagazineService({ publishPort });
  svc.createIssue(admin, issue({ accessClass: "entitled" }));
  svc.createSection(editor, "issue-12", section());
  svc.createArticle(author, "issue-12", article());
  svc.submitIssue(editor, "issue-12", {});
  svc.approveIssue(editor2, "issue-12", {});
  await svc.publishIssue(editor2, "issue-12", {});
  const read = await svc.getIssue(member, "issue-12");
  assert.equal(read.articles[0].titleBn, "নদীর গল্প");
  assert.equal(read.articles[0].bodyBn, null);
  assert.equal(read.articles[0].bodyWithheld, true);
  assert.equal(read.articles[0].entitlementStatus,
    "pending_not_connected");
  assert.equal(read.publicVisible, false);
});

test("অধিকার-পোর্ট নিশ্চিত করলে মূল লেখা খোলে; অস্বীকার ও অমিলে আটকানো", async () => {
  const entitled = async ({ issueKey, actorId }) => ({
    entitled: true, issueKey, actorId,
    entitlementRef: `ent:${actorId}` });
  const svc = new MagazineService({ publishPort,
    entitlementPort: entitled });
  svc.createIssue(admin, issue({ accessClass: "entitled" }));
  svc.createSection(editor, "issue-12", section());
  svc.createArticle(author, "issue-12", article());
  svc.submitIssue(editor, "issue-12", {});
  svc.approveIssue(editor2, "issue-12", {});
  await svc.publishIssue(editor2, "issue-12", {});
  const read = await svc.getIssue(member, "issue-12");
  assert.equal(read.articles[0].bodyWithheld, false);
  assert.equal(read.articles[0].bodyBn.includes("নদীর ধারে"), true);
  for (const port of [async () => ({ entitled: false }),
    async () => ({ entitled: true, issueKey: "other",
      actorId: "m-1", entitlementRef: "ent:x" }),
    async () => { throw new Error("down"); }]) {
    const svc2 = new MagazineService({ publishPort,
      entitlementPort: port });
    svc2.createIssue(admin, issue({ accessClass: "entitled" }));
    svc2.createSection(editor, "issue-12", section());
    svc2.createArticle(author, "issue-12", article());
    svc2.submitIssue(editor, "issue-12", {});
    svc2.approveIssue(editor2, "issue-12", {});
    await svc2.publishIssue(editor2, "issue-12", {});
    const denied = await svc2.getIssue(member, "issue-12");
    assert.equal(denied.articles[0].bodyBn, null);
    assert.equal(denied.articles[0].bodyWithheld, true);
  }
});

test("লেখা বন্ধ ও কিল-সুইচ: নতুন কাজ আটকায়, সংশোধনী ও প্রত্যাহার চলে", async () => {
  const svc = new MagazineService({ publishPort,
    writesEnabled: false });
  code(() => svc.createIssue(admin, issue()), "MODULE_DISABLED");
  const kill = { isEnabled: (name) => name !== "magazine" };
  const svc2 = new MagazineService({ publishPort, killSwitch: kill });
  code(() => svc2.createIssue(admin, issue()), "MODULE_DISABLED");
  const broken = { isEnabled: () => { throw new Error("x"); } };
  const svc3 = new MagazineService({ publishPort,
    killSwitch: broken });
  code(() => svc3.createIssue(admin, issue()), "MODULE_DISABLED");
  // প্রকাশের পর বন্ধ হলেও সংশোধনী ও প্রত্যাহার চলবে।
  const svc4 = new MagazineService({ publishPort });
  approved(svc4);
  await svc4.publishIssue(editor2, "issue-12", {});
  svc4.writesEnabled = false;
  const corrected = svc4.addCorrection(editor, "issue-12", {
    correctionBn: "একটি তথ্য সংশোধন করা হলো এখানে।",
    correctionEn: "One fact is corrected here.",
    reason: "ভুল ধরা পড়েছে" });
  assert.equal(corrected.correctionCount, 1);
  code(() => svc4.createIssue(admin, issue({
    issueKey: "issue-13", issueNumber: 13 })), "MODULE_DISABLED");
  const withdrawn = svc4.withdrawIssue(editor, "issue-12",
    { reason: "প্রত্যাহার করা হলো" });
  assert.equal(withdrawn.status, "withdrawn");
});

test("লেখক খসড়া সংখ্যায় শুধু নিজের লেখা দেখে; অন্যের লেখা NOT_FOUND", async () => {
  const svc = new MagazineService({ publishPort });
  seeded(svc);
  const own = await svc.getIssue(author, "issue-12");
  assert.equal(own.articles.length, 1);
  assert.equal(own.articles[0].articleKey, "river-story");
  assert.equal(own.contributors.length, 0);
  await rejects(() => svc.getArticle(author, "issue-12",
    "song-story"), "NOT_FOUND");
  code(() => svc.updateArticle(author, "issue-12", "song-story",
    { titleBn: "বদলে দিলাম", originalWork: true }), "NOT_FOUND");
  code(() => svc.removeArticle(author, "issue-12", "song-story", {}),
    "NOT_FOUND");
  const removed = svc.removeArticle(author, "issue-12",
    "river-story", {});
  assert.equal(removed.removed, true);
});

test("সংস্করণ-সংঘাত, সংখ্যা-নম্বর ও বিভাগের দ্বৈত আটকায়", () => {
  const svc = new MagazineService({ publishPort });
  seeded(svc);
  code(() => svc.createIssue(admin, issue({ issueKey: "issue-x" })),
    "ISSUE_EXISTS");
  const same = svc.createIssue(admin, issue());
  assert.equal(same.alreadyExists, true);
  code(() => svc.createSection(editor, "issue-12", section({
    sectionKey: "other-key" })), "SECTION_EXISTS");
  const view = svc.listIssues(editor).issues[0];
  code(() => svc.updateIssue(editor, "issue-12", {
    titleBn: "নতুন শিরোনাম", expectedRevision: view.revision + 5 }),
    "REVISION_CONFLICT");
});

test("পর্দা: একটিমাত্র ভাষা-বদল, মোবাইল-প্রথম, pending ও পাঠক-সংখ্যার সৎ লেবেল দুই ভাষায়", async () => {
  const svc = new MagazineService();
  approved(svc);
  await svc.publishIssue(editor2, "issue-12", {});
  const data = await svc.screenData(editor, "issue-12");
  const bn = magazineScreen(data, "bn");
  assert.equal(bn.languageToggle.count, 1);
  assert.deepEqual(bn.languageToggle.options, ["bn", "en"]);
  assert.equal(bn.layout, "mobile_first_cards");
  assert.equal(bn.minTouchTargetPx, 44);
  assert.equal(bn.live, false);
  assert.equal(bn.selected.statusLabel.includes("প্রকাশ বাকি"), true);
  assert.equal(bn.publishPortLabel.includes("pending"), true);
  assert.equal(bn.readerCount, null);
  assert.equal(bn.readerCountLabel.includes("মাপা হয় না"), true);
  const en = magazineScreen(data, "en");
  assert.equal(en.selected.statusLabel.includes("not published"),
    true);
  assert.equal(en.headline, "Magazine");
  const empty = magazineScreen(await new MagazineService()
    .screenData(member), "bn");
  assert.equal(empty.state, "empty");
  assert.equal(empty.emptyLabel.includes("কোনো সংখ্যা নেই"), true);
});

test("পথ-কারখানা HTTP আকারে পুরো প্রবাহ; ভুল পদ্ধতি ৪০৫, অজানা পথ ৪০৪, বার্তা দুই ভাষায়", async () => {
  const svc = new MagazineService({ publishPort });
  const handle = createMagazineRoutes(svc);
  const call = (method, path, actor, body = {}, query = {}) =>
    handle({ method, path, actor, body, query });
  let r = await call("POST", "/api/platform/magazine/issues",
    admin, issue());
  assert.equal(r.status, 201);
  r = await call("POST",
    "/api/platform/magazine/issues/issue-12/sections",
    editor, section());
  assert.equal(r.status, 200);
  r = await call("POST",
    "/api/platform/magazine/issues/issue-12/articles",
    author, article());
  assert.equal(r.status, 200);
  await call("POST", "/api/platform/magazine/issues/issue-12/submit",
    editor);
  await call("POST", "/api/platform/magazine/issues/issue-12/approve",
    editor2);
  r = await call("POST",
    "/api/platform/magazine/issues/issue-12/publish", editor2);
  assert.equal(r.body.status, "published");
  r = await call("GET", "/api/platform/magazine/issues/issue-12",
    member);
  assert.equal(r.status, 200);
  assert.equal(r.body.articles[0].titleBn, "নদীর গল্প");
  r = await call("GET", "/api/platform/magazine/screen", member,
    {}, { locale: "en" });
  assert.equal(r.body.screen.headline, "Magazine");
  r = await call("DELETE", "/api/platform/magazine/issues", admin);
  assert.equal(r.status, 405);
  assert.equal(r.body.error.messages.bn.length > 0, true);
  assert.equal(r.body.error.messages.en.length > 0, true);
  r = await call("GET", "/api/platform/other", admin);
  assert.equal(r.status, 404);
});

test("মাইগ্রেশন পাঠে যাচাই: ৭ টেবিলে RLS ও down, তারিখ/সময় ও পাঠক-সংখ্যার কলাম নেই", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_magazine.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_magazine.down.sql", import.meta.url), "utf8");
  const tables = ["issues", "sections", "articles", "contributors",
    "corrections", "revisions", "audit"];
  for (const t of tables) {
    assert.equal(sql.includes(
      `CREATE TABLE platform_magazine_${t}`), true, t);
    assert.equal(sql.includes(
      `ALTER TABLE platform_magazine_${t} FORCE ROW LEVEL SECURITY`),
      true, t);
    assert.equal(down.includes(
      `DROP TABLE IF EXISTS platform_magazine_${t};`), true, t);
  }
  assert.equal(/timestamp|timestamptz|created_at|updated_at|published_at/i
    .test(sql), false);
  assert.equal(/reader_count|view_count|sales_count|copies_sold/i
    .test(sql), false);
  assert.equal(sql.includes("NOT applied to any live database"), true);
  assert.equal(sql.includes("publication_ref IS NOT NULL"), true);
  assert.equal(sql.includes("consent_confirmed = true"), true);
});

test("পরিসংখ্যানে গ্রাহক ০, আয় ০, পাইলট ০; অডিটে শিরোনাম বা মূল লেখা নেই", async () => {
  const svc = new MagazineService({ publishPort });
  approved(svc);
  await svc.publishIssue(editor2, "issue-12", {});
  const stats = svc.stats(admin);
  assert.equal(stats.customers, 0);
  assert.equal(stats.revenue, 0);
  assert.equal(stats.pilot, 0);
  assert.equal(stats.published, 1);
  assert.equal(stats.articles, 2);
  assert.equal(stats.auditChain, false);
  const audit = svc.auditTrail(admin);
  assert.equal(audit.auditChain, false);
  const text = JSON.stringify(audit.entries);
  assert.equal(text.includes("নদীর গল্প"), false);
  assert.equal(text.includes("প্রতিদিনের জীবন"), false);
  code(() => svc.stats(editor), "FORBIDDEN");
  code(() => svc.auditTrail(member), "FORBIDDEN");
});
