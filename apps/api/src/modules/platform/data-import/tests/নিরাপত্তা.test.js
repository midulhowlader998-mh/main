// ধাপ ৮৪৪–৮৪৫ Security: প্রান্তিক অবস্থা ও অনুমতির পরীক্ষা।
import test from "node:test";
import assert from "node:assert/strict";
import { DataImportService } from "../service.js";
import { createDataImportRoutes } from "../routes.js";

const admin = { tenantId: "school-1", actorId: "ta-1", role: "tenant_admin" };
const member = { tenantId: "school-1", actorId: "m-1", role: "member" };
const otherMember = { tenantId: "school-1", actorId: "m-2", role: "member" };
const otherTenant = { tenantId: "school-2", actorId: "ta-2", role: "tenant_admin" };
const readonly = { tenantId: "school-1", actorId: "r-1", role: "readonly_member" };
const ops = { tenantId: "school-1", actorId: "ops-1", role: "ops_observer", staffGrant: true };
const opsNoGrant = { tenantId: "school-1", actorId: "ops-1", role: "ops_observer" };
const superAdmin = { tenantId: "school-1", actorId: "sa-1", role: "super_admin", staffGrant: true };
const superNoGrant = { tenantId: "school-1", actorId: "sa-1", role: "super_admin" };
const code = (fn, expected) => assert.throws(fn, (e) => e.code === expected);
const rejects = async (fn, expected) =>
  assert.rejects(fn, (e) => e.code === expected);
const mapping = { id: "externalId", name: "name", email: "email" };
const req = (over = {}) => ({ subjectType: "personal",
  targetScope: "contacts", format: "csv", fileName: "contacts.csv",
  duplicatePolicy: "skip_duplicates", mapping,
  clientRequestKey: "req-1", ...over });
const cleanCsv = "id,name,email\nc-1,মিদুল,m@example.test\n";
function ports(content) {
  const written = [];
  return { written,
    sourcePort: async () => ({ content }),
    storagePort: {
      applyRows: async ({ rows }) => {
        written.push(...rows);
        return { results: rows.map((r) => ({
          rowNumber: r.rowNumber, written: true,
          ref: `ref-${r.rowNumber}` })) };
      },
      rollbackRows: async ({ refs }) =>
        ({ rolledBack: true, count: refs.length }),
      deleteSource: async () => ({ deleted: true }),
    } };
}
async function ready(svc, actor = member, body = req()) {
  const job = svc.createImport(actor, body);
  await svc.stageImport(actor, job.importId);
  svc.dryRun(actor, job.importId);
  return job.importId;
}

test("অন্য ভাড়াটের আমদানি সব পথে NOT_FOUND, তালিকায়ও নেই", async () => {
  const svc = new DataImportService(ports(cleanCsv));
  const id = await ready(svc);
  code(() => svc.getImport(otherTenant, id), "NOT_FOUND");
  code(() => svc.listErrors(otherTenant, id), "NOT_FOUND");
  await rejects(() => svc.commitImport(otherTenant, id), "NOT_FOUND");
  await rejects(() => svc.rollbackImport(otherTenant, id), "NOT_FOUND");
  assert.equal(svc.listImports(otherTenant).total, 0);
  const handle = createDataImportRoutes(svc);
  const res = await handle({ method: "GET",
    path: `/api/platform/data-import/jobs/${id}`, actor: otherTenant });
  assert.equal(res.status, 404);
});

test("অন্য সদস্যের ব্যক্তিগত আমদানি NOT_FOUND; ভাড়াটে-পরিধি অ্যাডমিনের", async () => {
  const svc = new DataImportService(ports(cleanCsv));
  const id = await ready(svc);
  code(() => svc.getImport(otherMember, id), "NOT_FOUND");
  await rejects(() => svc.commitImport(otherMember, id), "NOT_FOUND");
  code(() => svc.createImport(member,
    req({ subjectType: "tenant", clientRequestKey: "req-t" })),
    "FORBIDDEN");
  code(() => svc.createImport(member,
    req({ targetScope: "members", clientRequestKey: "req-m" })),
    "FORBIDDEN");
  const tenantId = await ready(svc, admin, req({
    subjectType: "tenant", targetScope: "members",
    clientRequestKey: "req-admin" }));
  assert.equal((await svc.commitImport(admin, tenantId)).status,
    "committed");
});

