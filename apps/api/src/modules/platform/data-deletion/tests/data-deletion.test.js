// ধাপ ৮৩১–৮৩৪ QA: মূল প্রবাহের পরীক্ষা, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DataDeletionService, DELETION_ROLES, STAFF_ROLES,
  REQUEST_STATES, STEP_STATES, DELETION_CATEGORIES,
  RETENTION_ELIGIBLE, EXCEPTION_REASONS, CONFIRM_PHRASES }
  from "../service.js";
import { dataDeletionScreen } from "../screen.js";
import { createDataDeletionRoutes, DATA_DELETION_ROUTES }
  from "../routes.js";

const member = { tenantId: "school-1", actorId: "m-1", role: "member" };
const ops = { tenantId: "school-1", actorId: "ops-1",
  role: "privacy_ops", staffGrant: true };
const ops2 = { tenantId: "school-1", actorId: "ops-2",
  role: "privacy_ops", staffGrant: true };
const superAdmin = { tenantId: "school-1", actorId: "sa-1",
  role: "super_admin", staffGrant: true };
const code = (fn, expected) => assert.throws(fn,
  (e) => e.code === expected);
const rejects = async (fn, expected) => assert.rejects(fn,
  (e) => e.code === expected);
const port = async ({ requestId, category }) => ({
  deleted: true, requestId, category,
  deletionRef: `delref:${category}` });
const confirmBody = { confirmation: "আমার তথ্য মুছুন",
  identityProofRef: "idv:check-1" };
function approved(svc, body = {}) {
  const req = svc.createRequest(member, body);
  svc.confirmRequest(member, req.requestId, confirmBody);
  svc.approveRequest(ops, req.requestId, { reason: "যাচাই সম্পন্ন" });
  return req.requestId;
}

test("গণনা বাঁধা: ভূমিকা ৪, কর্মী ২, অবস্থা ১০, ধাপ-অবস্থা ৪, শ্রেণি ৯, পথ ১৭", () => {
  assert.equal(DELETION_ROLES.length, 4);
  assert.deepEqual([...STAFF_ROLES], ["privacy_ops", "super_admin"]);
  assert.equal(REQUEST_STATES.length, 10);
  assert.equal(STEP_STATES.length, 4);
  assert.equal(DELETION_CATEGORIES.length, 9);
  assert.deepEqual([...RETENTION_ELIGIBLE], ["financial_records"]);
  assert.equal(EXCEPTION_REASONS.length, 4);
  assert.equal(CONFIRM_PHRASES.length, 2);
  assert.equal(DATA_DELETION_ROUTES.length, 17);
  assert.equal(new Set(DATA_DELETION_ROUTES).size, 17);
});

test("পুরো প্রবাহ: অনুরোধ, নিশ্চিতকরণ, four-eyes অনুমোদন, প্রমাণিত মোছা, সনদ", async () => {
  const svc = new DataDeletionService({ deletionExecutorPort: port });
  const req = svc.createRequest(member, {});
  assert.equal(req.status, "pending_confirmation");
  assert.equal(req.deletionClaim, "not_deleted");
  assert.equal(req.counts.total, 9);
  assert.equal(req.completionTimePromise, null);
  const confirmed = svc.confirmRequest(member, req.requestId,
    confirmBody);
  assert.equal(confirmed.status, "pending_approval");
  assert.equal(confirmed.deletionClaim, "not_deleted");
  assert.equal(JSON.stringify(confirmed).includes("idv:check-1"),
    false);
  const appr = svc.approveRequest(ops, req.requestId,
    { reason: "পরিচয় ও পরিধি যাচাই হয়েছে" });
  assert.equal(appr.status, "pending_execution");
  assert.equal(appr.deletionClaim, "not_deleted");
  const done = await svc.executeRequest(ops, req.requestId, {});
  assert.equal(done.status, "completed");
  assert.equal(done.deletionClaim, "deleted_proven");
  assert.equal(done.accountDeletionProven, true);
  assert.equal(done.counts.deletedProven, 9);
  assert.equal(done.certificate.deletionRefs.length, 9);
  assert.equal(done.certificate.backupTombstoneProven, true);
  assert.equal(done.certificate.restoreReplayRequired, true);
  assert.equal(done.certificate.exceptions.length, 0);
  const cert = svc.getCertificate(member, req.requestId);
  assert.equal(cert.certificate.certificateRef, `cert:${req.requestId}`);
  const again = await svc.executeRequest(ops2, req.requestId, {});
  assert.equal(again.alreadyCompleted, true);
});

