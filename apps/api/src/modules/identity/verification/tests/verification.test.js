// Steps 201-205 QA: core flow, screen/API, edge cases.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createVerificationService } from "../service.js";
import { createVerificationRoutes } from "../routes.js";

const applicant = { accountId: "teacher-1", tenantId: "t1",
  roles: ["teacher"] };
const reviewer = { accountId: "rev-1", tenantId: "t1",
  roles: ["identity_reviewer"] };
const reviewer2 = { accountId: "rev-2", tenantId: "t1",
  roles: ["identity_reviewer"] };
const admin = { accountId: "admin-1", tenantId: "t1",
  roles: ["tenant_admin"] };

function doc(type, over = {}) {
  return { documentType: type, fileRef: `file-${type}-1`,
    contentType: "image/jpeg", sizeBytes: 200_000,
    checksumSha256: "a".repeat(64), uploadComplete: true,
    fileName: "scan.jpg", headerHex: "ffd8ffe0", ...over };
}
const teacherDocs = () => [doc("national_id"),
  doc("education_certificate", { fileRef: "file-cert-1",
    contentType: "application/pdf", fileName: "cert.pdf",
    headerHex: "25504446", checksumSha256: "b".repeat(64) })];

function make(over = {}) {
  const audit = [];
  const accounts = new Map();
  const service = createVerificationService({
    accountPort: { getAccountStatus: async (id) =>
      accounts.get(id) ?? "active" },
    auditPort: { record: async (e) => audit.push(e) },
    filePort: { serve: async ({ documentRef }) =>
      ({ handle: `bytes:${documentRef}` }) },
    ...over,
  });
  return { service, audit, accounts };
}
const submitTeacher = (s, over = {}) => s.submitCase(applicant,
  { subjectType: "teacher", subjectId: "teacher-1",
    documents: teacherDocs(), ...over });

test("202: submit -> claim -> approve, counts and audit agree", async () => {
  const { service, audit } = make();
  const view = await submitTeacher(service);
  assert.equal(view.status, "submitted");
  assert.equal(view.kycProviderConfigured, false);
  const claimed = await service.claimCase(reviewer, view.id, 1);
  assert.equal(claimed.status, "under_review");
  const decided = await service.decideCase(reviewer, view.id,
    { decision: "approve", expectedVersion: 2 });
  assert.equal(decided.status, "approved");
  assert.equal(decided.decisionCount, 1);
  assert.deepEqual(service.counts(reviewer),
    { total: 1, submitted: 0, underReview: 0, approved: 1,
      rejected: 0, withdrawn: 0, expired: 0, decisions: 1,
      kycProviderConfigured: false });
  assert.deepEqual(audit.map((e) => e.type),
    ["verification.submitted", "verification.claimed",
     "verification.approve"]);
});

test("202: unclear document rejected with bn/en reason, then resubmit", async () => {
  const { service } = make();
  const view = await submitTeacher(service);
  const rejected = await service.decideCase(reviewer, view.id,
    { decision: "reject", reasonCode: "document_unclear",
      expectedVersion: 1 });
  assert.equal(rejected.status, "rejected");
  const mine = service.getCase(applicant, view.id);
  assert.match(mine.lastDecision.reason.bn, /অস্পষ্ট/);
  assert.match(mine.lastDecision.reason.en, /unclear/);
  assert.equal(mine.lastDecision.decidedBy, undefined);
  const again = await service.resubmitCase(applicant, view.id,
    { documents: teacherDocs(), expectedVersion: 2 });
  assert.equal(again.status, "submitted");
  assert.equal(again.submissionCount, 2);
  assert.equal(again.decisionCount, 1); // history preserved
  const approved = await service.decideCase(reviewer, view.id,
    { decision: "approve", expectedVersion: 3 });
  assert.equal(approved.status, "approved");
  assert.equal(approved.decisionCount, 2);
});

