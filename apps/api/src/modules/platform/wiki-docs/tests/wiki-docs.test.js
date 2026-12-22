// ধাপ ৯৩৬–৯৪০ QA: মূল প্রবাহের পরীক্ষা, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { WikiDocsService, WIKI_ROLES, SPACE_VISIBILITIES,
  EDIT_POLICIES, SPACE_STATES, PAGE_STATES, PROPOSAL_STATES }
  from "../service.js";
import { wikiDocsScreen } from "../screen.js";
import { createWikiDocsRoutes, WIKI_DOCS_ROUTES }
  from "../routes.js";

const admin = { tenantId: "school-1", actorId: "ta-1", role: "tenant_admin" };
const editor = { tenantId: "school-1", actorId: "ed-1", role: "editor" };
const editor2 = { tenantId: "school-1", actorId: "ed-2", role: "editor" };
const member = { tenantId: "school-1", actorId: "m-1", role: "member" };
const code = (fn, expected) => assert.throws(fn,
  (e) => e.code === expected);
const rejects = async (fn, expected) => assert.rejects(fn,
  (e) => e.code === expected);
const space = (over = {}) => ({
  slug: "teacher-guide", titleBn: "শিক্ষক নির্দেশিকা",
  titleEn: "Teacher guide", visibility: "members",
  editPolicy: "editors", ...over });
const page = (over = {}) => ({
  slug: "lesson-plan", titleBn: "পাঠ পরিকল্পনা",
  titleEn: "Lesson plan",
  bodyBn: "প্রতিটি পাঠের আগে উদ্দেশ্য ও উপকরণ ঠিক করে নিন।",
  bodyEn: "Decide the objective and materials before each lesson.",
  originalWork: true, ...over });
const publishPort = async ({ pageSlug, contentHash }) => ({
  published: true, pageSlug, contentHash,
  publicationRef: `pub:${pageSlug}` });
function seeded(svc, spaceOver = {}, pageOver = {}) {
  svc.createSpace(admin, space(spaceOver));
  return svc.createPage(editor, "teacher-guide", page(pageOver));
}

test("গণনা বাঁধা: ভূমিকা ৩, দৃশ্যমানতা ৩, সম্পাদনা-নীতি ২, অবস্থা ২+৪+৪, পথ ২৫", () => {
  assert.equal(WIKI_ROLES.length, 3);
  assert.equal(SPACE_VISIBILITIES.length, 3);
  assert.equal(EDIT_POLICIES.length, 2);
  assert.equal(SPACE_STATES.length, 2);
  assert.equal(PAGE_STATES.length, 4);
  assert.equal(PROPOSAL_STATES.length, 4);
  assert.equal(WIKI_DOCS_ROUTES.length, 25);
  assert.equal(new Set(WIKI_DOCS_ROUTES).size, 25);
  assert.ok(WIKI_DOCS_ROUTES.every((r) =>
    r.includes("/api/platform/wiki-docs/")));
});

test("পুরো প্রবাহ: স্পেস, পৃষ্ঠা, সম্পাদনায় সংস্করণ বাড়ে, খোঁজা ও সংযোগে পৌঁছানো", () => {
  const svc = new WikiDocsService();
  const created = seeded(svc);
  assert.equal(created.status, "active");
  assert.equal(created.currentRevisionNo, 1);
  assert.deepEqual(created.contributors, ["ed-1"]);
  const child = svc.createPage(editor, "teacher-guide", page({
    slug: "lesson-steps", parentSlug: "lesson-plan",
    titleBn: "পাঠের ধাপ", titleEn: "Lesson steps",
    bodyBn: "শুরুতে পূর্বজ্ঞান যাচাই, তারপর নতুন ধারণা উপস্থাপন।",
    bodyEn: "Check prior knowledge first, then present the idea.",
    linkSlugs: ["lesson-plan", "missing-page"] }));
  assert.equal(child.depth, 1);
  assert.equal(child.links[0].broken, false);
  assert.equal(child.links[1].broken, true);
  assert.equal(child.links[1].reason, "missing");
  const edited = svc.updatePage(editor2, "teacher-guide",
    "lesson-plan", { expectedRevisionNo: 1,
      changeNote: "উপকরণের তালিকা যোগ",
      bodyBn: "প্রতিটি পাঠের আগে উদ্দেশ্য, উপকরণ ও মূল্যায়ন ঠিক করুন।",
      bodyEn: "Decide objective, materials and assessment first.",
      originalWork: true });
  assert.equal(edited.currentRevisionNo, 2);
  assert.deepEqual(edited.contributors, ["ed-1", "ed-2"]);
  assert.equal(edited.contributorCount, 2);
  const found = svc.search(member, "মূল্যায়ন");
  assert.equal(found.total, 1);
  assert.equal(found.results[0].slug, "lesson-plan");
  const broken = svc.brokenLinks(member, "teacher-guide");
  assert.equal(broken.total, 1);
  assert.equal(broken.broken[0].fromSlug, "lesson-steps");
});