test("executor port অসংযুক্ত: pending ও not_deleted, সনদ নয়, পর্দায় সৎ লেবেল", async () => {
  const svc = new DataDeletionService();
  const id = approved(svc);
  const res = await svc.executeRequest(ops, id, {});
  assert.equal(res.status, "pending_execution");
  assert.equal(res.deletionClaim, "not_deleted");
  assert.equal(res.executorBound, false);
  assert.equal(res.counts.pending, 9);
  assert.ok(res.steps.every((s) => s.failureReason === "port_unbound"));
  assert.equal(res.certificate, null);
  code(() => svc.getCertificate(member, id), "CERTIFICATE_NOT_READY");
  const screen = dataDeletionScreen(svc.screenData(member, id), "bn");
  assert.ok(screen.portLabel.includes("মোছা হয়নি"));
  assert.equal(screen.deletionClaim, "not_deleted");
});

test("নিশ্চিতকরণের বাক্য ও পরিচয়-সূত্র ছাড়া এগোয় না; অনুমোদন ছাড়া কার্যকর নয়", async () => {
  const svc = new DataDeletionService({ deletionExecutorPort: port });
  const req = svc.createRequest(member, {});
  code(() => svc.approveRequest(ops, req.requestId,
    { reason: "আগে অনুমোদন" }), "INVALID_STATE");
  code(() => svc.confirmRequest(member, req.requestId,
    { confirmation: "হ্যাঁ", identityProofRef: "idv:check-1" }),
    "CONFIRMATION_REQUIRED");
  code(() => svc.confirmRequest(member, req.requestId,
    { confirmation: "DELETE MY DATA" }), "IDENTITY_PROOF_REQUIRED");
  svc.confirmRequest(member, req.requestId, confirmBody);
  await rejects(() => svc.executeRequest(ops, req.requestId, {}),
    "APPROVAL_REQUIRED");
  assert.equal(svc.getRequest(member, req.requestId).deletionClaim,
    "not_deleted");
});

test("দ্বৈত অনুরোধ: একই পরিধিতে একই ফল, ভিন্ন পরিধিতে সংঘর্ষ, প্রত্যাহারের পর নতুন", () => {
  const svc = new DataDeletionService();
  const first = svc.createRequest(member, { categories: ["profile"] });
  const again = svc.createRequest(member, { categories: ["profile"] });
  assert.equal(again.alreadyExists, true);
  assert.equal(again.requestId, first.requestId);
  code(() => svc.createRequest(member, { categories: ["files"] }),
    "REQUEST_EXISTS");
  svc.withdrawRequest(member, first.requestId, { reason: "মন বদলেছে" });
  const fresh = svc.createRequest(member, { categories: ["files"] });
  assert.notEqual(fresh.requestId, first.requestId);
});

test("মাঝপথে একটি ধাপ ব্যর্থ: আংশিক সৎ অবস্থা, পুনঃচেষ্টায় প্রমাণিত ধাপ আবার চলে না", async () => {
  const calls = {};
  let failFiles = true;
  const flaky = async ({ requestId, category }) => {
    calls[category] = (calls[category] ?? 0) + 1;
    if (category === "files" && failFiles)
      throw new Error("storage down");
    return { deleted: true, requestId, category,
      deletionRef: `delref:${category}` };
  };
  const svc = new DataDeletionService({ deletionExecutorPort: flaky });
  const id = approved(svc);
  const partial = await svc.executeRequest(ops, id, {});
  assert.equal(partial.status, "partially_deleted");
  assert.equal(partial.deletionClaim, "partially_deleted");
  assert.equal(partial.counts.deletedProven, 8);
  assert.equal(partial.counts.failed, 1);
  assert.equal(partial.certificate, null);
  code(() => svc.withdrawRequest(member, id, { reason: "ফেরত চাই" }),
    "INVALID_STATE");
  failFiles = false;
  const done = await svc.executeRequest(ops, id, {});
  assert.equal(done.status, "completed");
  assert.equal(calls.profile, 1);
  assert.equal(calls.files, 2);
});

