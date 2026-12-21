// Step 340 Security: attacks at service/API level, bypassing
// screens. One open path fails the step.
import { test } from "node:test";
import assert from "node:assert/strict";
import { GuardianLinkService } from "../service.js";
import { createGuardianLinkRoutes } from "../routes.js";

const T0 = Date.UTC(2026, 11, 21);
const student = { tenantId: "t1", userId: "stu1", role: "student" };
const guardian = { tenantId: "t1", userId: "guard1", role: "guardian" };
const admin = { tenantId: "t1", userId: "admin1", role: "admin" };
const owner = { tenantId: "t1", userId: "owner1", role: "owner" };
const safety = { tenantId: "t1", userId: "safe1", role: "safety_officer" };
const code = (fn) => {
  try { fn(); } catch (e) { return e.code; }
  return "NO_ERROR";
};
function setup(opts = {}) {
  const s = new GuardianLinkService({ now: () => T0, ...opts });
  const inv = s.createInvite(student, { mode: "student_code", relation: "mother" });
  const { link } = s.acceptInvite(guardian, { inviteId: inv.id, code: inv.code });
  return { s, inv, link };
}

test("admin/owner/ops/teacher cannot force, accept, revoke or list links; admin dispute log only", () => {
  const { s, link } = setup();
  for (const a of [admin, owner,
    { tenantId: "t1", userId: "ops1", role: "admin", isOps: true },
    { tenantId: "t1", userId: "teach1", role: "teacher" }]) {
    assert.equal(code(() => s.createInvite(a,
      { mode: "student_code", relation: "x" })), "FORBIDDEN", a.role);
    assert.equal(code(() => s.createInvite(a,
      { mode: "guardian_request", studentUserId: "stu1", relation: "x" })),
      "FORBIDDEN", a.role);
    assert.equal(code(() => s.revokeLink(a, link.id, { reasonCode: "x" })),
      "FORBIDDEN", a.role);
    assert.equal(code(() => s.listLinks(a)), "FORBIDDEN", a.role);
    assert.equal(code(() => s.listChildren(a)), "FORBIDDEN", a.role);
  }
  s.listChildren(guardian);
  assert.ok(s.accessLog(admin, link.id).length >= 1);
  assert.equal(code(() => s.accessLog(
    { tenantId: "t1", userId: "ops1", role: "admin", isOps: true }, link.id)),
    "NOT_FOUND");
});

test("session claim alone grants nothing; stranger/pending guardian get no child", () => {
  const { s } = setup();
  const claimer = { tenantId: "t1", userId: "fake1", role: "guardian",
    linkedChildIds: ["stu1"], childStudentIds: ["stu1"] };
  assert.equal(s.listChildren(claimer).length, 0);
  assert.equal(code(() => s.authorizeGuardianAccess(claimer,
    { studentUserId: "stu1", action: "view_summary" })), "NOT_FOUND");
  s.createInvite(claimer,
    { mode: "guardian_request", studentUserId: "stu1", relation: "father" });
  assert.equal(s.listChildren(claimer).length, 0); // pending != access
});

test("cross-tenant isolation: invite, link, children, log, audit invisible", () => {
  const { s, inv, link } = setup();
  const otherStudent = { tenantId: "t2", userId: "stu1", role: "student" };
  const otherGuardian = { tenantId: "t2", userId: "guard1", role: "guardian" };
  const otherAdmin = { tenantId: "t2", userId: "admin1", role: "admin" };
  assert.equal(s.listChildren(otherGuardian).length, 0);
  assert.equal(code(() => s.revokeLink(otherStudent, link.id, {})), "NOT_FOUND");
  assert.equal(code(() => s.accessLog(otherAdmin, link.id)), "NOT_FOUND");
  assert.equal(code(() => s.declineInvite(otherStudent, { inviteId: inv.id })),
    "NOT_FOUND");
  // Only t2's own (empty) access is in t2's audit; nothing of t1's.
  const otherAudit = JSON.stringify(s.auditTrail(otherAdmin));
  assert.ok(!otherAudit.includes(link.id) && !otherAudit.includes("stu1"));
});

test("code secrecy: hash/plaintext never in views, screens data, audit or errors", async () => {
  const s = new GuardianLinkService({ now: () => T0 });
  const handle = createGuardianLinkRoutes(s);
  const created = await handle({
    method: "POST", path: "/api/guardian/links/invite", actor: student,
    body: { mode: "student_code", relation: "mother" },
  });
  const plain = created.body.data.code;
  const inv = created.body.data;
  await handle({
    method: "POST", path: "/api/guardian/links/accept", actor: guardian,
    body: { inviteId: inv.id, code: plain },
  });
  const surfaces = JSON.stringify([
    s.listInvites(student), s.listLinks(student), s.listLinks(guardian),
    s.listChildren(guardian), s.auditTrail(admin),
    s.accessLog(admin, s.listLinks(guardian)[0].id),
  ]);
  assert.ok(!surfaces.includes(plain));
  assert.ok(!surfaces.includes("codeHash"));
  const wrong = await handle({
    method: "POST", path: "/api/guardian/links/accept", actor: guardian,
    body: { inviteId: inv.id, code: "WRONGCODE1" },
  });
  assert.ok(!JSON.stringify(wrong.body).includes(plain));
});

