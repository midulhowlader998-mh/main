// ধাপ ৮৮৫ Security: অনুমতি, ভাড়াটে বিচ্ছিন্নতা, গোপন তথ্য ও
// অপব্যবহার-রোধের পরীক্ষা, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { BlogService } from "../service.js";
import { createBlogRoutes } from "../routes.js";
import { errorMessages } from "../errors.js";

const admin = { tenantId: "school-1", actorId: "ta-1", role: "tenant_admin" };
const editor = { tenantId: "school-1", actorId: "ed-1", role: "editor" };
const author = { tenantId: "school-1", actorId: "au-1", role: "author" };
const author2 = { tenantId: "school-1", actorId: "au-2", role: "author" };
const member = { tenantId: "school-1", actorId: "m-1", role: "member" };
const otherAdmin = { tenantId: "school-2", actorId: "ta-9", role: "tenant_admin" };
const otherMember = { tenantId: "school-2", actorId: "m-9", role: "member" };
const code = (fn, expected) => assert.throws(fn,
  (e) => e.code === expected);
const rejects = async (fn, expected) => assert.rejects(fn,
  (e) => e.code === expected);
const post = (over = {}) => ({
  slug: "fraction-basics", titleBn: "ভগ্নাংশের মূল ধারণা",
  titleEn: "Fraction basics",
  bodyBn: "ভগ্নাংশ মানে একটি পুরো জিনিসের সমান অংশ।",
  bodyEn: "A fraction is an equal part of a whole.",
  originalWork: true, ...over });
const publishPort = async ({ slug, contentHash }) => ({
  published: true, slug, contentHash,
  publicationRef: `pub:${slug}` });
const moderationPort = async ({ commentId, contentHash }) => ({
  approved: true, commentId, contentHash,
  moderationRef: `mod:${commentId}` });
function profile(svc, actor = author) {
  return svc.createAuthorProfile(actor, {
    displayNameBn: "লেখক এক", displayNameEn: "Author One" });
}
async function publishedPost(svc) {
  profile(svc);
  await svc.createPost(author, post());
  await svc.submitPost(author, "fraction-basics", {});
  return svc.publishPost(editor, "fraction-basics", {});
}

test("দেহে পরিচয়, অবস্থা, প্রকাশ, জনপ্রিয়তা বা নকলের দাবি ঢোকালে প্রত্যাখ্যান", async () => {
  const svc = new BlogService({ publishPort });
  profile(svc);
  for (const forged of [
    { tenantId: "school-2" }, { role: "tenant_admin" },
    { staffGrant: true }, { status: "published" },
    { published: true }, { publicationRef: "pub:fake" },
    { authorId: "au-2" }, { views: 10000 }, { likes: 500 },
    { readerCount: 999 }, { followers: 42 },
    { importedFrom: "other-blog" }, { sourceUrl: "x" },
    { publishedAt: "2026-01-01" }, { auditChain: true },
  ]) {
    await rejects(() => svc.createPost(author,
      post(forged)), "FORBIDDEN_FIELD");
  }
  await publishedPost(new BlogService({ publishPort }));
  const svc2 = new BlogService({ publishPort, moderationPort });
  await publishedPost(svc2);
  await rejects(() => svc2.createComment(member, "fraction-basics",
    { body: "মন্তব্য", status: "approved",
      moderationRef: "mod:fake" }), "FORBIDDEN_FIELD");
});

