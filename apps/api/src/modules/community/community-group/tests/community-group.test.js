import { test } from "node:test";
import assert from "node:assert/strict";
import { createCommunityGroupService } from "../service.js";
import { groupListScreen, groupDetailScreen, groupManageScreen } from "../screen.js";
import { createCommunityGroupRoutes } from "../routes.js";

let clock = 1_000_000, seq = 0;
const svc = (opts = {}) => createCommunityGroupService({ now: () => clock, idgen: () => `id-${++seq}`, ...opts });
const ctx = (actorId, extra = {}) => ({ tenantId: "t1", actorId, adultVerified: true, ...extra });
const code = (fn) => { try { fn(); return "NO_ERROR"; } catch (e) { return e.code; } };

test("মালিক গ্রুপ তৈরি করেন; সদস্য সংখ্যা আসল গণনায় ১", () => {
  const s = svc();
  const g = s.createGroup(ctx("owner"), { name: "গণিত আলোচনা", joinPolicy: "open", visibility: "public", rules: "সম্মান রাখুন" });
  assert.equal(g.memberCount, 1); assert.equal(g.myRole, "owner");
});

test("খোলা গ্রুপে সরাসরি যোগ; সংখ্যা ২; দ্বৈত যোগে একই সদস্য", () => {
  const s = svc();
  const g = s.createGroup(ctx("o"), { name: "A", joinPolicy: "open", visibility: "public" });
  assert.equal(s.join(ctx("u1"), g.id).status, "active");
  assert.equal(s.join(ctx("u1"), g.id).alreadyMember, true);
  assert.equal(s.getGroup(ctx("o"), g.id).memberCount, 2);
});

test("অনুমোদনসাপেক্ষ গ্রুপে অপেক্ষা, পরিচালক অনুমোদন/প্রত্যাখ্যান", () => {
  const s = svc();
  const g = s.createGroup(ctx("o"), { name: "A", joinPolicy: "approval", visibility: "public" });
  assert.equal(s.join(ctx("u1"), g.id).status, "pending");
  assert.equal(s.pendingJoins(ctx("o"), g.id).length, 1);
  assert.equal(code(() => s.listPosts(ctx("u1"), g.id)), "FORBIDDEN");
  s.decideJoin(ctx("o"), g.id, "u1", true);
  assert.equal(s.getGroup(ctx("o"), g.id).memberCount, 2);
  s.join(ctx("u2"), g.id); s.decideJoin(ctx("o"), g.id, "u2", false);
  assert.equal(s.getGroup(ctx("o"), g.id).memberCount, 2);
});

test("আমন্ত্রণ-ভিত্তিক: কোড ছাড়া নয়, কোডে হয়, ব্যবহার-সীমা ও প্রত্যাহার", () => {
  const s = svc();
  const g = s.createGroup(ctx("o"), { name: "A", joinPolicy: "invite_only", visibility: "private" });
  assert.equal(code(() => s.join(ctx("u1"), g.id)), "INVITE_REQUIRED");
  const inv = s.createInvite(ctx("o"), g.id, { maxUses: 1 });
  assert.equal(s.join(ctx("u1"), g.id, { inviteCode: inv.code }).status, "active");
  assert.equal(code(() => s.join(ctx("u2"), g.id, { inviteCode: inv.code })), "INVITE_INVALID");
  const inv2 = s.createInvite(ctx("o"), g.id, {});
  s.revokeInvite(ctx("o"), g.id, inv2.inviteId);
  assert.equal(code(() => s.join(ctx("u3"), g.id, { inviteCode: inv2.code })), "INVITE_INVALID");
});

