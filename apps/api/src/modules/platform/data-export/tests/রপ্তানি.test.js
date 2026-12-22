// ধাপ ৮৩৬–৮৪০ QA: মূল প্রবাহের পরীক্ষা, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DataExportService, EXPORT_ROLES, STAFF_ROLES,
  EXPORT_STATES, EXPORT_SCOPES, EXPORT_FORMATS } from "../service.js";
import { dataExportScreen } from "../screen.js";
import { createDataExportRoutes, DATA_EXPORT_ROUTES } from "../routes.js";

const admin = { tenantId: "school-1", actorId: "ta-1", role: "tenant_admin" };
const member = { tenantId: "school-1", actorId: "m-1", role: "member" };
const readonly = { tenantId: "school-1", actorId: "r-1", role: "readonly_member" };
const ops = { tenantId: "school-1", actorId: "ops-1", role: "ops_observer", staffGrant: true };
const superAdmin = { tenantId: "school-1", actorId: "sa-1", role: "super_admin", staffGrant: true };
const code = (fn, expected) => assert.throws(fn, (e) => e.code === expected);
const rejects = async (fn, expected) => assert.rejects(fn, (e) => e.code === expected);
const req = (over = {}) => ({ subjectType: "personal",
  scopes: ["profile", "content"], format: "json",
  clientRequestKey: "req-1", ...over });

function ports(records) {
  const stored = new Map(); const deleted = [];
  return { stored, deleted,
    collectorPort: async () => ({ records }),
    storagePort: {
      put: async ({ exportId, content }) => {
        stored.set(exportId, content);
        return { storageRef: `store:${exportId}`,
          sizeBytes: Buffer.byteLength(content, "utf8") };
      },
      delete: async ({ exportId }) => {
        deleted.push(exportId); stored.delete(exportId);
        return { deleted: true };
      },
    },
    deliveryPort: async ({ exportId }) => ({
      downloadUrl: `https://files.example.test/${exportId}/once`,
      deliveryRef: `delivery:${exportId}` }),
  };
}
const ownRecords = [
  { scope: "profile", tenantId: "school-1", ownerId: "m-1",
    fields: { name: "মিদুল", email: "midul@example.test",
      passwordHash: "hash-value", apiKey: "key-value",
      phone: "01000000000" } },
  { scope: "content", tenantId: "school-1", ownerId: "m-1",
    fields: { title: "আমার লেখা", nested: { token: "t", ok: 1 } } },
  // অন্যের ও অন্য ভাড়াটের রেকর্ড ঢুকবে না।
  { scope: "profile", tenantId: "school-1", ownerId: "m-2",
    fields: { name: "অন্য কেউ" } },
  { scope: "profile", tenantId: "school-2", ownerId: "m-1",
    fields: { name: "অন্য ভাড়াটে" } },
  { scope: "orders", tenantId: "school-1", ownerId: "m-1",
    fields: { total: 5 } },
];

test("গণনা বাঁধা: ভূমিকা ৫, কর্মী ২, অবস্থা ৮, পরিধি ৫, আকার ২, পথ ১০", () => {
  assert.equal(EXPORT_ROLES.length, 5);
  assert.deepEqual([...STAFF_ROLES], ["ops_observer", "super_admin"]);
  assert.equal(EXPORT_STATES.length, 8);
  assert.equal(EXPORT_SCOPES.length, 5);
  assert.deepEqual([...EXPORT_FORMATS], ["json", "csv"]);
  assert.equal(DATA_EXPORT_ROUTES.length, 10);
  assert.equal(new Set(DATA_EXPORT_ROUTES).size, 10);
});