test("কর্মী ভূমিকা staffGrant থাকলেও denied; সদস্যের grant-এও ক্ষমতা নয়", async () => {
  const svc = new BlogService({ publishPort, moderationPort });
  await publishedPost(svc);
  for (const role of ["staff", "super_admin", "qa", "verifier",
    "support", "platform_admin", "unknown"]) {
    const staff = { tenantId: "school-1", actorId: "s-1", role,
      staffGrant: true };
    await rejects(() => svc.getPost(staff, "fraction-basics"),
      "FORBIDDEN");
    await rejects(() => svc.listPosts(staff), "FORBIDDEN");
    await rejects(() => svc.createComment(staff, "fraction-basics",
      { body: "মন্তব্য" }), "FORBIDDEN");
    code(() => svc.stats(staff), "FORBIDDEN");
    code(() => svc.auditTrail(staff), "FORBIDDEN");
    code(() => svc.subscribe(staff, {}), "FORBIDDEN");
  }
  const granted = { ...member, staffGrant: true };
  await rejects(() => svc.createPost(granted, post({
    slug: "member-post" })), "FORBIDDEN");
  await rejects(() => svc.publishPost(granted, "fraction-basics", {}),
    "FORBIDDEN");
});

test("ভূমিকার সীমা: সদস্য লেখে না, লেখক প্রকাশ/মডারেশন নয়, সম্পাদক অন্যের প্রোফাইল নয়", async () => {
  const svc = new BlogService({ publishPort, moderationPort });
  await publishedPost(svc);
  const comment = await svc.createComment(member, "fraction-basics",
    { body: "মন্তব্য।" });
  await rejects(() => svc.createPost(member, post({
    slug: "member-post" })), "FORBIDDEN");
  code(() => svc.createAuthorProfile(member, {
    displayNameBn: "সদস্য", displayNameEn: "Member" }), "FORBIDDEN");
  await rejects(() => svc.publishPost(author, "fraction-basics", {}),
    "FORBIDDEN");
  await rejects(() => svc.approveComment(author, "fraction-basics",
    comment.commentId, {}), "FORBIDDEN");
  await rejects(() => svc.rejectComment(member, "fraction-basics",
    comment.commentId, { reason: "কারণ" }), "FORBIDDEN");
  code(() => svc.updateAuthorProfile(editor, "au-1",
    { displayNameBn: "বদল" }), "NOT_FOUND");
  code(() => svc.withdrawAuthorProfile(author2, "au-1",
    { reason: "কারণ" }), "NOT_FOUND");
});

test("অন্য ভাড়াটের লেখা, খসড়া ও মন্তব্য সব পথে NOT_FOUND, তালিকায়ও নয়", async () => {
  const svc = new BlogService({ publishPort, moderationPort });
  profile(svc);
  await svc.createPost(author, post());
  await rejects(() => svc.getPost(otherMember, "fraction-basics"),
    "NOT_FOUND");
  await rejects(() => svc.updatePost(otherAdmin, "fraction-basics",
    { originalWork: true }), "NOT_FOUND");
  await rejects(() => svc.withdrawPost(otherAdmin, "fraction-basics",
    { reason: "কারণ" }), "NOT_FOUND");
  assert.equal((await svc.listPosts(otherMember)).total, 0);
  await svc.submitPost(author, "fraction-basics", {});
  await svc.publishPost(editor, "fraction-basics", {});
  const comment = await svc.createComment(member, "fraction-basics",
    { body: "গোপন মন্তব্য।" });
  await rejects(() => svc.getPost(otherMember, "fraction-basics"),
    "NOT_FOUND");
  await rejects(() => svc.listComments(otherMember,
    "fraction-basics"), "NOT_FOUND");
  await rejects(() => svc.approveComment(otherAdmin,
    "fraction-basics", comment.commentId, {}), "NOT_FOUND");
  code(() => svc.getAuthorProfile(otherMember, "au-1"), "NOT_FOUND");
  // অন্য ভাড়াটে একই ঠিকানা-নামে নিজের লেখা বানাতে পারে।
  profile(svc, { ...otherAdmin, role: "author" });
  const own = await svc.createPost(
    { ...otherAdmin, role: "author" }, post());
  assert.equal(own.status, "draft");
  assert.equal((await svc.getPost(member, "fraction-basics")).status,
    "published");
});

