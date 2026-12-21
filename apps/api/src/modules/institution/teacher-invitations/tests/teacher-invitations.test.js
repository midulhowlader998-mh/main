import { test } from "node:test";
import assert from "node:assert/strict";
import { TeacherInvitationService } from "../service.js";
import { createTeacherInvitationRoutes } from "../routes.js";
import { screenForInvitations, screenForAccept } from "../screen.js";

const T = "tenant-1";
const owner = { accountId: "owner-1", tenantId: T, role: "owner" };
const admin = { accountId: "admin-1", tenantId: T, role: "admin",
  institutionId: "inst-1" };
const teacher = (email, extra = {}) => ({ accountId: "teach-1",
  tenantId: T, role: "viewer", email, emailVerified: true, ...extra });
function clock(start = "2026-12-21T00:00:00Z") {
  let t = Date.parse(start);
  return { now: () => new Date(t), advance: (ms) => { t += ms; } };
}
const code = (p) => p.then(() => "NO_ERROR", (e) => e.code);
const throwsCode = (fn) => { try { fn(); return "NO_ERROR"; }
  catch (e) { return e.code; } };

test("227: invite by email, no provider -> honestly not sent, accept in-app as restricted member", async () => {
  const c = clock();
  const svc = new TeacherInvitationService({ now: c.now });
  const inv = await svc.createInvitation({ tenantId: T, actor: admin,
    institutionId: "inst-1", institutionType: "school",
    inviteeEmail: "  Rahim@Example.COM ",
    subjectDuties: [{ subjectId: "sub-math", classId: "cls-6" }],
    message: "আমাদের স্কুলে যোগ দিন" });
  assert.equal(inv.status, "pending");
  assert.equal(inv.inviteeEmail, "rahim@example.com");
  assert.equal(inv.deliveryStatus, "not_sent_no_provider");
  assert.equal(inv.tokenHash, undefined);
  assert.equal(inv.dutiesVerified, false);
  const mine = svc.myInvitations({ tenantId: T,
    actor: teacher("rahim@example.com") });
  assert.equal(mine.length, 1);
  const { invitation, member } = svc.acceptInvitation({ tenantId: T,
    actor: teacher("rahim@example.com"), invitationId: inv.id });
  assert.equal(invitation.status, "accepted");
  assert.equal(member.status, "pending_verification");
  assert.equal(member.accessLevel, "restricted");
  assert.equal(member.childDataAccess, false);
  assert.ok(!member.permissions.some((p) => p.includes("student")));
  assert.deepEqual(member.subjectDuties,
    [{ subjectId: "sub-math", classId: "cls-6" }]);
  const counts = svc.counts({ tenantId: T, actor: admin,
    institutionId: "inst-1" });
  assert.deepEqual([counts.invitations, counts.accepted, counts.members,
    counts.pendingVerification, counts.notSentNoProvider],
    [1, 1, 1, 1, 1]);
});

test("227: identity-verified invitee accepts straight to active; verify flow lifts restriction", async () => {
  const svc = new TeacherInvitationService({ now: clock().now });
  const a = await svc.createInvitation({ tenantId: T, actor: owner,
    institutionId: "inst-1", inviteeAccountId: "teach-9",
    role: "department_head" });
  const r1 = svc.acceptInvitation({ tenantId: T, invitationId: a.id,
    actor: { accountId: "teach-9", tenantId: T, role: "viewer",
      identityVerified: true } });
  assert.equal(r1.member.status, "active");
  assert.ok(r1.member.permissions.includes("manage_subject_duties"));
  const b = await svc.createInvitation({ tenantId: T, actor: admin,
    institutionId: "inst-1", inviteeEmail: "sara@example.com" });
  const r2 = svc.acceptInvitation({ tenantId: T, invitationId: b.id,
    actor: teacher("sara@example.com", { accountId: "teach-2" }) });
  assert.equal(r2.member.status, "pending_verification");
  assert.equal(throwsCode(() => svc.verifyMemberIdentity(
    { tenantId: T, actor: admin, memberId: r2.member.id })),
    "VALIDATION"); // evidence ref required
  const verified = svc.verifyMemberIdentity({ tenantId: T, actor: admin,
    memberId: r2.member.id, evidenceRef: "nid-check-2026-001" });
  assert.equal(verified.status, "active");
  assert.equal(verified.accessLevel, "standard");
  assert.equal(verified.childDataAccess, false); // assigned scope only
});

