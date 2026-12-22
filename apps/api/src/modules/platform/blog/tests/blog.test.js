// ধাপ ৮৮১–৮৮৫ QA: মূল প্রবাহের পরীক্ষা, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { BlogService, BLOG_ROLES, AUDIENCE_CLASSES, ACCESS_CLASSES,
  PUBLISH_RULES, POST_STATES, COMMENT_STATES } from "../service.js";
import { blogScreen } from "../screen.js";
import { createBlogRoutes, BLOG_ROUTES } from "../routes.js";

const admin = { tenantId: "school-1", actorId: "ta-1", role: "tenant_admin" };
const editor = { tenantId: "school-1", actorId: "ed-1", role: "editor" };
const author = { tenantId: "school-1", actorId: "au-1", role: "author" };
const author2 = { tenantId: "school-1", actorId: "au-2", role: "author" };
const member = { tenantId: "school-1", actorId: "m-1", role: "member" };
const code = (fn, expected) => assert.throws(fn,
  (e) => e.code === expected);
const rejects = async (fn, expected) => assert.rejects(fn,
  (e) => e.code === expected);
const post = (over = {}) => ({
  slug: "fraction-basics", titleBn: "ভগ্নাংশের মূল ধারণা",
  titleEn: "Fraction basics",
  bodyBn: "ভগ্নাংশ মানে একটি পুরো জিনিসের সমান অংশ।",
  bodyEn: "A fraction is an equal part of a whole.",
  categoryKeys: ["math"], tagKeys: ["class-six"],
  originalWork: true, ...over });
const publishPort = async ({ slug, contentHash }) => ({
  published: true, slug, contentHash,
  publicationRef: `pub:${slug}` });
const moderationPort = async ({ commentId, contentHash }) => ({
  approved: true, commentId, contentHash,
  moderationRef: `mod:${commentId}` });
const entitlementPort = async ({ slug }) => ({
  entitled: true, slug, entitlementRef: `ent:${slug}` });
function profile(svc, actor = author) {
  return svc.createAuthorProfile(actor, {
    displayNameBn: "লেখক এক", displayNameEn: "Author One" });
}
async function publishedPost(svc, over = {}) {
  profile(svc);
  await svc.createPost(author, post(over));
  await svc.submitPost(author, "fraction-basics", {});
  return svc.publishPost(editor, "fraction-basics", {});
}

test("গণনা বাঁধা: ভূমিকা ৪, শ্রেণি ৪, প্রবেশ ৩, প্রকাশ-নিয়ম ২, অবস্থা ৬+৬, পথ ২৫", () => {
  assert.equal(BLOG_ROLES.length, 4);
  assert.equal(AUDIENCE_CLASSES.length, 4);
  assert.equal(ACCESS_CLASSES.length, 3);
  assert.equal(PUBLISH_RULES.length, 2);
  assert.equal(POST_STATES.length, 6);
  assert.equal(COMMENT_STATES.length, 6);
  assert.equal(BLOG_ROUTES.length, 25);
  assert.equal(new Set(BLOG_ROUTES).size, 25);
  assert.ok(BLOG_ROUTES.every((r) =>
    r.includes("/api/platform/blog/")));
});

test("পুরো প্রবাহ: প্রোফাইল, খসড়া, পর্যালোচনা, সম্পাদকের প্রকাশ, পাঠকের পড়া ও মন্তব্য", async () => {
  const svc = new BlogService({ publishPort, moderationPort });
  profile(svc);
  const draft = await svc.createPost(author, post());
  assert.equal(draft.status, "draft");
  assert.equal(draft.publicVisible, false);
  // পাঠকের কাছে খসড়া অস্তিত্বহীন।
  await rejects(() => svc.getPost(member, "fraction-basics"),
    "NOT_FOUND");
  await svc.submitPost(author, "fraction-basics", {});
  const published = await svc.publishPost(editor, "fraction-basics",
    {});
  assert.equal(published.status, "published");
  assert.equal(published.publicationRef, "pub:fraction-basics");
  assert.equal(published.publicVisible, true);
  const read = await svc.getPost(member, "fraction-basics");
  assert.match(read.bodyBn, /ভগ্নাংশ/);
  const comment = await svc.createComment(member, "fraction-basics",
    { body: "খুব উপকারী লেখা, ধন্যবাদ।" });
  assert.equal(comment.status, "pending_moderation");
  assert.equal(comment.visible, false);
  const approved = await svc.approveComment(editor,
    "fraction-basics", comment.commentId, {});
  assert.equal(approved.status, "approved");
  assert.equal(approved.visible, true);
  const list = await svc.listComments(member, "fraction-basics");
  assert.equal(list.total, 1);
  const otherReader = { tenantId: "school-1", actorId: "m-2",
    role: "member" };
  const seen = await svc.listComments(otherReader, "fraction-basics");
  assert.equal(seen.comments[0].commenterId, null);
});

