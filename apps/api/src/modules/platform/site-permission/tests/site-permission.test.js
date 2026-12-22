import test from "node:test";
import assert from "node:assert/strict";
import { SitePermissionService, PERMISSIONS,
  SENSITIVE_PERMISSIONS } from "../service.js";
import { createSitePermissionRoutes, SITE_PERMISSION_ROUTES }
  from "../routes.js";
import { sitePermissionScreen } from "../screen.js";
import { errorMessages } from "../errors.js";

const owner = { tenantId: "t1", actorId: "owner-1", role: "member" };
const coOwner = { tenantId: "t1", actorId: "owner-2", role: "member" };
const admin = { tenantId: "t1", actorId: "admin-1", role: "member" };
const editor = { tenantId: "t1", actorId: "editor-1", role: "member" };
const viewer = { tenantId: "t1", actorId: "viewer-1", role: "member" };
const guest = { tenantId: "t1", actorId: "guest-1", role: "member" };
const otherTenant = { tenantId: "t2", actorId: "owner-1", role: "member" };
const ownershipPort = async ({ actorId }) =>
  ["owner-1", "owner-2"].includes(actorId)
    ? { verified: true, ownerId: actorId,
        verificationRef: `own:${actorId}` }
    : { verified: false };
const body = { siteId: "site-1", nameBn: "আমার সাইট",
  nameEn: "My Site", visibility: "private" };
const rejects = async (fn, code) => {
  try { await fn(); assert.fail(`expected ${code}`); }
  catch (e) { assert.equal(e.code, code, e.message); }
};
async function seeded(opts = {}) {
  const svc = new SitePermissionService(
    { siteOwnershipPort: ownershipPort, ...opts });
  await svc.bootstrapSite(owner, body);
  return svc;
}
async function join(svc, actor, roleKey, inviter = owner) {
  const invite = await svc.inviteMember(inviter, "site-1",
    { userId: actor.actorId, roleKey });
  assert.equal(invite.status, "invited");
  return svc.acceptInvitation(actor, "site-1",
    { token: invite.inviteTokenOnce });
}

test("মালিকানা যাচাই-পোর্ট অসংযুক্ত হলে মালিক বসে না, fail-closed", async () => {
  const svc = new SitePermissionService();
  await rejects(() => svc.bootstrapSite(owner, body),
    "OWNERSHIP_UNKNOWN");
  assert.equal(svc.listSites(owner).sites.length, 0);
  const lying = new SitePermissionService({
    siteOwnershipPort: async () => ({ verified: true,
      ownerId: "someone-else", verificationRef: "own:x" }) });
  await rejects(() => lying.bootstrapSite(owner, body),
    "OWNERSHIP_UNKNOWN");
  const failing = new SitePermissionService({
    siteOwnershipPort: async () => { throw new Error("down"); } });
  await rejects(() => failing.bootstrapSite(owner, body),
    "OWNERSHIP_UNKNOWN");
});

test("যাচাইকৃত মালিক সাইট বসায়; ৫ ভূমিকা, ১২ অনুমতি, ৬ সংবেদনশীল", async () => {
  const svc = await seeded();
  const view = svc.getSite(owner, "site-1");
  assert.equal(view.myRole, "owner");
  assert.equal(view.myPermissions.length, 12);
  assert.equal(PERMISSIONS.length, 12);
  assert.equal(SENSITIVE_PERMISSIONS.length, 6);
  const roles = svc.listRoles(owner, "site-1");
  assert.equal(roles.roles.length, 5);
  assert.equal(roles.roles.find((r) => r.roleKey === "guest")
    .permissions.length, 2);
  assert.equal(view.auditChain, false);
  // একই বিবরণে আবার বসানো idempotent; ভিন্ন বিবরণে সংঘর্ষ।
  assert.equal((await svc.bootstrapSite(owner, body)).siteId, "site-1");
  await rejects(() => svc.bootstrapSite(owner,
    { ...body, nameEn: "Other" }), "SITE_EXISTS");
});

test("আমন্ত্রণ গ্রহণে সদস্যপদ সক্রিয়; পাঠানো অজানা বলে সৎ", async () => {
  const svc = await seeded();
  const invite = await svc.inviteMember(owner, "site-1",
    { userId: "editor-1", roleKey: "editor" });
  assert.equal(invite.status, "invited");
  assert.equal(invite.deliveryStatus, "unknown");
  assert.ok(invite.inviteTokenOnce.length >= 32);
  // গ্রহণের আগে অনুমতি নেই।
  assert.equal(svc.checkPermission(editor, "site-1",
    "content.edit").allowed, false);
  const joined = svc.acceptInvitation(editor, "site-1",
    { token: invite.inviteTokenOnce });
  assert.equal(joined.status, "active");
  assert.equal(svc.checkPermission(editor, "site-1",
    "content.publish").allowed, true);
  assert.equal(svc.checkPermission(editor, "site-1",
    "content.delete").allowed, false);
  // টোকেন একবারই চলে।
  await rejects(() => svc.acceptInvitation(editor, "site-1",
    { token: invite.inviteTokenOnce }), "INVITE_INVALID");
});

