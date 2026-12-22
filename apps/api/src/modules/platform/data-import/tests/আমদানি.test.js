// ধাপ ৮৪১–৮৪৫ QA: মূল প্রবাহের পরীক্ষা, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DataImportService, IMPORT_ROLES, STAFF_ROLES,
  IMPORT_STATES, IMPORT_SCOPES, IMPORT_FORMATS,
  DUPLICATE_POLICIES } from "../service.js";
import { dataImportScreen } from "../screen.js";
import { createDataImportRoutes, DATA_IMPORT_ROUTES } from "../routes.js";

const admin = { tenantId: "school-1", actorId: "ta-1", role: "tenant_admin" };
const member = { tenantId: "school-1", actorId: "m-1", role: "member" };
const readonly = { tenantId: "school-1", actorId: "r-1", role: "readonly_member" };
const ops = { tenantId: "school-1", actorId: "ops-1", role: "ops_observer", staffGrant: true };
const superAdmin = { tenantId: "school-1", actorId: "sa-1", role: "super_admin", staffGrant: true };
const code = (fn, expected) => assert.throws(fn, (e) => e.code === expected);
const rejects = async (fn, expected) =>
  assert.rejects(fn, (e) => e.code === expected);
const mapping = { id: "externalId", name: "name", email: "email" };
const req = (over = {}) => ({ subjectType: "personal",
  targetScope: "contacts", format: "csv", fileName: "contacts.csv",
  duplicatePolicy: "skip_duplicates", mapping,
  clientRequestKey: "req-1", ...over });
const cleanCsv = "id,name,email\n"
  + "c-1,মিদুল,midul@example.test\n"
  + "c-2,ফয়সাল,faysal@example.test\n";

function ports(content, over = {}) {
  const written = []; const rolledBack = []; const deleted = [];
  return { written, rolledBack, deleted,
    sourcePort: async () => ({ content }),
    storagePort: {
      applyRows: async ({ rows }) => {
        written.push(...rows);
        return { results: rows.map((r) => ({
          rowNumber: r.rowNumber, written: true,
          ref: `ref-${r.rowNumber}` })) };
      },
      rollbackRows: async ({ refs }) => {
        rolledBack.push(...refs);
        return { rolledBack: true, count: refs.length };
      },
      deleteSource: async ({ importId }) => {
        deleted.push(importId); return { deleted: true };
      },
      ...over,
    } };
}
async function staged(svc, actor = member, body = req()) {
  const job = svc.createImport(actor, body);
  await svc.stageImport(actor, job.importId);
  return job.importId;
}

test("গণনা বাঁধা: ভূমিকা ৫, কর্মী ২, অবস্থা ১০, পরিধি ৫, আকার ২, নীতি ২, পথ ১৪", () => {
  assert.equal(IMPORT_ROLES.length, 5);
  assert.deepEqual([...STAFF_ROLES], ["ops_observer", "super_admin"]);
  assert.equal(IMPORT_STATES.length, 10);
  assert.equal(IMPORT_SCOPES.length, 5);
  assert.equal(IMPORT_FORMATS.length, 2);
  assert.equal(DUPLICATE_POLICIES.length, 2);
  assert.equal(DATA_IMPORT_ROUTES.length, 14);
});

test("পুরো প্রবাহ: তৈরি, মঞ্চায়ন, শুকনো-চালনা, লেখা — গণনা মেলে", async () => {
  const p = ports(cleanCsv);
  const svc = new DataImportService(p);
  const id = await staged(svc);
  const dry = svc.dryRun(member, id);
  assert.equal(dry.status, "dry_run_ready");
  assert.deepEqual([dry.totalRows, dry.validRows, dry.errorRows,
    dry.duplicateRows], [2, 2, 0, 0]);
  const done = await svc.commitImport(member, id);
  assert.equal(done.status, "committed");
  assert.deepEqual([done.writtenRows, done.skippedRows], [2, 0]);
  assert.equal(p.written.length, 2);
  assert.equal(p.written[0].fields.name, "মিদুল");
  // দ্বিতীয়বার লিখলে দ্বৈত লেখা হয় না।
  const again = await svc.commitImport(member, id);
  assert.equal(again.alreadyCommitted, true);
  assert.equal(p.written.length, 2);
});