test("প্রকাশ-পোর্ট অসংযুক্ত: publish_pending, জনসমক্ষে নয়, সদস্যের পড়া চলে", async () => {
  const svc = new WikiDocsService();
  seeded(svc, { visibility: "public" });
  const pending = await svc.publishPage(admin, "teacher-guide",
    "lesson-plan", {});
  assert.equal(pending.status, "publish_pending");
  assert.equal(pending.publicationStatus, "pending_port_unbound");
  assert.equal(pending.publicationRef, null);
  assert.equal(pending.publicVisible, false);
  const read = svc.getPage(member, "teacher-guide", "lesson-plan");
  assert.match(read.bodyBn, /উদ্দেশ্য/);
  const stats = svc.stats(admin);
  assert.equal(stats.publishPending, 1);
  assert.equal(stats.published, 0);
});

test("প্রকাশ-পোর্ট বাঁধা থাকলে প্রকাশিত; অস্বীকার, ব্যর্থতা, অমিলে pending", async () => {
  const svc = new WikiDocsService({ publishPort });
  seeded(svc, { visibility: "public" });
  const published = await svc.publishPage(editor2, "teacher-guide",
    "lesson-plan", {});
  assert.equal(published.status, "published");
  assert.equal(published.publicationRef, "pub:lesson-plan");
  assert.equal(published.publicVisible, true);
  // প্রকাশিত পৃষ্ঠা বদলালে আবার সক্রিয়, প্রকাশ-সূত্র মুছে যায়।
  const edited = svc.updatePage(editor, "teacher-guide",
    "lesson-plan", { expectedRevisionNo: 1,
      changeNote: "নতুন উদাহরণ",
      bodyBn: "উদ্দেশ্য ঠিক করে বাস্তব উদাহরণ দিয়ে পাঠ শুরু করুন।",
      bodyEn: "Start the lesson with a real example.",
      originalWork: true });
  assert.equal(edited.status, "active");
  assert.equal(edited.publicationRef, null);
  for (const port of [
    async () => ({ published: false }),
    async () => { throw new Error("down"); },
    async () => ({ published: true, pageSlug: "other-page",
      publicationRef: "pub:other" }),
    async () => ({ published: true }),
  ]) {
    const s2 = new WikiDocsService({ publishPort: port });
    seeded(s2, { visibility: "public" });
    const pending = await s2.publishPage(admin, "teacher-guide",
      "lesson-plan", {});
    assert.equal(pending.status, "publish_pending");
    assert.equal(pending.publicVisible, false);
  }
});