test("কর্মী grant বাঁধা নয় = denied; বাঁধা কর্মীও আমদানি/লেখা করেন না", async () => {
  const svc = new DataImportService(ports(cleanCsv));
  const id = await ready(svc);
  code(() => svc.stats(opsNoGrant), "FORBIDDEN");
  code(() => svc.auditTrail(superNoGrant), "FORBIDDEN");
  await rejects(() => svc.revokeImport(superNoGrant, id,
    { reason: "কারণ আছে" }), "FORBIDDEN");
  code(() => svc.createImport(ops, req({ clientRequestKey: "req-o" })),
    "FORBIDDEN");
  code(() => svc.createImport(superAdmin,
    req({ clientRequestKey: "req-s" })), "FORBIDDEN");
  await rejects(() => svc.commitImport(superAdmin, id), "FORBIDDEN");
  // বাঁধা কর্মী মেটাডেটা দেখেন, ভুলের প্রতিবেদন নয়।
  assert.equal(svc.getImport(ops, id).importId, id);
  code(() => svc.listErrors(ops, id), "NOT_FOUND");
  // super_admin কারণসহ প্রত্যাহার পারেন, কারণ ছাড়া নয়।
  await rejects(() => svc.revokeImport(superAdmin, id), "REASON_REQUIRED");
  assert.equal((await svc.revokeImport(superAdmin, id,
    { reason: "নিরাপত্তা কারণ" })).status, "revoked");
});

test("শুধু-পড়া সদস্য আমদানি করেন না", () => {
  const svc = new DataImportService(ports(cleanCsv));
  code(() => svc.createImport(readonly, req()), "FORBIDDEN");
  assert.equal(svc.listImports(readonly).total, 0);
});

test("দেহে ভাড়াটে/ভূমিকা/গণনা পাঠানো নিষেধ", () => {
  const svc = new DataImportService(ports(cleanCsv));
  for (const bad of [{ tenantId: "school-2" }, { role: "super_admin" },
    { staffGrant: true }, { writtenRows: 99 }, { content: cleanCsv },
    { subjectId: "m-2" }, { status: "committed" }])
    code(() => svc.createImport(member, req(bad)), "FORBIDDEN_FIELD");
});

test("সারিতে অন্য ভাড়াটে/ভূমিকা/গোপন ক্ষেত্র থাকলে সারি বাতিল, লেখা হয় না", async () => {
  const csv = "id,name,email,tenantId,role,password\n"
    + "c-1,মিদুল,m@example.test,school-2,super_admin,secret1\n"
    + "c-2,ফয়সাল,f@example.test,,,\n";
  const p = ports(csv);
  const svc = new DataImportService(p);
  const job = svc.createImport(member, req());
  await svc.stageImport(member, job.importId);
  const dry = svc.dryRun(member, job.importId);
  assert.deepEqual([dry.totalRows, dry.validRows, dry.errorRows],
    [2, 1, 1]);
  const codes = svc.listErrors(member, job.importId)
    .errors.map((e) => e.field).sort();
  assert.deepEqual(codes, ["password", "role", "tenantId"]);
  await svc.commitImport(member, job.importId,
    { acknowledgePartial: true });
  assert.equal(p.written.length, 1);
  assert.equal(JSON.stringify(p.written).includes("school-2"), false);
  assert.equal(JSON.stringify(p.written).includes("secret1"), false);
});

test("সূত্র-ইনজেকশন কোষ সারি-ভুল, নীরবে লেখা হয় না", async () => {
  const csv = "id,name,email\n"
    + 'c-1,"=HYPERLINK(""http://evil.test"")",m@example.test\n'
    + "c-2,+8801000000000,f@example.test\n"
    + "c-3,ঠিক নাম,t@example.test\n";
  const p = ports(csv);
  const svc = new DataImportService(p);
  const job = svc.createImport(member, req());
  await svc.stageImport(member, job.importId);
  const dry = svc.dryRun(member, job.importId);
  assert.deepEqual([dry.validRows, dry.errorRows], [1, 2]);
  assert.ok(svc.listErrors(member, job.importId).errors
    .every((e) => e.code === "formula_injection"));
  await svc.commitImport(member, job.importId,
    { acknowledgePartial: true });
  assert.equal(JSON.stringify(p.written).includes("HYPERLINK"), false);
});