test("202: every subject type requires its own documents", async () => {
  const { service } = make();
  await assert.rejects(service.submitCase(applicant,
    { subjectType: "guardian", subjectId: "teacher-1",
      documents: [doc("birth_certificate")] }),
    (e) => e.code === "VALIDATION_FAILED");
  await assert.rejects(submitTeacher(service,
    { documents: [doc("national_id")] }),
    (e) => e.code === "DOCUMENTS_INCOMPLETE"
      && e.details.missing.includes("education_certificate"));
  const inst = await service.submitCase(admin,
    { subjectType: "institution", subjectId: "inst-1",
      documents: [doc("registration_certificate"),
        doc("trade_licence", { fileRef: "file-tl-1" })] });
  assert.equal(inst.status, "submitted");
});

test("203: routes + screens bn/en, queue, honest KYC notice", async () => {
  const { service } = make();
  const handle = createVerificationRoutes(service);
  const created = await handle({ method: "POST",
    path: "/api/identity/verifications", actor: applicant,
    body: { subjectType: "teacher", subjectId: "teacher-1",
      documents: teacherDocs(), role: "platform_admin",
      tenantId: "other", status: "approved" } });
  assert.equal(created.status, 201);
  assert.equal(created.body.case.status, "submitted");
  assert.equal(created.body.screen.touchTargetPx, 44);
  assert.match(created.body.screen.kycNotice, /KYC/);
  const queue = await handle({ method: "GET",
    path: "/api/identity/verifications/queue", actor: reviewer,
    query: { locale: "en" } });
  assert.equal(queue.body.queue.count, 1);
  assert.equal(queue.body.screen.rows[0].statusLabel,
    "Submitted — waiting for review");
  assert.equal(JSON.stringify(queue.body).includes("file-"), false);
  const empty = await handle({ method: "GET",
    path: "/api/identity/verifications/queue", actor: reviewer,
    query: { status: "approved" } });
  assert.equal(empty.body.screen.empty, true);
  const bad = await handle({ method: "DELETE",
    path: "/api/identity/verifications", actor: applicant });
  assert.equal(bad.status, 405);
  const missing = await handle({ method: "GET",
    path: "/api/identity/nope", actor: applicant });
  assert.equal(missing.status, 404);
});

test("204: duplicate active case and idempotent replay", async () => {
  const { service } = make();
  const first = await submitTeacher(service,
    { idempotencyKey: "key-1" });
  const replay = await submitTeacher(service,
    { idempotencyKey: "key-1" });
  assert.equal(replay.id, first.id);
  await assert.rejects(submitTeacher(service),
    (e) => e.code === "DUPLICATE_ACTIVE_CASE");
  await assert.rejects(service.submitCase(applicant,
    { subjectType: "guardian", subjectId: "teacher-1",
      documents: [doc("national_id")], idempotencyKey: "key-1" }),
    (e) => e.code === "IDEMPOTENCY_CONFLICT");
});

test("204: large, wrong-type, partial and mobile-camera documents", async () => {
  const { service } = make();
  const docs = teacherDocs();
  docs[0] = doc("national_id", { sizeBytes: 11 * 1024 * 1024 });
  await assert.rejects(submitTeacher(service, { documents: docs }),
    (e) => e.code === "DOCUMENT_TOO_LARGE");
  docs[0] = doc("national_id", { contentType: "image/svg+xml",
    fileName: "x.svg", headerHex: "3c737667" });
  await assert.rejects(submitTeacher(service, { documents: docs }),
    (e) => e.code === "DOCUMENT_TYPE_NOT_ALLOWED");
  docs[0] = doc("national_id", { uploadComplete: false });
  await assert.rejects(submitTeacher(service, { documents: docs }),
    (e) => e.code === "VALIDATION_FAILED");
  docs[0] = doc("national_id", { capturedVia: "mobile_camera" });
  const ok = await submitTeacher(service, { documents: docs });
  assert.equal(ok.documents[0].capturedVia, "mobile_camera");
});

test("204: two reviewers at once — only one decision lands", async () => {
  const { service } = make();
  const view = await submitTeacher(service);
  await service.decideCase(reviewer, view.id,
    { decision: "approve", expectedVersion: 1 });
  await assert.rejects(service.decideCase(reviewer2, view.id,
    { decision: "reject", reasonCode: "document_unclear",
      expectedVersion: 1 }),
    (e) => e.code === "CASE_ALREADY_DECIDED");
});

