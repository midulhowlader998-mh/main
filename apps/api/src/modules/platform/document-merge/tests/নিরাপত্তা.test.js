// ধাপ ৮৫০ Security: আক্রমণ-পরীক্ষা, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { DocumentMergeService } from "../service.js";
import { createDocumentMergeRoutes } from "../routes.js";

const admin = { tenantId: "school-1", actorId: "ta-1", role: "tenant_admin" };
const admin2 = { tenantId: "school-1", actorId: "ta-2", role: "tenant_admin" };
const member = { tenantId: "school-1", actorId: "m-1", role: "member" };
const member2 = { tenantId: "school-1", actorId: "m-2", role: "member" };
const readonly = { tenantId: "school-1", actorId: "r-1", role: "readonly_member" };
const ops = { tenantId: "school-1", actorId: "ops-1", role: "ops_observer", staffGrant: true };
const superAdmin = { tenantId: "school-1", actorId: "sa-1", role: "super_admin", staffGrant: true };
const otherTenant = { tenantId: "school-2", actorId: "ta-9", role: "tenant_admin" };
const code = (fn, expected) => assert.throws(fn, (e) => e.code === expected);
const rejects = async (fn, expected) => assert.rejects(fn, (e) => e.code === expected);
const tplBody = "প্রিয় {{name}}, কোর্স {{course}}।";
const records = [{ tenantId: "school-1", ownerId: "m-1",
  fields: { name: "মিদুল", course: "গণিত" } }];

function ports() {
  const stored = new Map();
  return { stored,
    dataPort: async () => ({ records }),
    renderPort: async ({ mergedContent }) => ({ content: mergedContent,
      sizeBytes: Buffer.byteLength(mergedContent, "utf8") }),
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
        stored.delete(jobId); return { deleted: true };
      },
    } };
}
function setup(extra = {}) {
  const p = ports();
  const svc = new DocumentMergeService({ ...p, ...extra });
  const tpl = svc.createTemplate(member,
    { name: "সনদ", subjectType: "personal", body: tplBody });
  return { p, svc, tpl };
}
const req = (tpl, over = {}) => ({ templateId: tpl.templateId,
  subjectType: "personal", format: "txt",
  clientRequestKey: "req-1", ...over });

test("ছাঁচে স্ক্রিপ্ট, বাইরের লিংক ও অনিরাপদ অংশ প্রত্যাখ্যান", () => {
  const svc = new DocumentMergeService();
  const bad = [
    "{{name}}<script>alert(1)</script>",
    "{{name}}<img src=x onerror=alert(1)>",
    "{{name}}<a href=\"https://evil.example\">x</a>",
    "{{name}} https://evil.example/x",
    "{{name}} www.evil.example",
    "{{name}}<iframe src=\"//evil.example\"></iframe>",
    "{{name}}<p onclick=\"x()\">y</p>",
    "{{name}}<a href=\"javascript:alert(1)\">x</a>",
    "{{name}}<style>@import 'evil.css';</style>",
    "{{name}}<form action=\"/x\"></form>",
    "{{name}}<!-- মন্তব্য -->",
    "{{password}}",
    "{{api_token}}",
  ];
  for (const body of bad)
    code(() => svc.createTemplate(member,
      { name: "খারাপ", subjectType: "personal", body }),
      "TEMPLATE_UNSAFE");
  code(() => svc.createTemplate(member,
    { name: "ভাঙা", subjectType: "personal", body: "{{name}" }),
    "VALIDATION");
  code(() => svc.createTemplate(member,
    { name: "খালি", subjectType: "personal", body: "স্থানধারক নেই" }),
    "VALIDATION");
});