test("সংশোধন প্রস্তাব: অনুমোদন ছাড়া পৃষ্ঠা বদলায় না, অনুমোদনে নতুন সংস্করণ ও কৃতিত্ব", () => {
  const svc = new WikiDocsService();
  seeded(svc);
  const proposal = svc.createProposal(member, "teacher-guide",
    "lesson-plan", {
      bodyBn: "প্রতিটি পাঠের আগে উদ্দেশ্য লিখে শিক্ষার্থীকে জানান।",
      bodyEn: "Write the objective and share it with learners.",
      changeNote: "উদ্দেশ্য জানানোর ধাপ যোগ",
      originalWork: true });
  assert.equal(proposal.status, "pending");
  assert.equal(svc.getPage(member, "teacher-guide",
    "lesson-plan").currentRevisionNo, 1);
  const approved = svc.approveProposal(editor, "teacher-guide",
    "lesson-plan", proposal.proposalId, {});
  assert.equal(approved.status, "approved");
  assert.equal(approved.resultRevisionNo, 2);
  const after = svc.getPage(member, "teacher-guide", "lesson-plan");
  assert.match(after.bodyBn, /শিক্ষার্থীকে জানান/);
  assert.deepEqual(after.contributors, ["ed-1", "m-1"]);
  const history = svc.listRevisions(member, "teacher-guide",
    "lesson-plan");
  assert.equal(history.total, 2);
  assert.equal(history.revisions[1].authorId, "m-1");
  assert.equal(history.revisions[1].approvedBy, "ed-1");
  assert.equal(history.revisions[1].source, "proposal");
});

test("আগের সংস্করণে ফেরা নতুন সংস্করণ হিসেবে; ইতিহাস বদলায় না", () => {
  const svc = new WikiDocsService();
  seeded(svc);
  svc.updatePage(editor, "teacher-guide", "lesson-plan", {
    expectedRevisionNo: 1, changeNote: "ভুল তথ্য ঢুকেছে",
    bodyBn: "ভুল করে লেখা একটি ক্ষতিকর নির্দেশনা এখানে আছে।",
    bodyEn: "A harmful wrong instruction was written here.",
    originalWork: true });
  const reverted = svc.revertPage(editor2, "teacher-guide",
    "lesson-plan", { targetRevisionNo: 1,
      reason: "ক্ষতিকর বদল ফেরানো" });
  assert.equal(reverted.currentRevisionNo, 3);
  assert.match(reverted.bodyBn, /উদ্দেশ্য ও উপকরণ/);
  const history = svc.listRevisions(member, "teacher-guide",
    "lesson-plan");
  assert.equal(history.total, 3);
  assert.equal(history.revisions[2].source, "revert");
  assert.equal(history.revisions[2].sourceRevisionNo, 1);
  assert.match(history.revisions[1].bodyBn, /ক্ষতিকর/);
  code(() => svc.revertPage(editor, "teacher-guide", "lesson-plan",
    { targetRevisionNo: 99, reason: "নেই এমন সংস্করণ" }),
  "NOT_FOUND");
});

test("নাম বদলালে পুরোনো সংযোগ নতুন জায়গায় যায়; পুরোনো নাম সংরক্ষিত", () => {
  const svc = new WikiDocsService();
  seeded(svc);
  svc.createPage(editor, "teacher-guide", page({
    slug: "daily-routine", titleBn: "দৈনিক রুটিন",
    titleEn: "Daily routine",
    bodyBn: "প্রতিদিনের রুটিন পাঠ পরিকল্পনার সঙ্গে মিলিয়ে সাজান।",
    bodyEn: "Align the daily routine with the lesson plan.",
    linkSlugs: ["lesson-plan"] }));
  const renamed = svc.renamePage(editor, "teacher-guide",
    "lesson-plan", { newSlug: "lesson-planning",
      reason: "নাম স্পষ্ট করা" });
  assert.equal(renamed.slug, "lesson-planning");
  const viaOld = svc.getPage(member, "teacher-guide", "lesson-plan");
  assert.equal(viaOld.slug, "lesson-planning");
  assert.equal(viaOld.redirectedFrom, "lesson-plan");
  const routine = svc.getPage(member, "teacher-guide",
    "daily-routine");
  assert.equal(routine.links[0].broken, false);
  assert.equal(routine.links[0].resolvedSlug, "lesson-planning");
  code(() => svc.createPage(editor, "teacher-guide", page({
    slug: "lesson-plan",
    bodyBn: "পুরোনো ঠিকানায় নতুন পৃষ্ঠা বসানোর চেষ্টা চলছে।",
    bodyEn: "Trying to place a new page on the old address." })),
  "SLUG_EXISTS");
});

