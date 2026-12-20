import { LearningError } from "./errors.ts";
import {
  clone,
  createInMemoryRepository,
  type IdempotencyRecord,
  type LearningRepository,
} from "./repository.ts";
import type {
  Certificate,
  Course,
  CourseReview,
  Enrollment,
  LearningEvent,
  LearningPath,
  Lesson,
  Quiz,
  QuizAttempt,
  SrsCard,
} from "./types.ts";

/**
 * PostgreSQL persistence for Learning over the packages/db adapter port.
 *
 * Host wiring (coordinator-owned):
 *   import { createPostgresAdapter } from ".../packages/db/src/index.js";
 *   const pg = new PostgresLearningStore(createPostgresAdapter({ env }));
 *   const repo = await pg.hydrate(tenantId);   // LearningRepository
 *   const service = new LearningService(repo, options);
 * Requires migrations 0001 + 0002 applied.
 *
 * Honest scope: LearningService is synchronous over the in-memory
 * LearningRepository Maps, so this adapter is the durable layer beside
 * it, NOT a drop-in repository: hydrate() loads one tenant's snapshot
 * and the write methods persist each record in the exact shapes the
 * service produces (insert* for new rows, save* mirroring
 * repository.saveVersioned's optimistic-concurrency contract).
 * Wiring every service mutation through to these writes (or making the
 * service async) is host/coordinator work; nothing here claims the
 * live service is already database-backed, and no live PostgreSQL has
 * been exercised by the tests (recording fake pool).
 *
 * Isolation: every learning_* table is FORCE RLS on app.tenant_id
 * (0002, uuid-shaped), so every operation runs through
 * db.withTenant(tenantId, ...) when the adapter provides it AND filters
 * tenant_id in SQL. Hydrate is per-tenant by construction; a
 * cross-tenant load would need the BYPASSRLS service role and is
 * deliberately not offered. Tenant/account/entity ids must therefore
 * be UUIDs in production (the service default idGen is randomUUID);
 * a non-uuid tenant id matches no rows under 0002 instead of leaking.
 * Certificate serial verification is cross-tenant in the service
 * (public serial + code): against PostgreSQL that lookup needs the
 * service role; findCertificateBySerial below is that one plain
 * (pre-context) read and must only run on the service connection.
 *
 * Types: price_minor is BIGINT and ease_factor NUMERIC, both returned
 * by pg as strings; converted with checks, never rounded silently.
 * DATE columns are selected ::text so a learner-local calendar date
 * round-trips exactly, with no timezone shift.
 */

export interface PostgresDbPort {
  query(text: string, params?: unknown[]): Promise<{ rows: any[]; rowCount: number }>;
  transaction<T>(fn: (tx: PostgresDbPort) => Promise<T>): Promise<T>;
  withTenant?<T>(tenantId: string, fn: (tx: PostgresDbPort) => Promise<T>): Promise<T>;
}

type Kind = "raw" | "iso" | "isoOpt" | "date" | "dateOpt" | "json" | "bigint" | "numeric";
interface Col { db: string; field: string; kind: Kind }
const c = (db: string, field: string, kind: Kind = "raw"): Col => ({ db, field, kind });

const BASE: Col[] = [
  c("id", "id"), c("tenant_id", "tenantId"), c("version_no", "versionNo"),
  c("created_at", "createdAt", "iso"), c("updated_at", "updatedAt", "iso"),
  c("created_by", "createdBy"),
];

interface Spec<T> { table: string; cols: Col[]; label: string }