test("আইনি সংরক্ষণ: আর্থিক নথির ব্যতিক্রম দৃশ্যমান, সনদে থাকে, সব মোছার দাবি নয়", async () => {
  const svc = new DataDeletionService({ deletionExecutorPort: port });
  const id = approved(svc);
  const withEx = svc.recordException(ops, id, {
    category: "financial_records",
    reasonCode: "financial_record_retention",
    explanationBn: "সম্পন্ন পেমেন্টের হিসাব আইনি কারণে সংরক্ষিত থাকবে",
    explanationEn: "Completed payment records are retained for legal reasons" });
  assert.equal(withEx.exceptions.length, 1);
  assert.equal(withEx.counts.retainedLegal, 1);
  const seen = svc.listExceptions(member, id);
  assert.equal(seen.total, 1);
  assert.equal(seen.visibleToOwner, true);
  const done = await svc.executeRequest(ops, id, {});
  assert.equal(done.status, "completed_with_exceptions");
  assert.equal(done.deletionClaim, "deleted_with_legal_exceptions");
  assert.equal(done.accountDeletionProven, false);
  assert.equal(done.counts.deletedProven, 8);
  assert.equal(done.certificate.exceptions.length, 1);
  assert.equal(done.certificate.counts.retainedLegal, 1);
  const screen = dataDeletionScreen(svc.screenData(member, id), "en");
  assert.ok(screen.statusLabel.includes("not everything deleted"));
  assert.equal(screen.exceptionCards.length, 1);
});

test("executor আইনি সংরক্ষণ জানালে ব্যতিক্রম নথিভুক্ত হয়, লুকানো নয়", async () => {
  const retaining = async ({ requestId, category }) =>
    category === "profile"
      ? { retained: true, requestId, category,
          reasonCode: "legal_claim_hold",
          explanationBn: "চলমান আইনি দাবির কারণে প্রোফাইল আটকানো আছে",
          explanationEn: "Profile is held due to an ongoing legal claim" }
      : { deleted: true, requestId, category,
          deletionRef: `delref:${category}` };
  const svc = new DataDeletionService(
    { deletionExecutorPort: retaining });
  const id = approved(svc, { categories: ["profile", "files"] });
  const done = await svc.executeRequest(ops, id, {});
  assert.equal(done.status, "completed_with_exceptions");
  assert.equal(done.exceptions[0].source, "executor");
  assert.equal(done.accountDeletionProven, false);
});

test("পুরো অনুরোধ আইনি আটকে: কারণ দৃশ্যমান, কার্যকর আটকায়, ভিন্ন কর্মী ছাড়ান", async () => {
  const svc = new DataDeletionService({ deletionExecutorPort: port });
  const id = approved(svc, { categories: ["profile"] });
  const blocked = svc.blockRequest(ops, id, {
    reasonCode: "legal_claim_hold",
    explanationBn: "আইনি প্রক্রিয়া চলায় মোছা সাময়িক আটকানো আছে",
    explanationEn: "Deletion is temporarily blocked by a legal process" });
  assert.equal(blocked.status, "blocked_legal");
  assert.ok(blocked.blocked.explanationBn.includes("আইনি"));
  await rejects(() => svc.executeRequest(ops2, id, {}),
    "LEGAL_RETENTION");
  code(() => svc.releaseBlock(ops, id, { reason: "ছাড়ছি" }),
    "SELF_APPROVAL");
  const released = svc.releaseBlock(ops2, id,
    { reason: "আইনি আটক শেষ হয়েছে" });
  assert.equal(released.status, "pending_execution");
  const done = await svc.executeRequest(ops, id, {});
  assert.equal(done.status, "completed");
});