test("দুই সম্পাদক একই সঙ্গে: পুরোনো সংস্করণ ধরে লিখলে সংঘর্ষ, তথ্য অক্ষত", () => {
  const svc = new WikiDocsService();
  seeded(svc);
  svc.updatePage(editor, "teacher-guide", "lesson-plan", {
    expectedRevisionNo: 1, changeNote: "প্রথম সম্পাদনা",
    bodyBn: "প্রথম সম্পাদকের লেখা এখানে সংরক্ষিত থাকবে এখন।",
    bodyEn: "The first editor's writing stays saved here.",
    originalWork: true });
  code(() => svc.updatePage(editor2, "teacher-guide", "lesson-plan",
    { expectedRevisionNo: 1, changeNote: "দ্বিতীয় সম্পাদনা",
      bodyBn: "দ্বিতীয় সম্পাদকের পুরোনো ভিত্তির লেখা এটি।",
      bodyEn: "The second editor wrote from a stale base.",
      originalWork: true }), "REVISION_CONFLICT");
  assert.match(svc.getPage(member, "teacher-guide",
    "lesson-plan").bodyBn, /প্রথম সম্পাদক/);
  // পুরোনো ভিত্তির প্রস্তাবও নতুন লেখার ওপর চাপানো যায় না।
  const proposal = svc.createProposal(member, "teacher-guide",
    "lesson-plan", {
      bodyBn: "সদস্যের প্রস্তাবিত লেখা এখানে দেওয়া হলো এখন।",
      bodyEn: "The member's proposed writing is given here.",
      changeNote: "প্রস্তাব", originalWork: true });
  svc.updatePage(editor, "teacher-guide", "lesson-plan", {
    expectedRevisionNo: 2, changeNote: "আরেকটি সম্পাদনা",
    bodyBn: "প্রস্তাবের পর সম্পাদক আবার লেখা বদলে দিলেন।",
    bodyEn: "The editor changed the writing after the proposal.",
    originalWork: true });
  code(() => svc.approveProposal(editor, "teacher-guide",
    "lesson-plan", proposal.proposalId, {}), "REVISION_CONFLICT");
});

test("মৌলিকত্ব ও ভুয়া অবদানকারী: ঘোষণা ছাড়া নয়, হুবহু নকল নয়, ক্ষেত্রই নেই", () => {
  const svc = new WikiDocsService();
  svc.createSpace(admin, space());
  code(() => svc.createPage(editor, "teacher-guide",
    page({ originalWork: false })), "ORIGINALITY_REQUIRED");
  svc.createPage(editor, "teacher-guide", page());
  code(() => svc.createPage(editor2, "teacher-guide", page({
    slug: "copied-page", titleBn: "নকল পৃষ্ঠা",
    titleEn: "Copied page" })), "ORIGINALITY_CONFLICT");
  code(() => svc.createPage(editor, "teacher-guide", page({
    slug: "fake-team", contributors: ["ed-1", "ghost-1"],
    bodyBn: "ভুয়া অবদানকারী বসানোর চেষ্টা এখানে করা হচ্ছে।",
    bodyEn: "Trying to plant fake contributors here now." })),
  "FORBIDDEN_FIELD");
  const view = svc.getPage(member, "teacher-guide", "lesson-plan");
  assert.deepEqual(view.contributors, ["ed-1"]);
});

