import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
// Real packages/db adapter over a recording fake pool. No live
// PostgreSQL is claimed.
import { createPostgresAdapter } from "../../../../../../packages/db/src/index.js";
import { PostgresAttendanceStore } from "../postgres-store.js";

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
  return { store: new PostgresAttendanceStore(createPostgresAdapter({ pool })), calls, queue };
}

const AT = "2026-12-20T10:00:00.000Z";
const routine = {
  id: "rou_1", scopeId: "school-1", groupId: "class-6", title: "Term routine",
  startsOn: "2026-12-01", endsOn: "2027-03-31", status: "published",
  createdBy: "admin-1", createdAt: AT, publishedAt: AT,
};
const routineRow = {
  id: "rou_1", scope_id: "school-1", group_id: "class-6",
  title: "Term routine", starts_on: "2026-12-01", ends_on: "2027-03-31",
  status: "published", created_by: "admin-1",
  published_at: new Date(AT), created_at: new Date(AT),
};

test("constructor refuses a missing packages/db adapter", () => {
  assert.throws(() => new PostgresAttendanceStore(null), TypeError);
  assert.throws(() => new PostgresAttendanceStore({}), TypeError);
});

test("upsertRoutine scopes RLS by scopeId; dates round-trip as strings", async () => {
  const { store, calls } = fakeStore([
    { match: "INSERT INTO attendance_routines", rows: [routineRow] }]);
  assert.deepEqual(await store.upsertRoutine(routine), routine);
  assert.match(calls[1].sql, /set_config\('app\.tenant_id'/);
  assert.deepEqual(calls[1].params, ["school-1"]);
});

test("upsertSession duplicate slot/date maps to SESSION_EXISTS", async () => {
  const dup = Object.assign(new Error("duplicate key"),
    { code: "23505", constraint: "attendance_sessions_slot_date_uniq" });
  const { store } = fakeStore([
    { match: "INSERT INTO attendance_sessions", error: dup }]);
  await assert.rejects(store.upsertSession({
    id: "ses_1", scopeId: "school-1", groupId: "class-6", date: "2026-12-20",
    title: "Math", teacherId: "teacher-1", startMinute: 540, endMinute: 600,
    routineId: "rou_1", slotId: "slt_1", roster: ["student-1"],
    status: "open", createdBy: "admin-1", createdAt: AT,
  }), (err) => err.code === "SESSION_EXISTS");
});

test("hydrate: session roster/counts honest (unmarked not absent), leave days derived", async () => {
  const { store, queue } = fakeStore([
    { match: "FROM attendance_routines ORDER BY", rows: [routineRow] },
    { match: "FROM attendance_slots ORDER BY", rows: [] },
    { match: "FROM attendance_members ORDER BY", rows: [] },
    { match: "FROM attendance_leave ORDER BY", rows: [{
      id: "lev_1", scope_id: "school-1", person_id: "student-2",
      requested_by: "student-2", on_behalf: false, type: "sick",
      starts_on: "2026-12-20", ends_on: "2026-12-21", reason: "fever",
      status: "approved", retrospective: false, decided_by: "admin-1",
      decided_at: new Date(AT), decision_note: null, cancelled_by: null,
      cancelled_at: null, cancel_reason: null, created_at: new Date(AT) }] },
    { match: "FROM attendance_sessions ORDER BY", rows: [{
      id: "ses_1", scope_id: "school-1", group_id: "class-6",
      date: "2026-12-20", title: "Math", teacher_id: "teacher-1",
      start_minute: 540, end_minute: 600, routine_id: "rou_1",
      slot_id: "slt_1", roster: ["student-1", "student-2"],
      status: "open", created_by: "admin-1", closed_at: null,
      closed_by: null, created_at: new Date(AT) }] },
    { match: "FROM attendance_records ORDER BY", rows: [{
      id: "att_1", session_id: "ses_1", person_id: "student-1",
      status: "present", source: "marker", marked_by: "teacher-1",
      marked_at: new Date(AT), late_entry: false, leave_id: null,
      leave_conflict: false, note: null }] },
    { match: "FROM attendance_audit_log ORDER BY", rows: [] },
    { match: "FROM attendance_kill_switch_history", rows: [{
      flag: "leave", value: false, actor_id: "ops-1", reason: "incident",
      created_at: new Date(AT) }] },
  ]);
  const service = await store.hydrate({ serviceOptions: { now: () => AT } });
  assert.equal(queue.length, 0);
  const session = service.getSession("ses_1");
  assert.deepEqual(session.roster, ["student-1", "student-2"]);
  assert.equal(service.getLeave("lev_1").days, 2);
  assert.equal(service.killSwitch.isEnabled("leave"), false);
  const summary = service.personSummary({
    scopeId: "school-1", personId: "student-2",
    from: "2026-12-01", to: "2026-12-31" });
  assert.equal(summary.unmarked, 1);
  assert.equal(summary.absent, 0);
  assert.equal(summary.presentPercentOfMarked, null);
});

test("migration 0003 persists kill-switch history", () => {
  const up = readFileSync(new URL(
    "../migrations/0003_attendance_pg_adapter.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0003_attendance_pg_adapter.down.sql", import.meta.url), "utf8");
  assert.match(up, /CREATE TABLE attendance_kill_switch_history/);
  assert.match(down, /DROP TABLE IF EXISTS attendance_kill_switch_history/);
});