test("227: notifier queues (never 'sent'); token only reaches notifier", async () => {
  const sent = [];
  const svc = new TeacherInvitationService({ now: clock().now,
    notifier: async (n) => { sent.push(n); return { outboxId: "ob-1" }; } });
  const inv = await svc.createInvitation({ tenantId: T, actor: admin,
    institutionId: "inst-1", inviteeEmail: "a@example.com" });
  assert.equal(inv.deliveryStatus, "queued");
  assert.equal(inv.outboxId, "ob-1");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].channel, "email");
  assert.ok(sent[0].token.length >= 40);
  assert.ok(!JSON.stringify(inv).includes(sent[0].token));
  // Token + signed-in invitee accepts; token is then dead.
  svc.acceptInvitation({ tenantId: T, invitationId: inv.id,
    token: sent[0].token, actor: teacher("a@example.com") });
  assert.equal(throwsCode(() => svc.acceptInvitation({ tenantId: T,
    invitationId: inv.id, token: sent[0].token,
    actor: teacher("a@example.com") })), "TOKEN_INVALID");
  // ...and without the token the closed state is reported plainly.
  assert.equal(throwsCode(() => svc.acceptInvitation({ tenantId: T,
    invitationId: inv.id, actor: teacher("a@example.com") })),
    "INVITATION_CLOSED");
});

test("227: notifier failure keeps invitation, delivery honestly failed", async () => {
  const svc = new TeacherInvitationService({ now: clock().now,
    notifier: async () => { throw new Error("smtp down"); } });
  const inv = await svc.createInvitation({ tenantId: T, actor: admin,
    institutionId: "inst-1", inviteeEmail: "a@example.com" });
  assert.equal(inv.status, "pending");
  assert.equal(inv.deliveryStatus, "dispatch_failed");
});

test("227: decline and revoke close the invitation; counts reconcile", async () => {
  const svc = new TeacherInvitationService({ now: clock().now });
  const a = await svc.createInvitation({ tenantId: T, actor: admin,
    institutionId: "inst-1", inviteeEmail: "a@example.com" });
  const b = await svc.createInvitation({ tenantId: T, actor: admin,
    institutionId: "inst-1", inviteeEmail: "b@example.com" });
  const declined = svc.declineInvitation({ tenantId: T,
    invitationId: a.id, actor: teacher("a@example.com") });
  assert.equal(declined.status, "declined");
  const revoked = svc.revokeInvitation({ tenantId: T, actor: admin,
    invitationId: b.id, reason: "ভুল ঠিকানা" });
  assert.equal(revoked.status, "revoked");
  assert.equal(svc.revokeInvitation({ tenantId: T, actor: admin,
    invitationId: b.id }).duplicate, true);
  assert.equal(throwsCode(() => svc.acceptInvitation({ tenantId: T,
    invitationId: b.id, actor: teacher("b@example.com") })),
    "INVITATION_CLOSED");
  const counts = svc.counts({ tenantId: T, actor: owner,
    institutionId: "inst-1" });
  assert.deepEqual([counts.declined, counts.revoked, counts.pending],
    [1, 1, 0]);
  // After decline, a fresh invitation to the same person is allowed.
  const again = await svc.createInvitation({ tenantId: T, actor: admin,
    institutionId: "inst-1", inviteeEmail: "a@example.com" });
  assert.equal(again.status, "pending");
});

