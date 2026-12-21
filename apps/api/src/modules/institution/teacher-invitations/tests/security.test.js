import { test } from "node:test";
import assert from "node:assert/strict";
import { TeacherInvitationService } from "../service.js";
import { createTeacherInvitationRoutes } from "../routes.js";

const T = "tenant-1";
const owner = { accountId: "owner-1", tenantId: T, role: "owner" };
const admin = { accountId: "admin-1", tenantId: T, role: "admin",
  institutionId: "inst-1" };
const invitee = { accountId: "teach-1", tenantId: T, role: "viewer",
  email: "a@example.com", emailVerified: true };
function clock() {
  let t = Date.parse("2026-12-21T00:00:00Z");
  return { now: () => new Date(t), advance: (ms) => { t += ms; } };
}
const code = (p) => p.then(() => "NO_ERROR", (e) => e.code);
const throwsCode = (fn) => { try { fn(); return "NO_ERROR"; }
  catch (e) { return e.code; } };
async function setup(extra = {}) {
  const svc = new TeacherInvitationService({ now: clock().now, ...extra });
  const inv = await svc.createInvitation({ tenantId: T, actor: admin,
    institutionId: "inst-1", inviteeEmail: "a@example.com" });
  return { svc, inv };
}

test("230: forwarded link alone grants nothing — other account cannot accept", async () => {
  const sent = [];
  const { svc, inv } = await setup({
    notifier: async (n) => { sent.push(n); return {}; } });
  const stranger = { accountId: "evil-1", tenantId: T, role: "viewer",
    email: "evil@example.com", emailVerified: true };
  assert.equal(throwsCode(() => svc.acceptInvitation({ tenantId: T,
    actor: stranger, invitationId: inv.id, token: sent[0].token })),
    "INVITEE_MISMATCH");
  assert.equal(throwsCode(() => svc.acceptInvitation({ tenantId: T,
    actor: null, invitationId: inv.id, token: sent[0].token })),
    "UNAUTHENTICATED");
  assert.equal(svc.listMembers({ tenantId: T, actor: admin,
    institutionId: "inst-1" }).length, 0);
});

test("230: unverified email cannot accept an email invitation", async () => {
  const { svc, inv } = await setup();
  assert.equal(throwsCode(() => svc.acceptInvitation({ tenantId: T,
    invitationId: inv.id,
    actor: { ...invitee, emailVerified: false } })), "EMAIL_UNVERIFIED");
  assert.equal(throwsCode(() => svc.declineInvitation({ tenantId: T,
    invitationId: inv.id,
    actor: { ...invitee, emailVerified: undefined } })),
    "EMAIL_UNVERIFIED");
});

test("230: wrong/guessed token rejected; token never in views or audit", async () => {
  const sent = [];
  const { svc, inv } = await setup({
    notifier: async (n) => { sent.push(n); return {}; } });
  assert.equal(throwsCode(() => svc.acceptInvitation({ tenantId: T,
    actor: invitee, invitationId: inv.id, token: "guessed-token" })),
    "TOKEN_INVALID");
  const views = JSON.stringify([
    svc.getInvitation({ tenantId: T, actor: admin, invitationId: inv.id }),
    svc.listInvitations({ tenantId: T, actor: admin,
      institutionId: "inst-1" }),
    svc.myInvitations({ tenantId: T, actor: invitee }),
    svc.auditForInvitation({ tenantId: T, actor: admin,
      invitationId: inv.id })]);
  assert.ok(!views.includes(sent[0].token));
  assert.ok(!views.includes("tokenHash"));
});

test("230: cross-tenant is NOT_FOUND everywhere; other institution admin forbidden", async () => {
  const { svc, inv } = await setup();
  const otherTenantAdmin = { accountId: "x-1", tenantId: "tenant-2",
    role: "admin", institutionId: "inst-1" };
  assert.equal(throwsCode(() => svc.getInvitation(
    { tenantId: "tenant-2", actor: otherTenantAdmin,
      invitationId: inv.id })), "NOT_FOUND");
  assert.equal(throwsCode(() => svc.acceptInvitation(
    { tenantId: "tenant-2", invitationId: inv.id,
      actor: { ...invitee, tenantId: "tenant-2" } })), "NOT_FOUND");
  assert.equal(await code(svc.createInvitation({ tenantId: T,
    actor: { ...admin, institutionId: "inst-2" },
    institutionId: "inst-1", inviteeEmail: "b@example.com" })),
    "FORBIDDEN");
  assert.equal(throwsCode(() => svc.revokeInvitation({ tenantId: T,
    actor: { ...admin, institutionId: "inst-2" },
    invitationId: inv.id })), "FORBIDDEN");
  assert.equal(throwsCode(() => svc.listInvitations({ tenantId: T,
    actor: { ...admin, institutionId: "inst-2" },
    institutionId: "inst-1" })), "FORBIDDEN");
});

