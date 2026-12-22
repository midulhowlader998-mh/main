// ধাপ ৮৪০ Security: আক্রমণ-পরীক্ষা, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { DataExportService } from "../service.js";
import { createDataExportRoutes } from "../routes.js";

const admin = { tenantId: "school-1", actorId: "ta-1", role: "tenant_admin" };
const admin2 = { tenantId: "school-1", actorId: "ta-2", role: "tenant_admin" };
const member = { tenantId: "school-1", actorId: "m-1", role: "member" };
const member2 = { tenantId: "school-1", actorId: "m-2", role: "member" };
const otherTenant = { tenantId: "school-2", actorId: "m-1", role: "member" };
const otherAdmin = { tenantId: "school-2", actorId: "ta-9", role: "tenant_admin" };
const ops = { tenantId: "school-1", actorId: "ops-1", role: "ops_observer", staffGrant: true };
const superAdmin = { tenantId: "school-1", actorId: "sa-1", role: "super_admin", staffGrant: true };
const code = (fn, expected) => assert.throws(fn, (e) => e.code === expected);
const rejects = async (fn, expected) => assert.rejects(fn, (e) => e.code === expected);
const req = (over = {}) => ({ subjectType: "personal",
  scopes: ["profile"], format: "json", clientRequestKey: "req-1", ...over });
function ports() {
  const stored = new Map();
  return { stored,
    collectorPort: async ({ subjectId, subjectType }) => ({ records: [
      { scope: "profile", tenantId: "school-1",
        ownerId: subjectType === "personal" ? subjectId : "m-1",
        fields: { name: "নিজের", password: "p", otpCode: "123456",
          sessionId: "s", nationalId: "1234567890",
          note: "token: abc" } },
    ] }),
    storagePort: {
      put: async ({ exportId, content }) => {
        stored.set(exportId, content);
        return { storageRef: `store:${exportId}`,
          sizeBytes: Buffer.byteLength(content, "utf8") };
      },
      delete: async () => ({ deleted: true }),
    },
    deliveryPort: async ({ exportId }) => ({
      downloadUrl: `https://files.example.test/${exportId}/once`,
      deliveryRef: `delivery:${exportId}` }),
  };
}
async function readyJob(svc, actor = member, over = {}) {
  const job = svc.requestExport(actor, req(over));
  await svc.processExport(actor, job.exportId, {});
  return job;
}

test("দেহে পরিচয়, ভূমিকা, অবস্থা বা লিংক ঢোকানো যায় না", () => {
  const svc = new DataExportService(ports());
  for (const f of ["tenantId", "actorId", "role", "staffGrant",
    "status", "subjectId", "ownerId", "requestedBy", "downloadUrl",
    "storageRef", "contentHash", "recordCount", "auditChain",
    "onBehalfOf", "exportId", "unknownField"])
    code(() => svc.requestExport(member, req({ [f]: "x" })),
      "FORBIDDEN_FIELD");
});

test("grant ছাড়া বা ভুল grant-এ কর্মী কাজ denied", async () => {
  const svc = new DataExportService(ports());
  await readyJob(svc);
  const unbound = [
    { tenantId: "school-1", actorId: "ops-1", role: "ops_observer" },
    { tenantId: "school-1", actorId: "sa-1", role: "super_admin" },
    { tenantId: "school-1", actorId: "sa-1", role: "super_admin", staffGrant: "true" },
    { tenantId: "school-1", actorId: "m-1", role: "member", staffGrant: true },
  ];
  code(() => svc.stats(unbound[0]), "FORBIDDEN");
  code(() => svc.auditTrail(unbound[1]), "FORBIDDEN");
  code(() => svc.stats(unbound[2]), "FORBIDDEN");
  code(() => svc.stats(unbound[3]), "FORBIDDEN");
  await rejects(() => svc.revokeExport(unbound[1], "exp-1",
    { reason: "নিরাপত্তা" }), "FORBIDDEN");
  code(() => svc.stats({ tenantId: "school-1", actorId: "x", role: "root" }),
    "FORBIDDEN");
});

test("কর্মীরা অন্যের তথ্য রপ্তানি বা নামাতে পারেন না", async () => {
  const svc = new DataExportService(ports());
  const job = await readyJob(svc);
  code(() => svc.requestExport(ops, req()), "FORBIDDEN");
  code(() => svc.requestExport(superAdmin, req()), "FORBIDDEN");
  await rejects(() => svc.downloadExport(ops, job.exportId), "NOT_FOUND");
  await rejects(() => svc.downloadExport(superAdmin, job.exportId),
    "NOT_FOUND");
  // পর্যবেক্ষণ ও প্রত্যাহার (কারণসহ) চলে।
  assert.equal(svc.getExport(ops, job.exportId).status, "ready");
  await rejects(() => svc.revokeExport(superAdmin, job.exportId, {}),
    "REASON_REQUIRED");
  const revoked = await svc.revokeExport(superAdmin, job.exportId,
    { reason: "নিরাপত্তা ঝুঁকি" });
  assert.equal(revoked.status, "revoked");
});

test("অন্য ভাড়াটের রপ্তানি সব পথে NOT_FOUND, কর্মী হলেও", async () => {
  const svc = new DataExportService(ports());
  const job = await readyJob(svc);
  code(() => svc.getExport(otherTenant, job.exportId), "NOT_FOUND");
  code(() => svc.getExport(otherAdmin, job.exportId), "NOT_FOUND");
  await rejects(() => svc.processExport(otherTenant, job.exportId, {}),
    "NOT_FOUND");
  await rejects(() => svc.downloadExport(otherTenant, job.exportId),
    "NOT_FOUND");
  await rejects(() => svc.revokeExport(otherAdmin, job.exportId,
    { reason: "চেষ্টা" }), "NOT_FOUND");
  const foreignOps = { tenantId: "school-2", actorId: "ops-9",
    role: "ops_observer", staffGrant: true };
  code(() => svc.getExport(foreignOps, job.exportId), "NOT_FOUND");
  assert.equal(svc.listExports(otherTenant).total, 0);
});