test("পুরো প্রবাহ: অনুরোধ, পেছনে ফাইল, একক-ব্যবহারের নামানো", async () => {
  const p = ports(ownRecords);
  const svc = new DataExportService(p);
  const job = svc.requestExport(member, req());
  assert.equal(job.status, "pending");
  assert.equal(job.downloadAvailable, false);
  const ready = await svc.processExport(member, job.exportId, {});
  assert.equal(ready.status, "ready");
  assert.equal(ready.recordCount, 2);
  assert.equal(ready.excludedOtherRecordCount, 3);
  assert.equal(ready.sensitiveFieldCount, 5);
  assert.equal(ready.downloadAvailable, true);
  const content = p.stored.get(job.exportId);
  assert.ok(!content.includes("hash-value"));
  assert.ok(!content.includes("key-value"));
  assert.ok(!content.includes("midul@example.test"));
  assert.ok(!content.includes("অন্য কেউ"));
  assert.ok(!content.includes("অন্য ভাড়াটে"));
  assert.ok(content.includes("মিদুল"));
  assert.ok(content.includes("m***") || content.includes("ম***")
    || content.includes("***"));
  const dl = await svc.downloadExport(member, job.exportId);
  assert.ok(dl.downloadUrl.startsWith("https://"));
  assert.equal(dl.singleUse, true);
  assert.equal(dl.recordCount, 2);
  await rejects(() => svc.downloadExport(member, job.exportId),
    "LINK_ALREADY_ISSUED");
});

test("পোর্ট অসংযুক্ত: সৎ pending, নামানো 503, ভুয়া লিংক নয়", async () => {
  const svc = new DataExportService();
  const job = svc.requestExport(member, req());
  assert.equal(job.status, "pending");
  assert.equal(job.pendingReason, "collector_and_storage_unbound");
  assert.equal(job.collectorBound, false);
  const after = await svc.processExport(member, job.exportId, {});
  assert.equal(after.status, "pending");
  assert.equal(after.recordCount, null);
  await assert.rejects(() => svc.downloadExport(member, job.exportId),
    (e) => e.code === "EXPORT_NOT_READY" && e.status === 503);
});

test("বিতরণ পোর্ট অসংযুক্ত: ফাইল প্রস্তুত তবু নামানো 503", async () => {
  const p = ports(ownRecords);
  const svc = new DataExportService({ collectorPort: p.collectorPort,
    storagePort: p.storagePort });
  const job = svc.requestExport(member, req());
  const ready = await svc.processExport(member, job.exportId, {});
  assert.equal(ready.status, "ready");
  assert.equal(ready.downloadAvailable, false);
  await assert.rejects(() => svc.downloadExport(member, job.exportId),
    (e) => e.code === "DELIVERY_UNBOUND" && e.status === 503);
  assert.equal(svc.getExport(member, job.exportId).status, "ready");
});

test("খালি তথ্যের রপ্তানি: ০ রেকর্ডের সৎ ফাইল প্রস্তুত হয়", async () => {
  const p = ports([]);
  const svc = new DataExportService(p);
  const job = svc.requestExport(readonly, req());
  const ready = await svc.processExport(readonly, job.exportId, {});
  assert.equal(ready.status, "ready");
  assert.equal(ready.recordCount, 0);
  const dl = await svc.downloadExport(readonly, job.exportId);
  assert.equal(dl.recordCount, 0);
});

test("ভাড়াটে রপ্তানি শুধু ভাড়াটে-অ্যাডমিনের, নিজ ভাড়াটের তথ্য", async () => {
  const p = ports([
    { scope: "orders", tenantId: "school-1", ownerId: "m-9",
      fields: { total: 10 } },
    { scope: "orders", tenantId: "school-2", ownerId: "m-9",
      fields: { total: 99 } },
  ]);
  const svc = new DataExportService(p);
  code(() => svc.requestExport(member,
    req({ subjectType: "tenant", scopes: ["orders"] })), "FORBIDDEN");
  code(() => svc.requestExport(readonly,
    req({ subjectType: "tenant", scopes: ["orders"] })), "FORBIDDEN");
  const job = svc.requestExport(admin,
    req({ subjectType: "tenant", scopes: ["orders"] }));
  const ready = await svc.processExport(admin, job.exportId, {});
  assert.equal(ready.recordCount, 1);
  assert.equal(ready.excludedOtherRecordCount, 1);
  assert.ok(!p.stored.get(job.exportId).includes("99"));
});

test("CSV আকার ও সূত্র-ইনজেকশন নিরপেক্ষ", async () => {
  const p = ports([{ scope: "content", tenantId: "school-1",
    ownerId: "m-1", fields: { title: "=SUM(A1:A2)", note: 'a,"b"' } }]);
  const svc = new DataExportService(p);
  const job = svc.requestExport(member,
    req({ scopes: ["content"], format: "csv" }));
  await svc.processExport(member, job.exportId, {});
  const content = p.stored.get(job.exportId);
  assert.ok(content.includes("'=SUM(A1:A2)"));
  assert.ok(content.includes('"a,""b"""'));
});