const COURSES: Spec<Course> = { table: "learning_courses", label: "Course", cols: [
  ...BASE, c("status", "status"), c("slug", "slug"), c("title_bn", "titleBn"),
  c("title_en", "titleEn"), c("description_bn", "descriptionBn"),
  c("description_en", "descriptionEn"), c("level", "level"),
  c("price_minor", "priceMinor", "bigint"), c("currency", "currency"),
  c("sequential", "sequential"), c("pass_percent", "passPercent"),
  c("prerequisite_course_ids", "prerequisiteCourseIds", "json"),
  c("owner_id", "ownerId"),
]};
const LESSONS: Spec<Lesson> = { table: "learning_lessons", label: "Lesson", cols: [
  ...BASE, c("status", "status"), c("course_id", "courseId"), c("slug", "slug"),
  c("title_bn", "titleBn"), c("title_en", "titleEn"), c("kind", "kind"),
  c("position", "position"), c("duration_sec", "durationSec"),
  c("free_preview", "freePreview"), c("content_ref", "contentRef"),
]};
const ENROLLMENTS: Spec<Enrollment> = { table: "learning_enrollments", label: "Enrollment", cols: [
  ...BASE, c("status", "status"), c("course_id", "courseId"),
  c("learner_id", "learnerId"),
  c("completed_lesson_ids", "completedLessonIds", "json"), c("xp", "xp"),
  c("streak_days", "streakDays"),
  c("last_activity_date", "lastActivityDate", "dateOpt"),
  c("best_quiz_percent", "bestQuizPercent"), c("quiz_passed", "quizPassed"),
  c("completed_at", "completedAt", "isoOpt"),
]};
const QUIZZES: Spec<Quiz> = { table: "learning_quizzes", label: "Quiz", cols: [
  ...BASE, c("status", "status"), c("course_id", "courseId"),
  c("title_bn", "titleBn"), c("title_en", "titleEn"),
  c("pass_percent", "passPercent"), c("max_attempts", "maxAttempts"),
  c("questions", "questions", "json"),
]};
const ATTEMPTS: Spec<QuizAttempt> = { table: "learning_quiz_attempts", label: "Quiz attempt", cols: [
  ...BASE, c("status", "status"), c("quiz_id", "quizId"),
  c("course_id", "courseId"), c("enrollment_id", "enrollmentId"),
  c("learner_id", "learnerId"), c("answers", "answers", "json"),
  c("correct_count", "correctCount"), c("score_percent", "scorePercent"),
  c("passed", "passed"),
]};
const CERTIFICATES: Spec<Certificate> = { table: "learning_certificates", label: "Certificate", cols: [
  ...BASE, c("status", "status"), c("enrollment_id", "enrollmentId"),
  c("course_id", "courseId"), c("learner_id", "learnerId"),
  c("serial", "serial"), c("verify_code_hash", "verifyCodeHash"),
  c("issued_at", "issuedAt", "iso"), c("revoked_at", "revokedAt", "isoOpt"),
  c("revoke_reason", "revokeReason"),
]};
const PATHS: Spec<LearningPath> = { table: "learning_paths", label: "Learning path", cols: [
  ...BASE, c("status", "status"), c("slug", "slug"), c("title_bn", "titleBn"),
  c("title_en", "titleEn"), c("course_ids", "courseIds", "json"),
]};
const REVIEWS: Spec<CourseReview> = { table: "learning_course_reviews", label: "Course review", cols: [
  ...BASE, c("status", "status"), c("course_id", "courseId"),
  c("learner_id", "learnerId"), c("rating", "rating"), c("body", "body"),
]};
const SRS_CARDS: Spec<SrsCard> = { table: "learning_srs_cards", label: "Card", cols: [
  ...BASE, c("status", "status"), c("learner_id", "learnerId"),
  c("front", "front"), c("back", "back"), c("repetitions", "repetitions"),
  c("ease_factor", "easeFactor", "numeric"),
  c("interval_days", "intervalDays"), c("due_date", "dueDate", "date"),
]};

function iso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return new Date(value as string).toISOString();
}

function fromDb(col: Col, value: any): any {
  switch (col.kind) {
    case "iso": return iso(value);
    case "isoOpt": return value === null || value === undefined ? null : iso(value);
    case "date": return String(value).slice(0, 10);
    case "dateOpt":
      return value === null || value === undefined ? null : String(value).slice(0, 10);
    case "json": return typeof value === "string" ? JSON.parse(value) : value;
    case "bigint": {
      const n = typeof value === "number" ? value : Number(value);
      if (!Number.isSafeInteger(n)) {
        throw new Error(`learning ${col.db} is not a safe integer: ${String(value)}`);
      }
      return n;
    }
    case "numeric": return Number(value);
    default: return value;
  }
}
function toDb(col: Col, value: any): unknown {
  if (value === undefined) return null;
  if (col.kind === "json") return JSON.stringify(value);
  return value;
}

/** SELECT list; DATE columns cast ::text (see header). */
function selectCols(spec: Spec<any>): string {
  return spec.cols
    .map((col) => (col.kind === "date" || col.kind === "dateOpt"
      ? `${col.db}::text AS ${col.db}` : col.db))
    .join(", ");
}
function toRow<T>(spec: Spec<T>, r: any): T {
  const out: any = {};
  for (const col of spec.cols) out[col.field] = fromDb(col, r[col.db]);
  return out as T;
}
function paramsOf(spec: Spec<any>, row: any): unknown[] {
  return spec.cols.map((col) => toDb(col, row[col.field]));
}