test("প্রকাশ-পোর্ট অসংযুক্ত: publish_pending, প্রকাশিত নয়, পাঠকের কাছে নেই", async () => {
  const svc = new BlogService({ moderationPort });
  profile(svc);
  await svc.createPost(author, post());
  await svc.submitPost(author, "fraction-basics", {});
  const pending = await svc.publishPost(editor, "fraction-basics", {});
  assert.equal(pending.status, "publish_pending");
  assert.equal(pending.publicationStatus, "pending_port_unbound");
  assert.equal(pending.publicationRef, null);
  assert.equal(pending.publicVisible, false);
  await rejects(() => svc.getPost(member, "fraction-basics"),
    "NOT_FOUND");
  const stats = svc.stats(admin);
  assert.equal(stats.publishPending, 1);
  assert.equal(stats.published, 0);
});

test("প্রকাশ-পোর্ট অস্বীকার, ব্যর্থতা, অমিল — সব publish_pending", async () => {
  for (const port of [
    async () => ({ published: false }),
    async () => { throw new Error("down"); },
    async () => ({ published: true, slug: "other-post",
      publicationRef: "pub:other" }),
    async () => ({ published: true }),
  ]) {
    const svc = new BlogService({ publishPort: port });
    profile(svc);
    await svc.createPost(author, post());
    await svc.submitPost(author, "fraction-basics", {});
    const pending = await svc.publishPost(editor,
      "fraction-basics", {});
    assert.equal(pending.status, "publish_pending");
    assert.equal(pending.publicationRef, null);
  }
});

test("মডারেশন-পোর্ট অসংযুক্ত: মানুষের অনুমোদনেও মন্তব্য moderation_pending, দৃশ্যমান নয়", async () => {
  const svc = new BlogService({ publishPort });
  await publishedPost(svc);
  const comment = await svc.createComment(member, "fraction-basics",
    { body: "ভালো লেগেছে।" });
  const pending = await svc.approveComment(editor, "fraction-basics",
    comment.commentId, {});
  assert.equal(pending.status, "moderation_pending");
  assert.equal(pending.moderationStatus, "pending_port_unbound");
  assert.equal(pending.moderationRef, null);
  assert.equal(pending.visible, false);
  // অন্য পাঠকের তালিকায় মন্তব্যটি নেই।
  const other = { tenantId: "school-1", actorId: "m-2",
    role: "member" };
  assert.equal((await svc.listComments(other, "fraction-basics"))
    .total, 0);
  const stats = svc.stats(admin);
  assert.equal(stats.moderationPending, 1);
});

test("মডারেশন-পোর্ট অস্বীকার, ব্যর্থতা, অমিল — সব moderation_pending", async () => {
  for (const port of [
    async () => ({ approved: false }),
    async () => { throw new Error("down"); },
    async () => ({ approved: true, commentId: "c-999",
      moderationRef: "mod:x" }),
    async () => ({ approved: true }),
  ]) {
    const svc = new BlogService({ publishPort,
      moderationPort: port });
    await publishedPost(svc);
    const comment = await svc.createComment(member,
      "fraction-basics", { body: "মন্তব্য।" });
    const pending = await svc.approveComment(editor,
      "fraction-basics", comment.commentId, {});
    assert.equal(pending.status, "moderation_pending");
    assert.equal(pending.visible, false);
  }
});

