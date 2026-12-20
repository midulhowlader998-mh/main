import { test } from "node:test";
import assert from "node:assert/strict";
// Real packages/db adapter over a recording fake pool: transaction
// framing, withTenant set_config and DbError wrapping are genuine,
// only the server is scripted. No live PostgreSQL is claimed.
// @ts-ignore - JS package, no types in this workspace
import { createPostgresAdapter } from "../../../../../../packages/db/src/index.js";
import { PostgresLearningStore } from "../postgres-store.ts";
import { LearningService } from "../service.ts";
import type { Course } from "../types.ts";

function fakeStore(script: any[]) {
  const calls: any[] = [];
  const queue = [...script];
  async function query(text: string, params: unknown[] = []) {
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
  return { store: new PostgresLearningStore(createPostgresAdapter({ pool })), calls, queue };
}

const pgError = (code: string, constraint: string) =>
  Object.assign(new Error(`duplicate key ${constraint}`), { code, constraint });

const TENANT = "11111111-1111-4111-8111-111111111111";
const TEACHER = "22222222-2222-4222-8222-222222222222";
const COURSE_ID = "33333333-3333-4333-8333-333333333333";
const AT = "2026-12-20T10:00:00.000Z";

const course: Course = {
  id: COURSE_ID, tenantId: TENANT, versionNo: 1, createdAt: AT, updatedAt: AT,
  createdBy: TEACHER, status: "published", slug: "english-basics",
  titleBn: "ইংরেজি ভিত্তি", titleEn: "English Basics",
  descriptionBn: "", descriptionEn: "", level: "beginner",
  priceMinor: 50000, currency: "BDT", sequential: true, passPercent: 60,
  prerequisiteCourseIds: [], ownerId: TEACHER,
};
// pg row: bigint as string, jsonb parsed, timestamptz as Date.
const courseRow = {
  id: COURSE_ID, tenant_id: TENANT, version_no: 1,
  created_at: new Date(AT), updated_at: new Date(AT), created_by: TEACHER,
  status: "published", slug: "english-basics", title_bn: "ইংরেজি ভিত্তি",
  title_en: "English Basics", description_bn: "", description_en: "",
  level: "beginner", price_minor: "50000", currency: "BDT",
  sequential: true, pass_percent: 60, prerequisite_course_ids: [],
  owner_id: TEACHER,
};

test("constructor refuses a missing packages/db adapter", () => {
  assert.throws(() => new PostgresLearningStore(null as any), TypeError);
  assert.throws(() => new PostgresLearningStore({} as any), TypeError);
});

test("insertCourse runs in the tenant RLS context and serialises jsonb", async () => {
  const { store, calls } = fakeStore([{ match: "INSERT INTO learning_courses" }]);
  assert.deepEqual(await store.insertCourse(course), course);
  assert.equal(calls[0].sql, "BEGIN");
  assert.match(calls[1].sql, /set_config\('app\.tenant_id'/);
  assert.deepEqual(calls[1].params, [TENANT]);
  const insert = calls.find((c) => c.sql.includes("INSERT INTO learning_courses"));
  assert.equal(insert.params[17], "[]"); // prerequisite_course_ids jsonb
  assert.equal(calls.at(-1).sql, "COMMIT");
});

test("slug unique backstop maps to CONFLICT", async () => {
  const { store } = fakeStore([
    { match: "INSERT INTO learning_courses",
      error: pgError("23505", "learning_courses_tenant_slug_uq") },
  ]);
  await assert.rejects(store.insertCourse(course),
    (err: any) => err.code === "CONFLICT" && err.status === 409);
});

test("saveCourse is one conditional UPDATE; stale loses, absent is NOT_FOUND", async () => {
  const { store, calls } = fakeStore([
    { match: "UPDATE learning_courses SET", rows: [{ id: COURSE_ID }] },
    { match: "UPDATE learning_courses SET", rows: [] },
    { match: "SELECT version_no FROM learning_courses", rows: [{ version_no: 3 }] },
    { match: "UPDATE learning_courses SET", rows: [] },
    { match: "SELECT version_no FROM learning_courses", rows: [] },
  ]);
  const saved = await store.saveCourse({ ...course, titleEn: "New" }, 1, AT);
  assert.equal(saved.versionNo, 2);
  const update = calls.find((c) => c.sql.includes("UPDATE learning_courses"));
  assert.match(update.sql, /WHERE id = \$\d+ AND tenant_id = \$\d+ AND version_no = \$\d+/);
  assert.equal(update.params.at(-1), 1); // expected version
  await assert.rejects(store.saveCourse(course, 1, AT),
    (err: any) => err.code === "CONFLICT" && /found 3/.test(err.message));
  await assert.rejects(store.saveCourse(course, 1, AT),
    (err: any) => err.code === "NOT_FOUND");
});

test("getCourse maps bigint/jsonb/Date; srs card maps numeric + date text", async () => {
  const { store, calls } = fakeStore([
    { match: "FROM learning_courses WHERE tenant_id", rows: [courseRow] },
    { match: "FROM learning_srs_cards WHERE tenant_id", rows: [{
      id: "44444444-4444-4444-8444-444444444444", tenant_id: TENANT,
      version_no: 2, created_at: AT, updated_at: AT, created_by: TEACHER,
      status: "active", learner_id: TEACHER, front: "apple", back: "আপেল",
      repetitions: 1, ease_factor: "2.36", interval_days: 1,
      due_date: "2026-12-21",
    }] },
  ]);
  assert.deepEqual(await store.getCourse(TENANT, COURSE_ID), course);
  const cards = await store.listSrsCards(TENANT);
  assert.equal(cards[0].easeFactor, 2.36);
  assert.equal(cards[0].dueDate, "2026-12-21");
  assert.match(calls.at(-2).sql, /due_date::text/);
});

test("idempotency put is insert-once; get round-trips resultJson", async () => {
  const record = { fingerprint: '{"courseId":"x"}', resultJson: '{"id":"e1"}' };
  const { store } = fakeStore([
    { match: "INSERT INTO learning_idempotency_keys", rows: [{ key: "k1" }] },
    { match: "INSERT INTO learning_idempotency_keys", rows: [] },
    { match: "FROM learning_idempotency_keys",
      rows: [{ fingerprint: record.fingerprint, result_json: { id: "e1" } }] },
  ]);
  assert.equal(await store.putIdempotency(TENANT, TEACHER, "enroll", "k1", record), true);
  assert.equal(await store.putIdempotency(TENANT, TEACHER, "enroll", "k1", record), false);
  assert.deepEqual(await store.getIdempotency(TENANT, TEACHER, "enroll", "k1"), record);
});

test("events append with DB seq, list unrelayed, mark relayed", async () => {
  const { store } = fakeStore([
    { match: "INSERT INTO learning_events", rows: [{ seq: "7" }] },
    { match: "FROM learning_events WHERE tenant_id", rows: [{
      seq: "7", tenant_id: TENANT, actor_id: TEACHER, action: "course.created",
      entity: "course", entity_id: COURSE_ID, summary: "created", at: new Date(AT),
    }] },
    { match: "UPDATE learning_events SET relayed_at", rows: [{ seq: "7" }] },
  ]);
  const event = await store.appendEvent({
    tenantId: TENANT, actorId: TEACHER, action: "course.created",
    entity: "course", entityId: COURSE_ID, summary: "created", at: AT,
  });
  assert.equal(event.seq, 7);
  const listed = await store.listUnrelayedEvents(TENANT);
  assert.deepEqual(listed, [event]);
  assert.equal(await store.markEventsRelayed(TENANT, 7, AT), 1);
});

test("hydrate loads a repository the real LearningService can serve from", async () => {
  const empty = (match: string) => ({ match, rows: [] });
  const { store, queue } = fakeStore([
    { match: "FROM learning_courses WHERE tenant_id", rows: [courseRow] },
    empty("FROM learning_lessons WHERE tenant_id"),
    empty("FROM learning_enrollments WHERE tenant_id"),
    empty("FROM learning_quizzes WHERE tenant_id"),
    empty("FROM learning_quiz_attempts WHERE tenant_id"),
    empty("FROM learning_certificates WHERE tenant_id"),
    empty("FROM learning_paths WHERE tenant_id"),
    empty("FROM learning_course_reviews WHERE tenant_id"),
    empty("FROM learning_srs_cards WHERE tenant_id"),
    { match: "FROM learning_idempotency_keys WHERE tenant_id", rows: [{
      actor_id: TEACHER, operation: "enroll", key: "k1",
      fingerprint: "{}", result_json: { id: "e1" },
    }] },
    { match: "FROM learning_events WHERE tenant_id", rows: [{
      seq: "3", tenant_id: TENANT, actor_id: TEACHER, action: "course.created",
      entity: "course", entity_id: COURSE_ID, summary: "created", at: AT,
    }] },
  ]);
  const repo = await store.hydrate(TENANT);
  assert.equal(queue.length, 0);
  assert.equal(repo.nextEventSeq, 4);
  assert.deepEqual(repo.idempotency.get(`${TENANT}:${TEACHER}:enroll:k1`),
    { fingerprint: "{}", resultJson: '{"id":"e1"}' });
  const service = new LearningService(repo);
  const learner = { accountId: TEACHER, tenantId: TENANT, roles: ["learner" as const] };
  const page = await service.listCourses(learner, {});
  assert.equal(page.total, 1);
  assert.equal(page.items[0].slug, "english-basics");
  assert.equal(page.items[0].priceMinor, 50000);
  // Another tenant sees nothing from this tenant's snapshot.
  const outsider = { ...learner, tenantId: "99999999-9999-4999-8999-999999999999" };
  assert.equal((await service.listCourses(outsider, {})).total, 0);
});
