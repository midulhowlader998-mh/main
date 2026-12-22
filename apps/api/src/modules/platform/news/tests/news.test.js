// ধাপ ৮৮৬–৮৯০ QA: মূল প্রবাহের পরীক্ষা, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { NewsService, NEWS_ROLES, SECTION_STATES, ARTICLE_STATES,
  AUDIENCE_CLASSES, SENSITIVITIES, ORIGINS, SOURCE_KINDS,
  SOURCE_STATES, MINOR_IDENTIFICATIONS } from "../service.js";
import { newsScreen } from "../screen.js";
import { createNewsRoutes, NEWS_ROUTES } from "../routes.js";

const admin = { tenantId: "paper-1", actorId: "ce-1", role: "tenant_admin" };
const editor = { tenantId: "paper-1", actorId: "ed-1", role: "editor" };
const reporter = { tenantId: "paper-1", actorId: "rp-1", role: "reporter" };
const member = { tenantId: "paper-1", actorId: "m-1", role: "member" };
const code = (fn, expected) => assert.throws(fn,
  (e) => e.code === expected);
const rejects = async (fn, expected) => assert.rejects(fn,
  (e) => e.code === expected);
const section = (over = {}) => ({
  sectionKey: "national", titleBn: "জাতীয়", titleEn: "National",
  descriptionBn: "জাতীয় পর্যায়ের খবর",
  descriptionEn: "National news", ...over });
const sources = () => ([
  { sourceKey: "doc-one", kind: "primary_document",
    labelBn: "সরকারি নথি", labelEn: "Official document",
    reference: "doc:gazette-12" },
  { sourceKey: "eye-one", kind: "eyewitness",
    labelBn: "প্রত্যক্ষদর্শী", labelEn: "Eyewitness",
    reference: "interview:field-3" },
]);
const article = (over = {}) => ({
  articleKey: "bridge-open", sectionKey: "national",
  headlineBn: "নতুন সেতু খুলল", headlineEn: "New bridge opens",
  summaryBn: "সেতুটি আজ খুলে দেওয়া হয়েছে",
  summaryEn: "The bridge opened today",
  bodyBn: "নতুন সেতুটি আজ যান চলাচলের জন্য খুলে দেওয়া হয়েছে।",
  bodyEn: "The new bridge opened to traffic today.",
  sources: sources(), ...over });
const publishPort = async ({ articleId, contentHash }) => ({
  published: true, articleId, contentHash,
  publicationRef: `pub:${articleId}` });
function seeded(svc) {
  svc.createSection(admin, section());
  return svc.createArticle(reporter, article());
}
function approved(svc) {
  seeded(svc);
  svc.submitArticle(reporter, "bridge-open", {});
  svc.verifySource(editor, "bridge-open",
    { sourceKey: "doc-one", outcome: "verified" });
  svc.verifySource(editor, "bridge-open",
    { sourceKey: "eye-one", outcome: "verified" });
  return svc.approveArticle(editor, "bridge-open", {});
}

test("গণনা বাঁধা: ভূমিকা ৪, বিভাগ-অবস্থা ৩, খবর-অবস্থা ৭, শ্রেণি ৪, সংবেদনশীলতা ২, উৎস ৪, সূত্র-ধরন ৯, সূত্র-অবস্থা ৩, শনাক্তকরণ ৫, পথ ১৯", () => {
  assert.equal(NEWS_ROLES.length, 4);
  assert.equal(SECTION_STATES.length, 3);
  assert.equal(ARTICLE_STATES.length, 7);
  assert.equal(AUDIENCE_CLASSES.length, 4);
  assert.equal(SENSITIVITIES.length, 2);
  assert.equal(ORIGINS.length, 4);
  assert.equal(SOURCE_KINDS.length, 9);
  assert.equal(SOURCE_STATES.length, 3);
  assert.equal(MINOR_IDENTIFICATIONS.length, 5);
  assert.equal(NEWS_ROUTES.length, 19);
  assert.equal(new Set(NEWS_ROUTES).size, 19);
});