test("শুকনো-চালনা ছাড়া লেখা নয়; মিল বদলালে আবার শুকনো-চালনা", async () => {
  const svc = new DataImportService(ports(cleanCsv));
  const id = await staged(svc);
  await rejects(() => svc.commitImport(member, id), "INVALID_STATE");
  svc.dryRun(member, id);
  const remapped = svc.setMapping(member, id, { mapping });
  assert.equal(remapped.status, "staged");
  assert.equal(remapped.validRows, null);
  await rejects(() => svc.commitImport(member, id), "INVALID_STATE");
});

test("ভুল ও দ্বৈত সারি: গণনা সারি ধরে, আংশিক জেনে নিশ্চিত করতে হয়", async () => {
  const csv = "id,name,email\n"
    + "c-1,মিদুল,midul@example.test\n"
    + "c-1,দ্বৈত,dup@example.test\n"
    + "c-3,,noname@example.test\n"
    + "c-4,ভুল ইমেইল,not-an-email\n";
  const p = ports(csv);
  const svc = new DataImportService(p);
  const id = await staged(svc);
  const dry = svc.dryRun(member, id);
  assert.deepEqual([dry.totalRows, dry.validRows, dry.errorRows,
    dry.duplicateRows], [4, 1, 2, 1]);
  const report = svc.listErrors(member, id);
  assert.deepEqual(report.errors.map((e) => e.code).sort(),
    ["duplicate_skipped", "invalid_email", "required_missing"]);
  // মান প্রতিবেদনে নেই।
  assert.equal(JSON.stringify(report).includes("not-an-email"), false);
  await rejects(() => svc.commitImport(member, id),
    "PARTIAL_ACK_REQUIRED");
  assert.equal(p.written.length, 0);
  const done = await svc.commitImport(member, id,
    { acknowledgePartial: true });
  assert.equal(done.status, "partially_committed");
  assert.deepEqual([done.writtenRows, done.skippedRows], [1, 3]);
});

test("দ্বৈত বাতিল নীতি: দ্বৈত সারি ভুলের প্রতিবেদনে, গণনা তবু মেলে", async () => {
  const csv = "id,name,email\nc-1,এক,a@example.test\n"
    + "c-1,দুই,b@example.test\n";
  const svc = new DataImportService(ports(csv));
  const id = await staged(svc, member,
    req({ duplicatePolicy: "reject_duplicates" }));
  const dry = svc.dryRun(member, id);
  assert.deepEqual([dry.totalRows, dry.validRows, dry.errorRows,
    dry.duplicateRows], [2, 1, 0, 1]);
  assert.equal(svc.listErrors(member, id).errors[0].code, "duplicate");
});

test("JSON আমদানি ও উদ্ধৃতিসহ CSV ঠিকমতো পড়া হয়", async () => {
  const json = JSON.stringify([
    { id: "c-1", name: "মিদুল, হাওলাদার", email: "m@example.test" }]);
  const svc = new DataImportService(ports(json));
  const id = await staged(svc, member,
    req({ format: "json", fileName: "contacts.json" }));
  assert.equal(svc.dryRun(member, id).validRows, 1);
  const csv = 'id,name,email\nc-1,"মিদুল, হাওলাদার",m@example.test\n';
  const svc2 = new DataImportService(ports(csv));
  const id2 = await staged(svc2);
  assert.equal(svc2.dryRun(member, id2).validRows, 1);
});

test("পোর্ট অসংযুক্ত: উৎস না থাকলে pending, সংরক্ষণ না থাকলে লেখা 503", async () => {
  const bare = new DataImportService();
  const job = bare.createImport(member, req());
  const stagedView = await bare.stageImport(member, job.importId);
  assert.equal(stagedView.status, "pending");
  assert.equal(stagedView.pendingReason, "source_unbound");
  assert.equal(stagedView.totalRows, null);
  const sourceOnly = new DataImportService(
    { sourcePort: async () => ({ content: cleanCsv }) });
  const id = await staged(sourceOnly);
  sourceOnly.dryRun(member, id);
  await rejects(() => sourceOnly.commitImport(member, id),
    "STORAGE_UNBOUND");
  assert.equal(sourceOnly.getImport(member, id).status, "dry_run_ready");
  assert.equal(sourceOnly.getImport(member, id).writtenRows, null);
});