test("mass assignment dropped: body role/tenant/status/birthdate/contact cannot activate or leak", async () => {
  const s = new GuardianLinkService({ now: () => T0 });
  const handle = createGuardianLinkRoutes(s);
  const res = await handle({
    method: "POST", path: "/api/guardian/links/invite", actor: guardian,
    body: { mode: "guardian_request", studentUserId: "stu1", relation: "mother",
      role: "student", tenantId: "t2", status: "active", basis: "verified_evidence",
      birthdate: "2015-05-05", email: "x@example.com", phone: "01000000000" },
  });
  assert.equal(res.status, 201);
  assert.equal(res.body.data.status, "pending");
  assert.equal(s.listChildren(guardian).length, 0);
  assert.ok(!JSON.stringify(res.body).includes("2015"));
  assert.ok(!JSON.stringify(res.body).includes("example.com"));
});

test("evidence ref visible to safety officer only; unbound/malformed port never verifies", () => {
  const s = new GuardianLinkService({
    now: () => T0, evidencePort: { verify: () => true },
  });
  const pending = s.submitEvidence(guardian,
    { studentUserId: "stu1", relation: "mother", evidenceRef: "doc://secret" });
  assert.ok(!JSON.stringify(s.listLinks(guardian)).includes("doc://secret"));
  assert.ok(!JSON.stringify(s.listLinks(student)).includes("doc://secret"));
  assert.ok(JSON.stringify(s.listLinks(safety)).includes("doc://secret"));
  s.evidencePort = null; // port unbound after submit: decision blocked
  assert.equal(code(() => s.decideEvidence(safety, pending.id,
    { decision: "verified" })), "EVIDENCE_UNAVAILABLE");
  s.evidencePort = { verify: () => { throw new Error("down"); } };
  assert.equal(code(() => s.decideEvidence(safety, pending.id,
    { decision: "verified" })), "EVIDENCE_UNAVAILABLE");
  s.evidencePort = { verify: () => "yes" }; // truthy is not verified
  assert.equal(code(() => s.decideEvidence(safety, pending.id,
    { decision: "verified" })), "EVIDENCE_NOT_VERIFIED");
  assert.equal(s.listChildren(guardian).length, 0);
});

test("audit hook failure rolls back mutation and fails access closed", () => {
  let failSink = false;
  const s = new GuardianLinkService({
    now: () => T0,
    auditSink: () => { if (failSink) throw new Error("down"); },
  });
  const inv = s.createInvite(student, { mode: "student_code", relation: "mother" });
  failSink = true;
  assert.equal(code(() => s.acceptInvite(guardian,
    { inviteId: inv.id, code: inv.code })), "AUDIT_UNAVAILABLE");
  failSink = false;
  assert.equal(s.listChildren(guardian).length, 0); // link rolled back
  assert.equal(s.listInvites(student)[0].status, "pending");
  const { link } = s.acceptInvite(guardian, { inviteId: inv.id, code: inv.code });
  failSink = true;
  assert.equal(code(() => s.listChildren(guardian)), "AUDIT_UNAVAILABLE");
  assert.equal(code(() => s.revokeLink(student, link.id, {})), "AUDIT_UNAVAILABLE");
  failSink = false;
  assert.equal(s.listChildren(guardian).length, 1); // revoke rolled back
});

test("view-only: every non-view action denied and logged; rate limit stops accept flooding", () => {
  const { s, link } = setup();
  for (const action of ["submit_assignment", "edit_profile", "message_as_student",
    "pay_as_student", "delete_account"])
    assert.equal(code(() => s.authorizeGuardianAccess(guardian,
      { studentUserId: "stu1", action })), "VIEW_ONLY", action);
  const denied = s.accessLog(student, link.id)
    .filter((r) => r.result === "denied");
  assert.equal(denied.length, 5);

  const s2 = new GuardianLinkService({ now: () => T0 });
  const inv = s2.createInvite(student, { mode: "student_code", relation: "mother" });
  let limited = false;
  for (let i = 0; i < 30 && !limited; i++) {
    try {
      s2.acceptInvite({ tenantId: "t1", userId: "flood", role: "guardian" },
        { inviteId: inv.id, code: "WRONGCODE1" });
    } catch (e) { if (e.code === "RATE_LIMITED") limited = true; }
  }
  assert.ok(limited);
});