test("204: documents locked after approval; reject needs reason", async () => {
  const { service } = make();
  const view = await submitTeacher(service);
  await assert.rejects(service.decideCase(reviewer, view.id,
    { decision: "reject", expectedVersion: 1 }),
    (e) => e.code === "REASON_REQUIRED");
  await assert.rejects(service.decideCase(reviewer, view.id,
    { decision: "reject", reasonCode: "other", expectedVersion: 1 }),
    (e) => e.code === "REASON_REQUIRED");
  await service.decideCase(reviewer, view.id,
    { decision: "approve", expectedVersion: 1 });
  await assert.rejects(service.resubmitCase(applicant, view.id,
    { documents: teacherDocs(), expectedVersion: 2 }),
    (e) => e.code === "CASE_LOCKED");
});

test("204: deleted account's dangling case is withdrawn, not approved", async () => {
  const { service, accounts } = make();
  const view = await submitTeacher(service);
  accounts.set("teacher-1", "closed");
  await assert.rejects(service.decideCase(reviewer, view.id,
    { decision: "approve", expectedVersion: 1 }),
    (e) => e.code === "ACCOUNT_CLOSED");
  assert.equal(service.getCase(reviewer, view.id).status, "withdrawn");
  assert.equal(service.counts(reviewer).approved, 0);
});

test("204: stale case expires; decision on it is refused", async () => {
  let t = 1_000_000;
  const { service } = make({ now: () => t });
  const view = await submitTeacher(service);
  t += 31 * 24 * 60 * 60 * 1000;
  assert.equal(service.getCase(applicant, view.id).status, "expired");
  await assert.rejects(service.decideCase(reviewer, view.id,
    { decision: "approve", expectedVersion: 2 }),
    (e) => e.code === "CASE_EXPIRED");
});

test("honest blocked KYC: no provider -> 503, case unchanged", async () => {
  const { service } = make();
  const view = await submitTeacher(service);
  await assert.rejects(service.requestProviderCheck(reviewer, view.id),
    (e) => e.code === "KYC_PROVIDER_NOT_CONFIGURED"
      && e.statusCode === 503);
  assert.equal(service.getCase(reviewer, view.id).status, "submitted");
});

test("provider signal never auto-approves; reviewer still decides", async () => {
  const { service } = make({
    kycPort: { check: async () => ({ result: "match" }) } });
  const view = await submitTeacher(service);
  const checked = await service.requestProviderCheck(reviewer, view.id);
  assert.equal(checked.providerSignal.result, "match");
  assert.equal(checked.status, "submitted");
  const decided = await service.decideCase(reviewer, view.id,
    { decision: "approve", expectedVersion: 1 });
  assert.equal(decided.status, "approved");
});

test("provider failure leaves case unchanged, raw error hidden", async () => {
  const { service } = make({ kycPort: { check: async () => {
    throw new Error("provider secret endpoint xyz"); } } });
  const view = await submitTeacher(service);
  await assert.rejects(service.requestProviderCheck(reviewer, view.id),
    (e) => e.code === "KYC_PROVIDER_UNAVAILABLE"
      && !e.message.includes("xyz"));
  assert.equal(service.getCase(reviewer, view.id).status, "submitted");
});

test("missing ports are honest 503s, never fake success", async () => {
  const bare = createVerificationService({});
  await assert.rejects(bare.submitCase(applicant,
    { subjectType: "teacher", subjectId: "teacher-1",
      documents: teacherDocs() }),
    (e) => e.code === "ACCOUNT_CHECK_NOT_CONFIGURED"
      || e.code === "AUDIT_NOT_CONFIGURED");
  const { service } = make({ filePort: null });
  const view = await submitTeacher(service);
  await assert.rejects(
    service.issueDocumentAccess(reviewer, view.id, view.documents[0].id),
    (e) => e.code === "FILE_ACCESS_NOT_CONFIGURED");
});

test("audit failure aborts before any mutation", async () => {
  const { service } = make({
    auditPort: { record: async () => { throw new Error("down"); } } });
  await assert.rejects(submitTeacher(service),
    (e) => e.code === "AUDIT_UNAVAILABLE");
  assert.equal(service.counts(reviewer).total, 0);
});