test("দ্বৈত অনুরোধে একই কাজ, ভিন্ন বিবরণে সংঘর্ষ", () => {
  const svc = new DataImportService(ports(cleanCsv));
  const first = svc.createImport(member, req());
  const again = svc.createImport(member, req());
  assert.equal(again.importId, first.importId);
  assert.equal(again.alreadyRequested, true);
  code(() => svc.createImport(member,
    req({ duplicatePolicy: "reject_duplicates" })), "IMPORT_CONFLICT");
});

test("মাঝপথে লেখা ব্যর্থ: ফিরিয়ে নেওয়া প্রমাণিত হলে ব্যর্থ, নইলে বাকি", async () => {
  const failing = ports(cleanCsv, {
    applyRows: async () => { throw new Error("down"); } });
  const svc = new DataImportService(failing);
  const id = await staged(svc);
  svc.dryRun(member, id);
  const done = await svc.commitImport(member, id);
  assert.equal(done.status, "failed");
  assert.equal(done.writtenRows, null);
  const stuck = ports(cleanCsv, {
    applyRows: async () => { throw new Error("down"); },
    rollbackRows: async () => ({ rolledBack: false }) });
  const svc2 = new DataImportService(stuck);
  const id2 = await staged(svc2);
  svc2.dryRun(member, id2);
  assert.equal((await svc2.commitImport(member, id2)).status,
    "rollback_pending");
});

test("লেখা আমদানি ফিরিয়ে নেওয়া যায়; অপ্রমাণিত হলে সৎ বাকি", async () => {
  const p = ports(cleanCsv);
  const svc = new DataImportService(p);
  const id = await staged(svc);
  svc.dryRun(member, id);
  await svc.commitImport(member, id);
  const back = await svc.rollbackImport(member, id);
  assert.equal(back.status, "rolled_back");
  assert.equal(p.rolledBack.length, 2);
  const p2 = ports(cleanCsv,
    { rollbackRows: async () => ({ rolledBack: false }) });
  const svc2 = new DataImportService(p2);
  const id2 = await staged(svc2);
  svc2.dryRun(member, id2);
  await svc2.commitImport(member, id2);
  assert.equal((await svc2.rollbackImport(member, id2)).status,
    "rollback_pending");
});

test("প্রত্যাহারে উৎস মোছা হয়; লেখা কাজ প্রত্যাহার নয়, ফিরিয়ে নেওয়া", async () => {
  const p = ports(cleanCsv);
  const svc = new DataImportService(p);
  const id = await staged(svc);
  const revoked = await svc.revokeImport(member, id);
  assert.equal(revoked.status, "revoked");
  assert.equal(revoked.deletionState, "confirmed");
  assert.deepEqual(p.deleted, [id]);
  const id2 = await staged(svc, member, req({ clientRequestKey: "req-2" }));
  svc.dryRun(member, id2);
  await svc.commitImport(member, id2);
  await rejects(() => svc.revokeImport(member, id2), "INVALID_STATE");
});

test("কিল-সুইচ: নতুন আমদানি ও লেখা বন্ধ, প্রত্যাহার ও ফিরিয়ে নেওয়া চলে", async () => {
  let enabled = true;
  const svc = new DataImportService({ ...ports(cleanCsv),
    killSwitch: { isEnabled: () => enabled } });
  const id = await staged(svc);
  svc.dryRun(member, id);
  const id2 = await staged(svc, member, req({ clientRequestKey: "req-2" }));
  svc.dryRun(member, id2);
  await svc.commitImport(member, id2);
  enabled = false;
  code(() => svc.createImport(member, req({ clientRequestKey: "req-3" })),
    "MODULE_DISABLED");
  await rejects(() => svc.commitImport(member, id), "MODULE_DISABLED");
  assert.equal((await svc.revokeImport(member, id)).status, "revoked");
  assert.equal((await svc.rollbackImport(member, id2)).status,
    "rolled_back");
});

