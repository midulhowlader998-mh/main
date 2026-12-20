import { test } from "node:test";
import assert from "node:assert/strict";
// Real packages/db adapter over a recording fake pool: transaction
// framing, withTenant set_config and DbError wrapping are genuine,
// only the server is scripted. No live PostgreSQL is claimed.
import { createPostgresAdapter } from "../../../../../../packages/db/src/index.js";
import { PostgresInstitutionStore } from "../postgres-store.js";

function fakeStore(script) {
  const calls = [];
  const queue = [...script];
  async function query(text, params = []) {
    calls.push({ sql: text, params });
    if (["BEGIN", "COMMIT", "ROLLBACK"].includes(text.trim()) ||
        text.includes("set_config('app.tenant_id'")) {
      return { rows: [], rowCount: 0 };
    }
    const entry = queue.shift();
    assert.ok(entry, `unscripted statement: ${text}`);
    assert.ok(text.includes(entry.match),
      `expected statement containing ${JSON.stringify(entry.match)}, got: ${text}`);
    if (entry.error) throw entry.error;
    return { rows: entry.rows ?? [], rowCount: (entry.rows ?? []).length };
  }
  const pool = {
    query,
    async connect() { return { query, release() {} }; },
    async end() {},
  };
  return { store: new PostgresInstitutionStore(createPostgresAdapter({ pool })), calls, queue };
}

const pgError = (code, constraint) =>
  Object.assign(new Error(`duplicate key ${constraint}`), { code, constraint });

const AT = "2026-12-20T10:00:00.000Z";
const institution = {
  id: "inst_1", tenantId: "ten_1", type: "school", name: "Demo School",
  nameBn: "ডেমো স্কুল", eiin: "123456", locale: "bn", academicYear: 2027,
  status: "active", idempotencyKey: "onboard-key-1", fingerprint: "fp_1",
  createdBy: "acc_owner", createdAt: AT, updatedAt: AT,
};
const cls = {
  id: "cls_1", tenantId: "ten_1", institutionId: "inst_1", code: "class-6",
  nameEn: "Class 6", nameBn: "ষষ্ঠ শ্রেণি", ordinal: 6, stage: "secondary",
  unitCode: null, status: "active", createdAt: AT, updatedAt: AT,
};
const section = {
  id: "sec_1", tenantId: "ten_1", classId: "cls_1", classCode: "class-6",
  name: "A", ordinal: 1, status: "active", createdAt: AT, updatedAt: AT,
};
const subject = {
  id: "subj_1", tenantId: "ten_1", code: "bangla", nameEn: "Bangla",
  nameBn: "বাংলা", status: "active", createdAt: AT,
};
const link = {
  id: "csubj_1", tenantId: "ten_1", classId: "cls_1", sectionId: null,
  subjectId: "subj_1", subjectCode: "bangla", kind: "compulsory",
  createdAt: AT,
};
const term = {
  id: "term_1", tenantId: "ten_1", institutionId: "inst_1", code: "term-1",
  nameEn: "Term 1", nameBn: "প্রথম সাময়িক", ordinal: 1, academicYear: 2027,
  startsOn: "2027-01-01", endsOn: "2027-04-30", status: "active",
  createdAt: AT, updatedAt: AT,
};

test("constructor refuses a missing packages/db adapter", () => {
  assert.throws(() => new PostgresInstitutionStore(null), TypeError);
  assert.throws(() => new PostgresInstitutionStore({}), TypeError);
});