test("অন্য লেখকের খসড়া দেখা/বদলানো নয়; মন্তব্যকারীর পরিচয় প্রকাশ্য নয়", async () => {
  const svc = new BlogService({ publishPort, moderationPort });
  profile(svc); profile(svc, author2);
  await svc.createPost(author, post());
  await rejects(() => svc.getPost(author2, "fraction-basics"),
    "NOT_FOUND");
  await rejects(() => svc.updatePost(author2, "fraction-basics",
    { originalWork: true, titleBn: "চুরি" }), "NOT_FOUND");
  await rejects(() => svc.withdrawPost(author2, "fraction-basics",
    { reason: "কারণ" }), "NOT_FOUND");
  await svc.submitPost(author, "fraction-basics", {});
  await svc.publishPost(editor, "fraction-basics", {});
  const comment = await svc.createComment(member, "fraction-basics",
    { body: "আমার মন্তব্য।" });
  await svc.approveComment(editor, "fraction-basics",
    comment.commentId, {});
  const seen = await svc.listComments(author2, "fraction-basics");
  assert.equal(seen.total, 1);
  assert.equal(seen.comments[0].commenterId, null);
  assert.equal(seen.comments[0].moderatedBy, null);
  assert.doesNotMatch(JSON.stringify(seen), /m-1/);
  // অন্যের মন্তব্য প্রত্যাহার নয়।
  await rejects(() => svc.withdrawComment(author2,
    "fraction-basics", comment.commentId, { reason: "কারণ" }),
  "NOT_FOUND");
});

test("স্ক্রিপ্ট, HTML, ক্ষতিকর লিংক, যোগাযোগ ও গোপন তথ্য লেখা/মন্তব্যে ঢোকে না", async () => {
  const svc = new BlogService({ publishPort, moderationPort });
  profile(svc);
  for (const bodyBn of [
    "লেখা <script>alert(1)</script> এখানে",
    "দেখুন https://evil.example পাতায়",
    "password: hunter2 লিখে রাখলাম এখানে",
  ]) {
    await rejects(() => svc.createPost(author, post({ bodyBn })),
      bodyBn.includes("password")
        ? "SECRET_IN_CONTENT" : "PLAIN_TEXT_ONLY");
  }
  await publishedPost(new BlogService({ publishPort }));
  const svc2 = new BlogService({ publishPort, moderationPort });
  await publishedPost(svc2);
  for (const [body, expected] of [
    ["<img src=x onerror=alert(1)>", "PLAIN_TEXT_ONLY"],
    ["এখানে যান www.evil.example", "PLAIN_TEXT_ONLY"],
    ["আমাকে লিখুন someone@example.com", "CONTACT_NOT_ALLOWED"],
    ["api_key=abc123 গোপন", "SECRET_IN_CONTENT"],
  ]) {
    await rejects(() => svc2.createComment(member,
      "fraction-basics", { body }), expected);
  }
  await rejects(() => svc2.createPost(author, post({
    slug: "cover-post", coverRef: "https://evil.example/x.png",
    bodyBn: "ছবির লেখা এখানে আলাদা করে আছে।",
    bodyEn: "A separate post about a cover here." })), "VALIDATION");
});