test("ক্ষতিকর ফাইল বাতিল: নির্বাহযোগ্য, স্ক্রিপ্ট, শূন্য-বাইট, ভাঙা এনকোডিং", async () => {
  for (const [content, reason] of [
    ["MZ\u0090\u0000binary", "dangerous_file"],
    ["<script>alert(1)</script>", "dangerous_file"],
    ["#!/bin/sh\nrm -rf /", "dangerous_file"],
    ["id,name,email\nc-1,মিদুল\ufffd,m@example.test\n",
      "broken_encoding"],
    ["id,name,email\nc-1,মিদুল\u0000,m@example.test\n",
      "dangerous_file"],
  ]) {
    const svc = new DataImportService(ports(content));
    const job = svc.createImport(member, req());
    const staged = await svc.stageImport(member, job.importId);
    assert.equal(staged.status, "failed", reason);
    assert.equal(staged.failureReason, reason);
    code(() => svc.dryRun(member, job.importId), "INVALID_STATE");
  }
  // ভুল UTF-8 বাইটও বাতিল।
  const svc = new DataImportService(ports(
    new Uint8Array([0x69, 0x64, 0x0a, 0xff, 0xfe])));
  const job = svc.createImport(member, req());
  assert.equal((await svc.stageImport(member, job.importId))
    .failureReason, "invalid_encoding");
});

test("অতিবড় ফাইল ও অতিরিক্ত সারি সৎ ব্যর্থ, অর্ধেক লেখা নয়", async () => {
  const svc = new DataImportService(
    { ...ports(cleanCsv), maxFileBytes: 10 });
  const job = svc.createImport(member, req());
  assert.equal((await svc.stageImport(member, job.importId))
    .failureReason, "file_too_large");
  const many = "id,name,email\n" + Array.from({ length: 5 },
    (_, i) => `c-${i},নাম${i},u${i}@example.test`).join("\n") + "\n";
  const svc2 = new DataImportService({ ...ports(many), maxRows: 3 });
  const job2 = svc2.createImport(member, req());
  assert.equal((await svc2.stageImport(member, job2.importId))
    .failureReason, "too_many_rows");
});

test("ক্ষেত্র-মিলে নিষিদ্ধ লক্ষ্য বা বাধ্যতামূলক বাদ গেলে প্রত্যাখ্যান", () => {
  const svc = new DataImportService(ports(cleanCsv));
  code(() => svc.createImport(member, req({
    mapping: { id: "externalId", name: "role" } })), "VALIDATION");
  code(() => svc.createImport(member, req({
    mapping: { id: "externalId", email: "email" } })), "VALIDATION");
  code(() => svc.createImport(member, req({
    mapping: { tenantId: "externalId", name: "name" } })), "VALIDATION");
  code(() => svc.createImport(member, req({
    fileName: "../contacts.csv" })), "VALIDATION");
  code(() => svc.createImport(member, req({
    fileName: "contacts.exe" })), "VALIDATION");
});

test("JSON-এ __proto__ ও বস্তু-মান সারি বাতিল, প্রোটোটাইপ নষ্ট হয় না", async () => {
  const json = '[{"id":"c-1","name":"মিদুল","email":"m@example.test",'
    + '"__proto__":{"polluted":true}},'
    + '{"id":"c-2","name":{"x":1},"email":"f@example.test"}]';
  const svc = new DataImportService(ports(json));
  const job = svc.createImport(member,
    req({ format: "json", fileName: "contacts.json" }));
  await svc.stageImport(member, job.importId);
  const dry = svc.dryRun(member, job.importId);
  assert.deepEqual([dry.validRows, dry.errorRows], [0, 2]);
  assert.equal({}.polluted, undefined);
  await rejects(() => svc.commitImport(member, job.importId,
    { acknowledgePartial: true }), "NO_VALID_ROWS");
});

test("লেখার পোর্টের গণনা অমিল হলে সাফল্য দাবি নয়", async () => {
  const p = ports(cleanCsv);
  p.storagePort.applyRows = async () => ({ results: [] });
  const svc = new DataImportService(p);
  const id = await ready(svc);
  const done = await svc.commitImport(member, id);
  assert.equal(done.status, "failed");
  assert.equal(done.writtenRows, null);
});

test("সংশোধন সংঘর্ষ ও সীমা: পুরোনো পর্দা থেকে লেখা আটকায়", async () => {
  const svc = new DataImportService(
    { ...ports(cleanCsv), maxActivePerRequester: 1 });
  const id = await ready(svc);
  code(() => svc.createImport(member,
    req({ clientRequestKey: "req-2" })), "LIMIT_REACHED");
  await rejects(() => svc.commitImport(member, id,
    { expectedRevision: 1 }), "REVISION_CONFLICT");
});