test("প্রত্যাহার: কার্যকরের আগে চলে ও একই ফল আবার, কিছু মোছা হয়নি", () => {
  const svc = new DataDeletionService({ deletionExecutorPort: port });
  const id = approved(svc);
  const withdrawn = svc.withdrawRequest(member, id,
    { reason: "এখন মোছা চাই না" });
  assert.equal(withdrawn.status, "withdrawn");
  assert.equal(withdrawn.deletionClaim, "not_deleted");
  assert.equal(svc.withdrawRequest(member, id,
    { reason: "আবার" }).alreadyWithdrawn, true);
});

test("কিল-সুইচ: নতুন অনুরোধ ও মোছা বন্ধ, প্রত্যাহার ও আইনি আটক চলবে", async () => {
  let enabled = true;
  const svc = new DataDeletionService({
    deletionExecutorPort: port,
    killSwitch: { isEnabled: (flag) =>
      flag === "data_deletion" ? enabled : true } });
  const id = approved(svc);
  enabled = false;
  await rejects(() => svc.executeRequest(ops, id, {}),
    "MODULE_DISABLED");
  const other = { tenantId: "school-1", actorId: "m-2", role: "member" };
  code(() => svc.createRequest(other, {}), "MODULE_DISABLED");
  const blocked = svc.blockRequest(ops, id, {
    reasonCode: "legal_retention",
    explanationBn: "আইনি সংরক্ষণের কারণে অনুরোধ আটকানো থাকল",
    explanationEn: "The request is held for legal retention reasons" });
  assert.equal(blocked.status, "blocked_legal");
  code(() => svc.releaseBlock(ops2, id, { reason: "ছাড়ছি" }),
    "MODULE_DISABLED");
  const withdrawn = svc.withdrawRequest(member, id,
    { reason: "প্রত্যাহার করছি" });
  assert.equal(withdrawn.status, "withdrawn");
});

test("পর্দা: একটিমাত্র বাংলা|EN, মোবাইল-প্রথম, সতর্কতা ও সময়-প্রতিশ্রুতি নেই", async () => {
  const svc = new DataDeletionService({ deletionExecutorPort: port });
  const empty = dataDeletionScreen(svc.screenData(member), "bn");
  assert.equal(empty.state, "empty");
  assert.equal(empty.languageToggle.count, 1);
  assert.equal(empty.layout, "mobile_first_cards");
  assert.equal(empty.minTouchTargetPx, 44);
  assert.equal(empty.auditChain, false);
  assert.equal(empty.live, false);
  const id = approved(svc);
  await svc.executeRequest(ops, id, {});
  for (const locale of ["bn", "en"]) {
    const screen = dataDeletionScreen(
      svc.screenData(member, id), locale);
    assert.equal(screen.languageToggle.count, 1);
    assert.equal(screen.languageToggle.selected, locale);
    assert.equal(screen.stepCards.length, 9);
    assert.equal(screen.completionTimePromise, null);
    assert.ok(screen.warningLabel.length > 10);
    assert.ok(screen.noTimePromiseLabel.length > 10);
    assert.ok(screen.certificateRef.startsWith("cert:"));
  }
});

