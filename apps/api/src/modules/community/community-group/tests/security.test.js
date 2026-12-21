import { test } from "node:test";
import assert from "node:assert/strict";
import { createCommunityGroupService } from "../service.js";

let clock = 2_000_000, seq = 0;
const svc = (opts = {}) => createCommunityGroupService({ now: () => clock, idgen: () => `s-${++seq}`, ...opts });
const ctx = (actorId, extra = {}) => ({ tenantId: "t1", actorId, adultVerified: true, ...extra });
const code = (fn) => { try { fn(); return "NO_ERROR"; } catch (e) { return e.code; } };

test("অন্য tenant: পড়া/যোগ/পোস্ট/সদস্য/audit সব NOT_FOUND, তালিকায়ও নেই", () => {
  const s = svc();
  const g = s.createGroup(ctx("o"), { name: "A", joinPolicy: "open", visibility: "public" });
  const other = ctx("o", { tenantId: "t2" });
  for (const fn of [() => s.getGroup(other, g.id), () => s.join(other, g.id),
    () => s.listPosts(other, g.id), () => s.listMembers(other, g.id), () => s.auditLog(other, g.id)])
    assert.equal(code(fn), "NOT_FOUND");
  assert.deepEqual(s.listGroups(other), { mine: [], discover: [] });
});

test("বন্ধ গ্রুপ: বাইরের ব্যক্তির কাছে অস্তিত্বই নেই, আবিষ্কারে আসে না", () => {
  const s = svc();
  const g = s.createGroup(ctx("o"), { name: "গোপন", joinPolicy: "approval", visibility: "private" });
  s.createPost(ctx("o"), g.id, { body: "ভেতরের আলোচনা" });
  assert.equal(code(() => s.getGroup(ctx("outsider"), g.id)), "NOT_FOUND");
  assert.equal(code(() => s.listPosts(ctx("outsider"), g.id)), "NOT_FOUND");
  assert.equal(s.listGroups(ctx("outsider")).discover.length, 0);
});

test("শিশু নিরাপত্তা: প্রাপ্তবয়স্ক যাচাই ছাড়া তৈরি/যোগ/পোস্ট নয়", () => {
  const s = svc();
  const minor = ctx("kid", { adultVerified: false });
  assert.equal(code(() => s.createGroup(minor, { name: "A" })), "ADULT_ONLY");
  const g = s.createGroup(ctx("o"), { name: "A", joinPolicy: "open", visibility: "public" });
  assert.equal(code(() => s.join(minor, g.id)), "ADULT_ONLY");
  assert.equal(code(() => s.listGroups(minor)), "ADULT_ONLY");
  assert.equal(code(() => s.createGroup({ tenantId: "t1", actorId: "x" }, { name: "A" })), "ADULT_ONLY");
});

test("শিশু-নিরাপত্তা অভিযোগে পোস্ট সঙ্গে সঙ্গে আড়াল, পর্যালোচনার পর সিদ্ধান্ত", () => {
  const s = svc();
  const g = s.createGroup(ctx("o"), { name: "A", joinPolicy: "open", visibility: "public" });
  s.join(ctx("u1"), g.id); s.join(ctx("u2"), g.id);
  const p = s.createPost(ctx("u1"), g.id, { body: "সন্দেহজনক বিষয়বস্তু" });
  const r = s.report(ctx("u2"), g.id, { postId: p.id, reason: "child_safety" });
  assert.equal(s.listPosts(ctx("u2"), g.id).discussions.length, 0);
  s.moderate(ctx("o"), g.id, { action: "dismiss_report", reportId: r.reportId, reason: "যাচাইয়ে নিরাপদ" });
  assert.equal(s.listPosts(ctx("u2"), g.id).discussions.length, 1);
});

test("পোস্টে ফোন/ইমেইল দেওয়া যায় না (যোগাযোগের তথ্য ফাঁস রোধ)", () => {
  const s = svc();
  const g = s.createGroup(ctx("o"), { name: "A", joinPolicy: "open", visibility: "public" });
  assert.equal(code(() => s.createPost(ctx("o"), g.id, { body: "আমাকে 01712345678 নম্বরে কল করুন" })), "CONTACT_INFO");
  assert.equal(code(() => s.createPost(ctx("o"), g.id, { body: "mail me at a@b.com please" })), "CONTACT_INFO");
});

test("ভুয়া সদস্য সংখ্যা/ভূমিকা/মালিক বাইরে থেকে দেওয়া যায় না", () => {
  const s = svc();
  assert.equal(code(() => s.createGroup(ctx("o"), { name: "A", memberCount: 5000 })), "FAKE_FIELD");
  assert.equal(code(() => s.createGroup(ctx("o"), { name: "A", ownerId: "evil" })), "FAKE_FIELD");
  const g = s.createGroup(ctx("o"), { name: "A", joinPolicy: "open", visibility: "public" });
  assert.equal(code(() => s.join(ctx("u"), g.id, { role: "owner" })), "FAKE_FIELD");
});