test("পুরো প্রবাহ: খসড়া, জমা, সূত্র যাচাই, অনুমোদন, প্রকাশ, পাঠকের পড়া", async () => {
  const svc = new NewsService({ publishPort });
  const draft = seeded(svc);
  assert.equal(draft.status, "draft");
  assert.equal(draft.publicVisible, false);
  assert.equal(draft.readerCount, null);
  // পাঠকের কাছে খসড়া অস্তিত্বহীন।
  code(() => svc.getArticle(member, "bridge-open"), "NOT_FOUND");
  svc.submitArticle(reporter, "bridge-open", {});
  svc.verifySource(editor, "bridge-open",
    { sourceKey: "doc-one", outcome: "verified" });
  svc.verifySource(editor, "bridge-open",
    { sourceKey: "eye-one", outcome: "verified" });
  const ok = svc.approveArticle(editor, "bridge-open", {});
  assert.equal(ok.status, "approved");
  assert.equal(ok.publicVisible, false);
  const published = await svc.publishArticle(editor, "bridge-open", {});
  assert.equal(published.status, "published");
  assert.equal(published.publicationRef, "pub:bridge-open");
  assert.equal(published.publicVisible, true);
  const read = svc.getArticle(member, "bridge-open");
  assert.equal(read.headlineBn, "নতুন সেতু খুলল");
  assert.equal(read.sourcesVerified, 2);
  // পাঠক সূত্রের প্রকাশ্য উল্লেখ দেখে, ভেতরের চাবি নয়।
  assert.equal(read.sources[0].labelBn, "সরকারি নথি");
  assert.equal("reference" in read.sources[0], false);
  assert.equal("authorId" in read, false);
  assert.equal("revisions" in read, false);
  const again = await svc.publishArticle(editor, "bridge-open", {});
  assert.equal(again.alreadyPublished, true);
  assert.equal(svc.stats(admin).published, 1);
});

test("প্রকাশ-পোর্ট অসংযুক্ত: publish_pending, প্রকাশিত নয়, পাঠকের কাছে নয়", async () => {
  const svc = new NewsService();
  approved(svc);
  const pending = await svc.publishArticle(editor, "bridge-open", {});
  assert.equal(pending.status, "publish_pending");
  assert.equal(pending.publicationStatus, "pending_port_unbound");
  assert.equal(pending.publicationRef, null);
  assert.equal(pending.publicVisible, false);
  assert.equal(pending.publishPortBound, false);
  code(() => svc.getArticle(member, "bridge-open"), "NOT_FOUND");
  assert.equal(svc.stats(admin).publishPending, 1);
  assert.equal(svc.stats(admin).published, 0);
});

test("প্রকাশ-পোর্ট অস্বীকার, ব্যর্থতা, অমিল — সব publish_pending", async () => {
  const ports = [
    async () => ({ published: false }),
    async () => { throw new Error("down"); },
    async () => ({ published: true, articleId: "other",
      publicationRef: "pub:x" }),
    async ({ articleId }) => ({ published: true, articleId }),
  ];
  for (const port of ports) {
    const svc = new NewsService({ publishPort: port });
    approved(svc);
    const pending = await svc.publishArticle(editor, "bridge-open", {});
    assert.equal(pending.status, "publish_pending");
    assert.equal(pending.publicationRef, null);
    assert.equal(pending.publicVisible, false);
  }
});

test("সূত্রহীন, যাচাইহীন ও বিতর্কিত সূত্রে অনুমোদন আটকায়", () => {
  const svc = new NewsService({ publishPort });
  svc.createSection(admin, section());
  svc.createArticle(reporter, article({ sources: [] }));
  code(() => svc.submitArticle(reporter, "bridge-open", {}),
    "SOURCE_REQUIRED");
  const svc2 = new NewsService({ publishPort });
  seeded(svc2);
  svc2.submitArticle(reporter, "bridge-open", {});
  code(() => svc2.approveArticle(editor, "bridge-open", {}),
    "SOURCE_UNVERIFIED");
  svc2.verifySource(editor, "bridge-open",
    { sourceKey: "doc-one", outcome: "verified" });
  svc2.verifySource(editor, "bridge-open",
    { sourceKey: "eye-one", outcome: "disputed",
      note: "বক্তব্য মিলছে না" });
  code(() => svc2.approveArticle(editor, "bridge-open", {}),
    "SOURCE_DISPUTED");
  assert.equal(svc2.getArticle(editor, "bridge-open").status,
    "in_review");
});

