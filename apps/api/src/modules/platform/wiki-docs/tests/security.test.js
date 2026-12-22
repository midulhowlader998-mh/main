// ধাপ ৯৪০ Security: অনুমতি, ভাড়াটে বিচ্ছিন্নতা, গোপন তথ্য ও
// অপব্যবহার-রোধের পরীক্ষা, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { WikiDocsService } from "../service.js";
import { createWikiDocsRoutes } from "../routes.js";
import { errorMessages } from "../errors.js";

const admin = { tenantId: "school-1", actorId: "ta-1", role: "tenant_admin" };
const editor = { tenantId: "school-1", actorId: "ed-1", role: "editor" };
const member = { tenantId: "school-1", actorId: "m-1", role: "member" };
const otherAdmin = { tenantId: "school-2", actorId: "ta-9", role: "tenant_admin" };
const otherMember = { tenantId: "school-2", actorId: "m-9", role: "member" };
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
function seeded(svc, spaceOver = {}) {
  svc.createSpace(admin, space(spaceOver));
  svc.createPage(editor, "teacher-guide", page());
}

test("দেহে পরিচয়, অবস্থা, প্রকাশ, ভুয়া অবদানকারী বা নকলের দাবি ঢোকালে প্রত্যাখ্যান", async () => {
  const svc = new WikiDocsService();
  svc.createSpace(admin, space());
  for (const forged of [
    { tenantId: "school-2" }, { role: "tenant_admin" },
    { staffGrant: true }, { status: "published" },
    { published: true }, { publicationRef: "pub:fake" },
    { authorId: "ed-9" }, { contributors: ["ghost-1"] },
    { contributorCount: 500 }, { views: 10000 }, { likes: 50 },
    { comments: [] }, { discussion: "open" },
    { importedFrom: "other-wiki" }, { sourceUrl: "x" },
    { revisionNo: 99 }, { deleteHistory: true },
    { publishedAt: "2026-01-01" }, { auditChain: true },
  ]) {
    code(() => svc.createPage(editor, "teacher-guide",
      page(forged)), "FORBIDDEN_FIELD");
  }
  svc.createPage(editor, "teacher-guide", page());
  code(() => svc.createProposal(member, "teacher-guide",
    "lesson-plan", { bodyBn: "প্রস্তাবের লেখা এখানে দেওয়া হলো।",
      bodyEn: "Proposal writing is given here now.",
      changeNote: "প্রস্তাব", originalWork: true,
      status: "approved", reviewedBy: "ed-1" }), "FORBIDDEN_FIELD");
  await rejects(() => svc.publishPage(admin, "teacher-guide",
    "lesson-plan", { publicationRef: "pub:fake" }),
  "FORBIDDEN_FIELD");
});

test("কর্মী ভূমিকা staffGrant থাকলেও denied; সদস্যের grant-এও ক্ষমতা নয়", async () => {
  const svc = new WikiDocsService();
  seeded(svc, { visibility: "public" });
  for (const role of ["staff", "super_admin", "qa", "verifier",
    "support", "platform_admin", "unknown"]) {
    const staff = { tenantId: "school-1", actorId: "s-1", role,
      staffGrant: true };
    code(() => svc.getPage(staff, "teacher-guide", "lesson-plan"),
      "FORBIDDEN");
    code(() => svc.listSpaces(staff), "FORBIDDEN");
    code(() => svc.search(staff, "উদ্দেশ্য"), "FORBIDDEN");
    code(() => svc.stats(staff), "FORBIDDEN");
    code(() => svc.auditTrail(staff), "FORBIDDEN");
    await rejects(() => svc.publishPage(staff, "teacher-guide",
      "lesson-plan", {}), "FORBIDDEN");
  }
  const granted = { ...member, staffGrant: true };
  code(() => svc.createSpace(granted, space({ slug: "member-space" })),
    "FORBIDDEN");
  code(() => svc.updatePage(granted, "teacher-guide", "lesson-plan",
    { expectedRevisionNo: 1, changeNote: "grant দিয়ে",
      bodyBn: "grant দিয়ে সম্পাদনার চেষ্টা এখানে হচ্ছে এখন।",
      bodyEn: "Trying to edit with a grant here now.",
      originalWork: true }), "FORBIDDEN");
});

