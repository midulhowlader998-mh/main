// ধাপ ৮৩৫ Security: আক্রমণকারীর চোখে যাচাই, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { DataDeletionService } from "../service.js";
import { createDataDeletionRoutes } from "../routes.js";
import { errorMessages } from "../errors.js";

const member = { tenantId: "school-1", actorId: "m-1", role: "member" };
const member2 = { tenantId: "school-1", actorId: "m-2", role: "member" };
const otherTenantOps = { tenantId: "school-2", actorId: "ops-9",
  role: "privacy_ops", staffGrant: true };
const ops = { tenantId: "school-1", actorId: "ops-1",
  role: "privacy_ops", staffGrant: true };
const opsNoGrant = { tenantId: "school-1", actorId: "ops-3",
  role: "privacy_ops" };
const superAdmin = { tenantId: "school-1", actorId: "sa-1",
  role: "super_admin", staffGrant: true };
const code = (fn, expected) => assert.throws(fn,
  (e) => e.code === expected);
const rejects = async (fn, expected) => assert.rejects(fn,
  (e) => e.code === expected);
const port = async ({ requestId, category }) => ({
  deleted: true, requestId, category,
  deletionRef: `delref:${category}` });
const confirmBody = { confirmation: "DELETE MY DATA",
  identityProofRef: "idv:check-1" };
function approved(svc, body = {}) {
  const req = svc.createRequest(member, body);
  svc.confirmRequest(member, req.requestId, confirmBody);
  svc.approveRequest(ops, req.requestId, { reason: "যাচাই সম্পন্ন" });
  return req.requestId;
}

test("দেহে অন্যের পরিচয়, মোছার দাবি, সনদ বা সময়সীমা ঢোকালে প্রত্যাখ্যান", async () => {
  const svc = new DataDeletionService({ deletionExecutorPort: port });
  for (const field of ["tenantId", "actorId", "subjectId", "targetId",
    "accountId", "onBehalfOf", "role", "staffGrant", "status",
    "deleted", "deletionClaim", "certificate", "deletionRef",
    "approvedBy", "legalHold", "retained", "auditChain",
    "deadline", "eta", "isAdmin"])
    code(() => svc.createRequest(member, { [field]: "x" }),
      "FORBIDDEN_FIELD");
  const id = approved(svc);
  for (const field of ["deleted", "subjectId", "staffGrant",
    "certificateRef"])
    await rejects(() => svc.executeRequest(ops, id, { [field]: "x" }),
      "FORBIDDEN_FIELD");
  assert.equal(svc.getRequest(member, id).deletionClaim, "not_deleted");
});

test("অন্য সদস্যের অনুরোধ সব পথে NOT_FOUND; অন্য ভাড়াটের কর্মীর কাছেও", async () => {
  const svc = new DataDeletionService({ deletionExecutorPort: port });
  const id = approved(svc);
  code(() => svc.getRequest(member2, id), "NOT_FOUND");
  code(() => svc.listExceptions(member2, id), "NOT_FOUND");
  code(() => svc.getCertificate(member2, id), "NOT_FOUND");
  code(() => svc.sessionGuard(member2, id), "NOT_FOUND");
  code(() => svc.withdrawRequest(member2, id, { reason: "অন্যেরটা" }),
    "NOT_FOUND");
  code(() => svc.getRequest(otherTenantOps, id), "NOT_FOUND");
  await rejects(() => svc.executeRequest(otherTenantOps, id, {}),
    "NOT_FOUND");
  code(() => svc.approveRequest(otherTenantOps, id,
    { reason: "অন্য ভাড়াটে" }), "NOT_FOUND");
  assert.equal(svc.listOwnRequests(member2).total, 0);
});

test("staff grant বাঁধা না থাকলে কর্মী-কাজ denied; সদস্যের grant-এ কর্মী ক্ষমতা নয়", async () => {
  const svc = new DataDeletionService({ deletionExecutorPort: port });
  const req = svc.createRequest(member, {});
  svc.confirmRequest(member, req.requestId, confirmBody);
  code(() => svc.approveRequest(opsNoGrant, req.requestId,
    { reason: "grant নেই" }), "FORBIDDEN");
  code(() => svc.opsList(opsNoGrant), "FORBIDDEN");
  code(() => svc.auditTrail(opsNoGrant), "FORBIDDEN");
  code(() => svc.stats(opsNoGrant), "FORBIDDEN");
  code(() => svc.blockRequest(opsNoGrant, req.requestId, {
    reasonCode: "legal_retention",
    explanationBn: "আইনি কারণে আটকানোর চেষ্টা করা হচ্ছে এখানে",
    explanationEn: "Attempting to block for legal retention reasons" }),
    "FORBIDDEN");
  const memberGrant = { ...member2, staffGrant: true };
  code(() => svc.approveRequest(memberGrant, req.requestId,
    { reason: "সদস্য" }), "FORBIDDEN");
  svc.approveRequest(ops, req.requestId, { reason: "যাচাই হয়েছে" });
  await rejects(() => svc.executeRequest(opsNoGrant, req.requestId, {}),
    "FORBIDDEN");
  assert.equal(svc.getRequest(member, req.requestId).deletionClaim,
    "not_deleted");
});