test("আমন্ত্রণকারী নিজে গ্রহণ করতে পারে না; ভুল টোকেন আটকায়", async () => {
  const svc = await seeded();
  const invite = await svc.inviteMember(owner, "site-1",
    { userId: "viewer-1", roleKey: "viewer" });
  await rejects(() => svc.acceptInvitation(owner, "site-1",
    { token: invite.inviteTokenOnce }), "INVITE_INVALID");
  await rejects(() => svc.acceptInvitation(viewer, "site-1",
    { token: "wrong-token" }), "INVITE_INVALID");
  await rejects(() => svc.acceptInvitation(guest, "site-1",
    { token: invite.inviteTokenOnce }), "INVITE_INVALID");
  const declined = svc.declineInvitation(viewer, "site-1",
    { token: invite.inviteTokenOnce });
  assert.equal(declined.status, "declined");
});

test("ভূমিকা সদস্যপদ থেকে; দাবি করা ভূমিকা ও কর্মী denied", async () => {
  const svc = await seeded();
  await join(svc, viewer, "viewer");
  const claiming = { ...viewer, role: "tenant_admin" };
  assert.equal(svc.checkPermission(claiming, "site-1",
    "content.delete").allowed, false);
  for (const role of ["staff", "super_admin", "qa", "verifier"]) {
    const staff = { tenantId: "t1", actorId: "owner-1", role,
      staffGrant: true };
    await rejects(() => svc.getSite(staff, "site-1"), "FORBIDDEN");
    await rejects(() => svc.listMembers(staff, "site-1"),
      "FORBIDDEN");
  }
  await rejects(() => svc.inviteMember(viewer, "site-1",
    { userId: "x-1", roleKey: "viewer" }), "FORBIDDEN");
});

test("অন্য ভাড়াটে ও ব্যক্তিগত সাইটে অসদস্য NOT_FOUND", async () => {
  const svc = await seeded();
  await rejects(() => svc.getSite(otherTenant, "site-1"), "NOT_FOUND");
  await rejects(() => svc.listMembers(otherTenant, "site-1"),
    "NOT_FOUND");
  await rejects(() => svc.checkPermission(guest, "site-1",
    "site.view"), "NOT_FOUND");
  await rejects(() => svc.myPermissions(guest, "site-1"), "NOT_FOUND");
});

test("প্রকাশ্য সাইটে অতিথি শুধু দেখে; সম্পাদনা আটকায়", async () => {
  const svc = new SitePermissionService(
    { siteOwnershipPort: ownershipPort });
  await svc.bootstrapSite(owner, { ...body, visibility: "public" });
  assert.equal(svc.checkPermission(guest, "site-1",
    "content.view").allowed, true);
  const denied = svc.checkPermission(guest, "site-1", "content.edit");
  assert.equal(denied.allowed, false);
  assert.equal(denied.reason, "guest_limit");
  assert.deepEqual(svc.myPermissions(guest, "site-1").permissions,
    ["site.view", "content.view"]);
  await rejects(() => svc.listMembers(guest, "site-1"), "FORBIDDEN");
  const screen = sitePermissionScreen(
    svc.screenData(guest, "site-1"), "bn");
  assert.equal(screen.canManageMembers, false);
  assert.equal(screen.canPublish, false);
  assert.equal(screen.memberCards.length, 0);
});

test("নিজের ভূমিকা নিজে বাড়ানো ও অনুমতির বাইরে দান আটকায়", async () => {
  const svc = await seeded();
  await join(svc, admin, "admin");
  await join(svc, editor, "editor");
  await rejects(() => svc.changeRole(editor, "site-1", "editor-1",
    { roleKey: "admin" }), "FORBIDDEN");
  await rejects(() => svc.changeRole(admin, "site-1", "admin-1",
    { roleKey: "owner" }), "SELF_ROLE_CHANGE");
  // প্রশাসকের site.delete নেই, তাই মালিক-ভূমিকা দিতে পারে না।
  await rejects(() => svc.inviteMember(admin, "site-1",
    { userId: "x-1", roleKey: "owner" }), "PERMISSION_ESCALATION");
  await rejects(() => svc.createRole(admin, "site-1",
    { roleKey: "destroyer", nameBn: "ধ্বংসকারী", nameEn: "Destroyer",
      permissionKeys: ["site.view", "site.delete"] }),
    "PERMISSION_ESCALATION");
});

