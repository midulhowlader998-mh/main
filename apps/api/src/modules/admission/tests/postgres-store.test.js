import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
// Real packages/db adapter over a recording fake pool. No live
// PostgreSQL is claimed.
import { createPostgresAdapter } from "../../../../../../packages/db/src/index.js";
import { PostgresAdmissionStore } from "../postgres-store.js";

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
  return { store: new PostgresAdmissionStore(createPostgresAdapter({ pool })), calls, queue };
}

const AT = "2026-12-20T10:00:00.000Z";
const cycle = {
  id: "cyc_1", institutionId: "school-1", title: "Class 6 admission",
  program: null, session: "2027", status: "open", capacity: 2,
  opensAt: AT, closesAt: "2027-01-31T00:00:00.000Z", offerValidityDays: 7,
  ranking: "fifo",
  requiredDocuments: [{ key: "birth_certificate", label: "Birth certificate", required: true }],
  reviewerIds: ["staff-1"], createdBy: "admin-1",
  createdAt: AT, updatedAt: AT, openedAt: AT, closedAt: null,
};
const cycleRow = {
  id: "cyc_1", institution_id: "school-1", title: "Class 6 admission",
  program: null, session: "2027", status: "open", capacity: 2,
  opens_at: new Date(AT), closes_at: new Date("2027-01-31T00:00:00.000Z"),
  offer_validity_days: 7, ranking: "fifo", created_by: "admin-1",
  opened_at: new Date(AT), closed_at: null,
  created_at: new Date(AT), updated_at: new Date(AT),
};

test("constructor refuses a missing packages/db adapter", () => {
  assert.throws(() => new PostgresAdmissionStore(null), TypeError);
  assert.throws(() => new PostgresAdmissionStore({}), TypeError);
});

test("upsertCycle scopes RLS by institution and replaces sets atomically", async () => {
  const { store, calls } = fakeStore([
    { match: "INSERT INTO admission_cycles", rows: [cycleRow] },
    { match: "DELETE FROM admission_cycle_reviewers" },
    { match: "INSERT INTO admission_cycle_reviewers" },
    { match: "DELETE FROM admission_required_documents" },
    { match: "INSERT INTO admission_required_documents" },
  ]);
  assert.deepEqual(await store.upsertCycle(cycle), cycle);
  assert.match(calls[1].sql, /set_config\('app\.tenant_id'/);
  assert.deepEqual(calls[1].params, ["school-1"]);
});

test("seat-capacity trigger refusal maps to CAPACITY_BELOW_ALLOCATED", async () => {
  const err = Object.assign(
    new Error("admission seat capacity exceeded for cycle cyc_1"),
    { code: "23514" });
  const { store } = fakeStore([
    { match: "INSERT INTO admission_applications", error: err }]);
  await assert.rejects(store.upsertApplication({
    id: "app_1", cycleId: "cyc_1", applicantId: "applicant-1",
    fullName: "Applicant One", status: "offered", answers: {},
    createdAt: AT, updatedAt: AT,
  }, "school-1"), (e) => e.code === "CAPACITY_BELOW_ALLOCATED");
});

test("hydrate restores cycle sets, seats, score, document and kill switch", async () => {
  const { store, queue } = fakeStore([
    { match: "FROM admission_cycles ORDER BY", rows: [cycleRow] },
    { match: "FROM admission_cycle_reviewers", rows: [
      { cycle_id: "cyc_1", reviewer_id: "staff-1" }] },
    { match: "FROM admission_required_documents", rows: [
      { cycle_id: "cyc_1", key: "birth_certificate",
        label: "Birth certificate", required: true }] },
    { match: "FROM admission_applications ORDER BY", rows: [{
      id: "app_1", cycle_id: "cyc_1", applicant_id: "applicant-1",
      full_name: "Applicant One", contact_email: null, contact_phone: null,
      previous_institution: null, statement: null, answers: {},
      status: "enrolled", score: "88.50", assigned_reviewer_id: "staff-1",
      submitted_at: new Date(AT), waitlisted_at: null,
      offered_at: new Date(AT),
      offer_expires_at: new Date("2026-12-27T10:00:00.000Z"),
      accepted_at: new Date(AT), enrolled_at: new Date(AT),
      decided_at: null, decision_reason: null,
      created_at: new Date(AT), updated_at: new Date(AT) }] },
    { match: "FROM admission_documents ORDER BY", rows: [{
      id: "doc_1", application_id: "app_1", cycle_id: "cyc_1",
      key: "birth_certificate", label: "Birth certificate", required: true,
      status: "verified", file_ref: "files/doc-1", file_name: "bc.pdf",
      mime_type: "application/pdf", size_bytes: "12345",
      checksum_sha256: "a".repeat(64), version: 1,
      submitted_at: new Date(AT), verified_by: "staff-1",
      verified_at: new Date(AT), rejected_by: null, rejected_at: null,
      rejection_reason: null, created_at: new Date(AT),
      updated_at: new Date(AT) }] },
    { match: "FROM admission_reviews ORDER BY", rows: [] },
    { match: "FROM admission_audit_log ORDER BY", rows: [] },
    { match: "FROM admission_kill_switch_history", rows: [{
      flag: "seats", value: false, actor_id: "ops-1", reason: "incident",
      created_at: new Date(AT) }] },
  ]);
  const service = await store.hydrate({ serviceOptions: { now: () => AT } });
  assert.equal(queue.length, 0);
  const restored = service.getCycle("cyc_1");
  assert.deepEqual(restored.reviewerIds, ["staff-1"]);
  assert.equal(restored.seats.enrolled, 1);
  assert.equal(restored.seats.available, 1);
  const app = service.getApplication("app_1", { applicantId: "applicant-1" });
  assert.equal(app.score, 88.5);
  assert.equal(app.documents[0].sizeBytes, 12345);
  assert.equal(service.killSwitch.isEnabled("seats"), false);
});

test("migration 0003 persists kill-switch history", () => {
  const up = readFileSync(new URL(
    "../migrations/0003_admission_pg_adapter.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0003_admission_pg_adapter.down.sql", import.meta.url), "utf8");
  assert.match(up, /CREATE TABLE admission_kill_switch_history/);
  assert.match(down, /DROP TABLE IF EXISTS admission_kill_switch_history/);
});