test("entitlement পোর্ট অসংযুক্ত: সীমাবদ্ধ লেখার মূল অংশ আটকানো pending; পোর্ট থাকলে পড়া যায়", async () => {
  const svc = new BlogService({ publishPort, moderationPort });
  await publishedPost(svc, { accessClass: "entitled" });
  const withheld = await svc.getPost(member, "fraction-basics");
  assert.equal(withheld.bodyBn, null);
  assert.equal(withheld.bodyWithheld, true);
  assert.equal(withheld.entitlementStatus, "pending_port_unbound");
  const svc2 = new BlogService({ publishPort, moderationPort,
    entitlementPort });
  await publishedPost(svc2, { accessClass: "entitled" });
  const read = await svc2.getPost(member, "fraction-basics");
  assert.match(read.bodyBn, /ভগ্নাংশ/);
  assert.equal(read.entitlementStatus, "entitled");
});

test("একই ঠিকানা-নামে ভিন্ন লেখা নয়; হুবহু দ্বৈত জমায় একই ফল; ঠিকানা-নাম বদলানো যায় না", async () => {
  const svc = new BlogService({ publishPort });
  profile(svc);
  await svc.createPost(author, post());
  const again = await svc.createPost(author, post());
  assert.equal(again.alreadyExists, true);
  await rejects(() => svc.createPost(author,
    post({ titleBn: "অন্য শিরোনাম" })), "SLUG_EXISTS");
  await rejects(() => svc.updatePost(author, "fraction-basics",
    { slug: "new-slug", originalWork: true }), "FORBIDDEN_FIELD");
});

test("অন্যের লেখা নকল নয়: ঘোষণা ছাড়া নয়, হুবহু একই মূল লেখা অন্য নামে নয়", async () => {
  const svc = new BlogService({ publishPort });
  profile(svc); profile(svc, author2);
  await rejects(() => svc.createPost(author,
    post({ originalWork: false })), "ORIGINALITY_REQUIRED");
  const noAttest = post(); delete noAttest.originalWork;
  await rejects(() => svc.createPost(author, noAttest),
    "ORIGINALITY_REQUIRED");
  await svc.createPost(author, post());
  await rejects(() => svc.createPost(author2,
    post({ slug: "copied-post", titleBn: "নকল শিরোনাম",
      titleEn: "Copied title" })), "ORIGINALITY_CONFLICT");
});

test("লেখক-প্রোফাইল ছাড়া লেখা নয়; প্রোফাইলে যোগাযোগ প্রকাশ্য নয়", async () => {
  const svc = new BlogService({ publishPort });
  await rejects(() => svc.createPost(author, post()),
    "AUTHOR_PROFILE_REQUIRED");
  code(() => svc.createAuthorProfile(author, {
    displayNameBn: "লেখক", displayNameEn: "Author",
    bioBn: "যোগাযোগ করুন someone@example.com ঠিকানায়",
    bioEn: "Contact me" }), "CONTACT_NOT_ALLOWED");
  profile(svc);
  const view = svc.getAuthorProfile(member, "au-1");
  assert.equal(view.displayNameBn, "লেখক এক");
  assert.ok(!("email" in view) && !("phone" in view));
});

test("প্রকাশিত লেখা বদলালে আবার খসড়া; সংশোধনের ইতিহাস থাকে", async () => {
  const svc = new BlogService({ publishPort, moderationPort });
  await publishedPost(svc);
  const edited = await svc.updatePost(author, "fraction-basics", {
    bodyBn: "ভগ্নাংশ মানে সমান ভাগের একটি অংশ, নতুন করে লেখা।",
    originalWork: true });
  assert.equal(edited.status, "draft");
  assert.equal(edited.publicationRef, null);
  assert.equal(edited.revisions.length, 2);
  await rejects(() => svc.getPost(member, "fraction-basics"),
    "NOT_FOUND");
});