test("সদস্য তালিকায় শুধু নাম ও ভূমিকা; যোগাযোগের তথ্য নেই", () => {
  const s = svc();
  const g = s.createGroup(ctx("o"), { name: "A", joinPolicy: "open", visibility: "public", displayName: "মালিক" });
  const [m] = s.listMembers(ctx("o"), g.id);
  assert.deepEqual(Object.keys(m).sort(), ["displayName", "role", "status", "userId"]);
});

test("পরিচালক মালিককে বা অন্য পরিচালককে বহিষ্কার করতে পারেন না; সদস্য মডারেশন পারেন না", () => {
  const s = svc();
  const g = s.createGroup(ctx("o"), { name: "A", joinPolicy: "open", visibility: "public" });
  s.join(ctx("m1"), g.id); s.setRole(ctx("o"), g.id, "m1", "moderator");
  s.join(ctx("m2"), g.id); s.setRole(ctx("o"), g.id, "m2", "moderator");
  s.join(ctx("u"), g.id);
  assert.equal(code(() => s.moderate(ctx("m1"), g.id, { action: "ban_member", userId: "o", reason: "x" })), "FORBIDDEN");
  assert.equal(code(() => s.moderate(ctx("m1"), g.id, { action: "ban_member", userId: "m2", reason: "x" })), "FORBIDDEN");
  assert.equal(code(() => s.moderate(ctx("u"), g.id, { action: "ban_member", userId: "m1", reason: "x" })), "FORBIDDEN");
  assert.equal(code(() => s.reportQueue(ctx("u"), g.id)), "FORBIDDEN");
});

test("স্প্যাম: দ্বৈত পোস্ট ও হার-সীমা আটকায়", () => {
  const s = svc({ postLimit: { max: 3, windowMs: 60_000 } });
  const g = s.createGroup(ctx("o"), { name: "A", joinPolicy: "open", visibility: "public" });
  s.createPost(ctx("o"), g.id, { body: "একই কথা" });
  assert.equal(code(() => s.createPost(ctx("o"), g.id, { body: "একই কথা" })), "DUPLICATE");
  s.createPost(ctx("o"), g.id, { body: "দ্বিতীয়" });
  s.createPost(ctx("o"), g.id, { body: "তৃতীয়" });
  assert.equal(code(() => s.createPost(ctx("o"), g.id, { body: "চতুর্থ" })), "RATE_LIMITED");
});

test("আমন্ত্রণ কোড সংরক্ষিত রূপে থাকে না; মেয়াদ শেষ হলে চলে না", () => {
  const s = svc();
  const g = s.createGroup(ctx("o"), { name: "A", joinPolicy: "invite_only", visibility: "private" });
  const inv = s.createInvite(ctx("o"), g.id, { expiresAt: clock - 1 });
  assert.equal(code(() => s.join(ctx("u"), g.id, { inviteCode: inv.code })), "INVITE_INVALID");
  assert.equal(JSON.stringify(s.auditLog(ctx("o"), g.id)).includes(inv.code), false);
});

test("বিজ্ঞপ্তি শুধু সদস্যদের, দ্বৈত নয়; বাইরের ব্যক্তি পান না", () => {
  const s = svc();
  const g = s.createGroup(ctx("o"), { name: "A", joinPolicy: "open", visibility: "public" });
  s.join(ctx("u1"), g.id);
  s.createPost(ctx("o"), g.id, { kind: "announcement", body: "ঘোষণা এক" });
  s.createPost(ctx("o"), g.id, { kind: "announcement", body: "ঘোষণা দুই" });
  assert.equal(s.myNotifications(ctx("u1")).filter((n) => n.kind === "announcement").length, 1);
  assert.equal(s.myNotifications(ctx("outsider")).length, 0);
});

test("audit শুধু মালিক/পরিচালকের; তাতে পোস্টের লেখা থাকে না", () => {
  const s = svc();
  const g = s.createGroup(ctx("o"), { name: "A", joinPolicy: "open", visibility: "public" });
  s.join(ctx("u"), g.id);
  s.createPost(ctx("o"), g.id, { body: "গোপন আলোচনার লেখা" });
  assert.equal(code(() => s.auditLog(ctx("u"), g.id)), "FORBIDDEN");
  assert.equal(JSON.stringify(s.auditLog(ctx("o"), g.id)).includes("গোপন আলোচনার লেখা"), false);
});