test("অনুমতি স্তর: গোপন স্পেস সদস্য দেখে না, সদস্য-নীতিতে সরাসরি সম্পাদনা", () => {
  const svc = new WikiDocsService();
  seeded(svc, { visibility: "private" });
  code(() => svc.getSpace(member, "teacher-guide"), "NOT_FOUND");
  code(() => svc.getPage(member, "teacher-guide", "lesson-plan"),
    "NOT_FOUND");
  assert.equal(svc.listSpaces(member).total, 0);
  assert.equal(svc.search(member, "উদ্দেশ্য").total, 0);
  assert.equal(svc.getPage(editor, "teacher-guide",
    "lesson-plan").slug, "lesson-plan");
  const svc2 = new WikiDocsService();
  seeded(svc2, { editPolicy: "members" });
  const edited = svc2.updatePage(member, "teacher-guide",
    "lesson-plan", { expectedRevisionNo: 1,
      changeNote: "সদস্যের সম্পাদনা",
      bodyBn: "সদস্য সরাসরি সম্পাদনা করে লেখা হালনাগাদ করলেন।",
      bodyEn: "A member edited the writing directly here.",
      originalWork: true });
  assert.equal(edited.currentRevisionNo, 2);
  const svc3 = new WikiDocsService();
  seeded(svc3);
  code(() => svc3.updatePage(member, "teacher-guide", "lesson-plan",
    { expectedRevisionNo: 1, changeNote: "অনুমতি ছাড়া",
      bodyBn: "অনুমতি ছাড়া সম্পাদনার চেষ্টা এখানে হচ্ছে এখন।",
      bodyEn: "Trying to edit without permission here now.",
      originalWork: true }), "FORBIDDEN");
});

test("প্রত্যাহার: খোঁজায় আসে না, সংযোগ ভাঙা, ইতিহাস থাকে; মোছার পদ্ধতি নেই", () => {
  const svc = new WikiDocsService();
  seeded(svc);
  svc.createPage(editor, "teacher-guide", page({
    slug: "index-page", titleBn: "সূচি পৃষ্ঠা",
    titleEn: "Index page",
    bodyBn: "সব নির্দেশিকার সূচি এই পৃষ্ঠা থেকে পাওয়া যাবে।",
    bodyEn: "The index of all guides is on this page.",
    linkSlugs: ["lesson-plan"] }));
  const withdrawn = svc.withdrawPage(editor, "teacher-guide",
    "lesson-plan", { reason: "পুরোনো নির্দেশনা" });
  assert.equal(withdrawn.status, "withdrawn");
  code(() => svc.getPage(member, "teacher-guide", "lesson-plan"),
    "NOT_FOUND");
  assert.equal(svc.search(member, "উদ্দেশ্য").total, 0);
  const broken = svc.brokenLinks(member, "teacher-guide");
  assert.equal(broken.total, 1);
  assert.equal(broken.broken[0].reason, "withdrawn");
  assert.equal(svc.listRevisions(editor, "teacher-guide",
    "lesson-plan").total, 1);
  assert.equal(typeof svc.deletePage, "undefined");
  assert.equal(typeof svc.deleteRevision, "undefined");
});

test("কড়া করা শুধু ওপরে; শিথিল নয়, প্রকাশও আর সত্য থাকে না", async () => {
  const svc = new WikiDocsService({ publishPort });
  seeded(svc, { visibility: "public", editPolicy: "members" });
  await svc.publishPage(admin, "teacher-guide", "lesson-plan", {});
  const tight = svc.tightenSpace(admin, "teacher-guide",
    { visibility: "members", editPolicy: "editors" });
  assert.equal(tight.visibility, "members");
  assert.equal(svc.getPage(member, "teacher-guide",
    "lesson-plan").status, "active");
  code(() => svc.tightenSpace(admin, "teacher-guide",
    { visibility: "public" }), "LOOSENING_FORBIDDEN");
  code(() => svc.tightenSpace(admin, "teacher-guide",
    { editPolicy: "members" }), "LOOSENING_FORBIDDEN");
});

