// Steps 336-339 QA: consent paths, refusal, multiple guardians,
// immediate revocation, access log, evidence path, screens/API.
import { test } from "node:test";
import assert from "node:assert/strict";
import { GuardianLinkService } from "../service.js";
import { createGuardianLinkRoutes } from "../routes.js";
import {
  screenForInvite, screenForConsent, screenForChildren, screenForUnlink,
} from "../screen.js";

let clock = Date.UTC(2026, 11, 21);
const student = { tenantId: "t1", userId: "stu1", role: "student" };
const guardian = { tenantId: "t1", userId: "guard1", role: "guardian" };
const guardian2 = { tenantId: "t1", userId: "guard2", role: "guardian" };
const admin = { tenantId: "t1", userId: "admin1", role: "admin" };
const safety = { tenantId: "t1", userId: "safe1", role: "safety_officer" };
const code = (fn) => {
  try { fn(); } catch (e) { return e.code; }
  return "NO_ERROR";
};
const svc = (opts = {}) => new GuardianLinkService({ now: () => clock, ...opts });

function linkByCode(s, g = guardian, stu = student) {
  const inv = s.createInvite(stu, { mode: "student_code", relation: "mother" });
  return s.acceptInvite(g, { inviteId: inv.id, code: inv.code }).link;
}

test("student code: guardian accepts once, sees minimised child, view-only enforced, access logged", () => {
  const s = svc();
  const inv = s.createInvite(student, { mode: "student_code", relation: "mother" });
  assert.ok(inv.code.length >= 10);
  assert.equal(s.listChildren(guardian).length, 0); // no consent yet, no access
  const { link } = s.acceptInvite(guardian, { inviteId: inv.id, code: inv.code });
  assert.equal(link.status, "active");
  assert.equal(link.basis, "student_code");
  const children = s.listChildren(guardian);
  assert.equal(children.length, 1);
  assert.deepEqual(Object.keys(children[0]).sort(),
    ["basis", "linkId", "relation", "scopes", "studentUserId"]);
  assert.equal(s.authorizeGuardianAccess(guardian,
    { studentUserId: "stu1", action: "view_summary" }).allowed, true);
  assert.equal(code(() => s.authorizeGuardianAccess(guardian,
    { studentUserId: "stu1", action: "submit_assignment" })), "VIEW_ONLY");
  const log = s.accessLog(admin, link.id); // admin: dispute log only
  assert.ok(log.some((r) => r.result === "allowed"));
  assert.ok(log.some((r) => r.result === "denied" && r.action === "submit_assignment"));
  // Code is single-use.
  assert.equal(code(() => s.acceptInvite(guardian2,
    { inviteId: inv.id, code: inv.code })), "INVITE_NOT_PENDING");
});

test("guardian request: only the named student consents; refusal stands against re-request", () => {
  const s = svc();
  const inv = s.createInvite(guardian,
    { mode: "guardian_request", studentUserId: "stu1", relation: "father" });
  assert.equal(s.listChildren(guardian).length, 0);
  assert.equal(code(() => s.acceptInvite(guardian, { inviteId: inv.id })), "FORBIDDEN");
  assert.equal(code(() => s.acceptInvite(
    { tenantId: "t1", userId: "stu2", role: "student" }, { inviteId: inv.id })),
    "FORBIDDEN");
  assert.equal(code(() => s.acceptInvite(admin, { inviteId: inv.id })), "FORBIDDEN");
  const declined = s.declineInvite(student, { inviteId: inv.id });
  assert.equal(declined.status, "declined");
  assert.equal(code(() => s.createInvite(guardian,
    { mode: "guardian_request", studentUserId: "stu1", relation: "father" })),
    "STUDENT_DECLINED");
  // Student may still initiate later with a code.
  const link = linkByCode(s);
  assert.equal(link.status, "active");
});

test("guardian request accepted by student; duplicate pending/active blocked", () => {
  const s = svc();
  const inv = s.createInvite(guardian,
    { mode: "guardian_request", studentUserId: "stu1", relation: "mother" });
  assert.equal(code(() => s.createInvite(guardian,
    { mode: "guardian_request", studentUserId: "stu1", relation: "mother" })),
    "DUPLICATE_LINK");
  const { link } = s.acceptInvite(student, { inviteId: inv.id });
  assert.equal(link.basis, "student_consent");
  assert.equal(code(() => s.createInvite(guardian,
    { mode: "guardian_request", studentUserId: "stu1", relation: "mother" })),
    "DUPLICATE_LINK");
});

