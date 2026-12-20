import { test } from "node:test";
import assert from "node:assert/strict";
// Real packages/db adapter over a recording fake pool: transaction
// framing, withTenant set_config and DbError wrapping are genuine,
// only the server is scripted. No live PostgreSQL is claimed.
import { createPostgresAdapter } from "../../../../../../packages/db/src/index.js";
import { PostgresLanguageStore } from "../postgres-store.js";

function fakeStore(script) {
  const calls = [];
  const queue = [...script];
  async function query(text, params = []) {
    calls.push({ sql: text, params });
    const maxPlaceholder = Math.max(0, ...[...text.matchAll(/\$(\d+)/g)].map((m) => Number(m[1])));
    assert.equal(params.length, maxPlaceholder,
      `placeholder count ${maxPlaceholder} != params ${params.length}: ${text}`);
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
  return { store: new PostgresLanguageStore(createPostgresAdapter({ pool })), calls, queue };
}

const AT = "2026-12-20T10:00:00.000Z";
const TENANT = "tenant_1";
const attempt = {
  id: "attempt_1", tenantId: TENANT, learnerId: "learner_1",
  enrollmentId: "enrollment_1", languageCode: "en", type: "review",
  cardId: "card_1", frameId: null, clientAttemptId: "client-1",
  date: "2026-12-20", grade: 4, correct: true, xpGranted: 10,
  createdAt: AT, result: { xpGranted: 10, totalXp: 10 },
};
const attemptRow = {
  id: "attempt_1", tenant_id: TENANT, learner_id: "learner_1",
  enrollment_id: "enrollment_1", language_code: "en", type: "review",
  card_id: "card_1", frame_id: null, drill_id: null,
  client_attempt_id: "client-1", attempt_date: new Date(2026, 11, 20),
  grade: 4, correct: true, xp_granted: 10,
  result: { xpGranted: 10, totalXp: 10 }, created_at: new Date(AT),
};

test("constructor refuses a missing packages/db adapter", () => {
  assert.throws(() => new PostgresLanguageStore(null), TypeError);
  assert.throws(() => new PostgresLanguageStore({}), TypeError);
});

test("writes run in tenant RLS context", async () => {
  const { store, calls } = fakeStore([
    { match: "INSERT INTO language_enrollments" },
  ]);
  const enrollment = {
    id: "enrollment_1", tenantId: TENANT, learnerId: "learner_1",
    languageCode: "en", sourceLanguageCode: "bn", dailyGoalXp: 50,
    dailyNewLimit: 20, xp: 0, streakDays: 0, lastActivityDate: null,
    createdAt: AT, updatedAt: AT, version: 1,
  };
  assert.deepEqual(await store.upsertEnrollment(enrollment), enrollment);
  assert.match(calls[1].sql, /set_config\('app\.tenant_id'/);
  assert.deepEqual(calls[1].params, [TENANT]);
  assert.equal(calls.at(-1).sql, "COMMIT");
});

test("insertAttempt replay returns stored attempt, XP never double-grants", async () => {
  const { store } = fakeStore([
    { match: "INSERT INTO language_attempts", rows: [attemptRow] },
    { match: "INSERT INTO language_attempts", rows: [] },
    { match: "FROM language_attempts WHERE tenant_id", rows: [attemptRow] },
  ]);
  assert.deepEqual(await store.insertAttempt(attempt),
    { ...attempt, duplicate: false });
  const replay = await store.insertAttempt({ ...attempt, id: "attempt_9" });
  assert.equal(replay.duplicate, true);
  assert.equal(replay.id, "attempt_1");
  assert.deepEqual(replay.result, { xpGranted: 10, totalXp: 10 });
});

test("hydrate: one tenant restored, draft content invisible to learner", async () => {
  const enrollmentRow = {
    id: "enrollment_1", tenant_id: TENANT, learner_id: "learner_1",
    language_code: "en", source_language_code: "bn", daily_goal_xp: 50,
    daily_new_limit: 20, xp: "10", streak_days: 1,
    last_activity_date: new Date(2026, 11, 20), version: 2,
    created_at: new Date(AT), updated_at: new Date(AT),
  };
  const vocabRow = (id, term, status) => ({
    id, tenant_id: TENANT, language_code: "en", term,
    meaning_bn: "অর্থ", example: null, example_bn: null, cefr: "A1",
    skill: "vocabulary", source: "authored-pack-v1", status,
    created_by: "admin_1", version: 1,
    created_at: new Date(AT), updated_at: new Date(AT),
  });
  const cardRow = {
    id: "card_1", tenant_id: TENANT, learner_id: "learner_1",
    enrollment_id: "enrollment_1", vocab_id: "vocab_1",
    language_code: "en", repetitions: 1, ease_factor: "2.50",
    interval_days: 1, due_date: new Date(2026, 11, 20), lapses: 0,
    reviews: 1, last_grade: 4, last_reviewed_date: new Date(2026, 11, 19),
    introduced_date: new Date(2026, 11, 19), suspended: false, version: 2,
    created_at: new Date(AT), updated_at: new Date(AT),
  };
  const { store, calls, queue } = fakeStore([
    { match: "FROM language_enrollments", rows: [enrollmentRow] },
    { match: "FROM language_vocab", rows: [
      vocabRow("vocab_1", "apple", "published"),
      vocabRow("vocab_2", "secret-draft", "draft"),
    ] },
    { match: "FROM language_frames", rows: [] },
    { match: "FROM language_cards", rows: [cardRow] },
    { match: "FROM language_drills", rows: [] },
    { match: "FROM language_attempts", rows: [attemptRow] },
    { match: "FROM language_events", rows: [] },
    { match: "FROM language_kill_switches",
      rows: [{ scope: "drills", enabled: false }] },
  ]);
  const service = await store.hydrate(TENANT, null,
    { clock: () => new Date(AT) });
  assert.equal(queue.length, 0);
  assert.match(calls[1].sql, /set_config\('app\.tenant_id'/);
  const learner = { tenantId: TENANT, userId: "learner_1" };
  const listed = service.listVocab(learner, { languageCode: "en" });
  assert.deepEqual(listed.items.map((v) => v.term), ["apple"]); // no draft
  const due = service.dueQueue(learner,
    { languageCode: "en", today: "2026-12-20" });
  assert.equal(due.totalDue, 1);
  assert.equal(due.items[0].card.easeFactor, 2.5); // NUMERIC string -> number
  const progress = service.getProgress(learner,
    { languageCode: "en", today: "2026-12-20" });
  assert.equal(progress.totalXp, 10); // BIGINT string -> int
  assert.equal(service.killSwitch.isEnabled("drills"), false);
  // Another tenant's actor sees nothing of this tenant.
  assert.throws(() => service.getProgress(
    { tenantId: "tenant_2", userId: "learner_1" },
    { languageCode: "en", today: "2026-12-20" }),
    (err) => err.code === "NOT_ENROLLED");
});

test("event relay: markEventsRelayed updates only unrelayed rows; loadKillSwitch", async () => {
  const { store, calls } = fakeStore([
    { match: "UPDATE language_events SET relayed_at", rows: [{ id: "ev_1" }] },
    { match: "UPDATE language_events SET relayed_at", rows: [] },
    { match: "FROM language_kill_switches",
      rows: [{ scope: "drills", enabled: false }] },
  ]);
  assert.equal(await store.markEventsRelayed(TENANT, []), 0);
  assert.equal(await store.markEventsRelayed(TENANT, ["ev_1", "ev_2"]), 1);
  const updates = calls.filter((c) => c.sql.includes("UPDATE language_events"));
  assert.equal(updates.length, 2);
  assert.match(updates[0].sql, /relayed_at IS NULL/);
  assert.deepEqual(updates[0].params, [TENANT, "ev_1", null]);
  const ks = await store.loadKillSwitch();
  assert.equal(ks.isEnabled("drills"), false);
});
