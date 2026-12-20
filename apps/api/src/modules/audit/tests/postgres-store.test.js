import { test } from "node:test";
import assert from "node:assert/strict";
// Real packages/db adapter over a recording fake pool: transaction
// framing, withTenant set_config and DbError wrapping are genuine,
// only the server is scripted. No live PostgreSQL is claimed.
import { createPostgresAdapter } from "../../../../../../packages/db/src/index.js";
import { PostgresAuditStore } from "../postgres-store.js";
import { AuditService } from "../service.js";
import { genesisHash } from "../hash.js";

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
  return { store: new PostgresAuditStore(createPostgresAdapter({ pool })), calls, queue };
}

const pgError = (code, constraint) =>
  Object.assign(new Error(`duplicate key ${constraint}`), { code, constraint });

const NOW = Date.parse("2026-12-20T10:00:00.000Z");
const AT = new Date(NOW).toISOString();

// Build real chained entries through the real service.
function realEntries() {
  const service = new AuditService({ now: () => NOW });
  const first = service.append({
    tenantId: "ten_1", actorId: "acc_1", actorType: "user",
    action: "ticket.created", resourceType: "ticket", resourceId: "tkt_1",
    outcome: "success", occurredAt: AT,
    metadata: { priority: "normal" }, idempotencyKey: "idem-key-1",
  }).entry;
  const second = service.append({
    tenantId: "ten_1", actorId: "acc_1", actorType: "user",
    action: "ticket.closed", resourceType: "ticket", resourceId: "tkt_1",
    outcome: "success", occurredAt: AT,
  }).entry;
  return { service, first, second };
}
function entryRow(e) {
  return {
    tenant_id: e.tenantId, seq: String(e.seq), id: e.id, version: e.version,
    prev_hash: e.prevHash, hash: e.hash, actor_id: e.actorId,
    actor_type: e.actorType, action: e.action,
    resource_type: e.resourceType, resource_id: e.resourceId,
    outcome: e.outcome, occurred_at: new Date(e.occurredAt),
    recorded_at: new Date(e.recordedAt), metadata: e.metadata,
    changes: e.changes, context: e.context,
    redacted_paths: e.redactedPaths, idempotency_key: e.idempotencyKey,
  };
}
const headScript = (head) => [
  { match: "FROM audit_anchors", rows: head.anchorRows ?? [] },
  { match: "ORDER BY seq DESC LIMIT 1", rows: head.lastRows ?? [] },
  { match: "count(*) AS n", rows: [{ n: String(head.count ?? 0) }] },
];

test("constructor refuses a missing packages/db adapter", () => {
  assert.throws(() => new PostgresAuditStore(null), TypeError);
  assert.throws(() => new PostgresAuditStore({}), TypeError);
});

test("appendEntry locks per tenant, checks head, inserts in tenant context", async () => {
  const { first } = realEntries();
  const { store, calls } = fakeStore([
    { match: "pg_advisory_xact_lock" },
    { match: "FROM audit_entries", rows: [] }, // idempotency lookup
    ...headScript({}),
    { match: "INSERT INTO audit_entries", rows: [entryRow(first)] },
  ]);
  const out = await store.appendEntry(first);
  assert.equal(out.created, true);
  assert.deepEqual(out.entry, first);
  assert.ok(calls.some((c) => c.sql.includes("set_config('app.tenant_id'") &&
    c.params[0] === "ten_1"));
  assert.ok(calls.some((c) => c.sql.includes("pg_advisory_xact_lock") &&
    c.params[0] === "audit:ten_1"));
});

test("appendEntry refuses a fork and replays an idempotent append", async () => {
  const { first, second } = realEntries();
  const { store } = fakeStore([
    // Fork: head already at seq 1, appending seq 1 again (new key).
    { match: "pg_advisory_xact_lock" },
    ...headScript({
      lastRows: [{ seq: "1", hash: first.hash }], count: 1,
    }),
    // Replay: same idempotency key returns the stored entry.
    { match: "pg_advisory_xact_lock" },
    { match: "FROM audit_entries", rows: [entryRow(first)] },
  ]);
  await assert.rejects(
    store.appendEntry({ ...first, idempotencyKey: null }),
    (err) => err.code === "CHAIN_FORK");
  const replay = await store.appendEntry(first);
  assert.equal(replay.created, false);
  assert.equal(replay.entry.seq, 1);
  assert.equal(second.prevHash, first.hash);
});

test("unique backstops map to CHAIN_FORK / IDEMPOTENCY_CONFLICT", async () => {
  const { first } = realEntries();
  const { store } = fakeStore([
    { match: "pg_advisory_xact_lock" },
    { match: "FROM audit_entries", rows: [] },
    ...headScript({}),
    { match: "INSERT INTO audit_entries",
      error: pgError("23505", "audit_entries_tenant_id_prev_hash_key") },
    { match: "pg_advisory_xact_lock" },
    { match: "FROM audit_entries", rows: [] },
    ...headScript({}),
    { match: "INSERT INTO audit_entries",
      error: pgError("23505", "audit_entries_idempotency_idx") },
  ]);
  await assert.rejects(store.appendEntry(first),
    (err) => err.code === "CHAIN_FORK");
  await assert.rejects(store.appendEntry(first),
    (err) => err.code === "IDEMPOTENCY_CONFLICT");
});

