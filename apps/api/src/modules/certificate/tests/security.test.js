// Certificate security attacks (step 280): direct service/API level,
// screens bypassed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CertificateService } from "../service.js";
import { createCertificateRoutes } from "../routes.js";

const admin = { tenantId: "t1", userId: "admin-1", role: "admin" };
const teacher = { tenantId: "t1", userId: "teacher-1", role: "teacher" };
const student = { tenantId: "t1", userId: "u-stu-1", role: "student", studentId: "stu-1" };

const completionInput = (over = {}) => ({
  institutionId: "inst-1", institutionType: "madrasa",
  institutionNameBn: "নূর মাদ্রাসা", institutionNameEn: "Noor Madrasa",
  studentId: "stu-1", studentNameBn: "ফাতিমা খাতুন", studentNameEn: "Fatima Khatun",
  isMinor: true, sourceType: "course", sourceId: "course-1",
  titleBn: "কুরআন কোর্স", titleEn: "Quran Course",
  resultLabel: "A+", completedOn: "2026-12-01", ...over,
});
const templateInput = (over = {}) => ({
  institutionId: "inst-1", nameBn: "ছাঁচ", nameEn: "Template",
  bodyBn: "{studentName} {title} সম্পন্ন করেছে। {serial}",
  bodyEn: "{studentName} completed {title}. {serial}", ...over,
});
function setup(opts = {}) {
  const svc = new CertificateService(opts);
  const tpl = svc.createTemplate(admin, templateInput());
  const comp = svc.recordCompletion(teacher, completionInput());
  const cert = svc.issue(admin, { completionId: comp.id, templateId: tpl.id });
  return { svc, tpl, comp, cert };
}
const codeOf = (fn) => {
  try { fn(); } catch (e) { return e.code; }
  return null;
};

test("280 two-person chain: recorder cannot issue own completion", () => {
  const svc = new CertificateService();
  const tpl = svc.createTemplate(admin, templateInput());
  // Admin records it, so the same admin cannot issue; another manager can.
  const comp = svc.recordCompletion(admin, completionInput());
  assert.equal(codeOf(() => svc.issue(admin, { completionId: comp.id, templateId: tpl.id })),
    "ISSUER_IS_RECORDER");
  const owner = { tenantId: "t1", userId: "owner-1", role: "owner" };
  assert.equal(svc.issue(owner, { completionId: comp.id, templateId: tpl.id }).status, "issued");
  // Teacher records but can never issue at all.
  const comp2 = svc.recordCompletion(teacher, completionInput({ studentId: "stu-2" }));
  assert.equal(codeOf(() => svc.issue(teacher, { completionId: comp2.id, templateId: tpl.id })),
    "FORBIDDEN");
});

test("280 role abuse: student/guardian/staff/ops cannot issue, revoke or record", () => {
  const { svc, tpl, comp, cert } = setup();
  const actors = [
    student,
    { tenantId: "t1", userId: "g1", role: "guardian", childStudentIds: ["stu-1"] },
    { tenantId: "t1", userId: "s1", role: "staff" },
    { tenantId: "t1", userId: "ops1", role: "admin", isOps: true },
  ];
  for (const a of actors) {
    assert.equal(codeOf(() => svc.issue(a, { completionId: comp.id, templateId: tpl.id })),
      "FORBIDDEN");
    assert.equal(codeOf(() => svc.revoke(a, cert.id, { reason: "x" })), "FORBIDDEN");
    assert.equal(codeOf(() => svc.createTemplate(a, templateInput())), "FORBIDDEN");
  }
  assert.equal(codeOf(() => svc.recordCompletion(student,
    completionInput({ studentId: "stu-7" }))), "FORBIDDEN");
  assert.equal(codeOf(() => svc.issue(null, { completionId: comp.id, templateId: tpl.id })),
    "UNAUTHENTICATED");
  assert.equal(svc.counts(admin).issued, 1);
});

test("280 cross-tenant: read/issue/revoke/audit all NOT_FOUND, counts isolated", () => {
  const { svc, tpl, comp, cert } = setup();
  const other = { tenantId: "t2", userId: "admin-9", role: "admin" };
  assert.equal(codeOf(() => svc.getCertificate(other, cert.id)), "NOT_FOUND");
  assert.equal(codeOf(() => svc.issue(other, { completionId: comp.id, templateId: tpl.id })),
    "NOT_FOUND");
  assert.equal(codeOf(() => svc.revoke(other, cert.id, { reason: "x" })), "NOT_FOUND");
  assert.equal(codeOf(() => svc.auditTrail(other, cert.id)), "NOT_FOUND");
  assert.equal(svc.listCertificates(other).length, 0);
  assert.deepEqual(svc.counts(other), {
    completions: 0, templates: 0, certificates: 0, issued: 0,
    revoked: 0, verifications: 0, audit: 0,
  });
});