test("দ্বৈত অনুরোধে একই ফল, ভিন্ন বিবরণে সংঘর্ষ", async () => {
  const svc = new DataExportService(ports(ownRecords));
  const first = svc.requestExport(member, req());
  const again = svc.requestExport(member, req());
  assert.equal(again.exportId, first.exportId);
  assert.equal(again.alreadyRequested, true);
  code(() => svc.requestExport(member, req({ format: "csv" })),
    "EXPORT_CONFLICT");
  assert.equal(svc.listExports(member).total, 1);
});

test("মাঝপথে ব্যর্থতা: অর্ধেক ফাইল প্রস্তুত নয়, আবার চেষ্টা চলে", async () => {
  const p = ports(ownRecords);
  let calls = 0;
  const svc = new DataExportService({ ...p,
    collectorPort: async () => {
      calls++;
      if (calls === 1) throw new Error("down");
      return { records: ownRecords };
    } });
  const job = svc.requestExport(member, req());
  const failed = await svc.processExport(member, job.exportId, {});
  assert.equal(failed.status, "failed");
  assert.equal(failed.recordCount, null);
  await rejects(() => svc.downloadExport(member, job.exportId),
    "EXPORT_NOT_READY");
  const ready = await svc.processExport(member, job.exportId, {});
  assert.equal(ready.status, "ready");
  assert.equal(ready.attempts, 2);
});

test("মেয়াদ শেষে নামানো বন্ধ ও ফাইল মোছা প্রমাণিত", async () => {
  const p = ports(ownRecords);
  let tick = 1000;
  const svc = new DataExportService({ ...p, clock: () => tick,
    expiryWindowTicks: 100 });
  const job = svc.requestExport(member, req());
  await svc.processExport(member, job.exportId, {});
  tick = 2000;
  await assert.rejects(() => svc.downloadExport(member, job.exportId),
    (e) => e.code === "EXPORT_EXPIRED" && e.status === 410);
  const swept = await svc.expireDue();
  assert.equal(swept.deletionPending, 0);
  assert.deepEqual(p.deleted, [job.exportId]);
  assert.equal(svc.getExport(member, job.exportId).deletionState,
    "confirmed");
});

test("প্রত্যাহারে নামানো বন্ধ; মোছা অপ্রমাণিত হলে সৎ অবস্থা", async () => {
  const p = ports(ownRecords);
  const svc = new DataExportService(p);
  const job = svc.requestExport(member, req());
  await svc.processExport(member, job.exportId, {});
  const revoked = await svc.revokeExport(member, job.exportId, {});
  assert.equal(revoked.status, "revoked");
  assert.equal(revoked.deletionState, "confirmed");
  await rejects(() => svc.downloadExport(member, job.exportId),
    "EXPORT_NOT_READY");

  const p2 = ports(ownRecords);
  const svc2 = new DataExportService({ ...p2, storagePort: {
    put: p2.storagePort.put,
    delete: async () => ({ deleted: false }) } });
  const job2 = svc2.requestExport(member, req());
  await svc2.processExport(member, job2.exportId, {});
  const pending = await svc2.revokeExport(member, job2.exportId, {});
  assert.equal(pending.status, "deletion_pending");
  assert.equal(pending.deletionState, "pending");
  await rejects(() => svc2.downloadExport(member, job2.exportId),
    "EXPORT_NOT_READY");
});

test("কিল-সুইচ: নতুন রপ্তানি ও নামানো বন্ধ, প্রত্যাহার চলে", async () => {
  const p = ports(ownRecords);
  let enabled = true;
  const svc = new DataExportService({ ...p,
    killSwitch: { isEnabled: () => enabled } });
  const job = svc.requestExport(member, req());
  await svc.processExport(member, job.exportId, {});
  enabled = false;
  code(() => svc.requestExport(member,
    req({ clientRequestKey: "req-2" })), "MODULE_DISABLED");
  await rejects(() => svc.downloadExport(member, job.exportId),
    "MODULE_DISABLED");
  const revoked = await svc.revokeExport(member, job.exportId, {});
  assert.equal(revoked.status, "revoked");
});