test("পরিবর্তন-চাওয়া ও আবার জমা; নিজের লেখায় সম্পাদকও প্রকাশ নয়; নিজের মন্তব্য নিজে অনুমোদন নয়", async () => {
  const svc = new BlogService({ publishPort, moderationPort });
  profile(svc); profile(svc, editor);
  await svc.createPost(author, post());
  await svc.submitPost(author, "fraction-basics", {});
  const changes = await svc.requestChanges(editor, "fraction-basics",
    { reason: "উদাহরণ যোগ করুন" });
  assert.equal(changes.status, "changes_requested");
  await svc.submitPost(author, "fraction-basics", {});
  await svc.publishPost(editor, "fraction-basics", {});
  await svc.createPost(editor, post({ slug: "editor-post",
    bodyBn: "সম্পাদকের নিজের লেখা এখানে আছে।",
    bodyEn: "The editor's own post is here." }));
  await svc.submitPost(editor, "editor-post", {});
  await rejects(() => svc.publishPost(editor, "editor-post", {}),
    "SELF_PUBLISH");
  const own = await svc.createComment(editor, "fraction-basics",
    { body: "সম্পাদকের মন্তব্য।" });
  await rejects(() => svc.approveComment(editor, "fraction-basics",
    own.commentId, {}), "SELF_MODERATION");
});

test("মন্তব্য প্রত্যাখ্যান, স্প্যাম ও প্রত্যাহার; দ্বৈত মন্তব্যে একই ফল", async () => {
  const svc = new BlogService({ publishPort, moderationPort });
  await publishedPost(svc);
  const c1 = await svc.createComment(member, "fraction-basics",
    { body: "প্রথম মন্তব্য।" });
  const dup = await svc.createComment(member, "fraction-basics",
    { body: "প্রথম মন্তব্য।" });
  assert.equal(dup.alreadyExists, true);
  assert.equal(dup.commentId, c1.commentId);
  const rejected = await svc.rejectComment(editor, "fraction-basics",
    c1.commentId, { reason: "নিয়ম ভঙ্গ" });
  assert.equal(rejected.status, "rejected");
  const c2 = await svc.createComment(member, "fraction-basics",
    { body: "দ্বিতীয় মন্তব্য।" });
  assert.equal((await svc.spamComment(admin, "fraction-basics",
    c2.commentId, { reason: "স্প্যাম" })).status, "spam");
  const c3 = await svc.createComment(member, "fraction-basics",
    { body: "তৃতীয় মন্তব্য।" });
  assert.equal((await svc.withdrawComment(member, "fraction-basics",
    c3.commentId, { reason: "ভুল করে দিয়েছি" })).status, "withdrawn");
  assert.equal(svc.stats(admin).comments, 3);
});

test("শিশু সুরক্ষা শ্রেণি: public নয়, নোট আবশ্যিক, মন্তব্য নয়, ছবি-সূত্র নয়, পর্যালোচনা আবশ্যিক", async () => {
  const svc = new BlogService({ publishPort, moderationPort });
  profile(svc);
  const child = { audienceClass: "child_directed",
    accessClass: "members",
    safeguardingNoteBn: "শিশুদের জন্য নিরাপদ লেখা, অভিভাবকের তত্ত্বাবধানে পড়বে।",
    safeguardingNoteEn: "Safe writing for children, read with a guardian." };
  await rejects(() => svc.createPost(author, post({
    ...child, accessClass: "public" })), "CHILD_SAFETY");
  await rejects(() => svc.createPost(author, post({
    audienceClass: "child_directed", accessClass: "members" })),
  "CHILD_SAFETY");
  await rejects(() => svc.createPost(author, post({
    ...child, coverRef: "media:cover-1" })), "CHILD_SAFETY");
  await rejects(() => svc.createPost(author, post({
    ...child, publishRule: "editor_direct" })), "CHILD_SAFETY");
  const created = await svc.createPost(author,
    post({ ...child, commentsEnabled: true }));
  assert.equal(created.commentsEnabled, false);
  await svc.submitPost(author, "fraction-basics", {});
  await svc.publishPost(editor, "fraction-basics", {});
  await rejects(() => svc.createComment(member, "fraction-basics",
    { body: "মন্তব্য" }), "CHILD_SAFETY");
  await rejects(() => svc.createPost(author, post({
    slug: "adult-post", audienceClass: "adult_only",
    accessClass: "members",
    bodyBn: "প্রাপ্তবয়স্কদের জন্য আলাদা লেখা এখানে।",
    bodyEn: "A separate post for adults here." })), "CHILD_SAFETY");
});