test("সংবেদনশীল খবরে দুটি ভিন্ন ধরনের যাচাই করা সূত্র আবশ্যিক", () => {
  const svc = new NewsService({ publishPort });
  svc.createSection(admin, section());
  svc.createArticle(reporter, article({
    sensitivity: "sensitive",
    sources: [sources()[0],
      { sourceKey: "doc-two", kind: "primary_document",
        labelBn: "আরেকটি নথি", labelEn: "Another document",
        reference: "doc:order-9" }] }));
  svc.submitArticle(reporter, "bridge-open", {});
  svc.verifySource(editor, "bridge-open",
    { sourceKey: "doc-one", outcome: "verified" });
  svc.verifySource(editor, "bridge-open",
    { sourceKey: "doc-two", outcome: "verified" });
  code(() => svc.approveArticle(editor, "bridge-open", {}),
    "SENSITIVE_TWO_SOURCES");
  // ভিন্ন ধরনের সূত্র থাকলে সংবেদনশীল খবর অনুমোদন পায়।
  const svc2 = new NewsService({ publishPort });
  svc2.createSection(admin, section());
  svc2.createArticle(reporter, article({ sensitivity: "sensitive" }));
  svc2.submitArticle(reporter, "bridge-open", {});
  svc2.verifySource(editor, "bridge-open",
    { sourceKey: "doc-one", outcome: "verified" });
  svc2.verifySource(editor, "bridge-open",
    { sourceKey: "eye-one", outcome: "verified" });
  assert.equal(svc2.approveArticle(editor, "bridge-open", {}).status,
    "approved");
});

test("অন্য মাধ্যমের হুবহু খবর ও একমাত্র সূত্র হিসেবে অন্য মাধ্যম নয়", () => {
  const svc = new NewsService({ publishPort });
  svc.createSection(admin, section());
  code(() => svc.createArticle(reporter,
    article({ copiedVerbatim: true })), "COPIED_CONTENT");
  svc.createArticle(reporter, article({
    origin: "other_media_rewrite",
    sources: [{ sourceKey: "other-one", kind: "other_media",
      labelBn: "অন্য পত্রিকা", labelEn: "Another paper",
      reference: "clip:paper-1" }] }));
  svc.submitArticle(reporter, "bridge-open", {});
  svc.verifySource(editor, "bridge-open",
    { sourceKey: "other-one", outcome: "verified" });
  code(() => svc.approveArticle(editor, "bridge-open", {}),
    "OTHER_MEDIA_SOLE_SOURCE");
});

test("একই খবর দুইবার নয়; হুবহু দ্বৈত জমায় একই ফল", () => {
  const svc = new NewsService({ publishPort });
  seeded(svc);
  const again = svc.createArticle(reporter, article());
  assert.equal(again.alreadyExists, true);
  code(() => svc.createArticle(reporter,
    article({ articleKey: "bridge-copy" })), "DUPLICATE_ARTICLE");
  code(() => svc.createArticle(reporter,
    article({ headlineBn: "ভিন্ন শিরোনাম" })), "ARTICLE_EXISTS");
  // শুধু ইংরেজি শিরোনাম+মূল খবর হুবহু হলেও দ্বৈত খবর নয়।
  code(() => svc.createArticle(reporter, article({
    articleKey: "bridge-copy-en", headlineBn: "আলাদা বাংলা শিরোনাম",
    bodyBn: "আলাদা বাংলা মূল লেখা এখানে।" })), "DUPLICATE_ARTICLE");
  assert.equal(svc.listArticles(editor).total, 1);
});

