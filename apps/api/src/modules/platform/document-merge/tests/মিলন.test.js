// ধাপ ৮৪৬–৮৫০ QA: মূল প্রবাহের পরীক্ষা, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DocumentMergeService, MERGE_ROLES, STAFF_ROLES,
  MERGE_STATES, MERGE_FORMATS, TEMPLATE_STATES }
  from "../service.js";
import { documentMergeScreen } from "../screen.js";
import { createDocumentMergeRoutes, DOCUMENT_MERGE_ROUTES }
  from "../routes.js";

const admin = { tenantId: "school-1", actorId: "ta-1", role: "tenant_admin" };
const member = { tenantId: "school-1", actorId: "m-1", role: "member" };
const readonly = { tenantId: "school-1", actorId: "r-1", role: "readonly_member" };
const ops = { tenantId: "school-1", actorId: "ops-1", role: "ops_observer", staffGrant: true };
const superAdmin = { tenantId: "school-1", actorId: "sa-1", role: "super_admin", staffGrant: true };
const code = (fn, expected) => assert.throws(fn, (e) => e.code === expected);
const rejects = async (fn, expected) => assert.rejects(fn, (e) => e.code === expected);

function ports(records) {
  const stored = new Map(); const deleted = [];
  return { stored, deleted,
    dataPort: async () => ({ records }),
    renderPort: async ({ mergedContent, format }) => {
      const content = format === "pdf"
        ? `%PDF-FAKE\n${mergedContent}` : mergedContent;
      return { content, sizeBytes: Buffer.byteLength(content, "utf8") };
    },
    storagePort: {
      put: async ({ jobId, content }) => {
        stored.set(jobId, content);
        return { storageRef: `store:${jobId}`,
          sizeBytes: Buffer.byteLength(content, "utf8") };
      },
      get: async ({ jobId }) => {
        const content = stored.get(jobId);
        return { content,
          sizeBytes: Buffer.byteLength(content, "utf8") };
      },
      delete: async ({ jobId }) => {
        deleted.push(jobId); stored.delete(jobId);
        return { deleted: true };
      },
    },
  };
}
const tplBody = "প্রিয় {{name}}, আপনার কোর্স {{course}} শেষ হয়েছে।";
const ownRecords = [
  { tenantId: "school-1", ownerId: "m-1",
    fields: { name: "মিদুল", course: "গণিত", password: "গোপন-১" } },
  { tenantId: "school-1", ownerId: "m-1",
    fields: { name: "মিদুল", course: "ইংরেজি", token: "গোপন-২" } },
  // অন্যের ও অন্য ভাড়াটের রেকর্ড মিলনে ঢুকবে না।
  { tenantId: "school-1", ownerId: "m-2",
    fields: { name: "অন্য কেউ", course: "বিজ্ঞান" } },
  { tenantId: "school-2", ownerId: "m-1",
    fields: { name: "অন্য ভাড়াটে", course: "বিজ্ঞান" } },
  // অসম্পূর্ণ নিজের রেকর্ড বাদ যাবে।
  { tenantId: "school-1", ownerId: "m-1", fields: { name: "মিদুল" } },
];
function setup(records = ownRecords, extra = {}) {
  const p = ports(records);
  const svc = new DocumentMergeService({ ...p, ...extra });
  const tpl = svc.createTemplate(member,
    { name: "সনদ", subjectType: "personal", body: tplBody });
  return { p, svc, tpl };
}
const req = (tpl, over = {}) => ({ templateId: tpl.templateId,
  subjectType: "personal", format: "txt",
  clientRequestKey: "req-1", ...over });

test("গণনা বাঁধা: ভূমিকা ৫, কর্মী ২, অবস্থা ৭, আকার ৩, ছাঁচ-অবস্থা ২, পথ ১৪", () => {
  assert.equal(MERGE_ROLES.length, 5);
  assert.deepEqual([...STAFF_ROLES], ["ops_observer", "super_admin"]);
  assert.equal(MERGE_STATES.length, 7);
  assert.deepEqual([...MERGE_FORMATS], ["txt", "html", "pdf"]);
  assert.equal(TEMPLATE_STATES.length, 2);
  assert.equal(DOCUMENT_MERGE_ROUTES.length, 14);
  assert.equal(new Set(DOCUMENT_MERGE_ROUTES).size, 14);
});