test("228: API create/list/mine/accept + bn/en screens, payload role/status dropped", async () => {
  const svc = new TeacherInvitationService({ now: clock().now });
  const handle = createTeacherInvitationRoutes(svc);
  const created = await handle({ method: "POST",
    path: "/api/institution/teacher-invitations", actor: admin,
    tenantId: T, body: { institutionId: "inst-1",
      inviteeEmail: "a@example.com", status: "accepted",
      tenantId: "evil", tokenHash: "x", invitedBy: "evil" } });
  assert.equal(created.status, 201);
  assert.equal(created.body.data.status, "pending");
  assert.equal(created.body.data.tenantId, T);
  assert.equal(created.body.data.invitedBy, "admin-1");
  const list = await handle({ method: "GET",
    path: "/api/institution/teacher-invitations", actor: admin,
    tenantId: T, query: { institutionId: "inst-1" } });
  assert.equal(list.body.data.total, 1);
  assert.match(list.body.screen, /শিক্ষক আমন্ত্রণ/);
  assert.match(list.body.screen, /মেইল পাঠানো হয়নি/);
  assert.match(list.body.screen, /min-height:44px/);
  const mineEn = await handle({ method: "GET",
    path: "/api/institution/teacher-invitations/mine",
    actor: teacher("a@example.com"), tenantId: T,
    query: { locale: "en" } });
  assert.match(mineEn.body.screen, /Accept/);
  assert.match(mineEn.body.screen, /no child\/student data access/);
  const accepted = await handle({ method: "POST",
    path: `/api/institution/teacher-invitations/${created.body.data.id}/accept`,
    actor: teacher("a@example.com"), tenantId: T,
    body: { role: "owner", status: "active" } });
  assert.equal(accepted.status, 200);
  assert.equal(accepted.body.data.member.role, "teacher");
  assert.equal(accepted.body.data.member.status, "pending_verification");
  const members = await handle({ method: "GET",
    path: "/api/institution/members", actor: admin, tenantId: T,
    query: { institutionId: "inst-1" } });
  assert.equal(members.body.data.length, 1);
  assert.equal((await handle({ method: "DELETE",
    path: `/api/institution/teacher-invitations/${created.body.data.id}`,
    actor: admin, tenantId: T })).status, 405);
  assert.equal((await handle({ method: "GET", path: "/nope",
    actor: admin, tenantId: T })).status, 404);
});

test("228: screens escape HTML and show honest empty state", () => {
  assert.match(screenForInvitations([], "bn"), /এখনো কোনো আমন্ত্রণ নেই/);
  assert.match(screenForInvitations([], "en"), /No invitations yet/);
  const html = screenForAccept({ role: "teacher", status: "pending",
    message: "<script>alert(1)</script>", subjectDuties: [] }, "en");
  assert.ok(!html.includes("<script>"));
  assert.match(html, /&lt;script&gt;/);
});

test("229: duplicate pending, already-member, idempotency", async () => {
  const svc = new TeacherInvitationService({ now: clock().now });
  const inv = await svc.createInvitation({ tenantId: T, actor: admin,
    institutionId: "inst-1", inviteeEmail: "a@example.com",
    idempotencyKey: "k-1" });
  const dup = await svc.createInvitation({ tenantId: T, actor: admin,
    institutionId: "inst-1", inviteeEmail: "a@example.com",
    idempotencyKey: "k-1" });
  assert.equal(dup.duplicate, true);
  assert.equal(dup.id, inv.id);
  assert.equal(await code(svc.createInvitation({ tenantId: T,
    actor: admin, institutionId: "inst-1",
    inviteeEmail: "other@example.com", idempotencyKey: "k-1" })),
    "IDEMPOTENCY_CONFLICT");
  assert.equal(await code(svc.createInvitation({ tenantId: T,
    actor: admin, institutionId: "inst-1",
    inviteeEmail: "A@example.com" })), "DUPLICATE_PENDING");
  svc.acceptInvitation({ tenantId: T, invitationId: inv.id,
    actor: teacher("a@example.com") });
  assert.equal(await code(svc.createInvitation({ tenantId: T,
    actor: admin, institutionId: "inst-1",
    inviteeEmail: "a@example.com" })), "ALREADY_MEMBER");
  // Same person, another institution: allowed.
  const other = await svc.createInvitation({ tenantId: T, actor: owner,
    institutionId: "inst-2", inviteeEmail: "a@example.com" });
  assert.equal(other.status, "pending");
});