test("অসম্পূর্ণ খসড়া চলে, পূর্ণ না হলে পর্যালোচনায় জমা নয়", () => {
  const svc = new NewsService({ publishPort });
  svc.createSection(admin, section());
  const draft = svc.createArticle(reporter, {
    articleKey: "half-story", sectionKey: "national",
    headlineBn: "অর্ধেক খবর" });
  assert.equal(draft.status, "draft");
  code(() => svc.submitArticle(reporter, "half-story", {}),
    "INCOMPLETE_ARTICLE");
  assert.equal(svc.getArticle(reporter, "half-story").status, "draft");
});

test("প্রকাশিত খবর চুপচাপ বদল নয়; সংশোধনী দৃশ্যমান, মূল অপরিবর্তিত", async () => {
  const svc = new NewsService({ publishPort });
  approved(svc);
  await svc.publishArticle(editor, "bridge-open", {});
  code(() => svc.updateArticle(editor, "bridge-open",
    { bodyBn: "চুপচাপ বদলে দেওয়া লেখা।" }), "SILENT_EDIT_FORBIDDEN");
  const corrected = svc.addCorrection(editor, "bridge-open", {
    correctionBn: "আগের সংস্করণে সেতুর দৈর্ঘ্য ভুল লেখা হয়েছিল।",
    correctionEn: "An earlier version misstated the bridge length.",
    reason: "পাঠকের অভিযোগে যাচাই" });
  assert.equal(corrected.status, "published");
  assert.equal(corrected.correctionCount, 1);
  assert.equal(corrected.bodyBn,
    "নতুন সেতুটি আজ যান চলাচলের জন্য খুলে দেওয়া হয়েছে।");
  const read = svc.getArticle(member, "bridge-open");
  assert.equal(read.corrections.length, 1);
  assert.match(read.corrections[0].correctionBn, /ভুল লেখা/);
  assert.equal("reason" in read.corrections[0], false);
  assert.equal(svc.stats(admin).corrections, 1);
});

test("প্রত্যাহারের পর পুরোনো লিংক পাঠকের কাছে নেই, ইতিহাস অক্ষত", async () => {
  const svc = new NewsService({ publishPort });
  approved(svc);
  await svc.publishArticle(editor, "bridge-open", {});
  const withdrawn = svc.withdrawArticle(admin, "bridge-open",
    { reason: "মূল তথ্য ভুল প্রমাণিত" });
  assert.equal(withdrawn.status, "withdrawn");
  code(() => svc.getArticle(member, "bridge-open"), "NOT_FOUND");
  assert.equal(svc.listArticles(member).total, 0);
  const managerView = svc.getArticle(editor, "bridge-open");
  assert.equal(managerView.status, "withdrawn");
  assert.equal(managerView.withdrawReason, "মূল তথ্য ভুল প্রমাণিত");
  assert.equal(svc.stats(admin).withdrawn, 1);
});

test("বদলালে অনুমোদন ও সূত্র-যাচাই বাতিল; বিভাগ বদল শুধু খসড়ায়", () => {
  const svc = new NewsService({ publishPort });
  svc.createSection(admin, section({ sectionKey: "district",
    titleBn: "জেলা", titleEn: "District" }));
  approved(svc);
  code(() => svc.updateArticle(reporter, "bridge-open",
    { sectionKey: "district" }), "INVALID_STATE");
  const edited = svc.updateArticle(reporter, "bridge-open",
    { bodyBn: "সংশোধিত মূল খবর এখানে লেখা হলো।" });
  assert.equal(edited.status, "draft");
  assert.equal(edited.sourcesVerified, 0);
  assert.equal(edited.approvedBy, null);
  const moved = svc.updateArticle(reporter, "bridge-open",
    { sectionKey: "district" });
  assert.equal(moved.sectionKey, "district");
  // সংস্করণ-ইতিহাসে আগের মূল খবরের ছবি থাকে; পাঠক তা দেখে না।
  const history = svc.getArticle(editor, "bridge-open").revisions;
  assert.ok(history.some((r) => r.bodyBn
    === "নতুন সেতুটি আজ যান চলাচলের জন্য খুলে দেওয়া হয়েছে।"));
  code(() => svc.getArticle(member, "bridge-open"), "NOT_FOUND");
});