test("বন্ধ অবস্থা ও কিল-সুইচ: লেখা আটকায়, প্রত্যাহার-ফেরানো-কড়া চলে", async () => {
  let enabled = true;
  const svc = new WikiDocsService({
    killSwitch: { isEnabled: (flag) =>
      flag === "wiki-docs" ? enabled : true } });
  seeded(svc);
  svc.updatePage(editor, "teacher-guide", "lesson-plan", {
    expectedRevisionNo: 1, changeNote: "বদল",
    bodyBn: "বন্ধ হওয়ার আগের সম্পাদিত লেখা এখানে রইল এখন।",
    bodyEn: "The edited writing before shutdown stays here.",
    originalWork: true });
  const proposal = svc.createProposal(member, "teacher-guide",
    "lesson-plan", {
      bodyBn: "বন্ধের আগে জমা দেওয়া প্রস্তাবের লেখা এটি।",
      bodyEn: "This proposal was submitted before shutdown.",
      changeNote: "প্রস্তাব", originalWork: true });
  enabled = false;
  code(() => svc.createSpace(admin, space({ slug: "new-space" })),
    "MODULE_DISABLED");
  code(() => svc.updatePage(editor, "teacher-guide", "lesson-plan",
    { expectedRevisionNo: 2, changeNote: "বন্ধে সম্পাদনা",
      bodyBn: "বন্ধ অবস্থায় সম্পাদনার চেষ্টা এখানে হচ্ছে।",
      bodyEn: "Trying to edit while disabled here now.",
      originalWork: true }), "MODULE_DISABLED");
  code(() => svc.approveProposal(editor, "teacher-guide",
    "lesson-plan", proposal.proposalId, {}), "MODULE_DISABLED");
  await rejects(() => svc.publishPage(admin, "teacher-guide",
    "lesson-plan", {}), "MODULE_DISABLED");
  const reverted = svc.revertPage(editor, "teacher-guide",
    "lesson-plan", { targetRevisionNo: 1, reason: "নিরাপত্তা" });
  assert.equal(reverted.currentRevisionNo, 3);
  assert.equal(svc.rejectProposal(editor, "teacher-guide",
    "lesson-plan", proposal.proposalId,
    { reason: "বন্ধ অবস্থায় প্রত্যাখ্যান" }).status, "rejected");
  assert.equal(svc.tightenSpace(admin, "teacher-guide",
    { visibility: "private" }).visibility, "private");
  assert.equal(svc.withdrawPage(editor, "teacher-guide",
    "lesson-plan", { reason: "বন্ধেও প্রত্যাহার" }).status,
  "withdrawn");
  const broken = new WikiDocsService({
    killSwitch: { isEnabled: () => { throw new Error("x"); } } });
  code(() => broken.createSpace(admin, space()), "MODULE_DISABLED");
});

test("পর্দা: একটিমাত্র ভাষা-বদল, মোবাইল-প্রথম, pending-এর সৎ লেবেল দুই ভাষায়", async () => {
  const svc = new WikiDocsService();
  seeded(svc, { visibility: "public" });
  await svc.publishPage(admin, "teacher-guide", "lesson-plan", {});
  const data = await svc.screenData(member, "teacher-guide",
    "lesson-plan");
  const bn = wikiDocsScreen(data, "bn");
  assert.equal(bn.languageToggle.count, 1);
  assert.equal(bn.layout, "mobile_first_cards");
  assert.equal(bn.minTouchTargetPx, 44);
  assert.match(bn.statusLabel, /প্রকাশ বাকি/);
  assert.match(bn.publishPortLabel, /pending/);
  assert.deepEqual(bn.contributors, ["ed-1"]);
  assert.equal(bn.auditChain, false);
  assert.equal(bn.live, false);
  const en = wikiDocsScreen(data, "en");
  assert.match(en.statusLabel, /Publish pending/);
  assert.match(en.publishPortLabel, /not connected/);
  const empty = wikiDocsScreen(await new WikiDocsService()
    .screenData(member), "bn");
  assert.equal(empty.state, "empty");
  assert.ok(empty.emptyLabel);
});