test("নিজের অনুরোধ নিজে অনুমোদন, কার্যকর, ব্যতিক্রম বা আটক নয় (four-eyes)", async () => {
  const svc = new DataDeletionService({ deletionExecutorPort: port });
  const opsOwn = { tenantId: "school-1", actorId: "ops-1",
    role: "privacy_ops", staffGrant: true };
  const req = svc.createRequest(opsOwn, {});
  svc.confirmRequest(opsOwn, req.requestId, confirmBody);
  code(() => svc.approveRequest(opsOwn, req.requestId,
    { reason: "নিজেরটা" }), "SELF_APPROVAL");
  code(() => svc.recordException(opsOwn, req.requestId, {
    category: "financial_records", reasonCode: "legal_retention",
    explanationBn: "নিজের অনুরোধে নিজেই ব্যতিক্রম বসানোর চেষ্টা",
    explanationEn: "Trying to except my own deletion request here" }),
    "SELF_APPROVAL");
  code(() => svc.blockRequest(opsOwn, req.requestId, {
    reasonCode: "legal_retention",
    explanationBn: "নিজের অনুরোধ নিজেই আটকানোর চেষ্টা করা হচ্ছে",
    explanationEn: "Trying to block my own deletion request here" }),
    "SELF_APPROVAL");
  const ops2 = { tenantId: "school-1", actorId: "ops-2",
    role: "privacy_ops", staffGrant: true };
  svc.approveRequest(ops2, req.requestId, { reason: "ভিন্ন কর্মী" });
  await rejects(() => svc.executeRequest(opsOwn, req.requestId, {}),
    "SELF_APPROVAL");
});

test("কর্মী অন্যের অনুরোধ নিশ্চিত বা প্রত্যাহার করতে পারেন না", () => {
  const svc = new DataDeletionService({ deletionExecutorPort: port });
  const req = svc.createRequest(member, {});
  code(() => svc.confirmRequest(ops, req.requestId, confirmBody),
    "NOT_FOUND");
  code(() => svc.confirmRequest(superAdmin, req.requestId, confirmBody),
    "NOT_FOUND");
  code(() => svc.withdrawRequest(ops, req.requestId,
    { reason: "কর্মী প্রত্যাহার" }), "NOT_FOUND");
  assert.equal(svc.getRequest(member, req.requestId).status,
    "pending_confirmation");
});

test("executor-এর অমিল, অস্বীকার, ব্যর্থতা ও সূত্রহীন দাবিতে মোছা নয়", async () => {
  const variants = [
    async ({ category }) => ({ deleted: true, requestId: "del-999",
      category, deletionRef: "delref:x" }),
    async ({ requestId, category }) => ({ deleted: false, requestId,
      category }),
    async () => { throw new Error("down"); },
    async ({ requestId, category }) => ({ deleted: true, requestId,
      category }),
    async ({ requestId, category }) => ({ retained: true, requestId,
      category, reasonCode: "legal_retention" }),
  ];
  for (const badPort of variants) {
    const svc = new DataDeletionService(
      { deletionExecutorPort: badPort });
    const id = approved(svc, { categories: ["profile"] });
    const res = await svc.executeRequest(ops, id, {});
    assert.equal(res.status, "execution_failed");
    assert.equal(res.deletionClaim, "not_deleted");
    assert.equal(res.certificate, null);
    code(() => svc.getCertificate(member, id),
      "CERTIFICATE_NOT_READY");
  }
});

test("কর্মী খেয়ালে ব্যতিক্রম নয়: শুধু আর্থিক নথি, ব্যাখ্যা বাধ্যতামূলক", () => {
  const svc = new DataDeletionService({ deletionExecutorPort: port });
  const id = approved(svc);
  code(() => svc.recordException(ops, id, {
    category: "profile", reasonCode: "legal_retention",
    explanationBn: "প্রোফাইল রেখে দেওয়ার চেষ্টা করা হচ্ছে এখানে",
    explanationEn: "Trying to retain the profile without basis" }),
    "LEGAL_RETENTION");
  code(() => svc.recordException(ops, id, {
    category: "financial_records", reasonCode: "because",
    explanationBn: "কারণ-কোড ভুল দিয়ে ব্যতিক্রম বসানোর চেষ্টা",
    explanationEn: "Trying an exception with a wrong reason code" }),
    "VALIDATION");
  assert.equal(svc.listExceptions(member, id).total, 0);
});