test("পরিবর্তন-চাওয়া ও আবার জমা; নিজের খবর নিজে অনুমোদন নয়", () => {
  const svc = new NewsService({ publishPort });
  seeded(svc);
  svc.submitArticle(reporter, "bridge-open", {});
  const asked = svc.requestChanges(editor, "bridge-open",
    { reason: "সূত্রের উল্লেখ স্পষ্ট করুন" });
  assert.equal(asked.status, "changes_requested");
  svc.submitArticle(reporter, "bridge-open", {});
  code(() => svc.verifySource(reporter, "bridge-open",
    { sourceKey: "doc-one", outcome: "verified" }), "FORBIDDEN");
  // সম্পাদকের নিজের লেখা নিজে যাচাই/অনুমোদন নয়।
  const svc2 = new NewsService({ publishPort });
  svc2.createSection(admin, section());
  svc2.createArticle(editor, article());
  svc2.submitArticle(editor, "bridge-open", {});
  code(() => svc2.verifySource(editor, "bridge-open",
    { sourceKey: "doc-one", outcome: "verified" }), "SELF_APPROVAL");
  code(() => svc2.approveArticle(editor, "bridge-open", {}),
    "SELF_APPROVAL");
});

test("বিভাগ বন্ধ ও প্রত্যাহার: পুরোনো অক্ষত, নতুন নয়, পাঠকের কাছে লুকানো", async () => {
  const svc = new NewsService({ publishPort });
  approved(svc);
  await svc.publishArticle(editor, "bridge-open", {});
  svc.retireSection(admin, "national", { reason: "বিভাগ পুনর্গঠন" });
  assert.equal(svc.getArticle(member, "bridge-open").status,
    "published");
  code(() => svc.createArticle(reporter,
    article({ articleKey: "second-story",
      headlineBn: "দ্বিতীয় খবর", bodyBn: "দ্বিতীয় খবরের মূল লেখা।" })),
  "INVALID_STATE");
  svc.withdrawSection(admin, "national", { reason: "আইনি কারণ" });
  code(() => svc.getSection(member, "national"), "NOT_FOUND");
  code(() => svc.getArticle(member, "bridge-open"), "NOT_FOUND");
  assert.equal(svc.getArticle(editor, "bridge-open").status,
    "published");
  assert.equal(svc.getArticle(editor, "bridge-open").publishedLive,
    false);
});

test("শিশু সুরক্ষা: নোট ছাড়া নয়, শনাক্তকরণ নয়, ছবি নয়; প্রাপ্তবয়স্ক মূল খবর আটকানো", async () => {
  const svc = new NewsService({ publishPort });
  svc.createSection(admin, section());
  code(() => svc.createArticle(reporter,
    article({ minorInvolved: true })), "CHILD_SAFETY");
  const note = {
    safeguardingNoteBn: "শিশুর পরিচয় গোপন রাখা হয়েছে",
    safeguardingNoteEn: "The minor is not identified" };
  code(() => svc.createArticle(reporter, article({
    minorInvolved: true, minorIdentification: "named", ...note })),
  "CHILD_SAFETY");
  code(() => svc.createArticle(reporter, article({
    audienceClass: "child_directed", mediaRef: "media:photo-1",
    mediaAltBn: "ছবির বর্ণনা", mediaAltEn: "Photo description",
    ...note })), "CHILD_SAFETY");
  const ok = svc.createArticle(reporter,
    article({ minorInvolved: true, ...note }));
  assert.equal(ok.minorInvolved, true);
  assert.equal(ok.safeguardingNoteBn, "শিশুর পরিচয় গোপন রাখা হয়েছে");
  // প্রাপ্তবয়স্ক শ্রেণি: প্রকাশিত হলেও মূল খবর পাঠকের কাছে আটকানো।
  const svc2 = new NewsService({ publishPort });
  svc2.createSection(admin, section());
  svc2.createArticle(reporter, article({ audienceClass: "adult_only" }));
  svc2.submitArticle(reporter, "bridge-open", {});
  svc2.verifySource(editor, "bridge-open",
    { sourceKey: "doc-one", outcome: "verified" });
  svc2.verifySource(editor, "bridge-open",
    { sourceKey: "eye-one", outcome: "verified" });
  svc2.approveArticle(editor, "bridge-open", {});
  await svc2.publishArticle(editor, "bridge-open", {});
  const read = svc2.getArticle(member, "bridge-open");
  assert.equal(read.bodyWithheld, true);
  assert.equal(read.bodyBn, null);
  assert.equal(read.ageVerificationStatus, "pending_not_connected");
  assert.equal(read.publicVisible, false);
});