test("wrong code counts, locks, expiry; targeted code only for named guardian", () => {
  const s = svc();
  const inv = s.createInvite(student,
    { mode: "student_code", relation: "mother", guardianUserId: "guard1" });
  assert.equal(code(() => s.acceptInvite(guardian2,
    { inviteId: inv.id, code: inv.code })), "FORBIDDEN");
  for (let i = 0; i < 4; i++)
    assert.equal(code(() => s.acceptInvite(guardian,
      { inviteId: inv.id, code: "WRONGCODE1" })), "INVALID_CODE");
  assert.equal(code(() => s.acceptInvite(guardian,
    { inviteId: inv.id, code: "WRONGCODE1" })), "INVITE_LOCKED");
  assert.equal(code(() => s.acceptInvite(guardian,
    { inviteId: inv.id, code: inv.code })), "INVITE_LOCKED");

  const s2 = svc();
  const inv2 = s2.createInvite(student,
    { mode: "student_code", relation: "mother", ttlMinutes: 5 });
  clock += 6 * 60_000;
  try {
    assert.equal(code(() => s2.acceptInvite(guardian,
      { inviteId: inv2.id, code: inv2.code })), "INVITE_EXPIRED");
    assert.equal(s2.listInvites(student)[0].status, "expired");
  } finally { clock -= 6 * 60_000; }
});

test("multiple guardians up to cap; student/guardian revoke is immediate", () => {
  const s = svc();
  const links = [];
  for (let i = 1; i <= 4; i++)
    links.push(linkByCode(s, { tenantId: "t1", userId: `g${i}`, role: "guardian" }));
  const inv5 = s.createInvite(student, { mode: "student_code", relation: "aunt" });
  assert.equal(code(() => s.acceptInvite(
    { tenantId: "t1", userId: "g5", role: "guardian" },
    { inviteId: inv5.id, code: inv5.code })), "GUARDIAN_LIMIT");
  // Student revokes: access ends at once.
  const g1 = { tenantId: "t1", userId: "g1", role: "guardian" };
  assert.equal(s.listChildren(g1).length, 1);
  s.revokeLink(student, links[0].id, {});
  assert.equal(s.listChildren(g1).length, 0);
  assert.equal(code(() => s.authorizeGuardianAccess(g1,
    { studentUserId: "stu1", action: "view_summary" })), "NOT_FOUND");
  // Guardian can unlink themselves too.
  const g2 = { tenantId: "t1", userId: "g2", role: "guardian" };
  s.revokeLink(g2, links[1].id, {});
  assert.equal(s.listChildren(g2).length, 0);
  // Admin cannot revoke or force; safety officer needs a reason.
  assert.equal(code(() => s.revokeLink(admin, links[2].id, {})), "FORBIDDEN");
  assert.equal(code(() => s.revokeLink(safety, links[2].id, {})), "REASON_REQUIRED");
  assert.equal(s.revokeLink(safety, links[2].id,
    { reasonCode: "safety_case" }).status, "revoked");
});

test("evidence path: unbound port honestly blocked; bound port + safety decision only", () => {
  const s = svc();
  assert.equal(code(() => s.submitEvidence(guardian,
    { studentUserId: "stu1", relation: "mother", evidenceRef: "doc://x" })),
    "EVIDENCE_UNAVAILABLE");
  assert.equal(s.listLinks(guardian).length, 0); // nothing created

  const bound = svc({ evidencePort: { verify: (ref) => ref === "doc://good" } });
  const pending = bound.submitEvidence(guardian,
    { studentUserId: "stu1", relation: "mother", evidenceRef: "doc://good" });
  assert.equal(pending.status, "pending_verification");
  assert.equal(bound.listChildren(guardian).length, 0); // not yet verified
  assert.equal(code(() => bound.decideEvidence(admin, pending.id,
    { decision: "verified" })), "FORBIDDEN");
  assert.equal(code(() => bound.decideEvidence(guardian, pending.id,
    { decision: "verified" })), "FORBIDDEN");
  const active = bound.decideEvidence(safety, pending.id, { decision: "verified" });
  assert.equal(active.status, "active");
  assert.equal(active.basis, "verified_evidence");
  assert.equal(bound.listChildren(guardian).length, 1);
  // Student can still revoke an evidence-based link immediately.
  bound.revokeLink(student, pending.id, {});
  assert.equal(bound.listChildren(guardian).length, 0);

  const bad = svc({ evidencePort: { verify: () => false } });
  const p2 = bad.submitEvidence(guardian,
    { studentUserId: "stu1", relation: "mother", evidenceRef: "doc://bad" });
  assert.equal(code(() => bad.decideEvidence(safety, p2.id,
    { decision: "verified" })), "EVIDENCE_NOT_VERIFIED");
  assert.equal(bad.decideEvidence(safety, p2.id,
    { decision: "rejected" }).status, "rejected");
});