test("আলোচনা ও ঘোষণা আলাদা; ঘোষণা শুধু মালিক/পরিচালকের; পিন সীমা", () => {
  const s = svc();
  const g = s.createGroup(ctx("o"), { name: "A", joinPolicy: "open", visibility: "public" });
  s.join(ctx("u1"), g.id);
  assert.equal(code(() => s.createPost(ctx("u1"), g.id, { kind: "announcement", body: "খবর" })), "FORBIDDEN");
  s.createPost(ctx("o"), g.id, { kind: "announcement", body: "স্বাগতম সবাইকে" });
  const d = s.createPost(ctx("u1"), g.id, { body: "আলোচনা শুরু করি" });
  const list = s.listPosts(ctx("u1"), g.id);
  assert.equal(list.announcements.length, 1); assert.equal(list.discussions.length, 1);
  assert.equal(s.pinPost(ctx("o"), g.id, d.id).pinned, true);
});

test("শুধু-পড়া সদস্য পড়তে পারেন, পোস্ট পারেন না", () => {
  const s = svc();
  const g = s.createGroup(ctx("o"), { name: "A", joinPolicy: "open", visibility: "public" });
  s.join(ctx("u1"), g.id); s.setRole(ctx("o"), g.id, "u1", "readonly");
  assert.equal(s.listPosts(ctx("u1"), g.id).discussions.length, 0);
  assert.equal(code(() => s.createPost(ctx("u1"), g.id, { body: "হ্যালো" })), "READ_ONLY");
});

test("জবাব এক স্তরে; মূল পোস্ট মুছলে tombstone থাকে, জবাব পড়া যায়, নতুন জবাব নয়", () => {
  const s = svc();
  const g = s.createGroup(ctx("o"), { name: "A", joinPolicy: "open", visibility: "public" });
  s.join(ctx("u1"), g.id);
  const p = s.createPost(ctx("o"), g.id, { body: "প্রশ্ন আছে" });
  s.createPost(ctx("u1"), g.id, { body: "উত্তর দিচ্ছি", parentPostId: p.id });
  s.deletePost(ctx("o"), g.id, p.id);
  const view = s.listReplies(ctx("u1"), g.id, p.id);
  assert.equal(view.parent.removed, true); assert.equal(view.parent.body, "");
  assert.equal(view.replies.length, 1);
  assert.equal(code(() => s.createPost(ctx("u1"), g.id, { body: "আরো", parentPostId: p.id })), "VALIDATION");
});

test("সম্পাদনা শুধু লেখকের; অন্যের পোস্ট মুছতে পরিচালক লাগে", () => {
  const s = svc();
  const g = s.createGroup(ctx("o"), { name: "A", joinPolicy: "open", visibility: "public" });
  s.join(ctx("u1"), g.id); s.join(ctx("u2"), g.id);
  const p = s.createPost(ctx("u1"), g.id, { body: "আমার পোস্ট" });
  assert.equal(code(() => s.editPost(ctx("u2"), g.id, p.id, "বদলে দিলাম")), "FORBIDDEN");
  assert.equal(s.editPost(ctx("u1"), g.id, p.id, "সংশোধিত পোস্ট").edited, true);
  assert.equal(code(() => s.deletePost(ctx("u2"), g.id, p.id)), "FORBIDDEN");
});

test("একই নামে একাধিক গ্রুপ; পরিচয় ও slug আলাদা; idempotent তৈরিতে একটাই", () => {
  const s = svc();
  const a = s.createGroup(ctx("o"), { name: "পাঠচক্র", idempotencyKey: "k1" });
  const again = s.createGroup(ctx("o"), { name: "পাঠচক্র", idempotencyKey: "k1" });
  const b = s.createGroup(ctx("o"), { name: "পাঠচক্র" });
  assert.equal(a.id, again.id); assert.notEqual(a.id, b.id); assert.notEqual(a.slug, b.slug);
});