test("দেহে নিষিদ্ধ ক্ষেত্র ঢোকানো যায় না", () => {
  const { svc, tpl } = setup();
  for (const f of ["tenantId", "actorId", "role", "staffGrant",
    "status", "subjectId", "ownerId", "requestedBy", "downloadUrl",
    "storageRef", "contentHash", "recordCount", "auditChain",
    "killSwitch", "renderBound", "records", "values", "fields"])
    code(() => svc.requestMerge(member, req(tpl, { [f]: "x" })),
      "FORBIDDEN_FIELD");
  code(() => svc.createTemplate(member,
    { name: "x", subjectType: "personal", body: tplBody,
      createdBy: "m-2" }), "FORBIDDEN_FIELD");
});

test("grant ছাড়া বা ভুল grant-এ কর্মী ক্ষমতা denied", async () => {
  const { svc, tpl } = setup();
  const job = svc.requestMerge(member, req(tpl));
  for (const actor of [
    { tenantId: "school-1", actorId: "o-1", role: "ops_observer" },
    { tenantId: "school-1", actorId: "s-1", role: "super_admin" },
    { tenantId: "school-1", actorId: "s-2", role: "super_admin",
      staffGrant: "true" },
    { tenantId: "school-1", actorId: "m-9", role: "member",
      staffGrant: true },
  ]) {
    code(() => svc.stats(actor), "FORBIDDEN");
    code(() => svc.auditTrail(actor), "FORBIDDEN");
  }
  // কর্মী ভূমিকায় grant না থাকলে প্রত্যাহারেও স্পষ্ট denied;
  // সদস্যের গায়ে grant থাকলেও অন্যের ব্যক্তিগত নথি NOT_FOUND।
  for (const actor of [
    { tenantId: "school-1", actorId: "o-1", role: "ops_observer" },
    { tenantId: "school-1", actorId: "s-1", role: "super_admin" },
    { tenantId: "school-1", actorId: "s-2", role: "super_admin",
      staffGrant: "true" },
  ])
    await rejects(() => svc.revokeMerge(actor, job.jobId,
      { reason: "কারণ লেখা" }), "FORBIDDEN");
  await rejects(() => svc.revokeMerge(
    { tenantId: "school-1", actorId: "m-9", role: "member",
      staffGrant: true }, job.jobId, { reason: "কারণ লেখা" }),
    "NOT_FOUND");
  code(() => svc.stats({ tenantId: "school-1", actorId: "x-1",
    role: "root" }), "FORBIDDEN");
});

test("কর্মীরা ছাঁচ/নথি বানাতে বা নামাতে পারেন না", async () => {
  const { svc, tpl } = setup();
  for (const actor of [ops, superAdmin]) {
    code(() => svc.createTemplate(actor,
      { name: "x", subjectType: "personal", body: tplBody }),
      "FORBIDDEN");
    code(() => svc.requestMerge(actor, req(tpl)), "FORBIDDEN");
  }
  const job = svc.requestMerge(member, req(tpl));
  await svc.processMerge(member, job.jobId, {});
  await rejects(() => svc.downloadMerge(superAdmin, job.jobId),
    "NOT_FOUND");
  await rejects(() => svc.processMerge(superAdmin, job.jobId, {}),
    "FORBIDDEN");
  // কারণসহ প্রত্যাহারই কর্মীর কাজ।
  await rejects(() => svc.revokeMerge(superAdmin, job.jobId, {}),
    "REASON_REQUIRED");
  const revoked = await svc.revokeMerge(superAdmin, job.jobId,
    { reason: "ঝুঁকিপূর্ণ নথি" });
  assert.equal(revoked.status, "revoked");
});

test("শুধু-পড়া সদস্য দেখতে পারেন, বানাতে পারেন না", () => {
  const { svc, tpl } = setup();
  const tenantTpl = svc.createTemplate(admin,
    { name: "প্রতিষ্ঠান", subjectType: "tenant", body: tplBody });
  assert.equal(svc.getTemplate(readonly, tenantTpl.templateId).name,
    "প্রতিষ্ঠান");
  code(() => svc.createTemplate(readonly,
    { name: "x", subjectType: "personal", body: tplBody }), "FORBIDDEN");
  code(() => svc.requestMerge(readonly, req(tenantTpl)), "FORBIDDEN");
  code(() => svc.getTemplate(readonly, tpl.templateId), "NOT_FOUND");
});