function pgCause(err: any): any {
  return err?.cause ?? err;
}
/** Unique backstops (slug, one enrollment/review, issued cert) -> CONFLICT. */
function mapDbError(err: any): LearningError | null {
  if (err instanceof LearningError) return err;
  const cause = pgCause(err);
  if (cause?.code === "23505") {
    return new LearningError("CONFLICT",
      `A record with this identity already exists (${String(cause.constraint ?? "unique")}).`);
  }
  return null;
}

export class PostgresLearningStore {
  private readonly db: PostgresDbPort;

  constructor(db: PostgresDbPort) {
    if (!db || typeof db.query !== "function" || typeof db.transaction !== "function") {
      throw new TypeError(
        "PostgresLearningStore needs a packages/db adapter ({ query, transaction, withTenant })");
    }
    this.db = db;
  }

  /** Tenant RLS context (a transaction) when the adapter supports it. */
  private async scoped<T>(
    tenantId: string,
    fn: (q: PostgresDbPort) => Promise<T>,
  ): Promise<T> {
    try {
      if (typeof this.db.withTenant === "function") {
        return await this.db.withTenant(tenantId, fn);
      }
      return await this.db.transaction(fn);
    } catch (err) {
      throw mapDbError(err) ?? err;
    }
  }

  private async insert<T extends { tenantId: string }>(spec: Spec<T>, row: T): Promise<T> {
    await this.scoped(row.tenantId, (q) => q.query(
      `INSERT INTO ${spec.table} (${spec.cols.map((col) => col.db).join(", ")}) ` +
        `VALUES (${spec.cols.map((_, i) => `$${i + 1}`).join(",")})`,
      paramsOf(spec, row)));
    return clone(row);
  }

  /**
   * Mirror repository.saveVersioned: one conditional UPDATE, so a stale
   * writer loses in SQL, never by read-then-write. Returns the saved
   * row (versionNo = expected + 1, updatedAt = nowIso).
   */
  private async save<T extends { id: string; tenantId: string; versionNo: number; updatedAt: string }>(
    spec: Spec<T>, row: T, expectedVersionNo: number, nowIso: string,
  ): Promise<T> {
    const next: T = { ...clone(row), versionNo: expectedVersionNo + 1, updatedAt: nowIso };
    const setCols = spec.cols
      .filter((col) => col.field !== "id" && col.field !== "tenantId");
    const sets = setCols.map((col, i) => `${col.db} = $${i + 1}`).join(", ");
    const n = setCols.length;
    const { rows } = await this.scoped(row.tenantId, (q) => q.query(
      `UPDATE ${spec.table} SET ${sets} ` +
        `WHERE id = $${n + 1} AND tenant_id = $${n + 2} AND version_no = $${n + 3} ` +
        "RETURNING id",
      [...setCols.map((col) => toDb(col, (next as any)[col.field])),
        row.id, row.tenantId, expectedVersionNo]));
    if (rows.length) return clone(next);
    // Distinguish absent/other-tenant from stale, exactly like the
    // in-memory repository (cross-tenant reads as NOT_FOUND).
    const found = await this.scoped(row.tenantId, (q) => q.query(
      `SELECT version_no FROM ${spec.table} WHERE id = $1 AND tenant_id = $2`,
      [row.id, row.tenantId]));
    if (!found.rows.length) throw new LearningError("NOT_FOUND", "Record not found.");
    throw new LearningError("CONFLICT",
      `Record changed since it was read (expected version ${expectedVersionNo}, ` +
        `found ${found.rows[0].version_no}). Re-read and retry.`,
      "versionNo");
  }

  private async get<T>(spec: Spec<T>, tenantId: string, id: string): Promise<T | null> {
    const { rows } = await this.scoped(tenantId, (q) => q.query(
      `SELECT ${selectCols(spec)} FROM ${spec.table} WHERE tenant_id = $1 AND id = $2`,
      [tenantId, id]));
    return rows.length ? toRow(spec, rows[0]) : null;
  }
  private async list<T>(spec: Spec<T>, tenantId: string): Promise<T[]> {
    const { rows } = await this.scoped(tenantId, (q) => q.query(
      `SELECT ${selectCols(spec)} FROM ${spec.table} WHERE tenant_id = $1 ` +
        "ORDER BY created_at, id",
      [tenantId]));
    return rows.map((r) => toRow(spec, r));
  }

  // ---- entity writes/reads (shapes are the service's own) ----
  insertCourse(row: Course): Promise<Course> { return this.insert(COURSES, row); }
  saveCourse(row: Course, expected: number, nowIso: string): Promise<Course> {
    return this.save(COURSES, row, expected, nowIso);
  }
  getCourse(tenantId: string, id: string): Promise<Course | null> {
    return this.get(COURSES, tenantId, id);
  }
  listCourses(tenantId: string): Promise<Course[]> { return this.list(COURSES, tenantId); }

