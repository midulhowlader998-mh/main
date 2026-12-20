import { test } from "node:test";
import assert from "node:assert/strict";
// Real packages/db adapter over a recording fake pool. No live
// PostgreSQL is claimed.
import { createPostgresAdapter } from "../../../../../../packages/db/src/index.js";
import { PostgresAnalyticsStore } from "../postgres-store.js";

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
  return { store: new PostgresAnalyticsStore(createPostgresAdapter({ pool })), calls, queue };
}

const AT = "2026-12-20T10:00:00.000Z";
const event = {
  id: "evt_1", seq: 1, tenantId: "tenant-1", name: "course_started",
  subjectId: "subject-1", anonymousId: null, identity: "subject-1",
  sessionId: null, occurredAt: AT, occurredAtMs: Date.parse(AT),
  receivedAt: AT, properties: { course: "bangla" },
  context: { platform: "web" }, idempotencyKey: "idem-key-1",
};
const eventRow = {
  id: "evt_1", tenant_id: "tenant-1", name: "course_started",
  subject_id: "subject-1", anonymous_id: null, session_id: null,
  occurred_at: new Date(AT), received_at: new Date(AT),
  properties: { course: "bangla" }, context: { platform: "web" },
  idempotency_key: "idem-key-1", seq: "1",
};

test("constructor refuses a missing packages/db adapter", () => {
  assert.throws(() => new PostgresAnalyticsStore(null), TypeError);
  assert.throws(() => new PostgresAnalyticsStore({}), TypeError);
});

test("insertEvent tenant-scoped, SEC-17 duplicate/conflict semantics", async () => {
  const { store, calls } = fakeStore([
    { match: "INSERT INTO analytics_events", rows: [eventRow] },
    { match: "INSERT INTO analytics_events", rows: [] },
    { match: "FROM analytics_events WHERE tenant_id", rows: [eventRow] },
    { match: "INSERT INTO analytics_events", rows: [] },
    { match: "FROM analytics_events WHERE tenant_id",
      rows: [{ ...eventRow, properties: { course: "english" } }] },
  ]);
  assert.equal((await store.insertEvent(event)).status, "stored");
  assert.match(calls[1].sql, /set_config\('app\.tenant_id'/);
  assert.deepEqual(calls[1].params, ["tenant-1"]);
  assert.match(calls.find((c) => c.sql.includes("INSERT INTO analytics_events")).sql,
    /COALESCE\(subject_id, anonymous_id\)/);
  assert.equal((await store.insertEvent(event)).status, "duplicate");
  await assert.rejects(store.insertEvent(event),
    (err) => err.code === "IDEMPOTENCY_CONFLICT");
});

test("eraseIdentity and purgeOlderThan are tenant-scoped and counted", async () => {
  const { store, calls } = fakeStore([
    { match: "DELETE FROM analytics_events", rows: [{ id: "evt_1" }] },
    { match: "DELETE FROM analytics_events", rows: [{ id: "evt_2" }, { id: "evt_3" }] },
  ]);
  assert.equal(await store.eraseIdentity("tenant-1", "subject-1"), 1);
  assert.equal(await store.purgeOlderThan("tenant-1", Date.parse(AT)), 2);
  assert.match(calls[1].sql, /set_config\('app\.tenant_id'/);
});

test("hydrate: summary counts real events, opt-out drops, seq restored", async () => {
  const { store, queue } = fakeStore([
    { match: "FROM analytics_events ORDER BY seq", rows: [eventRow] },
    { match: "FROM analytics_opt_outs", rows: [
      { tenant_id: "tenant-1", identity: "subject-2" }] },
    { match: "FROM analytics_kill_switch_history", rows: [{
      flag: "export", value: false, actor: "ops-1", reason: "incident",
      created_at: new Date(AT) }] },
  ]);
  const service = await store.hydrate({
    serviceOptions: { now: () => Date.parse(AT) } });
  assert.equal(queue.length, 0);
  assert.equal(service.count("tenant-1"), 1);
  assert.equal(service.count("tenant-2"), 0);
  assert.equal(service.store.seq, 1);
  assert.equal(service.isOptedOut("tenant-1", "subject-2"), true);
  assert.equal(service.killSwitch.isEnabled("export"), false);
  // Idempotent redelivery after restart is a duplicate, not a new event.
  const replay = service.ingest({
    tenantId: "tenant-1", name: "course_started", subjectId: "subject-1",
    occurredAt: AT, properties: { course: "bangla" },
    context: { platform: "web" }, idempotencyKey: "idem-key-1",
  });
  assert.equal(replay.status, "duplicate");
  assert.equal(service.count("tenant-1"), 1);
});
