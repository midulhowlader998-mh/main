// Certificate main flow + edge cases (steps 277-279).
import { test } from "node:test";
import assert from "node:assert/strict";
import { CertificateService } from "../service.js";
import { createCertificateRoutes } from "../routes.js";

const admin = { tenantId: "t1", userId: "admin-1", role: "admin" };
const admin2 = { tenantId: "t1", userId: "admin-2", role: "owner" };
const teacher = { tenantId: "t1", userId: "teacher-1", role: "teacher" };
const student = { tenantId: "t1", userId: "u-stu-1", role: "student", studentId: "stu-1" };
const guardian = { tenantId: "t1", userId: "u-g-1", role: "guardian", childStudentIds: ["stu-1"] };

const completionInput = (over = {}) => ({
  institutionId: "inst-1", institutionType: "school",
  institutionNameBn: "আদর্শ বিদ্যালয়", institutionNameEn: "Ideal School",
  studentId: "stu-1", studentNameBn: "রহিম উদ্দিন", studentNameEn: "Rahim Uddin",
  isMinor: true, sourceType: "exam", sourceId: "exam-2026-final",
  titleBn: "বার্ষিক পরীক্ষা", titleEn: "Annual Examination",
  resultLabel: "A", completedOn: "2026-12-10", ...over,
});
const templateInput = (over = {}) => ({
  institutionId: "inst-1", nameBn: "সাধারণ ছাঁচ", nameEn: "Standard",
  bodyBn: "{studentName} {institutionName} থেকে {title} সম্পন্ন করেছে। ফল: {result}। ক্রমিক {serial}",
  bodyEn: "{studentName} completed {title} at {institutionName}. Result: {result}. Serial {serial}",
  ...over,
});
function setup(opts = {}) {
  const svc = new CertificateService(opts);
  const tpl = svc.createTemplate(admin, templateInput());
  const comp = svc.recordCompletion(teacher, completionInput());
  return { svc, tpl, comp };
}
const codeOf = (fn) => {
  try { fn(); } catch (e) { return e.code; }
  return null;
};

test("277 main flow: completion -> issue -> verify valid, counts reconcile", () => {
  const { svc, tpl, comp } = setup();
  const cert = svc.issue(admin, { completionId: comp.id, templateId: tpl.id });
  assert.match(cert.serial, /^CERT-\d{4}-000001$/);
  assert.equal(cert.status, "issued");
  assert.equal(cert.studentNameEn, "Rahim Uddin");
  assert.equal(cert.resultLabel, "A");
  assert.ok(cert.renderedBn.includes("রহিম উদ্দিন"));
  assert.ok(cert.renderedEn.includes(cert.serial));
  assert.ok(cert.verificationCode.length >= 29);
  const v = svc.verify({ code: cert.verificationCode }, "caller-1");
  assert.equal(v.status, "valid");
  assert.equal(v.serial, cert.serial);
  // Minor's name masked publicly; grade and studentId never public.
  assert.equal(v.studentNameEn, "Rahim ***");
  assert.equal(v.resultLabel, undefined);
  assert.equal(v.studentId, undefined);
  // Code typed without dashes / lower-case still verifies.
  assert.equal(svc.verify(
    { code: cert.verificationCode.replaceAll("-", "").toLowerCase() }, "caller-1").status,
    "valid");
  assert.deepEqual(svc.counts(admin), {
    completions: 1, templates: 1, certificates: 1, issued: 1,
    revoked: 0, verifications: 2, audit: 3,
  });
  // Student/guardian see only their own; download is honest text.
  assert.equal(svc.listCertificates(student).length, 1);
  assert.equal(svc.listCertificates(guardian).length, 1);
  const dl = svc.download(student, cert.id, "en");
  assert.equal(dl.format, "text");
  assert.ok(dl.content.includes(cert.serial));
  assert.ok(!dl.content.includes(cert.verificationCode));
});

test("277 no fake: hand-typed name/grade/institution cannot reach a certificate", async () => {
  const { svc, tpl, comp } = setup();
  const handle = createCertificateRoutes(svc);
  const res = await handle({
    method: "POST", path: "/api/certificates/issue", actor: admin,
    body: {
      completionId: comp.id, templateId: tpl.id,
      studentNameEn: "Fake Person", resultLabel: "A+", grade: "A+",
      institutionNameEn: "Fake University", status: "issued",
      tenantId: "other", role: "owner",
    },
  });
  assert.equal(res.status, 201);
  assert.equal(res.body.data.studentNameEn, "Rahim Uddin");
  assert.equal(res.body.data.resultLabel, "A");
  assert.equal(res.body.data.institutionNameEn, "Ideal School");
  // No completion at all -> nothing to issue from.
  const res2 = await handle({
    method: "POST", path: "/api/certificates/issue", actor: admin,
    body: { completionId: "nope", templateId: tpl.id },
  });
  assert.equal(res2.status, 404);
  assert.equal(svc.counts(admin).certificates, 1);
});