test("শেষ মালিক সরানো, আটকানো বা নামানো যায় না", async () => {
  const svc = await seeded();
  await join(svc, admin, "admin");
  await rejects(() => svc.removeMember(owner, "site-1", "owner-1"),
    "LAST_OWNER");
  await rejects(() => svc.changeRole(admin, "site-1", "owner-1",
    { roleKey: "viewer" }), "FORBIDDEN");
  await rejects(() => svc.suspendMember(admin, "site-1", "owner-1"),
    "FORBIDDEN");
});

test("সংবেদনশীল কাস্টম ভূমিকা four-eyes ছাড়া কার্যকর নয়", async () => {
  const svc = await seeded();
  await join(svc, admin, "admin");
  const role = svc.createRole(admin, "site-1",
    { roleKey: "publisher", nameBn: "প্রকাশক", nameEn: "Publisher",
      permissionKeys: ["site.view", "content.view",
        "content.publish"] });
  assert.equal(role.status, "pending_approval");
  assert.equal(role.approvalRequired, true);
  // অনুমোদন-বাকি ভূমিকায় আমন্ত্রণ যায় না।
  await rejects(() => svc.inviteMember(owner, "site-1",
    { userId: "x-1", roleKey: "publisher" }), "APPROVAL_REQUIRED");
  // অনুরোধকারী নিজে অনুমোদন করতে পারে না।
  await rejects(() => svc.approveChange(admin, "site-1",
    role.approval.approvalId), "SELF_APPROVAL");
  const approved = svc.approveChange(owner, "site-1",
    role.approval.approvalId);
  assert.equal(approved.status, "approved");
  assert.equal(svc.listRoles(owner, "site-1").roles
    .find((r) => r.roleKey === "publisher").status, "active");
  // অসংবেদনশীল ভূমিকা সরাসরি সক্রিয়।
  const plain = svc.createRole(admin, "site-1",
    { roleKey: "reader-plus", nameBn: "পাঠক প্লাস",
      nameEn: "Reader Plus",
      permissionKeys: ["site.view", "content.view"] });
  assert.equal(plain.status, "active");
});

test("মালিক-দান four-eyes; সহ-মালিক শুধু যাচাই-পোর্টে বসে", async () => {
  const svc = await seeded();
  await join(svc, admin, "admin");
  const invite = await svc.inviteMember(owner, "site-1",
    { userId: "owner-3", roleKey: "owner" });
  assert.equal(invite.status, "pending_approval");
  // প্রশাসক মালিক-দান অনুমোদন করতে পারে না, অনুরোধকারীও নয়।
  await rejects(() => svc.approveChange(admin, "site-1",
    invite.approval.approvalId), "FORBIDDEN");
  await rejects(() => svc.approveChange(owner, "site-1",
    invite.approval.approvalId), "SELF_APPROVAL");
  // যাচাই-পোর্টে সহ-মালিক বসলে সে অনুমোদন দিতে পারে।
  const seated = await svc.bootstrapSite(coOwner, body);
  assert.equal(seated.myRole, "owner");
  const approved = svc.approveChange(coOwner, "site-1",
    invite.approval.approvalId);
  assert.equal(approved.status, "approved");
  const member = svc.listMembers(owner, "site-1").members
    .find((m) => m.userId === "owner-3");
  assert.equal(member.status, "invited");
  // যাচাইহীন ব্যক্তি সহ-মালিক বসতে পারে না।
  await rejects(() => svc.bootstrapSite(guest, body),
    "OWNERSHIP_UNKNOWN");
});

test("ভূমিকা বদল সঙ্গে সঙ্গে কার্যকর; ইতিহাসে প্রতিটি বদল", async () => {
  const svc = await seeded();
  await join(svc, editor, "editor");
  assert.equal(svc.checkPermission(editor, "site-1",
    "content.publish").allowed, true);
  svc.changeRole(owner, "site-1", "editor-1", { roleKey: "viewer" });
  assert.equal(svc.checkPermission(editor, "site-1",
    "content.publish").allowed, false);
  const kinds = svc.history(owner, "site-1").changes
    .map((c) => c.changeKind);
  assert.ok(kinds.includes("site_bootstrapped"));
  assert.ok(kinds.includes("member_invited"));
  assert.ok(kinds.includes("invitation_accepted"));
  assert.ok(kinds.includes("role_changed"));
  await rejects(() => svc.history(editor, "site-1"), "FORBIDDEN");
});

test("সরানো ও আটকানো সদস্যের অনুমতি সঙ্গে সঙ্গে বন্ধ", async () => {
  const svc = await seeded();
  await join(svc, editor, "editor");
  await join(svc, viewer, "viewer");
  const suspended = await svc.suspendMember(owner, "site-1",
    "editor-1");
  assert.equal(suspended.sessionRevocationStatus, "unknown");
  assert.equal(svc.checkPermission(editor, "site-1",
    "content.edit").allowed, false);
  svc.reactivateMember(owner, "site-1", "editor-1");
  assert.equal(svc.checkPermission(editor, "site-1",
    "content.edit").allowed, true);
  const removed = await svc.removeMember(owner, "site-1", "viewer-1");
  assert.deepEqual(removed.permissions, []);
  await rejects(() => svc.checkPermission(viewer, "site-1",
    "site.view"), "NOT_FOUND");
});