test("একই ভাড়াটের অন্য সদস্যের ব্যক্তিগত রপ্তানি NOT_FOUND", async () => {
  const svc = new DataExportService(ports());
  const job = await readyJob(svc);
  code(() => svc.getExport(member2, job.exportId), "NOT_FOUND");
  code(() => svc.getExport(admin, job.exportId), "NOT_FOUND");
  await rejects(() => svc.downloadExport(member2, job.exportId),
    "NOT_FOUND");
  assert.equal(svc.listExports(member2).total, 0);
});

test("ভাড়াটে রপ্তানি: অন্য অ্যাডমিন দেখেন, নামানো শুধু অনুরোধকারীর", async () => {
  const svc = new DataExportService(ports());
  const job = await readyJob(svc, admin, { subjectType: "tenant" });
  assert.equal(svc.getExport(admin2, job.exportId).status, "ready");
  await rejects(() => svc.downloadExport(admin2, job.exportId),
    "NOT_FOUND");
  const dl = await svc.downloadExport(admin, job.exportId);
  assert.ok(dl.downloadUrl.startsWith("https://"));
});

test("সংবেদনশীল ক্ষেত্র ফাইলে নেই, ঢাকা ক্ষেত্রের আসল মান নেই", async () => {
  const p = ports();
  const svc = new DataExportService(p);
  const job = await readyJob(svc);
  const content = p.stored.get(job.exportId);
  for (const leaked of ["123456", "1234567890", "token: abc",
    '"password"', '"otpCode"', '"sessionId"'])
    assert.ok(!content.includes(leaked), leaked);
  assert.ok(content.includes("নিজের"));
  const view = svc.getExport(member, job.exportId);
  assert.ok(!JSON.stringify(view).includes("store:"));
});

test("ভুয়া বিতরণ উত্তর: https নয় বা সূত্রহীন হলে লিংক নয়", async () => {
  const p = ports();
  const svc = new DataExportService({ ...p,
    deliveryPort: async () => ({ downloadUrl: "http://evil.test/x",
      deliveryRef: "delivery:x" }) });
  const job = await readyJob(svc);
  await assert.rejects(() => svc.downloadExport(member, job.exportId),
    (e) => e.code === "DELIVERY_FAILED" && e.status === 503);
  assert.equal(svc.getExport(member, job.exportId).status, "ready");
  const svc2 = new DataExportService({ ...ports(),
    deliveryPort: async () => { throw new Error("down"); } });
  const job2 = await readyJob(svc2);
  await rejects(() => svc2.downloadExport(member, job2.exportId),
    "DELIVERY_FAILED");
  assert.equal(svc2.getExport(member, job2.exportId).status, "ready");
});

test("সংরক্ষণের অমিল উত্তর প্রস্তুত নয়, মোছার চেষ্টা হয়", async () => {
  const p = ports();
  let deleteCalls = 0;
  const svc = new DataExportService({ ...p, storagePort: {
    put: async () => ({ storageRef: "store:bad", sizeBytes: 1 }),
    delete: async () => { deleteCalls++; return { deleted: true }; },
  } });
  const job = svc.requestExport(member, req());
  const after = await svc.processExport(member, job.exportId, {});
  assert.equal(after.status, "failed");
  assert.equal(deleteCalls, 1);
  await rejects(() => svc.downloadExport(member, job.exportId),
    "EXPORT_NOT_READY");
});

test("সীমা: সক্রিয় রপ্তানি ও পরিধি/আকারের কঠোর যাচাই", () => {
  const svc = new DataExportService(ports());
  for (let i = 1; i <= 3; i++)
    svc.requestExport(member, req({ clientRequestKey: `req-${i}` }));
  code(() => svc.requestExport(member,
    req({ clientRequestKey: "req-4" })), "LIMIT_REACHED");
  code(() => svc.requestExport(member2, req({ scopes: [] })),
    "VALIDATION");
  code(() => svc.requestExport(member2,
    req({ scopes: ["profile", "profile"] })), "VALIDATION");
  code(() => svc.requestExport(member2, req({ scopes: ["everything"] })),
    "VALIDATION");
  code(() => svc.requestExport(member2, req({ format: "zip" })),
    "VALIDATION");
  code(() => svc.requestExport(member2, req({ subjectType: "all" })),
    "VALIDATION");
});

test("পথ-স্তরে দেহ থেকে ভূমিকা/grant বাড়ানো যায় না", async () => {
  const svc = new DataExportService(ports());
  const handle = createDataExportRoutes(svc);
  const res = await handle({ method: "GET",
    path: "/api/admin/platform/data-export/stats",
    actor: { tenantId: "school-1", actorId: "m-1", role: "member" },
    body: { role: "super_admin", staffGrant: true } });
  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, "FORBIDDEN");
  assert.ok(res.body.error.messages.bn.length > 0);
  assert.ok(res.body.error.messages.en.length > 0);
  assert.ok(!JSON.stringify(res.body).includes("school-2"));
});

test("ফেরত কপি বদলালে মূল রেকর্ড অক্ষত", async () => {
  const svc = new DataExportService(ports());
  const job = await readyJob(svc);
  const view = svc.getExport(member, job.exportId);
  view.status = "revoked"; view.scopes.push("orders");
  const again = svc.getExport(member, job.exportId);
  assert.equal(again.status, "ready");
  assert.deepEqual(again.scopes, ["profile"]);
});