test("অন্য ভাড়াটের ছাঁচ ও নথি সব পথে NOT_FOUND", async () => {
  const { svc, tpl } = setup();
  const job = svc.requestMerge(member, req(tpl));
  await svc.processMerge(member, job.jobId, {});
  code(() => svc.getTemplate(otherTenant, tpl.templateId), "NOT_FOUND");
  code(() => svc.getMerge(otherTenant, job.jobId), "NOT_FOUND");
  code(() => svc.requestMerge(otherTenant, req(tpl)), "NOT_FOUND");
  await rejects(() => svc.processMerge(otherTenant, job.jobId, {}),
    "NOT_FOUND");
  await rejects(() => svc.downloadMerge(otherTenant, job.jobId),
    "NOT_FOUND");
  await rejects(() => svc.revokeMerge(otherTenant, job.jobId,
    { reason: "কারণ লেখা" }), "NOT_FOUND");
  assert.equal(svc.listTemplates(otherTenant).total, 0);
  assert.equal(svc.listMerges(otherTenant).total, 0);
});

test("একই ভাড়াটের অন্য সদস্যের ব্যক্তিগত ছাঁচ/নথি NOT_FOUND", async () => {
  const { svc, tpl } = setup();
  const job = svc.requestMerge(member, req(tpl));
  await svc.processMerge(member, job.jobId, {});
  code(() => svc.getTemplate(member2, tpl.templateId), "NOT_FOUND");
  code(() => svc.getMerge(member2, job.jobId), "NOT_FOUND");
  await rejects(() => svc.downloadMerge(member2, job.jobId),
    "NOT_FOUND");
  assert.equal(svc.listMerges(member2).total, 0);
});

test("ভাড়াটে নথি অন্য অ্যাডমিন দেখলেও নামানো শুধু অনুরোধকারীর", async () => {
  const p = ports();
  const svc = new DocumentMergeService(p);
  const tpl = svc.createTemplate(admin,
    { name: "প্রতিষ্ঠান", subjectType: "tenant", body: tplBody });
  const job = svc.requestMerge(admin,
    req(tpl, { subjectType: "tenant" }));
  await svc.processMerge(admin, job.jobId, {});
  assert.equal(svc.getMerge(admin2, job.jobId).status, "ready");
  await rejects(() => svc.downloadMerge(admin2, job.jobId),
    "NOT_FOUND");
  await rejects(() => svc.processMerge(admin2, job.jobId, {}),
    "FORBIDDEN");
});

test("গোপন-আকারের মান থাকলে রেকর্ড অসম্পূর্ণ, নথিতে নয়", async () => {
  const p = ports();
  const svc = new DocumentMergeService({ ...p,
    dataPort: async () => ({ records: [
      { tenantId: "school-1", ownerId: "m-1",
        fields: { name: "token=abc123", course: "গণিত" } },
      { tenantId: "school-1", ownerId: "m-1",
        fields: { name: "মিদুল", course: "গণিত",
          sessionSecret: "s-1" } },
    ] }) });
  const tpl = svc.createTemplate(member,
    { name: "সনদ", subjectType: "personal", body: tplBody });
  const job = svc.requestMerge(member, req(tpl));
  const ready = await svc.processMerge(member, job.jobId, {});
  assert.equal(ready.recordCount, 1);
  assert.equal(ready.incompleteRecordCount, 1);
  assert.equal(ready.sensitiveFieldCount, 1);
  const dl = await svc.downloadMerge(member, job.jobId);
  assert.ok(!dl.content.includes("abc123"));
  assert.ok(!dl.content.includes("s-1"));
});