test("230: only owner/admin invite; admin cannot invite department_head; teacher/student/guardian/staff cannot", async () => {
  const svc = new TeacherInvitationService({ now: clock().now });
  for (const role of ["teacher", "student", "guardian", "staff",
      "viewer"]) {
    assert.equal(await code(svc.createInvitation({ tenantId: T,
      actor: { accountId: `u-${role}`, tenantId: T, role,
        institutionId: "inst-1" },
      institutionId: "inst-1", inviteeEmail: "a@example.com" })),
      "FORBIDDEN", role);
  }
  assert.equal(await code(svc.createInvitation({ tenantId: T,
    actor: admin, institutionId: "inst-1",
    inviteeEmail: "a@example.com", role: "department_head" })),
    "ROLE_NOT_INVITABLE");
  const ok = await svc.createInvitation({ tenantId: T, actor: owner,
    institutionId: "inst-1", inviteeEmail: "a@example.com",
    role: "department_head" });
  assert.equal(ok.role, "department_head");
  assert.equal(await code(svc.createInvitation({ tenantId: T,
    actor: null, institutionId: "inst-1",
    inviteeEmail: "b@example.com" })), "UNAUTHENTICATED");
});

test("230: role escalation on accept is impossible (payload dropped, invited role wins)", async () => {
  const { svc, inv } = await setup();
  const handle = createTeacherInvitationRoutes(svc);
  const r = await handle({ method: "POST",
    path: `/api/institution/teacher-invitations/${inv.id}/accept`,
    actor: invitee, tenantId: T,
    body: { role: "owner", status: "active", identityVerified: true,
      childDataAccess: true, permissions: ["everything"] } });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.member.role, "teacher");
  assert.equal(r.body.data.member.status, "pending_verification");
  assert.equal(r.body.data.member.childDataAccess, false);
  assert.ok(!r.body.data.member.permissions.includes("everything"));
});

test("230: revoked invitation cannot be accepted, even with its token", async () => {
  const sent = [];
  const { svc, inv } = await setup({
    notifier: async (n) => { sent.push(n); return {}; } });
  svc.revokeInvitation({ tenantId: T, actor: admin,
    invitationId: inv.id });
  assert.equal(throwsCode(() => svc.acceptInvitation({ tenantId: T,
    actor: invitee, invitationId: inv.id, token: sent[0].token })),
    "TOKEN_INVALID"); // token hash destroyed on revoke
  assert.equal(throwsCode(() => svc.acceptInvitation({ tenantId: T,
    actor: invitee, invitationId: inv.id })), "INVITATION_CLOSED");
});

test("230: ops reads masked, never mutates; staff reads list only", async () => {
  const { svc, inv } = await setup();
  const ops = { accountId: "ops-1", tenantId: T, role: "viewer",
    isOps: true };
  const view = svc.getInvitation({ tenantId: T, actor: ops,
    invitationId: inv.id });
  assert.equal(view.inviteeEmail, "a***@example.com");
  assert.equal(await code(svc.createInvitation({ tenantId: T,
    actor: ops, institutionId: "inst-1",
    inviteeEmail: "b@example.com" })), "FORBIDDEN");
  assert.equal(throwsCode(() => svc.revokeInvitation({ tenantId: T,
    actor: ops, invitationId: inv.id })), "FORBIDDEN");
  assert.equal(throwsCode(() => svc.acceptInvitation({ tenantId: T,
    actor: { ...ops, email: "a@example.com", emailVerified: true },
    invitationId: inv.id })), "FORBIDDEN");
  const staff = { accountId: "staff-1", tenantId: T, role: "staff" };
  assert.equal(svc.listInvitations({ tenantId: T, actor: staff,
    institutionId: "inst-1" }).total, 1);
  assert.equal(throwsCode(() => svc.auditForInvitation({ tenantId: T,
    actor: staff, invitationId: inv.id })), "FORBIDDEN");
});