test("মালিক হস্তান্তর ছাড়া ছাড়তে পারেন না; হস্তান্তরের পর ছাড়তে পারেন", () => {
  const s = svc();
  const g = s.createGroup(ctx("o"), { name: "A", joinPolicy: "open", visibility: "public" });
  s.join(ctx("u1"), g.id);
  assert.equal(code(() => s.leave(ctx("o"), g.id)), "OWNER_MUST_TRANSFER");
  s.transferOwnership(ctx("o"), g.id, "u1");
  assert.equal(s.getGroup(ctx("u1"), g.id).myRole, "owner");
  assert.equal(s.leave(ctx("o"), g.id).memberCount, 1);
});

test("মালিকের হিসাব বন্ধ: পরিচালক উত্তরাধিকার পান; পরিচালক না থাকলে সংরক্ষণ", () => {
  const s = svc();
  const g = s.createGroup(ctx("o"), { name: "A", joinPolicy: "open", visibility: "public" });
  s.join(ctx("m"), g.id); s.setRole(ctx("o"), g.id, "m", "moderator");
  assert.deepEqual(s.ownerAccountClosed(ctx("o"), g.id), { outcome: "transferred", newOwnerId: "m" });
  const g2 = s.createGroup(ctx("o2"), { name: "B", joinPolicy: "open", visibility: "public" });
  s.join(ctx("u"), g2.id);
  assert.equal(s.ownerAccountClosed(ctx("o2"), g2.id).outcome, "archived");
  assert.equal(code(() => s.createPost(ctx("u"), g2.id, { body: "হ্যালো" })), "ARCHIVED");
});

test("নিয়ম বদলালে সংস্করণ বাড়ে ও সব সক্রিয় সদস্য বিজ্ঞপ্তি পান", () => {
  const s = svc();
  const g = s.createGroup(ctx("o"), { name: "A", joinPolicy: "open", visibility: "public", rules: "পুরোনো" });
  s.join(ctx("u1"), g.id);
  assert.equal(s.updateRules(ctx("o"), g.id, "নতুন নিয়ম").rulesVersion, 2);
  assert.equal(s.myNotifications(ctx("u1")).filter((n) => n.kind === "rules_changed").length, 1);
});

test("কোর্স শেষে সদস্য শুধু-পড়া হন ও বিজ্ঞপ্তি পান", () => {
  const s = svc();
  const g = s.createGroup(ctx("o"), { name: "A", joinPolicy: "open", visibility: "public", linkedCourseId: "c1", membershipEndsWithCourse: true });
  s.join(ctx("u1"), g.id);
  assert.equal(s.endCourseMembership(ctx("o"), g.id, "u1").role, "readonly");
  assert.equal(code(() => s.createPost(ctx("u1"), g.id, { body: "হ্যালো" })), "READ_ONLY");
  assert.equal(s.myNotifications(ctx("u1")).some((n) => n.kind === "course_membership_ended"), true);
});

test("অভিযোগের সারি, কারণসহ ব্যবস্থা, audit-এ থাকে", () => {
  const s = svc();
  const g = s.createGroup(ctx("o"), { name: "A", joinPolicy: "open", visibility: "public" });
  s.join(ctx("u1"), g.id); s.join(ctx("u2"), g.id);
  const p = s.createPost(ctx("u1"), g.id, { body: "স্প্যাম পোস্ট" });
  const r = s.report(ctx("u2"), g.id, { postId: p.id, reason: "spam" });
  assert.equal(s.report(ctx("u2"), g.id, { postId: p.id, reason: "spam" }).duplicate, true);
  assert.equal(s.reportQueue(ctx("o"), g.id).length, 1);
  assert.equal(code(() => s.moderate(ctx("o"), g.id, { action: "remove_post", reportId: r.reportId })), "VALIDATION");
  s.moderate(ctx("o"), g.id, { action: "remove_post", reportId: r.reportId, reason: "স্প্যাম প্রমাণিত" });
  assert.equal(s.listPosts(ctx("u2"), g.id).discussions[0].removed, true);
  assert.equal(s.auditLog(ctx("o"), g.id).some((a) => a.action === "remove_post" && a.reason), true);
});