test("লেখা বন্ধ ও কিল-সুইচ: নতুন আটকায়, সংশোধনী ও প্রত্যাহার চলে", async () => {
  const svc = new NewsService({ publishPort });
  approved(svc);
  await svc.publishArticle(editor, "bridge-open", {});
  svc.writesEnabled = false;
  code(() => svc.createSection(admin, section({
    sectionKey: "sports", titleBn: "খেলা", titleEn: "Sports" })),
  "MODULE_DISABLED");
  code(() => svc.createArticle(reporter,
    article({ articleKey: "second-story",
      headlineBn: "দ্বিতীয়", bodyBn: "দ্বিতীয় খবরের লেখা।" })),
  "MODULE_DISABLED");
  const corrected = svc.addCorrection(editor, "bridge-open", {
    correctionBn: "আগের সংস্করণে একটি তথ্য ভুল ছিল।",
    correctionEn: "An earlier version had a wrong fact.",
    reason: "যাচাইয়ে ভুল ধরা পড়েছে" });
  assert.equal(corrected.correctionCount, 1);
  assert.equal(svc.withdrawArticle(admin, "bridge-open",
    { reason: "বন্ধ অবস্থায়ও প্রত্যাহার" }).status, "withdrawn");
  const killed = new NewsService({
    killSwitch: { isEnabled: () => false } });
  code(() => killed.createSection(admin, section()), "MODULE_DISABLED");
  const broken = new NewsService({
    killSwitch: { isEnabled: () => { throw new Error("x"); } } });
  assert.equal(broken.isFrozen(), true);
});

test("পর্দা: একটিমাত্র ভাষা-বদল, মোবাইল-প্রথম, pending ও পাঠক-সংখ্যার সৎ লেবেল দুই ভাষায়", async () => {
  const svc = new NewsService();
  approved(svc);
  await svc.publishArticle(editor, "bridge-open", {});
  for (const locale of ["bn", "en"]) {
    const screen = newsScreen(svc.screenData(editor), locale);
    assert.equal(screen.languageToggle.count, 1);
    assert.equal(screen.layout, "mobile_first_cards");
    assert.equal(screen.minTouchTargetPx, 44);
    assert.equal(screen.live, false);
    assert.equal(screen.auditChain, false);
    assert.equal(screen.readerCount, null);
    assert.ok(screen.readerCountLabel.length > 3);
    assert.ok(screen.publishPortLabel.length > 3);
    assert.equal(screen.articleCards[0].status, "publish_pending");
    assert.match(screen.articleCards[0].statusLabel,
      locale === "bn" ? /প্রকাশ বাকি/ : /Publish pending/);
    // পর্দায় সূত্রের ভেতরের চাবি যায় না।
    assert.equal("reference" in screen.selected.sourceCards[0], false);
  }
  const empty = newsScreen(new NewsService().screenData(member), "bn");
  assert.equal(empty.state, "empty");
  assert.ok(empty.emptyLabel.length > 3);
});