  insertLesson(row: Lesson): Promise<Lesson> { return this.insert(LESSONS, row); }
  saveLesson(row: Lesson, expected: number, nowIso: string): Promise<Lesson> {
    return this.save(LESSONS, row, expected, nowIso);
  }
  listLessons(tenantId: string): Promise<Lesson[]> { return this.list(LESSONS, tenantId); }

  insertEnrollment(row: Enrollment): Promise<Enrollment> {
    return this.insert(ENROLLMENTS, row);
  }
  saveEnrollment(row: Enrollment, expected: number, nowIso: string): Promise<Enrollment> {
    return this.save(ENROLLMENTS, row, expected, nowIso);
  }
  listEnrollments(tenantId: string): Promise<Enrollment[]> {
    return this.list(ENROLLMENTS, tenantId);
  }

  insertQuiz(row: Quiz): Promise<Quiz> { return this.insert(QUIZZES, row); }
  saveQuiz(row: Quiz, expected: number, nowIso: string): Promise<Quiz> {
    return this.save(QUIZZES, row, expected, nowIso);
  }
  listQuizzes(tenantId: string): Promise<Quiz[]> { return this.list(QUIZZES, tenantId); }

  /** Attempts are insert-only in the service; there is no saveAttempt. */
  insertAttempt(row: QuizAttempt): Promise<QuizAttempt> {
    return this.insert(ATTEMPTS, row);
  }
  listAttempts(tenantId: string): Promise<QuizAttempt[]> {
    return this.list(ATTEMPTS, tenantId);
  }

  insertCertificate(row: Certificate): Promise<Certificate> {
    return this.insert(CERTIFICATES, row);
  }
  saveCertificate(row: Certificate, expected: number, nowIso: string): Promise<Certificate> {
    return this.save(CERTIFICATES, row, expected, nowIso);
  }
  listCertificates(tenantId: string): Promise<Certificate[]> {
    return this.list(CERTIFICATES, tenantId);
  }
  /**
   * Public serial lookup (service.verifyCertificate is cross-tenant).
   * Pre-context read: service connection only (see header). Returns
   * the full row incl. verifyCodeHash; never expose it to callers.
   */
  async findCertificateBySerial(serial: string): Promise<Certificate | null> {
    try {
      const { rows } = await this.db.query(
        `SELECT ${selectCols(CERTIFICATES)} FROM learning_certificates WHERE serial = $1`,
        [serial]);
      return rows.length ? toRow(CERTIFICATES, rows[0]) : null;
    } catch (err) {
      throw mapDbError(err) ?? err;
    }
  }

  insertPath(row: LearningPath): Promise<LearningPath> { return this.insert(PATHS, row); }
  savePath(row: LearningPath, expected: number, nowIso: string): Promise<LearningPath> {
    return this.save(PATHS, row, expected, nowIso);
  }
  listPaths(tenantId: string): Promise<LearningPath[]> { return this.list(PATHS, tenantId); }

  insertReview(row: CourseReview): Promise<CourseReview> {
    return this.insert(REVIEWS, row);
  }
  saveReview(row: CourseReview, expected: number, nowIso: string): Promise<CourseReview> {
    return this.save(REVIEWS, row, expected, nowIso);
  }
  listReviews(tenantId: string): Promise<CourseReview[]> {
    return this.list(REVIEWS, tenantId);
  }

  insertSrsCard(row: SrsCard): Promise<SrsCard> { return this.insert(SRS_CARDS, row); }
  saveSrsCard(row: SrsCard, expected: number, nowIso: string): Promise<SrsCard> {
    return this.save(SRS_CARDS, row, expected, nowIso);
  }
  listSrsCards(tenantId: string): Promise<SrsCard[]> {
    return this.list(SRS_CARDS, tenantId);
  }