test("পর্দা: একটিমাত্র ভাষা-বদল, মোবাইল-প্রথম, গণনা ও আংশিক সতর্কতা দুই ভাষায়", async () => {
  const csv = "id,name,email\nc-1,মিদুল,m@example.test\n"
    + "c-2,,x@example.test\n";
  const svc = new DataImportService(ports(csv));
  const id = await staged(svc);
  svc.dryRun(member, id);
  const bn = dataImportScreen(svc.screenData(member), "bn");
  const en = dataImportScreen(svc.screenData(member), "en");
  assert.equal(bn.languageToggle.count, 1);
  assert.equal(bn.layout, "mobile_first_cards");
  assert.equal(bn.headline, "তথ্য আমদানি");
  assert.equal(en.headline, "Import data");
  assert.equal(bn.importCards[0].partial, true);
  assert.ok(bn.importCards[0].partialLabel.includes("ঢুকবে না"));
  assert.deepEqual(bn.importCards[0].counts.map((c) => c.value),
    [2, 1, 1, 0, null, null]);
  assert.equal(bn.importCards[0].canCommit, true);
  const empty = dataImportScreen(
    new DataImportService().screenData(member), "bn");
  assert.equal(empty.state, "empty");
  assert.ok(empty.emptyLabel.length > 0);
  assert.ok(empty.portLabel.length > 0);
});

test("পথ-কারখানা HTTP আকারে পুরো প্রবাহ ও ভুলের আকার", async () => {
  const svc = new DataImportService(ports(cleanCsv));
  const handle = createDataImportRoutes(svc);
  const created = await handle({ method: "POST",
    path: "/api/platform/data-import/jobs", actor: member, body: req() });
  assert.equal(created.status, 202);
  const id = created.body.importId;
  for (const step of ["stage", "dry-run", "commit"]) {
    const res = await handle({ method: "POST",
      path: `/api/platform/data-import/jobs/${id}/${step}`,
      actor: member, body: {} });
    assert.equal(res.status, 200, step);
  }
  const errors = await handle({ method: "GET",
    path: `/api/platform/data-import/jobs/${id}/errors`,
    actor: member });
  assert.equal(errors.body.errorRows, 0);
  const screen = await handle({ method: "GET",
    path: "/api/platform/data-import/screen", actor: member,
    query: { locale: "en" } });
  assert.equal(screen.body.screen.headline, "Import data");
  const missing = await handle({ method: "GET",
    path: "/api/platform/data-import/jobs/imp-999", actor: member });
  assert.equal(missing.status, 404);
  assert.ok(missing.body.error.messages.bn.length > 0);
  assert.ok(missing.body.error.messages.en.length > 0);
});

test("মাইগ্রেশন: ৬ টেবিলে RLS ENABLE+FORCE, তারিখ/সময় কলাম নেই, down আছে", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_data_import.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_data_import.down.sql", import.meta.url), "utf8");
  assert.equal((sql.match(/ENABLE ROW LEVEL SECURITY/g) ?? []).length, 6);
  assert.equal((sql.match(/FORCE ROW LEVEL SECURITY/g) ?? []).length, 6);
  assert.equal((down.match(/DROP TABLE/g) ?? []).length, 6);
  assert.equal(/\b(timestamp|timestamptz|date|time)\b/i.test(
    sql.replace(/--.*$/gm, "")), false);
  assert.ok(sql.includes("written_rows = total_rows"));
});

test("পরিসংখ্যান ও অডিট: কর্মীর, auditChain false, গ্রাহক/আয়/পাইলট ০", async () => {
  const svc = new DataImportService(ports(cleanCsv));
  const id = await staged(svc);
  svc.dryRun(member, id);
  await svc.commitImport(member, id);
  const stats = svc.stats(ops);
  assert.equal(stats.writtenRows, 2);
  assert.equal(stats.auditChain, false);
  assert.deepEqual([stats.customers, stats.revenue, stats.pilot],
    [0, 0, 0]);
  const audit = svc.auditTrail(superAdmin);
  assert.ok(audit.total >= 4);
  assert.equal(JSON.stringify(audit).includes("মিদুল"), false);
  code(() => svc.stats(member), "FORBIDDEN");
  code(() => svc.auditTrail(ops), "FORBIDDEN");
  assert.equal(readonly.role, "readonly_member");
  assert.equal(admin.role, "tenant_admin");
});