test("পথ-কারখানা: পুরো প্রবাহ, পর্দা, অপস তালিকা, অডিট ও পরিসংখ্যান", async () => {
  const svc = new DataDeletionService({ deletionExecutorPort: port });
  const handle = createDataDeletionRoutes(svc);
  const created = await handle({ method: "POST",
    path: "/api/platform/data-deletion/requests", actor: member,
    body: {} });
  assert.equal(created.status, 201);
  const id = created.body.requestId;
  const base = `/api/platform/data-deletion/requests/${id}`;
  assert.equal((await handle({ method: "POST",
    path: `${base}/confirm`, actor: member,
    body: confirmBody })).status, 200);
  assert.equal((await handle({ method: "POST",
    path: `${base}/approve`, actor: ops,
    body: { reason: "যাচাই হয়েছে" } })).status, 200);
  const executed = await handle({ method: "POST",
    path: `${base}/execute`, actor: ops, body: {} });
  assert.equal(executed.body.status, "completed");
  const screen = await handle({ method: "GET",
    path: "/api/platform/data-deletion/screen", actor: member,
    query: { requestId: id, locale: "en" } });
  assert.equal(screen.body.screen.languageToggle.count, 1);
  const opsList = await handle({ method: "GET",
    path: "/api/admin/platform/data-deletion/ops", actor: ops });
  assert.equal(opsList.body.total, 1);
  const audit = await handle({ method: "GET",
    path: "/api/admin/platform/data-deletion/audit",
    actor: superAdmin });
  assert.equal(audit.body.auditChain, false);
  assert.ok(audit.body.total >= 4);
  const stats = await handle({ method: "GET",
    path: "/api/admin/platform/data-deletion/stats",
    actor: superAdmin });
  assert.equal(stats.body.certificates, 1);
  assert.equal(stats.body.customers, 0);
  assert.equal(stats.body.revenue, 0);
  assert.equal(stats.body.pilot, 0);
  assert.equal((await handle({ method: "DELETE", path: base,
    actor: member })).status, 405);
  assert.equal((await handle({ method: "GET", path: "/api/nope",
    actor: member })).status, 404);
});

test("আংশিক পরিধি সম্পন্ন হলেও হিসাব মোছা প্রমাণিত দাবি নয়", async () => {
  const svc = new DataDeletionService({ deletionExecutorPort: port });
  const id = approved(svc, { categories: ["files"] });
  const done = await svc.executeRequest(ops, id, {});
  assert.equal(done.status, "completed");
  assert.equal(done.scopeComplete, false);
  assert.equal(done.accountDeletionProven, false);
  assert.equal(done.certificate.backupTombstoneProven, false);
});

test("যাচাই: শ্রেণি, কারণ-জোড়া, revision ও অধিবেশন-প্রহরী", () => {
  const svc = new DataDeletionService();
  code(() => svc.createRequest(member, { categories: [] }),
    "VALIDATION");
  code(() => svc.createRequest(member, { categories: ["nope"] }),
    "VALIDATION");
  code(() => svc.createRequest(member,
    { categories: ["files", "files"] }), "VALIDATION");
  code(() => svc.createRequest(member, { reasonBn: "কারণ আছে" }),
    "VALIDATION");
  const req = svc.createRequest(member, {});
  assert.equal(svc.sessionGuard(member, req.requestId)
    .sessionBlockRecommended, false);
  code(() => svc.confirmRequest(member, req.requestId,
    { ...confirmBody, expectedRevision: 99 }), "REVISION_CONFLICT");
  svc.confirmRequest(member, req.requestId, confirmBody);
  const guard = svc.sessionGuard(member, req.requestId);
  assert.equal(guard.sessionBlockRecommended, true);
  assert.equal(guard.enforced, false);
  code(() => svc.approveRequest(ops, req.requestId, {}),
    "REASON_REQUIRED");
});

test("মাইগ্রেশন: ৫ টেবিলে RLS বাধ্যতামূলক, তারিখ/সময় বা সময়সীমা কলাম নেই", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_data_deletion.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_data_deletion.down.sql", import.meta.url),
    "utf8");
  for (const table of ["data_deletion_requests", "data_deletion_steps",
    "data_deletion_exceptions", "data_deletion_certificates",
    "data_deletion_audit"]) {
    assert.ok(sql.includes(`CREATE TABLE ${table}`), table);
    assert.ok(sql.includes(
      `ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`), table);
    assert.ok(sql.includes(
      `ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`), table);
    assert.ok(down.includes(`DROP TABLE IF EXISTS ${table}`), table);
  }
  assert.equal(/timestamp|timestamptz|created_at|updated_at|deleted_at/
    .test(sql), false);
  assert.ok(sql.includes("deleted_proven' OR deletion_ref IS NOT NULL")
    || sql.includes("deletion_ref IS NOT NULL"));
  assert.ok(sql.includes("approved_by <> subject_id"));
});