test("278 API + screens bn/en, honest empty, unknown id, no hard delete", async () => {
  const svc = new CertificateService();
  const handle = createCertificateRoutes(svc);
  const empty = await handle({
    method: "GET", path: "/api/certificates", actor: student,
    query: { format: "screen" },
  });
  assert.ok(empty.body.html.includes("এখনো কোনো সার্টিফিকেট নেই"));
  const { tpl, comp } = (() => {
    const t = svc.createTemplate(admin, templateInput());
    const c = svc.recordCompletion(teacher, completionInput());
    return { tpl: t, comp: c };
  })();
  const issued = await handle({
    method: "POST", path: "/api/certificates/issue", actor: admin,
    body: { completionId: comp.id, templateId: tpl.id },
  });
  assert.equal(issued.status, 201);
  const bn = await handle({
    method: "GET", path: `/api/certificates/${issued.body.data.id}/screen`, actor: admin,
  });
  assert.ok(bn.body.html.includes("বৈধ"));
  assert.ok(bn.body.html.includes("44px"));
  assert.ok(!bn.body.html.includes(issued.body.data.verificationCode));
  const en = await handle({
    method: "GET", path: `/api/certificates/${issued.body.data.id}/screen`,
    actor: admin, query: { locale: "en" },
  });
  assert.ok(en.body.html.includes("Issued"));
  assert.ok(en.body.html.includes("Rahim Uddin"));
  const verifyScreen = await handle({
    method: "POST", path: "/api/certificates/verify",
    body: { code: issued.body.data.verificationCode },
    query: { format: "screen" }, callerKey: "web-1",
  });
  assert.ok(verifyScreen.body.html.includes("বৈধ"));
  assert.ok(verifyScreen.body.html.includes("রহিম ***"));
  const bad = await handle({
    method: "POST", path: "/api/certificates/verify",
    body: { code: "XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XX" },
    query: { format: "screen" }, callerKey: "web-1",
  });
  assert.ok(bad.body.html.includes("মেলেনি"));
  assert.equal((await handle({
    method: "GET", path: "/api/certificates/unknown-id", actor: admin,
  })).status, 404);
  assert.equal((await handle({
    method: "DELETE", path: `/api/certificates/${issued.body.data.id}`, actor: admin,
  })).status, 405);
});

test("279 duplicate issue blocked; idempotent replay same cert, code not re-shown", () => {
  const { svc, tpl, comp } = setup();
  const first = svc.issue(admin, {
    completionId: comp.id, templateId: tpl.id, idempotencyKey: "k1",
  });
  assert.equal(codeOf(() => svc.issue(admin, { completionId: comp.id, templateId: tpl.id })),
    "DUPLICATE_CERTIFICATE");
  const replay = svc.issue(admin, {
    completionId: comp.id, templateId: tpl.id, idempotencyKey: "k1",
  });
  assert.equal(replay.duplicate, true);
  assert.equal(replay.id, first.id);
  assert.equal(replay.verificationCode, null);
  assert.equal(codeOf(() => svc.issue(admin, {
    completionId: comp.id, templateId: "other", idempotencyKey: "k1",
  })), "IDEMPOTENCY_CONFLICT");
  assert.equal(svc.counts(admin).certificates, 1);
  // Replay after revocation reports the current state, not stale issued.
  svc.revoke(admin, first.id, { reason: "check replay" });
  const afterRevoke = svc.issue(admin, {
    completionId: comp.id, templateId: tpl.id, idempotencyKey: "k1",
  });
  assert.equal(afterRevoke.status, "revoked");
  assert.equal(afterRevoke.duplicate, true);
});

test("279 revoke: reason required, verify shows revoked, reissue supersedes", () => {
  const { svc, tpl, comp } = setup();
  const cert = svc.issue(admin, { completionId: comp.id, templateId: tpl.id });
  assert.equal(codeOf(() => svc.revoke(admin, cert.id, {})), "REASON_REQUIRED");
  const revoked = svc.revoke(admin, cert.id, { reason: "issued in error" });
  assert.equal(revoked.status, "revoked");
  const v = svc.verify({ code: cert.verificationCode }, "c1");
  assert.equal(v.status, "revoked");
  assert.ok(v.revokedOn);
  assert.equal(v.resultLabel, undefined);
  assert.equal(codeOf(() => svc.revoke(admin, cert.id, { reason: "again" })), "ALREADY_REVOKED");
  const reissued = svc.issue(admin, { completionId: comp.id, templateId: tpl.id });
  assert.equal(reissued.supersedesId, cert.id);
  assert.notEqual(reissued.serial, cert.serial);
  assert.equal(svc.verify({ code: reissued.verificationCode }, "c1").status, "valid");
  assert.equal(svc.verify({ code: cert.verificationCode }, "c1").status, "revoked");
  assert.deepEqual(
    [svc.counts(admin).certificates, svc.counts(admin).issued, svc.counts(admin).revoked],
    [2, 1, 1]);
});