test("পর্দা: একটিমাত্র ভাষা-বদল, মোবাইল-প্রথম, সৎ pending দুই ভাষায়", () => {
  const svc = new DataExportService();
  svc.requestExport(member, req());
  const bn = dataExportScreen(svc.screenData(member), "bn");
  const en = dataExportScreen(svc.screenData(member), "en");
  assert.equal(bn.languageToggle.count, 1);
  assert.equal(bn.layout, "mobile_first_cards");
  assert.equal(bn.minTouchTargetPx, 44);
  assert.equal(bn.live, false);
  assert.equal(bn.auditChain, false);
  assert.ok(bn.portLabel.length > 0);
  assert.ok(en.portLabel.length > 0);
  assert.notEqual(bn.headline, en.headline);
  assert.equal(bn.exportCards[0].downloadAvailable, false);
  assert.equal(bn.exportCards[0].downloadLabel, null);
  assert.equal(bn.subjectOptions.length, 1);
  const adminScreen = dataExportScreen(svc.screenData(admin), "bn");
  assert.equal(adminScreen.subjectOptions.length, 2);
  const empty = dataExportScreen(
    new DataExportService().screenData(member), "bn");
  assert.equal(empty.state, "empty");
  assert.ok(empty.emptyLabel.length > 0);
});

test("পথ-কারখানা HTTP আকারে পুরো প্রবাহ ও ত্রুটি দুই ভাষায়", async () => {
  const svc = new DataExportService(ports(ownRecords));
  const handle = createDataExportRoutes(svc);
  const created = await handle({ method: "POST",
    path: "/api/platform/data-export/jobs", actor: member, body: req() });
  assert.equal(created.status, 202);
  const id = created.body.exportId;
  const processed = await handle({ method: "POST",
    path: `/api/platform/data-export/jobs/${id}/process`,
    actor: member, body: {} });
  assert.equal(processed.body.status, "ready");
  const dl = await handle({ method: "GET",
    path: `/api/platform/data-export/jobs/${id}/download`,
    actor: member });
  assert.equal(dl.status, 200);
  assert.ok(dl.body.downloadUrl.startsWith("https://"));
  const screen = await handle({ method: "GET",
    path: "/api/platform/data-export/screen", actor: member,
    query: { locale: "en" } });
  assert.equal(screen.body.screen.languageToggle.count, 1);
  const wrong = await handle({ method: "PUT",
    path: "/api/platform/data-export/jobs", actor: member });
  assert.equal(wrong.status, 405);
  const unknown = await handle({ method: "GET",
    path: "/api/other", actor: member });
  assert.equal(unknown.status, 404);
  assert.ok(unknown.body.error.messages.bn.length > 0);
  assert.ok(unknown.body.error.messages.en.length > 0);
});

test("মাইগ্রেশন: ৫ টেবিলে বাধ্যতামূলক RLS, down, তারিখ/সময় কলাম নেই", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_data_export.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_data_export.down.sql", import.meta.url), "utf8");
  for (const t of ["data_export_jobs", "data_export_scopes",
    "data_export_files", "data_export_downloads", "data_export_audit"]) {
    assert.ok(sql.includes(`CREATE TABLE ${t}`), t);
    assert.ok(sql.includes(`ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY`), t);
    assert.ok(sql.includes(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`), t);
    assert.ok(down.includes(`DROP TABLE IF EXISTS ${t}`), t);
  }
  assert.ok(!/\b(timestamp|timestamptz|date|time)\b/i.test(
    sql.replace(/--[^\n]*/g, "")));
  assert.ok(!sql.includes("download_url"));
  assert.ok(sql.includes("subject_id = requested_by"));
  assert.ok(sql.includes("NOT applied to any live database"));
});

test("পরিসংখ্যানে গ্রাহক ০, আয় ০, পাইলট ০; অডিটে লিংক/সূত্র নেই", async () => {
  const svc = new DataExportService(ports(ownRecords));
  const job = svc.requestExport(member, req());
  await svc.processExport(member, job.exportId, {});
  await svc.downloadExport(member, job.exportId);
  const stats = svc.stats(ops);
  assert.equal(stats.customers, 0);
  assert.equal(stats.revenue, 0);
  assert.equal(stats.pilot, 0);
  assert.equal(stats.auditChain, false);
  assert.equal(stats.exports, 1);
  const audit = svc.auditTrail(superAdmin);
  const text = JSON.stringify(audit);
  assert.ok(!text.includes("files.example.test"));
  assert.ok(!text.includes("store:"));
  assert.ok(!text.includes("hash-value"));
});