test("কালানুক্রমিক তালিকা; পাঠক-সংখ্যা বা লাইকের ক্ষেত্রই নেই", async () => {
  const svc = new BlogService({ publishPort, moderationPort });
  profile(svc);
  await svc.createPost(author, post());
  await svc.createPost(author, post({ slug: "second-post",
    bodyBn: "দ্বিতীয় লেখার মূল অংশ এখানে আছে।",
    bodyEn: "The body of the second post is here." }));
  for (const slug of ["fraction-basics", "second-post"]) {
    await svc.submitPost(author, slug, {});
    await svc.publishPost(editor, slug, {});
  }
  const list = await svc.listPosts(member);
  assert.deepEqual(list.posts.map((p) => p.slug),
    ["second-post", "fraction-basics"]);
  for (const p of list.posts) {
    assert.ok(!("views" in p) && !("likes" in p)
      && !("readerCount" in p) && !("followers" in p));
  }
});

test("সাবস্ক্রিপশন নথিভুক্ত, বিজ্ঞপ্তি pending; বাতিল চলে", async () => {
  const svc = new BlogService({});
  const sub = svc.subscribe(member, {});
  assert.equal(sub.status, "active");
  assert.equal(sub.deliveryStatus, "pending_unwired");
  assert.equal(svc.subscribe(member, {}).alreadySubscribed, true);
  assert.equal(svc.getSubscription(member).status, "active");
  assert.equal(svc.unsubscribe(member, {}).status, "unsubscribed");
  assert.equal(svc.stats(admin).subscriptions, 0);
});

test("লেখা বন্ধ ও কিল-সুইচ: নতুন কাজ আটকায়, প্রত্যাহার/প্রত্যাখ্যান/কড়া চলে", async () => {
  const svc = new BlogService({ publishPort, moderationPort });
  await publishedPost(svc);
  const comment = await svc.createComment(member, "fraction-basics",
    { body: "মন্তব্য।" });
  svc.writesEnabled = false;
  await rejects(() => svc.createPost(author, post({
    slug: "frozen-post", bodyBn: "বন্ধ অবস্থার লেখা এখানে।",
    bodyEn: "A post during the freeze here." })), "MODULE_DISABLED");
  await rejects(() => svc.createComment(member, "fraction-basics",
    { body: "আরেকটি" }), "MODULE_DISABLED");
  await rejects(() => svc.approveComment(editor, "fraction-basics",
    comment.commentId, {}), "MODULE_DISABLED");
  code(() => svc.subscribe(member, {}), "MODULE_DISABLED");
  assert.equal((await svc.rejectComment(editor, "fraction-basics",
    comment.commentId, { reason: "নিয়ম ভঙ্গ" })).status, "rejected");
  assert.equal((await svc.tightenPost(editor, "fraction-basics",
    { disableComments: true })).commentsEnabled, false);
  assert.equal((await svc.withdrawPost(author, "fraction-basics",
    { reason: "তুলে নিচ্ছি" })).status, "withdrawn");
  const killed = new BlogService({ publishPort,
    killSwitch: { isEnabled: (flag) => flag !== "blog" } });
  await rejects(() => killed.createPost(author, post()),
    "MODULE_DISABLED");
  const broken = new BlogService({
    killSwitch: { isEnabled: () => { throw new Error("x"); } } });
  assert.equal(broken.isFrozen(), true);
});

test("পর্দা: একটিমাত্র বাংলা|EN, pending সৎ লেবেল, পোর্ট-সতর্কতা দুই ভাষায়", async () => {
  const svc = new BlogService({});
  profile(svc);
  await svc.createPost(author, post());
  await svc.submitPost(author, "fraction-basics", {});
  await svc.publishPost(editor, "fraction-basics", {});
  const data = await svc.screenData(editor, "fraction-basics");
  const bn = blogScreen(data, "bn");
  assert.equal(bn.languageToggle.count, 1);
  assert.deepEqual(bn.languageToggle.options, ["bn", "en"]);
  assert.match(bn.statusLabel, /প্রকাশ বাকি/);
  assert.match(bn.publishPortLabel, /সংযুক্ত নয়/);
  assert.match(bn.moderationPortLabel, /সংযুক্ত নয়/);
  assert.equal(bn.layout, "mobile_first_cards");
  assert.equal(bn.auditChain, false);
  assert.equal(bn.live, false);
  const en = blogScreen(data, "en");
  assert.match(en.statusLabel, /Publish pending/);
  assert.match(en.moderationPortLabel, /not connected/);
  const empty = blogScreen(await new BlogService({})
    .screenData(member), "bn");
  assert.equal(empty.state, "empty");
  assert.ok(empty.emptyLabel.length > 0);
});