test("render বা সংরক্ষণের অমিলে প্রস্তুত দাবি নয়", async () => {
  const p1 = ports();
  const svc1 = new DocumentMergeService({ ...p1,
    renderPort: async () => ({ content: "x", sizeBytes: 999 }) });
  const tpl1 = svc1.createTemplate(member,
    { name: "সনদ", subjectType: "personal", body: tplBody });
  const job1 = svc1.requestMerge(member, req(tpl1));
  assert.equal((await svc1.processMerge(member, job1.jobId, {})).status,
    "failed");
  assert.equal(p1.stored.size, 0);

  const p2 = ports();
  const deleted = [];
  const svc2 = new DocumentMergeService({ ...p2,
    storagePort: { ...p2.storagePort,
      put: async ({ jobId, content }) => {
        p2.stored.set(jobId, content);
        return { storageRef: `store:${jobId}`, sizeBytes: 1 };
      },
      delete: async ({ jobId }) => {
        deleted.push(jobId); p2.stored.delete(jobId);
        return { deleted: true };
      } } });
  const tpl2 = svc2.createTemplate(member,
    { name: "সনদ", subjectType: "personal", body: tplBody });
  const job2 = svc2.requestMerge(member, req(tpl2));
  assert.equal((await svc2.processMerge(member, job2.jobId, {})).status,
    "failed");
  assert.deepEqual(deleted, [job2.jobId]);
  assert.equal(p2.stored.size, 0);
});

test("সংরক্ষিত নথি বদলে গেলে হ্যাশ অমিলে নামানো ৫০৩", async () => {
  const { p, svc, tpl } = setup();
  const job = svc.requestMerge(member, req(tpl));
  await svc.processMerge(member, job.jobId, {});
  const original = p.stored.get(job.jobId);
  p.stored.set(job.jobId, "X".repeat(original.length));
  await rejects(() => svc.downloadMerge(member, job.jobId),
    "DOWNLOAD_FAILED");
  assert.equal(svc.getMerge(member, job.jobId).downloadCount, 0);
});

test("সীমা ও কঠোর যাচাই: সক্রিয় কাজ, রেকর্ড, আকার, চেষ্টা", async () => {
  const { svc, tpl } = setup({ maxActivePerRequester: 1 });
  svc.requestMerge(member, req(tpl));
  code(() => svc.requestMerge(member,
    req(tpl, { clientRequestKey: "req-2" })), "LIMIT_REACHED");
  code(() => svc.requestMerge(member, req(tpl, { format: "docx" })),
    "VALIDATION");
  code(() => svc.requestMerge(member,
    req(tpl, { clientRequestKey: "x" })), "VALIDATION");

  const p = ports();
  const svc2 = new DocumentMergeService({ ...p, maxRecords: 1,
    dataPort: async () => ({ records: [records[0], records[0]] }) });
  const tpl2 = svc2.createTemplate(member,
    { name: "সনদ", subjectType: "personal", body: tplBody });
  const job2 = svc2.requestMerge(member, req(tpl2));
  const done = await svc2.processMerge(member, job2.jobId, {});
  assert.equal(done.status, "failed");
  assert.equal(done.failureReason, "too_many_records");
});

test("পথ-স্তরে দাবি ঢোকানো ও ফেরত কপি বদলানো মূলকে ছোঁয় না", async () => {
  const { svc, tpl } = setup();
  const handle = createDocumentMergeRoutes(svc);
  const forged = await handle({ method: "POST",
    path: "/api/platform/document-merge/jobs", actor: member,
    body: req(tpl, { role: "super_admin", staffGrant: true }) });
  assert.equal(forged.status, 400);
  assert.equal(forged.body.error.code, "FORBIDDEN_FIELD");
  const view = svc.getTemplate(member, tpl.templateId);
  view.fields.push("password");
  view.body = "<script>x</script>";
  const again = svc.getTemplate(member, tpl.templateId);
  assert.deepEqual(again.fields, ["name", "course"]);
  assert.equal(again.body, tplBody);
  const job = svc.requestMerge(member, req(tpl));
  await svc.processMerge(member, job.jobId, {});
  const jobView = svc.getMerge(member, job.jobId);
  jobView.status = "revoked";
  assert.equal(svc.getMerge(member, job.jobId).status, "ready");
});