test("230: member roster — plain member sees only own row; student sees nothing", async () => {
  const { svc, inv } = await setup();
  svc.acceptInvitation({ tenantId: T, actor: invitee,
    invitationId: inv.id });
  const b = await svc.createInvitation({ tenantId: T, actor: admin,
    institutionId: "inst-1", inviteeEmail: "b@example.com" });
  svc.acceptInvitation({ tenantId: T, invitationId: b.id,
    actor: { accountId: "teach-2", tenantId: T, role: "viewer",
      email: "b@example.com", emailVerified: true } });
  assert.equal(svc.listMembers({ tenantId: T, actor: admin,
    institutionId: "inst-1" }).length, 2);
  const own = svc.listMembers({ tenantId: T, actor: invitee,
    institutionId: "inst-1" });
  assert.equal(own.length, 1);
  assert.equal(own[0].accountId, "teach-1");
  assert.equal(throwsCode(() => svc.listMembers({ tenantId: T,
    actor: { accountId: "stu-1", tenantId: T, role: "student" },
    institutionId: "inst-1" })), "FORBIDDEN");
  assert.equal(throwsCode(() => svc.listInvitations({ tenantId: T,
    actor: { accountId: "stu-1", tenantId: T, role: "student" },
    institutionId: "inst-1" })), "FORBIDDEN");
});

test("230: bulk-invite spam brake — 30 creates/hour per actor", async () => {
  const c = clock();
  const svc = new TeacherInvitationService({ now: c.now });
  for (let i = 0; i < 30; i++)
    await svc.createInvitation({ tenantId: T, actor: admin,
      institutionId: "inst-1", inviteeEmail: `t${i}@example.com` });
  assert.equal(await code(svc.createInvitation({ tenantId: T,
    actor: admin, institutionId: "inst-1",
    inviteeEmail: "t30@example.com" })), "RATE_LIMITED");
  c.advance(61 * 60 * 1000);
  const ok = await svc.createInvitation({ tenantId: T, actor: admin,
    institutionId: "inst-1", inviteeEmail: "t30@example.com" });
  assert.equal(ok.status, "pending");
});

test("230: audit records who/what, masks invitee, no token/message leak", async () => {
  const svc = new TeacherInvitationService({ now: clock().now });
  const inv = await svc.createInvitation({ tenantId: T, actor: admin,
    institutionId: "inst-1", inviteeEmail: "secret@example.com",
    message: "private note" });
  svc.acceptInvitation({ tenantId: T, invitationId: inv.id,
    actor: { ...invitee, email: "secret@example.com" } });
  const audit = svc.auditForInvitation({ tenantId: T, actor: admin,
    invitationId: inv.id });
  assert.deepEqual(audit.map((a) => a.action),
    ["invitation.create", "invitation.delivery", "invitation.accept"]);
  const text = JSON.stringify(audit);
  assert.ok(!text.includes("secret@example.com"));
  assert.ok(!text.includes("private note"));
  assert.match(text, /s\*\*\*@example\.com/);
});

test("230: account-addressed invitation only that account can accept", async () => {
  const svc = new TeacherInvitationService({ now: clock().now });
  const inv = await svc.createInvitation({ tenantId: T, actor: admin,
    institutionId: "inst-1", inviteeAccountId: "teach-7" });
  assert.equal(inv.deliveryStatus, "not_sent_no_provider");
  assert.equal(inv.deliveryChannel, "in_app");
  assert.equal(throwsCode(() => svc.acceptInvitation({ tenantId: T,
    invitationId: inv.id,
    actor: { accountId: "teach-8", tenantId: T, role: "viewer" } })),
    "INVITEE_MISMATCH");
  const r = svc.acceptInvitation({ tenantId: T, invitationId: inv.id,
    actor: { accountId: "teach-7", tenantId: T, role: "viewer" } });
  assert.equal(r.member.accountId, "teach-7");
});
