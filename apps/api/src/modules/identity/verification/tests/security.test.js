// Step 205 Security: direct service/API attacks, screen bypassed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createVerificationService } from "../service.js";
import { createVerificationRoutes } from "../routes.js";

const applicant = { accountId: "teacher-1", tenantId: "t1",
  roles: ["teacher"] };
const other = { accountId: "teacher-2", tenantId: "t1",
  roles: ["teacher"] };
const reviewer = { accountId: "rev-1", tenantId: "t1",
  roles: ["identity_reviewer"] };
const foreignReviewer = { accountId: "rev-9", tenantId: "t2",
  roles: ["identity_reviewer"] };

function doc(type, over = {}) {
  return { documentType: type, fileRef: `secret-ref-${type}`,
    contentType: "image/jpeg", sizeBytes: 200_000,
    checksumSha256: "a".repeat(64), uploadComplete: true,
    fileName: "scan.jpg", headerHex: "ffd8ffe0", ...over };
}
const docs = () => [doc("national_id"),
  doc("education_certificate", { checksumSha256: "b".repeat(64) })];

function make(over = {}) {
  return createVerificationService({
    accountPort: { getAccountStatus: async () => "active" },
    auditPort: { record: async () => {} },
    filePort: { serve: async ({ documentRef }) =>
      ({ handle: documentRef }) },
    ...over,
  });
}
async function seeded(service) {
  return service.submitCase(applicant, { subjectType: "teacher",
    subjectId: "teacher-1", documents: docs() });
}

test("other applicant and foreign tenant cannot see the case", async () => {
  const service = make();
  const view = await seeded(service);
  assert.throws(() => service.getCase(other, view.id),
    (e) => e.code === "CASE_NOT_FOUND");
  assert.throws(() => service.getCase(foreignReviewer, view.id),
    (e) => e.code === "CASE_NOT_FOUND");
  assert.equal(service.listQueue(foreignReviewer).count, 0);
  await assert.rejects(service.decideCase(foreignReviewer, view.id,
    { decision: "approve", expectedVersion: 1 }),
    (e) => e.code === "CASE_NOT_FOUND");
});

test("non-reviewer cannot decide; self-review forbidden", async () => {
  const service = make();
  const view = await seeded(service);
  await assert.rejects(service.decideCase(other, view.id,
    { decision: "approve", expectedVersion: 1 }),
    (e) => e.code === "CASE_NOT_FOUND" || e.code === "FORBIDDEN");
  const selfReviewer = { ...applicant, roles: ["identity_reviewer"] };
  await assert.rejects(service.decideCase(selfReviewer, view.id,
    { decision: "approve", expectedVersion: 1 }),
    (e) => e.code === "SELF_REVIEW_FORBIDDEN");
  assert.equal(service.getCase(reviewer, view.id).status, "submitted");
});

test("no direct document link or full checksum in any view", async () => {
  const service = make();
  const view = await seeded(service);
  const handle = createVerificationRoutes(service);
  const detail = await handle({ method: "GET",
    path: `/api/identity/verifications/${view.id}`, actor: reviewer });
  const text = JSON.stringify([view, detail.body,
    service.listQueue(reviewer)]);
  assert.equal(text.includes("secret-ref"), false);
  assert.equal(text.includes("a".repeat(64)), false);
});

test("document grant is actor-bound, single-use, expiring", async () => {
  let t = 5_000_000;
  const service = make({ now: () => t });
  const view = await seeded(service);
  const docId = view.documents[0].id;
  const grant = await service.issueDocumentAccess(reviewer, view.id,
    docId);
  await assert.rejects(
    service.redeemDocumentAccess(other, grant.grantId, grant.token),
    (e) => e.code === "DOCUMENT_NOT_FOUND");
  const served = await service.redeemDocumentAccess(reviewer,
    grant.grantId, grant.token);
  assert.equal(served.documentId, docId);
  await assert.rejects(
    service.redeemDocumentAccess(reviewer, grant.grantId, grant.token),
    (e) => e.code === "DOCUMENT_NOT_FOUND");
  const grant2 = await service.issueDocumentAccess(reviewer, view.id,
    docId);
  t += 6 * 60 * 1000;
  await assert.rejects(
    service.redeemDocumentAccess(reviewer, grant2.grantId, grant2.token),
    (e) => e.code === "DOCUMENT_NOT_FOUND");
});