test("idempotency, version conflict, self-link, student cancels own code", () => {
  const s = svc();
  const inv = s.createInvite(student, {
    mode: "student_code", relation: "mother", idempotencyKey: "k1",
  });
  const again = s.createInvite(student, {
    mode: "student_code", relation: "mother", idempotencyKey: "k1",
  });
  assert.equal(again.duplicate, true);
  assert.equal(again.code, null); // code shown once, never re-served
  assert.equal(code(() => s.createInvite(student, {
    mode: "student_code", relation: "father", idempotencyKey: "k1",
  })), "IDEMPOTENCY_CONFLICT");
  assert.equal(code(() => s.createInvite(guardian,
    { mode: "guardian_request", studentUserId: "guard1", relation: "self" })),
    "SELF_LINK");
  assert.equal(code(() => s.declineInvite(student,
    { inviteId: inv.id, expectedVersion: 99 })), "VERSION_CONFLICT");
  assert.equal(s.declineInvite(student, { inviteId: inv.id }).status, "cancelled");
});

test("routes + screens match service; bn/en, empty states, escaping", async () => {
  const s = svc();
  const handle = createGuardianLinkRoutes(s);
  const created = await handle({
    method: "POST", path: "/api/guardian/links/invite", actor: student,
    body: { mode: "student_code", relation: "<b>mother</b>", role: "admin",
            tenantId: "t2", status: "active", birthdate: "2015-01-01",
            phone: "01000000000" },
  });
  assert.equal(created.status, 201);
  const accepted = await handle({
    method: "POST", path: "/api/guardian/links/accept", actor: guardian,
    body: { inviteId: created.body.data.id, code: created.body.data.code },
  });
  assert.equal(accepted.status, 200);
  const children = await handle({
    method: "GET", path: "/api/guardian/children", actor: guardian, query: {},
  });
  assert.equal(children.body.data.length, 1);
  assert.ok(!JSON.stringify(children.body).includes("2015"));
  const screen = await handle({
    method: "GET", path: "/api/guardian/children", actor: guardian,
    query: { format: "screen", locale: "bn" },
  });
  assert.ok(screen.body.html.includes("সংযুক্ত সন্তান"));
  assert.ok(screen.body.html.includes("&lt;b&gt;mother&lt;/b&gt;"));
  assert.ok(!screen.body.html.includes(created.body.data.code));
  const del = await handle({
    method: "DELETE", path: `/api/guardian/links/${accepted.body.data.link.id}`,
    actor: student, body: {},
  });
  assert.equal(del.body.data.status, "revoked");
  assert.equal((await handle({
    method: "GET", path: "/api/guardian/children", actor: guardian, query: {},
  })).body.data.length, 0);
  assert.equal((await handle({
    method: "PUT", path: "/api/guardian/children", actor: guardian,
  })).status, 405);
  assert.equal((await handle({
    method: "GET", path: "/api/guardian/nope", actor: guardian,
  })).status, 404);
  assert.ok(screenForInvite("en").includes("No link happens without consent"));
  assert.ok(screenForConsent([], "bn").includes("সম্মতির অপেক্ষায়"));
  assert.ok(screenForChildren([], "en").includes("No child is linked yet"));
  assert.ok(screenForUnlink(null, "bn").includes("সংযোগ ছিন্ন"));
});
