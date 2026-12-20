import { test } from "node:test";
import assert from "node:assert/strict";
// Real packages/db adapter over a recording fake pool. No live
// PostgreSQL is claimed.
import { createPostgresAdapter } from "../../../../../../packages/db/src/index.js";
import { PostgresReputationStore } from "../postgres-store.js";
import { ReputationService } from "../service.js";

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
  return { store: new PostgresReputationStore(createPostgresAdapter({ pool })), calls, queue };
}

const AT = "2026-12-20T10:00:00.000Z";
const NOW = Date.parse(AT);

// A real entry from the real service, so seq/prevHash/hash are genuine.
function realEntry() {
  const service = new ReputationService({ now: () => NOW });
  const { entry } = service.recordEvent({
    subjectId: "seller-1", actorId: "buyer-1", type: "review",
    context: "commerce", rating: 5, referenceId: "order-1",
    idempotencyKey: "review-order-1-key",
  });
  return entry;
}
function entryRow(entry) {
  return {
    id: entry.id, seq: String(entry.seq), subject_id: entry.subjectId,
    actor_id: entry.actorId, type: entry.type, context: entry.context,
    rating: entry.rating ?? null, reference_id: entry.referenceId ?? null,
    target_event_id: entry.targetEventId ?? null,
    disposition: entry.disposition, flags: entry.flags,
    metadata: entry.metadata ?? null,
    idempotency_key: entry.idempotencyKey, prev_hash: entry.prevHash,
    hash: entry.hash, created_at: new Date(entry.createdAt),
  };
}

test("constructor refuses a missing packages/db adapter", () => {
  assert.throws(() => new PostgresReputationStore(null), TypeError);
  assert.throws(() => new PostgresReputationStore({}), TypeError);
});

test("appendEvent round-trips the exact hashed shape; replay is duplicate", async () => {
  const entry = realEntry();
  const { store } = fakeStore([
    { match: "INSERT INTO reputation_events", rows: [entryRow(entry)] },
    { match: "INSERT INTO reputation_events", rows: [] },
    { match: "FROM reputation_events WHERE idempotency_key", rows: [entryRow(entry)] },
  ]);
  const first = await store.appendEvent(entry);
  assert.equal(first.duplicate, false);
  assert.deepEqual(first.entry, { ...entry, flags: [...entry.flags] });
  const replay = await store.appendEvent(entry);
  assert.equal(replay.duplicate, true);
  assert.equal(replay.entry.hash, entry.hash);
});

test("same idempotency key with a different payload conflicts", async () => {
  const entry = realEntry();
  const { store } = fakeStore([
    { match: "INSERT INTO reputation_events", rows: [] },
    { match: "FROM reputation_events WHERE idempotency_key",
      rows: [{ ...entryRow(entry), rating: 1 }] },
  ]);
  await assert.rejects(store.appendEvent(entry),
    (err) => err.code === "IDEMPOTENCY_CONFLICT");
});

test("peer-reference unique violation maps to DUPLICATE_EVENT", async () => {
  const entry = realEntry();
  const dup = Object.assign(new Error("duplicate key"),
    { code: "23505", constraint: "reputation_events_peer_reference" });
  const { store } = fakeStore([
    { match: "INSERT INTO reputation_events", error: dup }]);
  await assert.rejects(store.appendEvent(entry),
    (err) => err.code === "DUPLICATE_EVENT");
});

test("updateDispute is conditional on the state read", async () => {
  const dispute = {
    id: "dispute-1", eventId: "evt-1", subjectId: "seller-1",
    actorId: "buyer-1", openedBy: "seller-1", reason: "unfair",
    state: "under_review", appealedOnce: false,
    history: [{ state: "open", by: "seller-1", reason: "unfair", at: AT }],
  };
  const row = {
    id: dispute.id, event_id: dispute.eventId, subject_id: dispute.subjectId,
    actor_id: dispute.actorId, opened_by: dispute.openedBy,
    reason: dispute.reason, state: dispute.state, appealed_once: false,
    history: dispute.history, created_at: new Date(AT), updated_at: new Date(AT),
  };
  const { store } = fakeStore([
    { match: "UPDATE reputation_disputes", rows: [row] },
    { match: "UPDATE reputation_disputes", rows: [] },
  ]);
  assert.equal(
    (await store.updateDispute(dispute, { fromState: "open", at: AT })).state,
    "under_review");
  await assert.rejects(
    store.updateDispute(dispute, { fromState: "open", at: AT }),
    (err) => err.code === "INVALID_TRANSITION");
});

test("hydrate verifies the chain, restores score/privacy/kill-switch", async () => {
  const entry = realEntry();
  const { store, queue } = fakeStore([
    { match: "FROM reputation_events ORDER BY seq", rows: [entryRow(entry)] },
    { match: "FROM reputation_disputes ORDER BY", rows: [] },
    { match: "FROM reputation_privacy ORDER BY", rows: [
      { subject_id: "seller-1", visibility: "private", show_badges: false,
        visible_contexts: ["commerce"], share_portable_credential: false }] },
    { match: "FROM reputation_badges ORDER BY", rows: [] },
    { match: "FROM reputation_module_state", rows: [
      { enabled: false, changed_by: "ops-1", reason: "incident",
        changed_at: new Date(AT) }] },
  ]);
  const service = await store.hydrate({ serviceOptions: { now: () => NOW } });
  assert.equal(queue.length, 0);
  assert.equal(service.verifyLedger().ok, true);
  assert.equal(service.getScore("seller-1").events, 1);
  assert.equal(service.getPrivacy("seller-1").visibility, "private");
  // Killed: writes fail honestly, reads keep working.
  assert.equal(service.status().enabled, false);
  assert.throws(() => service.recordEvent({
    subjectId: "seller-1", actorId: "buyer-2", type: "endorsement",
    referenceId: "order-2", idempotencyKey: "endorse-order-2-key",
  }), (err) => err.code === "MODULE_DISABLED");
});

test("hydrate refuses a tampered chain instead of trusting it", async () => {
  const entry = realEntry();
  const { store } = fakeStore([
    { match: "FROM reputation_events ORDER BY seq",
      rows: [{ ...entryRow(entry), rating: 1 }] }, // hash no longer matches
    { match: "FROM reputation_disputes ORDER BY", rows: [] },
    { match: "FROM reputation_privacy ORDER BY", rows: [] },
    { match: "FROM reputation_badges ORDER BY", rows: [] },
    { match: "FROM reputation_module_state", rows: [
      { enabled: true, changed_by: null, reason: null, changed_at: new Date(AT) }] },
  ]);
  await assert.rejects(store.hydrate(),
    (err) => err.code === "INVALID_STATE" && /broken hash chain/.test(err.message));
});