test("কিল-সুইচে নতুন দান বন্ধ, প্রত্যাহার ও আটকানো চলে", async () => {
  let enabled = true;
  const svc = await seeded(
    { killSwitch: { isEnabled: () => enabled } });
  await join(svc, editor, "editor");
  const invite = await svc.inviteMember(owner, "site-1",
    { userId: "viewer-1", roleKey: "viewer" });
  enabled = false;
  await rejects(() => svc.inviteMember(owner, "site-1",
    { userId: "x-1", roleKey: "viewer" }), "MODULE_DISABLED");
  await rejects(() => svc.acceptInvitation(viewer, "site-1",
    { token: invite.inviteTokenOnce }), "MODULE_DISABLED");
  await rejects(() => svc.createRole(owner, "site-1",
    { roleKey: "reader-x", nameBn: "পাঠক এক্স", nameEn: "Reader X",
      permissionKeys: ["site.view"] }), "MODULE_DISABLED");
  const expired = svc.expireInvitation(owner, "site-1", "viewer-1");
  assert.equal(expired.status, "expired");
  const suspended = await svc.suspendMember(owner, "site-1",
    "editor-1");
  assert.equal(suspended.status, "suspended");
  const removed = await svc.removeMember(owner, "site-1", "editor-1");
  assert.equal(removed.status, "removed");
});

test("পর্দা: একটিমাত্র বাংলা|EN, মোবাইল-প্রথম, সৎ অজানা অবস্থা", async () => {
  const svc = new SitePermissionService();
  const empty = sitePermissionScreen(svc.screenData(owner), "bn");
  assert.equal(empty.state, "empty");
  assert.equal(empty.languageToggle.count, 1);
  assert.ok(empty.portLabel.length > 0);
  assert.ok(empty.deliveryLabel.length > 0);
  assert.equal(empty.layout, "mobile_first_cards");
  assert.equal(empty.minTouchTargetPx, 44);
  assert.equal(empty.auditChain, false);
  const svc2 = await seeded();
  await join(svc2, editor, "editor");
  const screen = sitePermissionScreen(
    svc2.screenData(owner, "site-1"), "en");
  assert.equal(screen.headline, "Site permissions");
  assert.equal(screen.memberCards.length, 2);
  assert.equal(screen.roleCards.length, 5);
  assert.equal(screen.canManageMembers, true);
  assert.ok(screen.historyCards.length >= 3);
});

test("পথ-কারখানা unwired; ২২ পথ, দেহ থেকে ভূমিকা আসে না", async () => {
  assert.equal(SITE_PERMISSION_ROUTES.length, 22);
  const svc = await seeded();
  const handle = createSitePermissionRoutes(svc);
  const invite = await handle({ method: "POST",
    path: "/api/platform/site-permission/sites/site-1/members",
    actor: owner, body: { userId: "viewer-1", roleKey: "viewer" } });
  assert.equal(invite.status, 201);
  const forged = await handle({ method: "POST",
    path: "/api/platform/site-permission/sites/site-1/members",
    actor: viewer,
    body: { userId: "x-1", roleKey: "admin", role: "owner" } });
  assert.equal(forged.status, 400);
  assert.equal(forged.body.error.code, "FORBIDDEN_FIELD");
  const mine = await handle({ method: "GET",
    path: "/api/platform/site-permission/sites/site-1/my-permissions",
    actor: owner });
  assert.equal(mine.status, 200);
  assert.equal(mine.body.permissions.length, 12);
  const missing = await handle({ method: "GET",
    path: "/api/platform/site-permission/sites/nope/members",
    actor: owner });
  assert.equal(missing.status, 404);
  assert.ok(missing.body.error.messages.bn.length > 0);
  assert.ok(missing.body.error.messages.en.length > 0);
});

test("পরিসংখ্যানে গ্রাহক, আয়, পাইলট শূন্য; ত্রুটি দুই ভাষায়", async () => {
  const svc = await seeded();
  const stats = svc.stats(owner, "site-1");
  assert.equal(stats.customers, 0);
  assert.equal(stats.revenue, 0);
  assert.equal(stats.pilot, 0);
  for (const code of ["OWNERSHIP_UNKNOWN", "SELF_APPROVAL",
    "LAST_OWNER", "MODULE_DISABLED", "INVITE_INVALID"]) {
    const m = errorMessages(code);
    assert.ok(m.bn.length > 0 && m.en.length > 0, code);
  }
});