test("280 code guessing: generic invalid, rate limited, attempts logged by hash", () => {
  const { svc, cert } = setup();
  const wrong = svc.verify({ code: "0000-0000-0000-0000-0000-0000-00" }, "attacker");
  assert.deepEqual(wrong, { status: "invalid" });
  assert.deepEqual(svc.verify({ code: cert.serial }, "attacker"), { status: "invalid" });
  assert.deepEqual(svc.verify({ code: "" }, "attacker"), { status: "invalid" });
  // Serial alone never verifies — it is public, the code is the secret.
  let limited = null;
  for (let i = 0; i < 40 && !limited; i++) {
    try { svc.verify({ code: `GUESS-${i}-GUESS-GUESS-GUESS` }, "attacker"); }
    catch (e) { limited = e.code; }
  }
  assert.equal(limited, "RATE_LIMITED");
  const log = JSON.stringify(svc.state.verifications);
  assert.ok(!log.includes(cert.verificationCode.replaceAll("-", "")));
  assert.ok(svc.state.verifications.every((v) => /^[0-9a-f]{64}$/.test(v.codeHash)));
});

test("280 code/hash never leak in views, lists, audit, download or errors", async () => {
  const { svc, cert } = setup();
  const handle = createCertificateRoutes(svc);
  const surfaces = [
    JSON.stringify(svc.getCertificate(admin, cert.id)),
    JSON.stringify(svc.listCertificates(admin)),
    JSON.stringify(svc.auditTrail(admin, cert.id)),
    JSON.stringify(svc.download(admin, cert.id)),
    JSON.stringify(svc.counts(admin)),
  ];
  const screen = await handle({
    method: "GET", path: `/api/certificates/${cert.id}/screen`, actor: admin,
  });
  surfaces.push(screen.body.html);
  const stored = svc.state.certificates[0];
  for (const s of surfaces) {
    assert.ok(!s.includes(cert.verificationCode), "plain code leaked");
    assert.ok(!s.includes(stored.codeHash), "code hash leaked");
    assert.ok(!s.includes("codeHash"), "codeHash field leaked");
  }
  assert.ok(!JSON.stringify(svc.state.audit).includes(stored.codeHash));
});

test("280 mass-assignment: body role/tenant/status/grade dropped at the route", async () => {
  const svc = new CertificateService();
  const handle = createCertificateRoutes(svc);
  const tpl = svc.createTemplate(admin, templateInput());
  const comp = svc.recordCompletion(teacher, completionInput());
  const asStudent = await handle({
    method: "POST", path: "/api/certificates/issue", actor: student,
    body: { completionId: comp.id, templateId: tpl.id, role: "admin", tenantId: "t1" },
  });
  assert.equal(asStudent.status, 403);
  const forged = await handle({
    method: "POST", path: "/api/certificates/completions", actor: teacher,
    body: {
      ...completionInput({ studentId: "stu-3" }),
      recordedBy: "admin-1", status: "active", version: 99,
    },
  });
  assert.equal(forged.status, 201);
  assert.equal(forged.body.data.recordedBy, "teacher-1");
  assert.equal(forged.body.data.version, 1);
});

test("280 child data: other student/guardian see nothing; public verify minimal", () => {
  const { svc, cert } = setup();
  const otherStudent = { ...student, userId: "u2", studentId: "stu-2" };
  const otherGuardian = {
    tenantId: "t1", userId: "g2", role: "guardian", childStudentIds: ["stu-2"],
  };
  assert.equal(codeOf(() => svc.getCertificate(otherStudent, cert.id)), "NOT_FOUND");
  assert.equal(codeOf(() => svc.getCertificate(otherGuardian, cert.id)), "NOT_FOUND");
  assert.equal(svc.listCertificates(otherStudent).length, 0);
  assert.equal(codeOf(() => svc.download(otherStudent, cert.id)), "NOT_FOUND");
  const v = svc.verify({ code: cert.verificationCode }, "public");
  assert.equal(v.studentNameEn, "Fatima ***");
  assert.equal(v.studentNameBn, "ফাতিমা ***");
  const keys = Object.keys(v).sort();
  assert.deepEqual(keys, [
    "expiresOn", "institutionNameBn", "institutionNameEn", "issuedOn",
    "serial", "status", "studentNameBn", "studentNameEn", "titleBn", "titleEn",
  ]);
});

test("280 audit order proves the chain; revoked cert cannot be revived", () => {
  const { svc, tpl, comp, cert } = setup();
  svc.revoke(admin, cert.id, { reason: "fraud suspected" });
  const trail = svc.auditTrail(admin, cert.id).map((r) => r.action);
  assert.deepEqual(trail, ["certificate.issue", "certificate.revoke"]);
  // No un-revoke path: rotate also refuses, verify stays revoked.
  assert.equal(codeOf(() => svc.rotateCode(admin, cert.id)), "ALREADY_REVOKED");
  assert.equal(svc.verify({ code: cert.verificationCode }, "c1").status, "revoked");
  // Teacher sees only own recorded completions, never certificates list.
  assert.equal(svc.listCompletions(teacher).length, 1);
  assert.equal(svc.listCertificates(teacher).length, 0);
  assert.ok(tpl.id && comp.id);
});