test("229: expiry after 7 days; resend rotates token, limits enforced", async () => {
  const c = clock();
  const sent = [];
  const svc = new TeacherInvitationService({ now: c.now,
    notifier: async (n) => { sent.push(n); return {}; } });
  const inv = await svc.createInvitation({ tenantId: T, actor: admin,
    institutionId: "inst-1", inviteeEmail: "a@example.com" });
  assert.equal(await code(svc.resendInvitation({ tenantId: T,
    actor: admin, invitationId: inv.id })), "RESEND_TOO_SOON");
  c.advance(61_000);
  const resent = await svc.resendInvitation({ tenantId: T, actor: admin,
    invitationId: inv.id });
  assert.equal(resent.resendCount, 1);
  assert.notEqual(sent[1].token, sent[0].token);
  assert.equal(throwsCode(() => svc.acceptInvitation({ tenantId: T,
    invitationId: inv.id, token: sent[0].token,
    actor: teacher("a@example.com") })), "TOKEN_INVALID");
  c.advance(7 * 24 * 60 * 60 * 1000 + 1000);
  assert.equal(throwsCode(() => svc.acceptInvitation({ tenantId: T,
    invitationId: inv.id, actor: teacher("a@example.com") })),
    "INVITATION_EXPIRED");
  assert.equal(svc.getInvitation({ tenantId: T, actor: admin,
    invitationId: inv.id }).status, "expired");
  assert.equal(await code(svc.resendInvitation({ tenantId: T,
    actor: admin, invitationId: inv.id })), "INVITATION_EXPIRED");
});

test("229: resend cap of 5", async () => {
  const c = clock();
  const svc = new TeacherInvitationService({ now: c.now });
  const inv = await svc.createInvitation({ tenantId: T, actor: admin,
    institutionId: "inst-1", inviteeEmail: "a@example.com" });
  for (let i = 0; i < 5; i++) {
    c.advance(61_000);
    await svc.resendInvitation({ tenantId: T, actor: admin,
      invitationId: inv.id });
  }
  c.advance(61_000);
  assert.equal(await code(svc.resendInvitation({ tenantId: T,
    actor: admin, invitationId: inv.id })), "RESEND_LIMIT");
});

test("229: validation — bad email, both/neither addressee, link in message, dup duties, self-invite", async () => {
  const svc = new TeacherInvitationService({ now: clock().now });
  const base = { tenantId: T, actor: admin, institutionId: "inst-1" };
  assert.equal(await code(svc.createInvitation({ ...base,
    inviteeEmail: "not-an-email" })), "VALIDATION");
  assert.equal(await code(svc.createInvitation({ ...base,
    inviteeEmail: "a@example.com", inviteeAccountId: "x-1" })),
    "VALIDATION");
  assert.equal(await code(svc.createInvitation({ ...base })),
    "VALIDATION");
  assert.equal(await code(svc.createInvitation({ ...base,
    inviteeEmail: "a@example.com",
    message: "join at https://evil.example" })), "VALIDATION");
  assert.equal(await code(svc.createInvitation({ ...base,
    inviteeEmail: "a@example.com", subjectDuties: [
      { subjectId: "s-1" }, { subjectId: "s-1" }] })), "VALIDATION");
  assert.equal(await code(svc.createInvitation({ ...base,
    inviteeAccountId: "admin-1" })), "VALIDATION");
  assert.equal(await code(svc.createInvitation({ ...base,
    inviteeEmail: "a@example.com", role: "owner" })),
    "ROLE_NOT_INVITABLE");
  assert.equal(await code(svc.createInvitation({ ...base,
    inviteeEmail: "a@example.com", role: "admin" })),
    "ROLE_NOT_INVITABLE");
  assert.equal(svc.counts({ tenantId: T, actor: admin,
    institutionId: "inst-1" }).invitations, 0); // nothing partial
});