test("insertOnboarding persists the whole structure in one tenant transaction", async () => {
  const { store, calls } = fakeStore([
    { match: "INSERT INTO institution_institutions" },
    { match: "INSERT INTO institution_classes" },
    { match: "INSERT INTO institution_sections" },
    { match: "INSERT INTO institution_subjects" },
    { match: "INSERT INTO institution_class_subjects" },
    { match: "INSERT INTO institution_terms" },
    { match: "INSERT INTO institution_audit_log" },
  ]);
  const saved = await store.insertOnboarding({
    institution, classes: [cls], sections: [section], subjects: [subject],
    classSubjects: [link], terms: [term],
    audit: [{ id: "audit_1", tenantId: "ten_1", actorId: "acc_owner",
      action: "onboarded", detail: { type: "school" }, at: AT }],
  });
  assert.deepEqual(saved, institution);
  assert.equal(calls[0].sql, "BEGIN");
  assert.match(calls[1].sql, /set_config\('app\.tenant_id'/);
  assert.deepEqual(calls[1].params, ["ten_1"]);
  assert.equal(calls.at(-1).sql, "COMMIT");
});

test("second onboarding maps to ALREADY_ONBOARDED; duplicate link to DUPLICATE", async () => {
  const { store } = fakeStore([
    { match: "INSERT INTO institution_institutions",
      error: pgError("23505", "institution_institutions_tenant_id_key") },
    { match: "INSERT INTO institution_class_subjects",
      error: pgError("23505", "institution_class_subjects_uq") },
  ]);
  await assert.rejects(store.insertOnboarding({ institution }),
    (err) => err.code === "ALREADY_ONBOARDED");
  await assert.rejects(store.insertClassSubject(link),
    (err) => err.code === "DUPLICATE");
});

test("archiveClass archives class + sections atomically; absent is NOT_FOUND", async () => {
  const { store } = fakeStore([
    { match: "UPDATE institution_classes SET status = 'archived'",
      rows: [{ id: "cls_1" }] },
    { match: "UPDATE institution_sections SET status = 'archived'",
      rows: [{ id: "sec_1" }] },
    { match: "UPDATE institution_classes SET status = 'archived'", rows: [] },
  ]);
  assert.deepEqual(await store.archiveClass("ten_1", "cls_1", AT),
    { classId: "cls_1", archivedSections: 1 });
  await assert.rejects(store.archiveClass("ten_1", "cls_nope", AT),
    (err) => err.code === "NOT_FOUND");
});

test("hydrate: real service serves the tenant, cross-tenant is NOT_FOUND", async () => {
  const { store, queue } = fakeStore([
    { match: "FROM institution_institutions WHERE tenant_id", rows: [{
      id: "inst_1", tenant_id: "ten_1", type: "school", name: "Demo School",
      name_bn: "ডেমো স্কুল", eiin: "123456", locale: "bn",
      academic_year: 2027, status: "active",
      idempotency_key: "onboard-key-1", payload_fingerprint: "fp_1",
      created_by: "acc_owner", created_at: new Date(AT),
      updated_at: new Date(AT),
    }] },
    { match: "FROM institution_classes WHERE tenant_id", rows: [{
      id: "cls_1", tenant_id: "ten_1", institution_id: "inst_1",
      code: "class-6", name_en: "Class 6", name_bn: "ষষ্ঠ শ্রেণি",
      ordinal: 6, stage: "secondary", unit_code: null, status: "active",
      created_at: new Date(AT), updated_at: new Date(AT),
    }] },
    { match: "FROM institution_sections s", rows: [{
      id: "sec_1", tenant_id: "ten_1", class_id: "cls_1",
      class_code: "class-6", name: "A", ordinal: 1, status: "active",
      created_at: new Date(AT), updated_at: new Date(AT),
    }] },
    { match: "FROM institution_subjects WHERE tenant_id", rows: [{
      id: "subj_1", tenant_id: "ten_1", code: "bangla", name_en: "Bangla",
      name_bn: "বাংলা", status: "active", created_at: new Date(AT),
    }] },
    { match: "FROM institution_class_subjects l", rows: [{
      id: "csubj_1", tenant_id: "ten_1", class_id: "cls_1",
      section_id: null, subject_id: "subj_1", subject_code: "bangla",
      kind: "compulsory", created_at: new Date(AT),
    }] },
    { match: "FROM institution_terms WHERE tenant_id", rows: [{
      id: "term_1", tenant_id: "ten_1", institution_id: "inst_1",
      code: "term-1", name_en: "Term 1", name_bn: "প্রথম সাময়িক",
      ordinal: 1, academic_year: 2027, starts_on: "2027-01-01",
      ends_on: "2027-04-30", status: "active",
      created_at: new Date(AT), updated_at: new Date(AT),
    }] },
    { match: "FROM institution_audit_log WHERE tenant_id", rows: [] },
    { match: "FROM institution_kill_switch", rows: [
      { flag: "onboarding", enabled: false },
    ] },
  ]);
  const service = await store.hydrate("ten_1");
  assert.equal(queue.length, 0);
  const owner = { accountId: "acc_owner", tenantId: "ten_1", role: "owner" };
  const summary = service.summary({ tenantId: "ten_1", actor: owner });
  assert.deepEqual(summary.counts,
    { classes: 1, sections: 1, subjects: 1, classSubjects: 1, terms: 1 });
  const classes = service.listClasses({ tenantId: "ten_1", actor: owner });
  assert.equal(classes[0].sections[0].classCode, "class-6");
  assert.equal(classes[0].subjects[0].subjectCode, "bangla");
  assert.equal(service.listTerms({ tenantId: "ten_1", actor: owner })[0]
    .startsOn, "2027-01-01");
  // Idempotent onboarding replay still recognised after hydration.
  assert.equal(service.getInstitution({ tenantId: "ten_1", actor: owner })
    .fingerprint, "fp_1");
  // Cross-tenant reads as NOT_FOUND, and persisted kill switch applies.
  assert.throws(() => service.summary({
    tenantId: "ten_2",
    actor: { accountId: "acc_x", tenantId: "ten_2", role: "owner" },
  }), (err) => err.code === "NOT_FOUND");
  assert.equal(service.killSwitch.isEnabled("onboarding"), false);
  assert.equal(service.killSwitch.isEnabled("module"), true);
});