test("পথ-কারখানা HTTP আকারে পুরো প্রবাহ; ভুল পদ্ধতিতে ৪০৫, অজানায় ৪০৪", async () => {
  const svc = new WikiDocsService({ publishPort });
  const handle = createWikiDocsRoutes(svc);
  const base = "/api/platform/wiki-docs";
  let r = await handle({ method: "POST", path: `${base}/spaces`,
    actor: admin, body: space({ visibility: "public" }) });
  assert.equal(r.status, 201);
  r = await handle({ method: "POST",
    path: `${base}/spaces/teacher-guide/pages`,
    actor: editor, body: page() });
  assert.equal(r.status, 201);
  r = await handle({ method: "PUT",
    path: `${base}/spaces/teacher-guide/pages/lesson-plan`,
    actor: editor2, body: { expectedRevisionNo: 1,
      changeNote: "হালনাগাদ",
      bodyBn: "পথ দিয়ে সম্পাদিত লেখা এখানে সংরক্ষিত হলো।",
      bodyEn: "Writing edited through the route is saved.",
      originalWork: true } });
  assert.equal(r.status, 200);
  assert.equal(r.body.currentRevisionNo, 2);
  r = await handle({ method: "GET",
    path: `${base}/spaces/teacher-guide/pages/lesson-plan/revisions`,
    actor: member });
  assert.equal(r.body.total, 2);
  r = await handle({ method: "POST",
    path: `${base}/spaces/teacher-guide/pages/lesson-plan/proposals`,
    actor: member, body: {
      bodyBn: "পথ দিয়ে জমা প্রস্তাবের লেখা এখানে রইল এখন।",
      bodyEn: "Proposal writing submitted through the route.",
      changeNote: "প্রস্তাব", originalWork: true } });
  assert.equal(r.status, 201);
  const proposalId = r.body.proposalId;
  r = await handle({ method: "POST",
    path: `${base}/spaces/teacher-guide/pages/lesson-plan/proposals/${proposalId}/approve`,
    actor: editor, body: {} });
  assert.equal(r.body.status, "approved");
  r = await handle({ method: "GET", path: `${base}/search`,
    actor: member, query: { q: "প্রস্তাবের" } });
  assert.equal(r.body.total, 1);
  r = await handle({ method: "DELETE",
    path: `${base}/spaces/teacher-guide/pages/lesson-plan`,
    actor: admin });
  assert.equal(r.status, 405);
  r = await handle({ method: "GET", path: "/api/other", actor: admin });
  assert.equal(r.status, 404);
  assert.equal(r.body.error.messages.bn.length > 0, true);
  assert.equal(r.body.error.messages.en.length > 0, true);
});

test("মাইগ্রেশন পাঠে যাচাই: ৭ টেবিলে RLS ও down, তারিখ/সময় ও ভুয়া অবদানকারীর কলাম নেই", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_wiki_docs.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_wiki_docs.down.sql", import.meta.url),
  "utf8");
  for (const table of ["spaces", "pages", "revisions", "links",
    "redirects", "proposals", "audit"]) {
    assert.match(sql, new RegExp(
      `CREATE TABLE platform_wiki_docs_${table}`));
    assert.match(sql, new RegExp(
      `ALTER TABLE platform_wiki_docs_${table} ENABLE ROW LEVEL SECURITY`));
    assert.match(sql, new RegExp(
      `ALTER TABLE platform_wiki_docs_${table} FORCE ROW LEVEL SECURITY`));
    assert.match(down, new RegExp(
      `DROP TABLE IF EXISTS platform_wiki_docs_${table}`));
  }
  assert.doesNotMatch(sql,
    /timestamp|timestamptz|created_at|updated_at|published_at/i);
  assert.doesNotMatch(sql, /contributor|view_count|like_count/i);
  assert.match(sql, /original_work = true/);
  assert.match(sql, /status <> 'published' OR publication_ref IS NOT NULL/);
  assert.match(sql, /reviewed_by <> proposer_id/);
});

test("পরিসংখ্যানে গ্রাহক ০, আয় ০, পাইলট ০; অডিটে লেখার মান নেই", () => {
  const svc = new WikiDocsService();
  seeded(svc);
  const stats = svc.stats(admin);
  assert.equal(stats.spaces, 1);
  assert.equal(stats.pages, 1);
  assert.equal(stats.revisions, 1);
  assert.equal(stats.customers, 0);
  assert.equal(stats.revenue, 0);
  assert.equal(stats.pilot, 0);
  assert.equal(stats.auditChain, false);
  const audit = svc.auditTrail(admin);
  assert.ok(audit.total >= 2);
  assert.doesNotMatch(JSON.stringify(audit), /উদ্দেশ্য ও উপকরণ/);
  code(() => svc.stats(editor), "FORBIDDEN");
  code(() => svc.auditTrail(member), "FORBIDDEN");
});
