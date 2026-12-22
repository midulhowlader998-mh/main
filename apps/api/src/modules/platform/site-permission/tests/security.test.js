import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SitePermissionService } from "../service.js";
import { createSitePermissionRoutes } from "../routes.js";
import { errorMessages } from "../errors.js";

const owner = { tenantId: "t1", actorId: "owner-1", role: "member" };
const admin = { tenantId: "t1", actorId: "admin-1", role: "member" };
const editor = { tenantId: "t1", actorId: "editor-1", role: "member" };
const viewer = { tenantId: "t1", actorId: "viewer-1", role: "member" };
const port = async ({ actorId }) => actorId === "owner-1"
  ? { verified: true, ownerId: actorId,
      verificationRef: "own:owner-1" } : { verified: false };
const body = { siteId: "site-1", nameBn: "আমার সাইট",
  nameEn: "My Site", visibility: "private" };
const rejects = async (fn, code) => {
  try { await fn(); assert.fail(`expected ${code}`); }
  catch (e) { assert.equal(e.code, code, e.message); }
};
async function seeded(opts = {}) {
  const svc = new SitePermissionService(
    { siteOwnershipPort: port, ...opts });
  await svc.bootstrapSite(owner, body);
  return svc;
}
async function join(svc, actor, roleKey) {
  const invite = await svc.inviteMember(owner, "site-1",
    { userId: actor.actorId, roleKey });
  return svc.acceptInvitation(actor, "site-1",
    { token: invite.inviteTokenOnce });
}

test("আইডি বদলে অন্য সাইট বা ভাড়াটের সদস্য তালিকা মেলে না", async () => {
  const svc = await seeded();
  await join(svc, viewer, "viewer");
  await rejects(() => svc.listMembers(
    { tenantId: "t2", actorId: "viewer-1" }, "site-1"), "NOT_FOUND");
  await rejects(() => svc.listMembers(viewer, "site-2"), "NOT_FOUND");
  await rejects(() => svc.history(viewer, "site-1"), "FORBIDDEN");
  await rejects(() => svc.listApprovals(viewer, "site-1"),
    "FORBIDDEN");
});

test("আমন্ত্রণ লিংক চুরি করে অন্য পরিচয়ে সদস্য হওয়া যায় না", async () => {
  const svc = await seeded();
  const invite = await svc.inviteMember(owner, "site-1",
    { userId: "editor-1", roleKey: "editor" });
  await rejects(() => svc.acceptInvitation(
    { tenantId: "t1", actorId: "thief-1" }, "site-1",
    { token: invite.inviteTokenOnce }), "INVITE_INVALID");
  await rejects(() => svc.acceptInvitation(
    { tenantId: "t2", actorId: "editor-1" }, "site-1",
    { token: invite.inviteTokenOnce }), "NOT_FOUND");
  // মেয়াদ শেষ করা আমন্ত্রণ আর চলে না।
  svc.expireInvitation(owner, "site-1", "editor-1");
  await rejects(() => svc.acceptInvitation(editor, "site-1",
    { token: invite.inviteTokenOnce }), "INVITE_INVALID");
});

test("ভূমিকা বাড়িয়ে মালিকানা দখলের সব পথ আটকানো", async () => {
  const svc = await seeded();
  await join(svc, admin, "admin");
  await join(svc, editor, "editor");
  await rejects(() => svc.changeRole(admin, "site-1", "editor-1",
    { roleKey: "owner" }), "PERMISSION_ESCALATION");
  await rejects(() => svc.createRole(editor, "site-1",
    { roleKey: "super-editor", nameBn: "সুপার সম্পাদক",
      nameEn: "Super Editor",
      permissionKeys: ["site.view", "roles.manage"] }), "FORBIDDEN");
  // দেহে অনুমতি/অনুমোদন বসানোর চেষ্টা।
  await rejects(() => svc.inviteMember(admin, "site-1",
    { userId: "x-1", roleKey: "viewer", approved: true }),
    "FORBIDDEN_FIELD");
  await rejects(() => svc.bootstrapSite(editor,
    { ...body, siteId: "site-9", ownershipVerified: true }),
    "FORBIDDEN_FIELD");
  await rejects(() => svc.changeRole(owner, "site-1", "editor-1",
    { roleKey: "viewer", permissions: ["site.delete"] }),
    "FORBIDDEN_FIELD");
});

test("ইতিহাস মোছা বা বদলানোর পথ নেই; ফেরত কপি মূলকে ছোঁয় না", async () => {
  const svc = await seeded();
  await join(svc, editor, "editor");
  const view = svc.history(owner, "site-1");
  const count = view.changes.length;
  view.changes.length = 0;
  assert.equal(svc.history(owner, "site-1").changes.length, count);
  const members = svc.listMembers(owner, "site-1");
  members.members[0].roleKey = "viewer";
  assert.equal(svc.getSite(owner, "site-1").myRole, "owner");
  assert.equal(typeof svc.deleteHistory, "undefined");
  assert.equal(typeof svc.updateHistory, "undefined");
});

test("প্রত্যাখ্যাত অনুমোদনে ভূমিকা ও আমন্ত্রণ কার্যকর হয় না", async () => {
  const svc = await seeded();
  await join(svc, admin, "admin");
  const role = svc.createRole(admin, "site-1",
    { roleKey: "publisher", nameBn: "প্রকাশক", nameEn: "Publisher",
      permissionKeys: ["site.view", "content.publish"] });
  svc.rejectChange(owner, "site-1", role.approval.approvalId);
  assert.equal(svc.listRoles(owner, "site-1").roles
    .find((r) => r.roleKey === "publisher").status, "rejected");
  await rejects(() => svc.approveChange(owner, "site-1",
    role.approval.approvalId), "INVALID_STATE");
});