test("পুরো প্রবাহ: ছাঁচ, অনুরোধ, মিলন, হ্যাশ-যাচাই নামানো", async () => {
  const { svc, tpl } = setup();
  assert.deepEqual(tpl.fields, ["name", "course"]);
  const job = svc.requestMerge(member, req(tpl));
  assert.equal(job.status, "pending");
  assert.equal(job.downloadAvailable, false);
  const ready = await svc.processMerge(member, job.jobId, {});
  assert.equal(ready.status, "ready");
  assert.equal(ready.recordCount, 2);
  assert.equal(ready.excludedOtherRecordCount, 2);
  assert.equal(ready.incompleteRecordCount, 1);
  assert.equal(ready.sensitiveFieldCount, 2);
  assert.equal(ready.downloadAvailable, true);
  const dl = await svc.downloadMerge(member, job.jobId);
  assert.ok(dl.content.includes("প্রিয় মিদুল, আপনার কোর্স গণিত"));
  assert.ok(dl.content.includes("ইংরেজি"));
  assert.ok(!dl.content.includes("অন্য কেউ"));
  assert.ok(!dl.content.includes("অন্য ভাড়াটে"));
  assert.ok(!dl.content.includes("গোপন"));
  assert.equal(dl.downloadUrl, undefined);
  assert.equal(dl.auditChain, false);
});

test("পোর্ট অসংযুক্ত: সৎ pending, ভুয়া নথি বা লিংক নয়", async () => {
  const svc = new DocumentMergeService();
  const tpl = svc.createTemplate(member,
    { name: "সনদ", subjectType: "personal", body: tplBody });
  const job = svc.requestMerge(member, req(tpl));
  assert.equal(job.pendingReason,
    "data_and_render_and_storage_unbound");
  const still = await svc.processMerge(member, job.jobId, {});
  assert.equal(still.status, "pending");
  assert.equal(still.recordCount, null);
  await rejects(() => svc.downloadMerge(member, job.jobId),
    "DOCUMENT_NOT_READY");
});

test("শুধু render অসংযুক্ত থাকলেও pending, কারণ স্পষ্ট", async () => {
  const p = ports(ownRecords);
  const svc = new DocumentMergeService(
    { dataPort: p.dataPort, storagePort: p.storagePort });
  const tpl = svc.createTemplate(member,
    { name: "সনদ", subjectType: "personal", body: tplBody });
  const job = svc.requestMerge(member, req(tpl));
  assert.equal(job.pendingReason, "render_unbound");
  assert.equal((await svc.processMerge(member, job.jobId, {})).status,
    "pending");
  assert.equal(p.stored.size, 0);
});

test("প্রস্তুত নথির সংরক্ষণ খুলে গেলে নামানো ৫০৩, লিংক নয়", async () => {
  const { svc, tpl } = setup();
  const job = svc.requestMerge(member, req(tpl));
  await svc.processMerge(member, job.jobId, {});
  svc.storagePort = null;
  await rejects(() => svc.downloadMerge(member, job.jobId),
    "STORAGE_UNBOUND");
  assert.equal(svc.getMerge(member, job.jobId).downloadAvailable, false);
});

test("নিজের সম্পূর্ণ তথ্য না থাকলে সৎ ব্যর্থতা, ভুয়া নথি নয়", async () => {
  const { svc, tpl } = setup([
    { tenantId: "school-1", ownerId: "m-2",
      fields: { name: "অন্য", course: "গণিত" } },
  ]);
  const job = svc.requestMerge(member, req(tpl));
  const done = await svc.processMerge(member, job.jobId, {});
  assert.equal(done.status, "failed");
  assert.equal(done.failureReason, "no_own_records");
  assert.equal(done.excludedOtherRecordCount, 1);
  await rejects(() => svc.downloadMerge(member, job.jobId),
    "DOCUMENT_NOT_READY");
});

test("ভাড়াটে মিলন শুধু অ্যাডমিনের; অন্য ভাড়াটের তথ্য বাদ", async () => {
  const records = [
    { tenantId: "school-1", ownerId: "m-1",
      fields: { name: "ক", course: "গণিত" } },
    { tenantId: "school-1", ownerId: "m-2",
      fields: { name: "খ", course: "গণিত" } },
    { tenantId: "school-2", ownerId: "m-9",
      fields: { name: "গ", course: "গণিত" } },
  ];
  const p = ports(records);
  const svc = new DocumentMergeService(p);
  const tpl = svc.createTemplate(admin,
    { name: "প্রতিষ্ঠান সনদ", subjectType: "tenant", body: tplBody });
  code(() => svc.requestMerge(member,
    req(tpl, { subjectType: "tenant" })), "FORBIDDEN");
  const job = svc.requestMerge(admin, req(tpl, { subjectType: "tenant" }));
  const ready = await svc.processMerge(admin, job.jobId, {});
  assert.equal(ready.recordCount, 2);
  assert.equal(ready.excludedOtherRecordCount, 1);
  const dl = await svc.downloadMerge(admin, job.jobId);
  assert.ok(!dl.content.includes("প্রিয় গ,"));
});