test("head is genesis-aware and anchor-aware", async () => {
  const { store } = fakeStore([
    ...headScript({}),
    ...headScript({
      anchorRows: [{
        tenant_id: "ten_1", through_seq: "5", through_hash: "a".repeat(64),
        purged_count: "5", purged_at: new Date(AT), purged_by: "ops_1",
        reason: "retention", retention_days: 730,
      }],
    }),
  ]);
  const empty = await store.head("ten_1");
  assert.deepEqual(empty, {
    seq: 0, hash: genesisHash("ten_1"), count: 0, anchor: null,
  });
  const anchored = await store.head("ten_1");
  assert.equal(anchored.seq, 5);
  assert.equal(anchored.hash, "a".repeat(64));
  assert.equal(anchored.anchor.purgedCount, 5);
});

test("purgePrefix anchors in one tx and refuses under legal hold", async () => {
  const { first, second } = realEntries();
  const anchorRow = {
    tenant_id: "ten_1", through_seq: "1", through_hash: first.hash,
    purged_count: "1", purged_at: new Date(AT), purged_by: "ops_1",
    reason: "retention", retention_days: 730,
  };
  const { store, calls } = fakeStore([
    { match: "pg_advisory_xact_lock" },
    { match: "FROM audit_legal_holds", rows: [] },
    ...headScript({
      lastRows: [{ seq: "2", hash: second.hash }], count: 2,
    }),
    { match: "ORDER BY seq DESC LIMIT 1",
      rows: [{ seq: "1", hash: first.hash }] },
    { match: "set_config('app.audit_retention'" },
    { match: "DELETE FROM audit_entries", rows: [{ seq: "1" }] },
    { match: "INSERT INTO audit_anchors", rows: [anchorRow] },
    // Legal hold blocks the next purge before any delete.
    { match: "pg_advisory_xact_lock" },
    { match: "FROM audit_legal_holds",
      rows: [{ held_by: "legal_1", held_at: new Date(AT) }] },
  ]);
  const out = await store.purgePrefix("ten_1", 1, {
    purgedAt: AT, purgedBy: "ops_1", reason: "retention", retentionDays: 730,
  });
  assert.equal(out.purged, 1);
  assert.equal(out.anchor.throughHash, first.hash);
  assert.ok(calls.some((c) => c.sql.includes("app.audit_retention")));
  await assert.rejects(store.purgePrefix("ten_1", 2, {
    purgedAt: AT, purgedBy: "ops_1", reason: "retention", retentionDays: 730,
  }), (err) => err.code === "LEGAL_HOLD");
});

test("hydrate loads a chain the real AuditService verifies", async () => {
  const { first, second } = realEntries();
  const { store, queue } = fakeStore([
    // head()
    ...headScript({
      lastRows: [{ seq: "2", hash: second.hash }], count: 2,
    }),
    // listEntries()
    { match: "FROM audit_entries",
      rows: [entryRow(first), entryRow(second)] },
    // getLegalHold()
    { match: "FROM audit_legal_holds", rows: [] },
  ]);
  const hydrated = await store.hydrate("ten_1");
  assert.equal(queue.length, 0);
  const service = new AuditService({ store: hydrated, now: () => NOW });
  assert.equal(service.count("ten_1"), 2);
  assert.equal(service.head("ten_1").hash, second.hash);
  const verified = service.verify("ten_1");
  assert.equal(verified.valid, true, JSON.stringify(verified));
  assert.equal(verified.checked, 2);
  // Idempotency survives hydration.
  const replay = service.append({
    tenantId: "ten_1", actorId: "acc_1", actorType: "user",
    action: "ticket.created", resourceType: "ticket", resourceId: "tkt_1",
    outcome: "success", occurredAt: AT,
    metadata: { priority: "normal" }, idempotencyKey: "idem-key-1",
  });
  assert.equal(replay.status, "duplicate");
});

test("kill-switch history hydrates latest value per flag", async () => {
  const { store } = fakeStore([
    // Adapter queries newest-first (ORDER BY id DESC) and reverses.
    { match: "FROM audit_kill_switch_history", rows: [
      { flag: "append", value: true, actor: "ops_1", reason: null,
        created_at: new Date(NOW + 1000) },
      { flag: "export", value: false, actor: "ops_1", reason: "incident",
        created_at: new Date(NOW) },
      { flag: "append", value: false, actor: "ops_1", reason: "incident",
        created_at: new Date(NOW) },
    ] },
  ]);
  const killSwitch = await store.hydrateKillSwitch();
  assert.equal(killSwitch.isEnabled("append"), true);
  assert.equal(killSwitch.isEnabled("export"), false);
});