test("পাঠানোর পোর্ট নিশ্চিত করলেই delivered; নইলে unknown", async () => {
  const delivered = await seeded({
    invitationDeliveryPort: async () =>
      ({ delivered: true, deliveryRef: "mail:1" }) });
  const invite = await delivered.inviteMember(owner, "site-1",
    { userId: "viewer-1", roleKey: "viewer" });
  assert.equal(invite.deliveryStatus, "delivered");
  assert.equal(invite.inviteTokenOnce, null);
  const failing = await seeded({
    invitationDeliveryPort: async () => { throw new Error("x"); } });
  const invite2 = await failing.inviteMember(owner, "site-1",
    { userId: "viewer-1", roleKey: "viewer" });
  assert.equal(invite2.deliveryStatus, "unknown");
  assert.ok(invite2.inviteTokenOnce);
});

test("অধিবেশন-প্রত্যাহার পোর্ট নিশ্চিত করলেই revoked দাবি", async () => {
  const svc = await seeded({
    sessionRevocationPort: async () =>
      ({ revoked: true, revocationRef: "sess:1" }) });
  await join(svc, editor, "editor");
  const removed = await svc.removeMember(owner, "site-1", "editor-1");
  assert.equal(removed.sessionRevocationStatus, "revoked");
  const svc2 = await seeded({
    sessionRevocationPort: async () => ({ revoked: false }) });
  await join(svc2, editor, "editor");
  const removed2 = await svc2.removeMember(owner, "site-1",
    "editor-1");
  assert.equal(removed2.sessionRevocationStatus, "unknown");
  // পোর্ট যাই বলুক, অনুমতি-যাচাই বন্ধই থাকে।
  await rejects(() => svc2.checkPermission(editor, "site-1",
    "site.view"), "NOT_FOUND");
});

test("মার্কআপ, গোপন তথ্য ও ভুল ইনপুটে তথ্য অপরিবর্তিত", async () => {
  const svc = await seeded();
  await rejects(() => svc.createRole(owner, "site-1",
    { roleKey: "bad-role", nameBn: "<script>x</script>",
      nameEn: "Bad", permissionKeys: ["site.view"] }),
    "PLAIN_TEXT_ONLY");
  await rejects(() => svc.createRole(owner, "site-1",
    { roleKey: "bad-role", nameBn: "খারাপ ভূমিকা",
      nameEn: "password: hunter2",
      permissionKeys: ["site.view"] }), "SECRET_IN_TEXT");
  await rejects(() => svc.inviteMember(owner, "site-1",
    { userId: "x-1", roleKey: "no-such-role" }), "NOT_FOUND");
  await rejects(() => svc.inviteMember(owner, "site-1",
    { userId: "x-1", roleKey: "guest" }), "NOT_FOUND");
  assert.equal(svc.listRoles(owner, "site-1").roles.length, 5);
  assert.equal(svc.listMembers(owner, "site-1").members.length, 1);
});

test("দ্বৈত আমন্ত্রণে দ্বৈত রেকর্ড হয় না; সংস্করণ-সংঘর্ষ আটকায়", async () => {
  const svc = await seeded();
  const first = await svc.inviteMember(owner, "site-1",
    { userId: "viewer-1", roleKey: "viewer" });
  const again = await svc.inviteMember(owner, "site-1",
    { userId: "viewer-1", roleKey: "viewer" });
  assert.equal(again.alreadyInvited, true);
  assert.equal(again.inviteTokenOnce, null);
  assert.equal(svc.listMembers(owner, "site-1").members.length, 2);
  svc.acceptInvitation(viewer, "site-1",
    { token: first.inviteTokenOnce });
  await rejects(() => svc.inviteMember(owner, "site-1",
    { userId: "viewer-1", roleKey: "editor" }), "MEMBER_EXISTS");
  await rejects(() => svc.changeRole(owner, "site-1", "viewer-1",
    { roleKey: "editor", expectedRevision: 99 }),
    "REVISION_CONFLICT");
});

test("ত্রুটি-বার্তায় আইডি বা টোকেন ফাঁস হয় না", async () => {
  const svc = await seeded();
  const handle = createSitePermissionRoutes(svc);
  const res = await handle({ method: "GET",
    path: "/api/platform/site-permission/sites/site-1/members",
    actor: { tenantId: "t2", actorId: "spy-1" } });
  assert.equal(res.status, 404);
  const text = JSON.stringify(res.body);
  assert.ok(!text.includes("owner-1"));
  assert.ok(!text.includes("own:owner-1"));
  for (const code of ["FORBIDDEN", "NOT_FOUND",
    "PERMISSION_ESCALATION", "SELF_ROLE_CHANGE"]) {
    const m = errorMessages(code);
    assert.ok(m.bn.length > 0 && m.en.length > 0, code);
    assert.ok(!m.bn.includes("site-1") && !m.en.includes("site-1"));
  }
});

test("মাইগ্রেশনে RLS, four-eyes CHECK, তারিখ/সময় ও টোকেন-পাঠ্য নেই", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_site_permission.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_site_permission.down.sql",
    import.meta.url), "utf8");
  assert.equal((sql.match(/ENABLE ROW LEVEL SECURITY/g) ?? [])
    .length, 7);
  assert.equal((sql.match(/FORCE ROW LEVEL SECURITY/g) ?? [])
    .length, 7);
  assert.ok(sql.includes("approved_by <> requested_by"));
  assert.ok(sql.includes("invite_token_hash"));
  assert.ok(!/timestamptz|timestamp|created_at|updated_at|expires_at/i
    .test(sql));
  assert.ok(!/\bpassword\b/i.test(sql.replace(/--.*$/gm, "")));
  assert.equal((down.match(/DROP TABLE IF EXISTS/g) ?? []).length, 7);
});