test("279 name correction revokes printed cert; reissue carries new name", () => {
  const { svc, tpl, comp } = setup();
  const cert = svc.issue(admin, { completionId: comp.id, templateId: tpl.id });
  const fixed = svc.correctName(admin, comp.id, {
    studentNameBn: "রহিম উদ্দিন সরকার", studentNameEn: "Rahim Uddin Sarkar",
    reason: "birth certificate spelling",
  });
  assert.equal(fixed.certificatesRevoked, 1);
  assert.equal(svc.verify({ code: cert.verificationCode }, "c1").status, "revoked");
  const reissued = svc.issue(admin, { completionId: comp.id, templateId: tpl.id });
  assert.equal(reissued.studentNameEn, "Rahim Uddin Sarkar");
  assert.ok(reissued.renderedEn.includes("Rahim Uddin Sarkar"));
  assert.equal(codeOf(() => svc.correctName(admin, comp.id, {
    studentNameBn: "x", studentNameEn: "x",
  })), "REASON_REQUIRED");
});

test("279 template change never rewrites issued cert; inactive/mismatch blocked", () => {
  const { svc, tpl, comp } = setup();
  const cert = svc.issue(admin, { completionId: comp.id, templateId: tpl.id });
  svc.updateTemplate(admin, tpl.id, {
    bodyEn: "CHANGED {studentName} {serial}", expectedVersion: 1,
  });
  assert.ok(!svc.getCertificate(admin, cert.id).renderedEn.includes("CHANGED"));
  assert.equal(svc.getCertificate(admin, cert.id).templateVersion, 1);
  assert.equal(codeOf(() => svc.updateTemplate(admin, tpl.id, {
    bodyEn: "x", expectedVersion: 1,
  })), "VERSION_CONFLICT");
  assert.equal(codeOf(() => svc.createTemplate(admin, templateInput({
    bodyEn: "Hello {guardianName}",
  }))), "VALIDATION");
  const other = svc.createTemplate(admin, templateInput({ institutionId: "inst-2" }));
  const comp2 = svc.recordCompletion(teacher, completionInput({ studentId: "stu-2" }));
  assert.equal(codeOf(() => svc.issue(admin, { completionId: comp2.id, templateId: other.id })),
    "INSTITUTION_MISMATCH");
  svc.updateTemplate(admin, tpl.id, { active: false });
  assert.equal(codeOf(() => svc.issue(admin, { completionId: comp2.id, templateId: tpl.id })),
    "TEMPLATE_INACTIVE");
});

test("279 completion revoked: certificate falls with it, no new issue", () => {
  const { svc, tpl, comp } = setup();
  const cert = svc.issue(admin, { completionId: comp.id, templateId: tpl.id });
  const out = svc.revokeCompletion(admin2, comp.id, { reason: "result cancelled" });
  assert.equal(out.certificatesRevoked, 1);
  assert.equal(svc.verify({ code: cert.verificationCode }, "c1").status, "revoked");
  assert.equal(codeOf(() => svc.issue(admin, { completionId: comp.id, templateId: tpl.id })),
    "COMPLETION_REVOKED");
  // A corrected completion may be re-recorded after revocation.
  const comp2 = svc.recordCompletion(teacher, completionInput());
  assert.notEqual(comp2.id, comp.id);
  const cert2 = svc.issue(admin, { completionId: comp2.id, templateId: tpl.id });
  assert.equal(svc.verify({ code: cert2.verificationCode }, "c1").status, "valid");
});

test("279 expiry, duplicate completion, future date, audit failure rollback", () => {
  let now = Date.parse("2026-12-21T00:00:00Z");
  const svc = new CertificateService({ now: () => now });
  const tpl = svc.createTemplate(admin, templateInput({ validityDays: 30 }));
  const comp = svc.recordCompletion(teacher, completionInput());
  assert.equal(codeOf(() => svc.recordCompletion(teacher, completionInput())),
    "DUPLICATE_COMPLETION");
  assert.equal(codeOf(() => svc.recordCompletion(teacher,
    completionInput({ studentId: "stu-9", completedOn: "2027-01-01" }))), "VALIDATION");
  const cert = svc.issue(admin, { completionId: comp.id, templateId: tpl.id });
  assert.equal(cert.expiresOn, "2027-01-20");
  now = Date.parse("2027-01-21T00:00:00Z");
  assert.equal(svc.verify({ code: cert.verificationCode }, "c1").status, "expired");

  const failing = new CertificateService({
    auditSink: () => { throw new Error("sink down"); },
  });
  assert.equal(codeOf(() => failing.createTemplate(admin, templateInput())),
    "AUDIT_UNAVAILABLE");
  assert.equal(failing.state.templates.length, 0);
  assert.equal(failing.state.audit.length, 0);
});

test("279 rotate code: old code dies, new code verifies, owner can rotate", () => {
  const { svc, tpl, comp } = setup();
  const cert = svc.issue(admin, { completionId: comp.id, templateId: tpl.id });
  const rotated = svc.rotateCode(student, cert.id);
  assert.notEqual(rotated.verificationCode, cert.verificationCode);
  assert.equal(svc.verify({ code: cert.verificationCode }, "c1").status, "invalid");
  assert.equal(svc.verify({ code: rotated.verificationCode }, "c1").status, "valid");
  const otherStudent = { ...student, userId: "u2", studentId: "stu-2" };
  assert.equal(codeOf(() => svc.rotateCode(otherStudent, cert.id)), "FORBIDDEN");
});