  // ---- idempotency (service storeKey: tenant:actor:operation:key) ----
  async getIdempotency(
    tenantId: string, actorId: string, operation: string, key: string,
  ): Promise<IdempotencyRecord | null> {
    const { rows } = await this.scoped(tenantId, (q) => q.query(
      "SELECT fingerprint, result_json FROM learning_idempotency_keys " +
        "WHERE tenant_id = $1 AND actor_id = $2 AND operation = $3 AND key = $4",
      [tenantId, actorId, operation, key]));
    if (!rows.length) return null;
    const result = rows[0].result_json;
    return {
      fingerprint: rows[0].fingerprint,
      resultJson: typeof result === "string" ? result : JSON.stringify(result),
    };
  }
  /** True only for the caller that recorded it; replays insert nothing. */
  async putIdempotency(
    tenantId: string, actorId: string, operation: string, key: string,
    record: IdempotencyRecord,
  ): Promise<boolean> {
    let resultJson: unknown;
    try { resultJson = JSON.parse(record.resultJson); }
    catch { resultJson = record.resultJson; }
    const { rows } = await this.scoped(tenantId, (q) => q.query(
      "INSERT INTO learning_idempotency_keys " +
        "(tenant_id, actor_id, operation, key, fingerprint, result_json) " +
        "VALUES ($1,$2,$3,$4,$5,$6::jsonb) " +
        "ON CONFLICT (tenant_id, actor_id, operation, key) DO NOTHING RETURNING key",
      [tenantId, actorId, operation, key, record.fingerprint,
        JSON.stringify(resultJson)]));
    return rows.length > 0;
  }

  // ---- audit/outbox events (seq is DB-generated; relayed_at = drained) ----
  async appendEvent(event: Omit<LearningEvent, "seq">): Promise<LearningEvent> {
    const { rows } = await this.scoped(event.tenantId, (q) => q.query(
      "INSERT INTO learning_events (tenant_id, actor_id, action, entity, entity_id, summary, at) " +
        "VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING seq",
      [event.tenantId, event.actorId, event.action, event.entity,
        event.entityId, event.summary, event.at]));
    return { ...event, seq: Number(rows[0].seq) };
  }
  async listUnrelayedEvents(tenantId: string, limit = 1000): Promise<LearningEvent[]> {
    const { rows } = await this.scoped(tenantId, (q) => q.query(
      "SELECT seq, tenant_id, actor_id, action, entity, entity_id, summary, at " +
        "FROM learning_events WHERE tenant_id = $1 AND relayed_at IS NULL " +
        "ORDER BY seq LIMIT $2",
      [tenantId, limit]));
    return rows.map((r) => ({
      seq: Number(r.seq), tenantId: r.tenant_id, actorId: r.actor_id,
      action: r.action, entity: r.entity, entityId: r.entity_id,
      summary: r.summary, at: iso(r.at),
    }));
  }
  /** Mark drained events relayed (the drainEvents counterpart). */
  async markEventsRelayed(
    tenantId: string, upToSeq: number, relayedAtIso: string,
  ): Promise<number> {
    const { rows } = await this.scoped(tenantId, (q) => q.query(
      "UPDATE learning_events SET relayed_at = $3 WHERE tenant_id = $1 " +
        "AND seq <= $2 AND relayed_at IS NULL RETURNING seq",
      [tenantId, upToSeq, relayedAtIso]));
    return rows.length;
  }

  // ---- snapshot / hydrate ----

  /**
   * Load one tenant into a LearningRepository for LearningService.
   * Only unrelayed events come back (drained ones stay drained);
   * nextEventSeq continues after the highest loaded seq.
   */
  async hydrate(
    tenantId: string,
    repo: LearningRepository = createInMemoryRepository(),
  ): Promise<LearningRepository> {
    const fill = <T extends { id: string }>(map: Map<string, T>, rows: T[]) => {
      for (const row of rows) map.set(row.id, row);
    };
    fill(repo.courses, await this.listCourses(tenantId));
    fill(repo.lessons, await this.listLessons(tenantId));
    fill(repo.enrollments, await this.listEnrollments(tenantId));
    fill(repo.quizzes, await this.listQuizzes(tenantId));
    fill(repo.attempts, await this.listAttempts(tenantId));
    fill(repo.certificates, await this.listCertificates(tenantId));
    fill(repo.paths, await this.listPaths(tenantId));
    fill(repo.reviews, await this.listReviews(tenantId));
    fill(repo.srsCards, await this.listSrsCards(tenantId));
    const { rows } = await this.scoped(tenantId, (q) => q.query(
      "SELECT actor_id, operation, key, fingerprint, result_json " +
        "FROM learning_idempotency_keys WHERE tenant_id = $1",
      [tenantId]));
    for (const r of rows) {
      repo.idempotency.set(`${tenantId}:${r.actor_id}:${r.operation}:${r.key}`, {
        fingerprint: r.fingerprint,
        resultJson: typeof r.result_json === "string"
          ? r.result_json : JSON.stringify(r.result_json),
      });
    }
    repo.events = await this.listUnrelayedEvents(tenantId, 100000);
    repo.nextEventSeq = repo.events.reduce((m, e) => Math.max(m, e.seq), 0) + 1;
    return repo;
  }
}

export function createPostgresLearningStore(db: PostgresDbPort): PostgresLearningStore {
  return new PostgresLearningStore(db);
}