test("অন্য ভাড়াটের স্পেস, পৃষ্ঠা, ইতিহাস, প্রস্তাব সব পথে NOT_FOUND", async () => {
  const svc = new WikiDocsService();
  seeded(svc, { visibility: "public" });
  const proposal = svc.createProposal(member, "teacher-guide",
    "lesson-plan", {
      bodyBn: "সদস্যের প্রস্তাবিত নতুন লেখা এখানে রইল এখন।",
      bodyEn: "The member's proposed new writing stays here.",
      changeNote: "প্রস্তাব", originalWork: true });
  for (const actor of [otherAdmin, otherMember]) {
    code(() => svc.getSpace(actor, "teacher-guide"), "NOT_FOUND");
    code(() => svc.getPage(actor, "teacher-guide", "lesson-plan"),
      "NOT_FOUND");
    code(() => svc.listRevisions(actor, "teacher-guide",
      "lesson-plan"), "NOT_FOUND");
    code(() => svc.listProposals(actor, "teacher-guide",
      "lesson-plan"), "NOT_FOUND");
    code(() => svc.brokenLinks(actor, "teacher-guide"), "NOT_FOUND");
    assert.equal(svc.listSpaces(actor).total, 0);
    assert.equal(svc.search(actor, "উদ্দেশ্য").total, 0);
  }
  code(() => svc.approveProposal(otherAdmin, "teacher-guide",
    "lesson-plan", proposal.proposalId, {}), "NOT_FOUND");
  await rejects(() => svc.publishPage(otherAdmin, "teacher-guide",
    "lesson-plan", {}), "NOT_FOUND");
  // অন্য ভাড়াটে একই ঠিকানা-নামে নিজের স্পেস বানাতে পারে,
  // তাতে প্রথমটির কিছু বদলায় না।
  svc.createSpace(otherAdmin, space());
  assert.equal(svc.getSpace(admin, "teacher-guide").ownerId, "ta-1");
  assert.equal(svc.stats(admin).spaces, 1);
});

test("গোপন স্পেসের অস্তিত্ব ফাঁস নয়; প্রস্তাবের লেখা অনুমোদনের আগে সবার নয়", () => {
  const svc = new WikiDocsService();
  seeded(svc, { visibility: "private" });
  let message = "";
  try { svc.getSpace(member, "teacher-guide"); }
  catch (e) { message = errorMessages(e.code).bn; }
  assert.doesNotMatch(message, /শিক্ষক নির্দেশিকা|গোপন/);
  const svc2 = new WikiDocsService();
  seeded(svc2);
  const proposal = svc2.createProposal(member, "teacher-guide",
    "lesson-plan", {
      bodyBn: "অনুমোদনের আগে গোপন থাকা প্রস্তাবের লেখা এটি।",
      bodyEn: "This proposal writing stays private pre-approval.",
      changeNote: "প্রস্তাব", originalWork: true });
  const other = { tenantId: "school-1", actorId: "m-2",
    role: "member" };
  assert.equal(svc2.listProposals(other, "teacher-guide",
    "lesson-plan").total, 0);
  code(() => svc2.withdrawProposal(other, "teacher-guide",
    "lesson-plan", proposal.proposalId, { reason: "অন্যের প্রস্তাব" }),
  "NOT_FOUND");
  assert.equal(svc2.listProposals(member, "teacher-guide",
    "lesson-plan").total, 1);
  assert.equal(svc2.listProposals(editor, "teacher-guide",
    "lesson-plan").total, 1);
});

test("নিজের সংস্করণ নিজে প্রকাশ নয়, নিজের প্রস্তাব নিজে পর্যালোচনা নয়", async () => {
  const svc = new WikiDocsService({
    publishPort: async ({ pageSlug, contentHash }) => ({
      published: true, pageSlug, contentHash,
      publicationRef: `pub:${pageSlug}` }) });
  seeded(svc, { visibility: "public" });
  await rejects(() => svc.publishPage(editor, "teacher-guide",
    "lesson-plan", {}), "SELF_PUBLISH");
  const proposal = svc.createProposal(editor, "teacher-guide",
    "lesson-plan", {
      bodyBn: "সম্পাদকের নিজের প্রস্তাবের লেখা এখানে রইল।",
      bodyEn: "The editor's own proposal writing stays here.",
      changeNote: "নিজের প্রস্তাব", originalWork: true });
  code(() => svc.approveProposal(editor, "teacher-guide",
    "lesson-plan", proposal.proposalId, {}), "SELF_REVIEW");
  code(() => svc.rejectProposal(editor, "teacher-guide",
    "lesson-plan", proposal.proposalId, { reason: "নিজের" }),
  "SELF_REVIEW");
  code(() => svc.createSpace(editor, space({ slug: "editor-space" })),
    "FORBIDDEN");
  code(() => svc.tightenSpace(editor, "teacher-guide",
    { visibility: "private" }), "FORBIDDEN");
});