test("malicious content disguised as image is refused", async () => {
  const service = make();
  const bad = docs();
  bad[0] = doc("national_id", { headerHex: "4d5a9000" }); // MZ exe
  await assert.rejects(service.submitCase(applicant,
    { subjectType: "teacher", subjectId: "teacher-1", documents: bad }),
    (e) => e.code === "DOCUMENT_CONTENT_MISMATCH");
  bad[0] = doc("national_id", { fileName: "scan.jpg.exe" });
  await assert.rejects(service.submitCase(applicant,
    { subjectType: "teacher", subjectId: "teacher-1", documents: bad }),
    (e) => e.code === "DOCUMENT_CONTENT_MISMATCH");
  bad[0] = doc("national_id", { contentType: "text/html",
    fileName: "x.html", headerHex: "3c68746d" });
  await assert.rejects(service.submitCase(applicant,
    { subjectType: "teacher", subjectId: "teacher-1", documents: bad }),
    (e) => e.code === "DOCUMENT_TYPE_NOT_ALLOWED");
});

test("approved identity grants no other role/subject", async () => {
  const service = make();
  const view = await seeded(service);
  await service.decideCase(reviewer, view.id,
    { decision: "approve", expectedVersion: 1 });
  // Teacher approval does not verify the same person as staff, and
  // submitting for someone else without admin role is refused.
  await assert.rejects(service.submitCase(applicant,
    { subjectType: "staff", subjectId: "someone-else",
      documents: [doc("national_id"), doc("appointment_letter")] }),
    (e) => e.code === "FORBIDDEN");
  const staff = await service.submitCase(applicant,
    { subjectType: "staff", subjectId: "teacher-1",
      documents: [doc("national_id"), doc("appointment_letter")] });
  assert.equal(staff.status, "submitted"); // fresh case, not approved
});

test("body role/tenant/status injection is ignored at the API", async () => {
  const service = make();
  const handle = createVerificationRoutes(service);
  const view = await seeded(service);
  const attack = await handle({ method: "POST",
    path: `/api/identity/verifications/${view.id}/decisions`,
    actor: other,
    body: { decision: "approve", expectedVersion: 1,
      role: "platform_admin", tenantId: "t1", status: "approved",
      applicantId: "teacher-1" } });
  assert.equal(attack.status, 404);
  assert.equal(service.getCase(reviewer, view.id).status, "submitted");
  const anon = await handle({ method: "GET",
    path: "/api/identity/verifications/queue", actor: null });
  assert.equal(anon.status, 401);
});

test("secret-looking reason detail is refused, not stored", async () => {
  const service = make();
  const view = await seeded(service);
  await assert.rejects(service.decideCase(reviewer, view.id,
    { decision: "reject", reasonCode: "other",
      reasonDetail: "password=hunter2 was in the document",
      expectedVersion: 1 }),
    (e) => e.code === "VALIDATION_FAILED");
  assert.equal(service.getCase(reviewer, view.id).decisionCount, 0);
});

test("submission rate limit bounds abuse", async () => {
  const service = make({ submitLimitPerHour: 2 });
  await seeded(service);
  await service.submitCase(applicant, { subjectType: "guardian",
    subjectId: "teacher-1", documents: [doc("national_id")] });
  await assert.rejects(service.submitCase(applicant,
    { subjectType: "staff", subjectId: "teacher-1",
      documents: [doc("national_id"), doc("appointment_letter")] }),
    (e) => e.code === "RATE_LIMITED");
});