test("গোপন তথ্য ও মার্কআপ লেখায় ঢোকে না; অডিটে কারণ বা সূত্র থাকে না", async () => {
  const svc = new DataDeletionService({ deletionExecutorPort: port });
  code(() => svc.createRequest(member, {
    reasonBn: "password: hunter2 মুছুন",
    reasonEn: "delete please now" }), "SECRET_IN_TEXT");
  code(() => svc.createRequest(member, {
    reasonBn: "<script>alert(1)</script>",
    reasonEn: "delete please now" }), "PLAIN_TEXT_ONLY");
  const req = svc.createRequest(member, {
    reasonBn: "ব্যক্তিগত কারণে হিসাব মোছা চাই",
    reasonEn: "I want my account deleted for personal reasons" });
  code(() => svc.confirmRequest(member, req.requestId, {
    confirmation: "DELETE MY DATA",
    identityProofRef: "token: abc123" }), "IDENTITY_PROOF_REQUIRED");
  svc.confirmRequest(member, req.requestId, confirmBody);
  svc.approveRequest(ops, req.requestId, { reason: "গোপন যাচাই নোট" });
  await svc.executeRequest(ops, req.requestId, {});
  const auditJson = JSON.stringify(svc.auditTrail(superAdmin));
  assert.equal(auditJson.includes("গোপন যাচাই নোট"), false);
  assert.equal(auditJson.includes("idv:check-1"), false);
  assert.equal(auditJson.includes("delref:"), false);
  assert.equal(auditJson.includes("ব্যক্তিগত কারণে"), false);
  // কর্মীর দৃশ্যে মালিকের কারণ থাকে না।
  assert.equal(svc.getRequest(ops, req.requestId).reasonBn, null);
});

test("বন্ধ অবস্থায় প্রত্যাহার চলে, কিন্তু অনুমোদন ও আটক-ছাড়ানো নয়", () => {
  const svc = new DataDeletionService({
    deletionExecutorPort: port, writesEnabled: false });
  code(() => svc.createRequest(member, {}), "MODULE_DISABLED");
  const live = new DataDeletionService({ deletionExecutorPort: port });
  const req = live.createRequest(member, {});
  live.confirmRequest(member, req.requestId, confirmBody);
  live.writesEnabled = false;
  code(() => live.approveRequest(ops, req.requestId,
    { reason: "বন্ধ অবস্থা" }), "MODULE_DISABLED");
  const withdrawn = live.withdrawRequest(member, req.requestId,
    { reason: "বন্ধ অবস্থায় প্রত্যাহার" });
  assert.equal(withdrawn.status, "withdrawn");
});

test("পথে দেহের পরিচয় উপেক্ষা নয়, প্রত্যাখ্যান; ত্রুটি বাংলা-ইংরেজি দুটোই", async () => {
  const svc = new DataDeletionService({ deletionExecutorPort: port });
  const handle = createDataDeletionRoutes(svc);
  const bad = await handle({ method: "POST",
    path: "/api/platform/data-deletion/requests", actor: member,
    body: { subjectId: "m-2" } });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error.code, "FORBIDDEN_FIELD");
  assert.ok(bad.body.error.messages.bn.length > 3);
  assert.ok(bad.body.error.messages.en.length > 3);
  assert.equal(bad.body.screen.languageToggle.count, 1);
  const noGrant = await handle({ method: "GET",
    path: "/api/admin/platform/data-deletion/ops",
    actor: opsNoGrant });
  assert.equal(noGrant.status, 403);
  for (const codeName of ["NOT_FOUND", "LEGAL_RETENTION",
    "MODULE_DISABLED", "CERTIFICATE_NOT_READY", "SELF_APPROVAL"]) {
    assert.ok(errorMessages(codeName).bn.length > 3, codeName);
    assert.ok(errorMessages(codeName).en.length > 3, codeName);
  }
});

test("অডিট ও পরিসংখ্যান শুধু সুপার-অ্যাডমিন; অপস তালিকা একই ভাড়াটে সীমাবদ্ধ", () => {
  const svc = new DataDeletionService({ deletionExecutorPort: port });
  approved(svc);
  code(() => svc.auditTrail(ops), "FORBIDDEN");
  code(() => svc.stats(ops), "FORBIDDEN");
  assert.equal(svc.opsList(ops).total, 1);
  assert.equal(svc.opsList(otherTenantOps).total, 0);
  const stats = svc.stats(superAdmin);
  assert.equal(stats.requests, 1);
  assert.equal(stats.auditChain, false);
  assert.equal(stats.customers, 0);
  assert.equal(stats.revenue, 0);
  assert.equal(stats.pilot, 0);
});