test("স্ক্রিপ্ট, বাইরের লিংক ও গোপন তথ্য পৃষ্ঠা-প্রস্তাবে ঢোকে না, ইতিহাসেও নয়", () => {
  const svc = new WikiDocsService();
  svc.createSpace(admin, space());
  for (const bad of [
    "<script>alert(1)</script> লেখা এখানে আছে এখন।",
    "বাইরের লিংক https://example.com এখানে দেওয়া হলো।",
    "গোপন তথ্য password: hunter2 এখানে লেখা আছে।",
    "টোকেন token: abc123 এখানে লেখা আছে এখন।",
  ]) {
    assert.throws(() => svc.createPage(editor, "teacher-guide",
      page({ slug: "bad-page", bodyBn: bad })),
    (e) => ["PLAIN_TEXT_ONLY", "SECRET_IN_CONTENT"]
      .includes(e.code));
  }
  svc.createPage(editor, "teacher-guide", page());
  code(() => svc.updatePage(editor, "teacher-guide", "lesson-plan",
    { expectedRevisionNo: 1, changeNote: "গোপন ঢোকানো",
      bodyBn: "সম্পাদনায় api_key: xyz গোপন তথ্য ঢোকানো হচ্ছে।",
      bodyEn: "Trying to insert a secret through an edit.",
      originalWork: true }), "SECRET_IN_CONTENT");
  const history = svc.listRevisions(member, "teacher-guide",
    "lesson-plan");
  assert.equal(history.total, 1);
  assert.doesNotMatch(JSON.stringify(history), /hunter2|api_key/);
  assert.doesNotMatch(JSON.stringify(svc.auditTrail(admin)),
    /উদ্দেশ্য ও উপকরণ/);
});

test("শ্রেণিবদ্ধ চক্র, অতিদীর্ঘ লেখা ও সীমা কার্যকর; দ্বৈত জমায় দ্বৈত ফল নয়", () => {
  const svc = new WikiDocsService({ maxPagesPerSpace: 2 });
  seeded(svc);
  svc.createPage(editor, "teacher-guide", page({
    slug: "child-page", parentSlug: "lesson-plan",
    titleBn: "সন্তান পৃষ্ঠা", titleEn: "Child page",
    bodyBn: "সন্তান পৃষ্ঠার নিজস্ব লেখা এখানে দেওয়া হলো।",
    bodyEn: "The child page has its own writing here." }));
  code(() => svc.updatePage(editor, "teacher-guide", "lesson-plan",
    { expectedRevisionNo: 1, changeNote: "চক্র তৈরি",
      parentSlug: "child-page", originalWork: true }), "VALIDATION");
  code(() => svc.createPage(editor, "teacher-guide", page({
    slug: "third-page",
    bodyBn: "সীমা পেরিয়ে তৃতীয় পৃষ্ঠা বানানোর চেষ্টা হচ্ছে।",
    bodyEn: "Trying to create a third page beyond the limit." })),
  "LIMIT_REACHED");
  const svc2 = new WikiDocsService();
  svc2.createSpace(admin, space());
  const first = svc2.createPage(editor, "teacher-guide", page());
  const again = svc2.createPage(editor, "teacher-guide", page());
  assert.equal(first.alreadyExists, false);
  assert.equal(again.alreadyExists, true);
  assert.equal(svc2.listPages(member, "teacher-guide").total, 1);
  code(() => svc2.createPage(editor, "teacher-guide", page({
    bodyBn: "একই ঠিকানায় ভিন্ন লেখা বসানোর চেষ্টা হচ্ছে।",
    bodyEn: "Trying different writing on the same address." })),
  "SLUG_EXISTS");
  code(() => svc2.createPage(editor, "teacher-guide", page({
    slug: "long-page", bodyBn: "অ".repeat(100001),
    bodyEn: "A very long page body goes here for testing." })),
  "VALIDATION");
  const p1 = svc2.createProposal(member, "teacher-guide",
    "lesson-plan", {
      bodyBn: "দ্বৈত প্রস্তাব যাচাইয়ের লেখা এখানে দেওয়া হলো।",
      bodyEn: "Writing to verify duplicate proposals here.",
      changeNote: "প্রস্তাব", originalWork: true });
  const p2 = svc2.createProposal(member, "teacher-guide",
    "lesson-plan", {
      bodyBn: "দ্বৈত প্রস্তাব যাচাইয়ের লেখা এখানে দেওয়া হলো।",
      bodyEn: "Writing to verify duplicate proposals here.",
      changeNote: "প্রস্তাব", originalWork: true });
  assert.equal(p1.proposalId, p2.proposalId);
  assert.equal(p2.alreadyExists, true);
});

test("ফেরত কপি বদলালে মূল রেকর্ড অক্ষত; পথে দেহের ভূমিকা কাজ করে না", async () => {
  const svc = new WikiDocsService();
  seeded(svc);
  const view = svc.getPage(member, "teacher-guide", "lesson-plan");
  view.contributors.push("ghost-1");
  view.bodyBn = "বদলে দেওয়া কপি";
  const again = svc.getPage(member, "teacher-guide", "lesson-plan");
  assert.deepEqual(again.contributors, ["ed-1"]);
  assert.match(again.bodyBn, /উদ্দেশ্য/);
  const handle = createWikiDocsRoutes(svc);
  const r = await handle({ method: "POST",
    path: "/api/platform/wiki-docs/spaces",
    actor: member,
    body: { ...space({ slug: "forged-space" }),
      role: "tenant_admin", tenantId: "school-2" } });
  assert.equal(r.status, 403);
  assert.equal(svc.listSpaces(admin).total, 1);
});