test("শিথিল করার পথ নেই: প্রবেশ, পর্যালোচনা, মন্তব্য, দর্শক-শ্রেণি — কোনোটাই নয়", async () => {
  const svc = new BlogService({ publishPort, moderationPort });
  profile(svc);
  await svc.createPost(author, post({ accessClass: "members" }));
  await rejects(() => svc.updatePost(author, "fraction-basics",
    { accessClass: "public", originalWork: true }),
  "LOOSENING_FORBIDDEN");
  await rejects(() => svc.tightenPost(editor, "fraction-basics",
    { accessClass: "public" }), "LOOSENING_FORBIDDEN");
  await rejects(() => svc.tightenPost(editor, "fraction-basics",
    { requireReview: false }), "LOOSENING_FORBIDDEN");
  await rejects(() => svc.tightenPost(editor, "fraction-basics",
    { disableComments: false }), "LOOSENING_FORBIDDEN");
  await svc.tightenPost(editor, "fraction-basics",
    { disableComments: true });
  await rejects(() => svc.updatePost(author, "fraction-basics",
    { commentsEnabled: true, originalWork: true }),
  "LOOSENING_FORBIDDEN");
  await rejects(() => svc.updatePost(author, "fraction-basics",
    { audienceClass: "teen", originalWork: true }),
  "CHILD_SAFETY");
  // মন্তব্য বন্ধ লেখায় মন্তব্য নয়।
  await svc.submitPost(author, "fraction-basics", {});
  await svc.publishPost(editor, "fraction-basics", {});
  await rejects(() => svc.createComment(member, "fraction-basics",
    { body: "মন্তব্য" }), "COMMENTS_DISABLED");
});

test("পথ-স্তরে দাবি ঢোকানো ও কর্মী পরিচয় আটকায়; ত্রুটিতে ফাঁস নেই", async () => {
  const svc = new BlogService({ publishPort, moderationPort });
  const handle = createBlogRoutes(svc);
  const base = "/api/platform/blog";
  const staff = await handle({ method: "GET", path: `${base}/posts`,
    actor: { tenantId: "school-1", actorId: "s-1",
      role: "super_admin", staffGrant: true } });
  assert.equal(staff.status, 403);
  profile(svc);
  const forged = await handle({ method: "POST", path: `${base}/posts`,
    actor: author, body: { ...post(), tenantId: "school-2",
      published: true, views: 1000 } });
  assert.equal(forged.status, 400);
  assert.equal(forged.body.error.code, "FORBIDDEN_FIELD");
  await svc.createPost(author, post());
  const other = await handle({ method: "GET",
    path: `${base}/posts/fraction-basics`, actor: otherMember });
  assert.equal(other.status, 404);
  assert.doesNotMatch(JSON.stringify(other.body), /ভগ্নাংশ মানে/);
  for (const codeName of ["FORBIDDEN", "NOT_FOUND", "CHILD_SAFETY",
    "ORIGINALITY_CONFLICT", "MODULE_DISABLED",
    "COMMENTS_DISABLED"]) {
    const messages = errorMessages(codeName);
    assert.ok(messages.bn.length > 0);
    assert.ok(messages.en.length > 0);
  }
});

test("ফেরত কপি বদলালে মূল রেকর্ড অক্ষত; বড় ইনপুট ও সীমা কার্যকর", async () => {
  const svc = new BlogService({ publishPort, moderationPort,
    maxPostsPerTenant: 1, maxCommentsPerPost: 1 });
  await publishedPost(svc);
  const view = await svc.getPost(editor, "fraction-basics");
  view.titleBn = "বদলে দিলাম";
  view.categoryKeys.push("hacked");
  view.revisions.length = 0;
  const again = await svc.getPost(editor, "fraction-basics");
  assert.equal(again.titleBn, "ভগ্নাংশের মূল ধারণা");
  assert.equal(again.revisions.length, 1);
  await rejects(() => svc.createPost(author, post({
    slug: "second-post", bodyBn: "দ্বিতীয় লেখা এখানে আছে।",
    bodyEn: "The second post is here now." })), "LIMIT_REACHED");
  await svc.createComment(member, "fraction-basics",
    { body: "একটি মন্তব্য।" });
  const member2 = { tenantId: "school-1", actorId: "m-2",
    role: "member" };
  await rejects(() => svc.createComment(member2, "fraction-basics",
    { body: "আরেকটি মন্তব্য।" }), "LIMIT_REACHED");
  await rejects(() => svc.createComment(member2, "fraction-basics",
    { body: "ক".repeat(2001) }), "VALIDATION");
  await rejects(() => svc.updatePost(author, "fraction-basics",
    { bodyBn: "ক".repeat(50001), originalWork: true }), "VALIDATION");
});