test("html আকারে মান পালানো হয়, স্ক্রিপ্ট ঢোকে না", async () => {
  const { svc, tpl } = setup([
    { tenantId: "school-1", ownerId: "m-1",
      fields: { name: "<script>alert(1)</script>", course: "গণিত" } },
  ]);
  const job = svc.requestMerge(member, req(tpl, { format: "html" }));
  await svc.processMerge(member, job.jobId, {});
  const dl = await svc.downloadMerge(member, job.jobId);
  assert.ok(dl.content.includes("&lt;script&gt;"));
  assert.ok(!dl.content.includes("<script>"));
});

test("দ্বৈত অনুরোধে একই কাজ, ভিন্ন বিবরণে সংঘর্ষ", () => {
  const { svc, tpl } = setup();
  const a = svc.requestMerge(member, req(tpl));
  const b = svc.requestMerge(member, req(tpl));
  assert.equal(b.jobId, a.jobId);
  assert.equal(b.alreadyRequested, true);
  code(() => svc.requestMerge(member, req(tpl, { format: "pdf" })),
    "MERGE_CONFLICT");
});

test("সংরক্ষিত ছাঁচে নতুন কাজ নয়; আগের কাজ স্ন্যাপশটে চলে", async () => {
  const { svc, tpl } = setup();
  const job = svc.requestMerge(member, req(tpl));
  svc.archiveTemplate(member, tpl.templateId, {});
  code(() => svc.requestMerge(member,
    req(tpl, { clientRequestKey: "req-2" })), "TEMPLATE_ARCHIVED");
  const ready = await svc.processMerge(member, job.jobId, {});
  assert.equal(ready.status, "ready");
});

test("মাঝপথে ব্যর্থতায় অর্ধেক নথি নয়, আবার চেষ্টায় প্রস্তুত", async () => {
  const p = ports(ownRecords);
  let calls = 0;
  const svc = new DocumentMergeService({ ...p,
    dataPort: async () => {
      if (++calls === 1) throw new Error("down");
      return { records: ownRecords };
    } });
  const tpl = svc.createTemplate(member,
    { name: "সনদ", subjectType: "personal", body: tplBody });
  const job = svc.requestMerge(member, req(tpl));
  const failed = await svc.processMerge(member, job.jobId, {});
  assert.equal(failed.status, "failed");
  assert.equal(failed.downloadAvailable, false);
  const ready = await svc.processMerge(member, job.jobId, {});
  assert.equal(ready.status, "ready");
  assert.equal(ready.attempts, 2);
});

test("মেয়াদ শেষে নামানো ৪১০ ও ফাইল মোছা প্রমাণিত", async () => {
  let tick = 1000;
  const { p, svc, tpl } = setup(ownRecords,
    { clock: () => tick, expiryWindowTicks: 100 });
  const job = svc.requestMerge(member, req(tpl));
  await svc.processMerge(member, job.jobId, {});
  tick = 2000;
  await rejects(() => svc.downloadMerge(member, job.jobId),
    "DOCUMENT_EXPIRED");
  const swept = await svc.expireDue();
  assert.equal(swept.deletionPending, 0);
  assert.deepEqual(p.deleted, [job.jobId]);
  assert.equal(svc.getMerge(member, job.jobId).deletionState,
    "confirmed");
});

test("প্রত্যাহারে নামানো বন্ধ; মোছা অপ্রমাণিত হলে সৎ অবস্থা", async () => {
  const { svc, tpl } = setup();
  const job = svc.requestMerge(member, req(tpl));
  await svc.processMerge(member, job.jobId, {});
  svc.storagePort = { ...svc.storagePort,
    delete: async () => ({ deleted: false }) };
  const revoked = await svc.revokeMerge(member, job.jobId, {});
  assert.equal(revoked.status, "deletion_pending");
  await rejects(() => svc.downloadMerge(member, job.jobId),
    "DOCUMENT_NOT_READY");
});

test("কিল-সুইচ: নতুন ছাঁচ/নথি/নামানো বন্ধ, প্রত্যাহার চলে", async () => {
  let enabled = true;
  const { svc, tpl } = setup(ownRecords,
    { killSwitch: { isEnabled: () => enabled } });
  const job = svc.requestMerge(member, req(tpl));
  await svc.processMerge(member, job.jobId, {});
  enabled = false;
  code(() => svc.createTemplate(member,
    { name: "আরেক", subjectType: "personal", body: tplBody }),
    "MODULE_DISABLED");
  code(() => svc.requestMerge(member,
    req(tpl, { clientRequestKey: "req-9" })), "MODULE_DISABLED");
  await rejects(() => svc.downloadMerge(member, job.jobId),
    "MODULE_DISABLED");
  const revoked = await svc.revokeMerge(member, job.jobId, {});
  assert.equal(revoked.status, "revoked");
  const archived = svc.archiveTemplate(member, tpl.templateId, {});
  assert.equal(archived.status, "archived");
});