test("পথ-কারখানা HTTP আকারে পুরো প্রবাহ; ভুল পদ্ধতিতে ৪০৫, অজানা পথে ৪০৪", async () => {
  const svc = new NewsService({ publishPort });
  const handle = createNewsRoutes(svc);
  let r = await handle({ method: "POST",
    path: "/api/platform/news/sections", actor: admin,
    body: section() });
  assert.equal(r.status, 201);
  r = await handle({ method: "POST",
    path: "/api/platform/news/articles", actor: reporter,
    body: article() });
  assert.equal(r.status, 201);
  r = await handle({ method: "POST",
    path: "/api/platform/news/articles/bridge-open/submit",
    actor: reporter, body: {} });
  assert.equal(r.status, 200);
  for (const sourceKey of ["doc-one", "eye-one"]) {
    r = await handle({ method: "POST",
      path: "/api/platform/news/articles/bridge-open/verify-source",
      actor: editor, body: { sourceKey, outcome: "verified" } });
    assert.equal(r.status, 200);
  }
  r = await handle({ method: "POST",
    path: "/api/platform/news/articles/bridge-open/approve",
    actor: editor, body: {} });
  assert.equal(r.body.status, "approved");
  r = await handle({ method: "POST",
    path: "/api/platform/news/articles/bridge-open/publish",
    actor: editor, body: {} });
  assert.equal(r.body.status, "published");
  r = await handle({ method: "GET",
    path: "/api/platform/news/sections/national", actor: member });
  assert.equal(r.body.total, 1);
  r = await handle({ method: "GET",
    path: "/api/platform/news/screen", actor: member,
    query: { locale: "en" } });
  assert.equal(r.body.screen.languageToggle.selected, "en");
  r = await handle({ method: "DELETE",
    path: "/api/platform/news/articles", actor: admin });
  assert.equal(r.status, 405);
  r = await handle({ method: "GET", path: "/api/other", actor: admin });
  assert.equal(r.status, 404);
  assert.ok(r.body.error.messages.bn.length > 3);
  assert.ok(r.body.error.messages.en.length > 3);
});

test("মাইগ্রেশন পাঠে যাচাই: ৬ টেবিলে RLS ও down, তারিখ/সময় ও পাঠক-সংখ্যার কলাম নেই", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_news.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_news.down.sql", import.meta.url), "utf8");
  const tables = ["platform_news_sections", "platform_news_articles",
    "platform_news_sources", "platform_news_revisions",
    "platform_news_corrections", "platform_news_audit"];
  for (const t of tables) {
    assert.match(sql, new RegExp(`CREATE TABLE ${t}`));
    assert.match(sql,
      new RegExp(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`));
    assert.match(down, new RegExp(`DROP TABLE IF EXISTS ${t}`));
  }
  assert.doesNotMatch(sql,
    /\b(timestamp|timestamptz|date|time)\b\s+(NOT NULL|DEFAULT|NULL)/i);
  assert.doesNotMatch(sql, /reader_count|view_count|views|reach/);
  assert.match(sql, /status <> 'published' OR publication_ref IS NOT NULL/);
  assert.match(sql, /approved_by <> author_id/);
  assert.match(sql, /kind <> 'confidential' OR reference IS NULL/);
  assert.match(sql, /NOT applied to any live database/);
});

test("পরিসংখ্যানে গ্রাহক ০, আয় ০, পাইলট ০; পাঠক-সংখ্যা null; অডিটে খবরের লেখা নেই", async () => {
  const svc = new NewsService({ publishPort });
  approved(svc);
  await svc.publishArticle(editor, "bridge-open", {});
  const stats = svc.stats(admin);
  assert.equal(stats.customers, 0);
  assert.equal(stats.revenue, 0);
  assert.equal(stats.pilot, 0);
  assert.equal(stats.readerCount, null);
  assert.equal(stats.readerCountStatus, "not_measured");
  assert.equal(stats.auditChain, false);
  const audit = svc.auditTrail(admin);
  assert.ok(audit.total >= 6);
  const text = JSON.stringify(audit);
  assert.doesNotMatch(text, /নতুন সেতু|gazette|field-3/);
});