test("229: institution goes inactive mid-flow blocks create and accept", async () => {
  let status = "active";
  const svc = new TeacherInvitationService({ now: clock().now,
    institutionDirectory: () => ({ status, type: "madrasa" }) });
  const inv = await svc.createInvitation({ tenantId: T, actor: admin,
    institutionId: "inst-1", inviteeEmail: "a@example.com" });
  assert.equal(inv.institutionType, "madrasa");
  status = "inactive";
  assert.equal(throwsCode(() => svc.acceptInvitation({ tenantId: T,
    invitationId: inv.id, actor: teacher("a@example.com") })),
    "INSTITUTION_INACTIVE");
  assert.equal(await code(svc.createInvitation({ tenantId: T,
    actor: admin, institutionId: "inst-1",
    inviteeEmail: "b@example.com" })), "INSTITUTION_INACTIVE");
  status = "active";
  svc.acceptInvitation({ tenantId: T, invitationId: inv.id,
    actor: teacher("a@example.com") });
});

test("229: subject directory verifies duties; unknown subject rejected", async () => {
  const svc = new TeacherInvitationService({ now: clock().now,
    subjectDirectory: (t, i, s) => s === "sub-math" });
  assert.equal(await code(svc.createInvitation({ tenantId: T,
    actor: admin, institutionId: "inst-1",
    inviteeEmail: "a@example.com",
    subjectDuties: [{ subjectId: "sub-ghost" }] })), "NOT_FOUND");
  const inv = await svc.createInvitation({ tenantId: T, actor: admin,
    institutionId: "inst-1", inviteeEmail: "a@example.com",
    subjectDuties: [{ subjectId: "sub-math" }] });
  assert.equal(inv.dutiesVerified, true);
});

test("229: audit sink failure rolls back create and accept", async () => {
  let failAudit = true;
  const svc = new TeacherInvitationService({ now: clock().now,
    auditSink: () => { if (failAudit) throw new Error("down"); } });
  assert.equal(await code(svc.createInvitation({ tenantId: T,
    actor: admin, institutionId: "inst-1",
    inviteeEmail: "a@example.com" })), "AUDIT_UNAVAILABLE");
  assert.equal(svc.counts({ tenantId: T, actor: admin,
    institutionId: "inst-1" }).invitations, 0);
  failAudit = false;
  const inv = await svc.createInvitation({ tenantId: T, actor: admin,
    institutionId: "inst-1", inviteeEmail: "a@example.com" });
  failAudit = true;
  assert.equal(throwsCode(() => svc.acceptInvitation({ tenantId: T,
    invitationId: inv.id, actor: teacher("a@example.com") })),
    "AUDIT_UNAVAILABLE");
  failAudit = false;
  assert.equal(svc.getInvitation({ tenantId: T, actor: admin,
    invitationId: inv.id }).status, "pending");
  assert.equal(svc.listMembers({ tenantId: T, actor: admin,
    institutionId: "inst-1" }).length, 0);
});

test("229: membership limit across institutions; end membership frees slot and history stays", async () => {
  const svc = new TeacherInvitationService({ now: clock().now });
  const me = teacher("a@example.com");
  let firstMember;
  for (let i = 1; i <= 10; i++) {
    const inv = await svc.createInvitation({ tenantId: T, actor: owner,
      institutionId: `inst-${i}`, inviteeEmail: "a@example.com" });
    const r = svc.acceptInvitation({ tenantId: T, actor: me,
      invitationId: inv.id });
    if (i === 1) firstMember = r.member;
  }
  const inv11 = await svc.createInvitation({ tenantId: T, actor: owner,
    institutionId: "inst-11", inviteeEmail: "a@example.com" });
  assert.equal(throwsCode(() => svc.acceptInvitation({ tenantId: T,
    actor: me, invitationId: inv11.id })), "MEMBERSHIP_LIMIT");
  const ended = svc.endMembership({ tenantId: T, actor: owner,
    memberId: firstMember.id, reason: "ছেড়ে গেছেন" });
  assert.equal(ended.status, "ended");
  svc.acceptInvitation({ tenantId: T, actor: me,
    invitationId: inv11.id });
  const audit = svc.auditForInvitation({ tenantId: T, actor: owner,
    invitationId: inv11.id });
  assert.deepEqual(audit.map((a) => a.action),
    ["invitation.create", "invitation.delivery", "invitation.accept"]);
});