test("বহিষ্কৃত সদস্য আবার যোগ দিতে পারেন না; আপিল অন্য পরিচালক দেখেন", () => {
  const s = svc();
  const g = s.createGroup(ctx("o"), { name: "A", joinPolicy: "open", visibility: "public" });
  s.join(ctx("mod"), g.id); s.setRole(ctx("o"), g.id, "mod", "moderator");
  s.join(ctx("u1"), g.id);
  s.moderate(ctx("mod"), g.id, { action: "ban_member", userId: "u1", reason: "বারবার হয়রানি" });
  assert.equal(code(() => s.join(ctx("u1"), g.id)), "BANNED");
  assert.equal(s.getGroup(ctx("o"), g.id).memberCount, 2);
  const appeal = s.appealBan(ctx("u1"), g.id, "আমি দুঃখিত, আর হবে না");
  assert.equal(code(() => s.decideAppeal(ctx("mod"), g.id, appeal.appealId, false)), "SAME_MODERATOR");
  assert.equal(s.decideAppeal(ctx("o"), g.id, appeal.appealId, false).status, "appeal_overturned");
  assert.equal(s.getGroup(ctx("o"), g.id).memberCount, 3);
});

test("পর্দা বাংলা/ইংরেজি: নিজের ও আবিষ্কার আলাদা, সৎ খালি অবস্থা, ভুয়া সংখ্যা নয়", () => {
  const s = svc();
  const empty = groupListScreen(s.listGroups(ctx("o")), "bn");
  assert.ok(empty.emptyMine); assert.ok(empty.emptyDiscover);
  const g = s.createGroup(ctx("o"), { name: "A", joinPolicy: "open", visibility: "public" });
  const bn = groupListScreen(s.listGroups(ctx("u1")), "bn");
  assert.equal(bn.discover[0].memberCount, 1); assert.ok(bn.discover[0].memberLabel.includes("সদস্য"));
  const en = groupListScreen(s.listGroups(ctx("u1")), "en");
  assert.ok(en.discover[0].memberLabel.includes("members"));
  const detail = groupDetailScreen(s.getGroup(ctx("o"), g.id), s.listPosts(ctx("o"), g.id), "bn");
  assert.ok(detail.emptyPosts); assert.ok(detail.postLabel); assert.ok(detail.manageLabel);
  const manage = groupManageScreen({ pending: s.pendingJoins(ctx("o"), g.id), reports: s.reportQueue(ctx("o"), g.id) }, "en");
  assert.equal(manage.pending.length, 0);
});

test("route: session-এর tenant/actor জেতে, body-র ছদ্ম মান উপেক্ষিত; ত্রুটি দুই ভাষায়", () => {
  const s = svc(); const r = createCommunityGroupRoutes(s);
  const created = r.dispatch(ctx("o"), "POST", "/api/v1/community/groups",
    { name: "A", joinPolicy: "open", visibility: "public", tenantId: "evil", actorId: "evil", memberCount: 9999 });
  assert.equal(created.status, 201); assert.equal(created.body.memberCount, 1);
  const other = r.dispatch(ctx("o", { tenantId: "t2" }), "GET", `/api/v1/community/groups/${created.body.id}`);
  assert.equal(other.status, 404); assert.ok(other.body.error.messageBn);
});

test("গ্রুপ মুছতে নাম নিশ্চিতকরণ লাগে; মুছলে আর দেখা যায় না", () => {
  const s = svc();
  const g = s.createGroup(ctx("o"), { name: "মুছবো", joinPolicy: "open", visibility: "public" });
  assert.equal(code(() => s.deleteGroup(ctx("o"), g.id, "ভুল")), "CONFIRM_REQUIRED");
  s.deleteGroup(ctx("o"), g.id, "মুছবো");
  assert.equal(code(() => s.getGroup(ctx("o"), g.id)), "NOT_FOUND");
});