test("পথ-কারখানা HTTP আকারে পুরো প্রবাহ; ভুল পদ্ধতিতে ৪০৫, অজানায় ৪০৪", async () => {
  const svc = new BlogService({ publishPort, moderationPort });
  const handle = createBlogRoutes(svc);
  const base = "/api/platform/blog";
  let r = await handle({ method: "POST", path: `${base}/authors`,
    actor: author, body: { displayNameBn: "লেখক এক",
      displayNameEn: "Author One" } });
  assert.equal(r.status, 201);
  r = await handle({ method: "POST", path: `${base}/posts`,
    actor: author, body: post() });
  assert.equal(r.status, 201);
  r = await handle({ method: "POST",
    path: `${base}/posts/fraction-basics/submit`, actor: author,
    body: {} });
  assert.equal(r.status, 200);
  r = await handle({ method: "POST",
    path: `${base}/posts/fraction-basics/publish`, actor: editor,
    body: {} });
  assert.equal(r.body.status, "published");
  r = await handle({ method: "GET",
    path: `${base}/posts/fraction-basics`, actor: member });
  assert.equal(r.status, 200);
  r = await handle({ method: "POST",
    path: `${base}/posts/fraction-basics/comments`, actor: member,
    body: { body: "ধন্যবাদ।" } });
  assert.equal(r.status, 201);
  const commentId = r.body.commentId;
  r = await handle({ method: "POST",
    path: `${base}/posts/fraction-basics/comments/${commentId}/approve`,
    actor: editor, body: {} });
  assert.equal(r.body.status, "approved");
  r = await handle({ method: "DELETE", path: `${base}/posts`,
    actor: admin });
  assert.equal(r.status, 405);
  r = await handle({ method: "GET", path: "/api/platform/other",
    actor: admin });
  assert.equal(r.status, 404);
});

test("মাইগ্রেশন পাঠে যাচাই: ৬ টেবিলে RLS ও down, তারিখ/সময় নেই, প্রকাশ/মডারেশনে সূত্র আবশ্যিক", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_blog.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_blog.down.sql", import.meta.url), "utf8");
  for (const table of ["platform_blog_authors", "platform_blog_posts",
    "platform_blog_revisions", "platform_blog_comments",
    "platform_blog_subscriptions", "platform_blog_audit"]) {
    assert.match(sql, new RegExp(`CREATE TABLE ${table}`));
    assert.match(sql, new RegExp(
      `ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`));
    assert.match(down, new RegExp(`DROP TABLE IF EXISTS ${table}`));
  }
  assert.doesNotMatch(sql,
    /timestamp|timestamptz|\bdate\b|\btime\b|created_at|updated_at/i);
  assert.doesNotMatch(sql, /view_count|like_count|reader_count|follower/i);
  assert.match(sql, /original_work = true/);
  assert.match(sql, /reviewed_by <> author_id/);
  assert.match(sql, /moderated_by <> commenter_id/);
  assert.match(sql, /publish_pending' OR publication_ref IS NULL/);
  assert.match(sql, /moderation_pending' OR moderation_ref IS NULL/);
});

test("পরিসংখ্যানে গ্রাহক ০, আয় ০, পাইলট ০; অডিটে লেখার মান নেই", async () => {
  const svc = new BlogService({ publishPort, moderationPort });
  await publishedPost(svc);
  const stats = svc.stats(admin);
  assert.equal(stats.customers, 0);
  assert.equal(stats.revenue, 0);
  assert.equal(stats.pilot, 0);
  assert.equal(stats.auditChain, false);
  const audit = svc.auditTrail(admin);
  assert.ok(audit.total >= 3);
  assert.doesNotMatch(JSON.stringify(audit), /ভগ্নাংশ মানে/);
  code(() => svc.stats(member), "FORBIDDEN");
  code(() => svc.auditTrail(editor), "FORBIDDEN");
});