test("পর্দা: একটিমাত্র ভাষা-বদল, মোবাইল-প্রথম, দুই ভাষা, সৎ pending", () => {
  const svc = new DocumentMergeService();
  const tpl = svc.createTemplate(member,
    { name: "সনদ", subjectType: "personal", body: tplBody });
  svc.requestMerge(member, req(tpl));
  const bn = documentMergeScreen(svc.screenData(member), "bn");
  const en = documentMergeScreen(svc.screenData(member), "en");
  assert.equal(bn.languageToggle.count, 1);
  assert.equal(bn.layout, "mobile_first_cards");
  assert.equal(bn.minTouchTargetPx, 44);
  assert.equal(bn.headline, "নথি মিলন");
  assert.equal(en.headline, "Document merge");
  assert.ok(bn.portLabel.includes("সংযুক্ত নয়"));
  assert.ok(en.portLabel.includes("not fully connected"));
  assert.equal(bn.jobCards[0].downloadLabel, null);
  assert.equal(bn.auditChain, false);
  assert.equal(bn.live, false);
  const empty = documentMergeScreen(
    new DocumentMergeService().screenData(readonly), "bn");
  assert.equal(empty.state, "empty");
  assert.ok(empty.emptyLabel.length > 0);
  assert.equal(empty.subjectOptions.length, 1);
});

test("পথ-কারখানা HTTP আকারে পুরো প্রবাহ ও ত্রুটি-বার্তা", async () => {
  const p = ports(ownRecords);
  const svc = new DocumentMergeService(p);
  const handle = createDocumentMergeRoutes(svc);
  const created = await handle({ method: "POST",
    path: "/api/platform/document-merge/templates", actor: member,
    body: { name: "সনদ", subjectType: "personal", body: tplBody } });
  assert.equal(created.status, 201);
  const job = await handle({ method: "POST",
    path: "/api/platform/document-merge/jobs", actor: member,
    body: req(created.body) });
  assert.equal(job.status, 202);
  const done = await handle({ method: "POST",
    path: `/api/platform/document-merge/jobs/${job.body.jobId}/process`,
    actor: member, body: {} });
  assert.equal(done.body.status, "ready");
  const dl = await handle({ method: "GET",
    path: `/api/platform/document-merge/jobs/${job.body.jobId}/download`,
    actor: member });
  assert.equal(dl.status, 200);
  assert.ok(dl.body.content.includes("মিদুল"));
  const wrong = await handle({ method: "PUT",
    path: "/api/platform/document-merge/jobs", actor: member });
  assert.equal(wrong.status, 405);
  const unknown = await handle({ method: "GET",
    path: "/api/nowhere", actor: member });
  assert.equal(unknown.status, 404);
  assert.ok(unknown.body.error.messages.bn.length > 0);
  assert.ok(unknown.body.error.messages.en.length > 0);
});

test("মাইগ্রেশন: ৫ টেবিলে RLS ও down, তারিখ/সময় বা লিংক কলাম নেই", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_document_merge.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_document_merge.down.sql", import.meta.url),
    "utf8");
  for (const t of ["document_merge_templates",
    "document_merge_template_fields", "document_merge_jobs",
    "document_merge_files", "document_merge_audit"]) {
    assert.ok(sql.includes(`CREATE TABLE ${t}`), t);
    assert.ok(sql.includes(
      `ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY`), t);
    assert.ok(sql.includes(
      `ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`), t);
    assert.ok(down.includes(`DROP TABLE IF EXISTS ${t}`), t);
  }
  assert.ok(!/\b(timestamp|timestamptz|datetime|date|time)\b/i
    .test(sql.replace(/--.*$/gm, "")));
  assert.ok(!sql.includes("download_url"));
  assert.ok(sql.includes("subject_id = requested_by"));
  assert.ok(sql.includes("NOT applied to any live database"));
});

test("পরিসংখ্যানে ০/০/০ ও অডিটে দেহ/মান/সূত্র নেই", async () => {
  const { svc, tpl } = setup();
  const job = svc.requestMerge(member, req(tpl));
  await svc.processMerge(member, job.jobId, {});
  const stats = svc.stats(ops);
  assert.equal(stats.customers, 0);
  assert.equal(stats.revenue, 0);
  assert.equal(stats.pilot, 0);
  assert.equal(stats.auditChain, false);
  const audit = svc.auditTrail(superAdmin);
  const text = JSON.stringify(audit);
  assert.ok(!text.includes("প্রিয়"));
  assert.ok(!text.includes("মিদুল"));
  assert.ok(!text.includes("store:"));
  assert.equal(audit.auditChain, false);
});
