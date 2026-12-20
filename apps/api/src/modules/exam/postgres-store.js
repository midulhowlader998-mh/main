import { ExamError } from "./errors.js";
import { KillSwitch } from "./kill-switch.js";
import { ExamStore } from "./store.js";

/**
 * PostgreSQL persistence for Exam over the packages/db adapter port.
 *
 * Host wiring (coordinator-owned):
 *   import { createPostgresAdapter } from ".../packages/db/src/index.js";
 *   const pg = new PostgresExamStore(createPostgresAdapter({ env }));
 *   const store = await pg.hydrate(tenantId);      // ExamStore
 *   const service = new ExamService({ store, killSwitch: await pg.hydrateKillSwitch() });
 * Requires migrations 0001 + 0002 + 0003 applied (0003 persists
 * question author order).
 *
 * Honest scope: ExamService is synchronous over the in-memory
 * ExamStore, so this adapter is the durable layer beside it, NOT a
 * drop-in store: hydrate(tenantId) loads one tenant's exams/attempts
 * and the write methods persist each record in the exact shapes the
 * service produces, with the race-prone transitions conditional in
 * SQL (submit only from in_progress, CQ marking only at the expected
 * attempt version, one open attempt per student+exam). Wiring every
 * service mutation through to these writes (or making the service
 * async) is host/coordinator work; nothing here claims the live
 * service is already database-backed, and no live PostgreSQL has
 * been exercised by the tests (recording fake pool).
 *
 * Answer-key safety: question definitions (MCQ correctOptionIds, CQ
 * rubrics) are stored/loaded whole because that is server state;
 * no method here is a student view -- ExamService.#view remains the
 * only stripping gate, exactly as 0001 states.
 *
 * Isolation: exam_* tenant tables are FORCE RLS on app.tenant_id
 * (0001), so every tenant operation runs through
 * db.withTenant(tenantId, ...) when the adapter provides it AND
 * filters tenant_id in SQL. Kill-switch history is deny-all for the
 * app role (0002): load/append only work on the BYPASSRLS service
 * connection. Marks are NUMERIC (pg returns strings); converted
 * with Number, never rounded.
 */

const EXAM_COLS =
  "id, tenant_id, title, subject, status, starts_at, ends_at, " +
  "total_marks, pass_mark, negative_mark_per_wrong, grace_minutes, " +
  "max_attempts, results_published, results_published_at, created_at, " +
  "published_at, closed_at";
const ATTEMPT_COLS =
  "id, tenant_id, exam_id, student_id, attempt_no, status, started_at, " +
  "submitted_at, idempotency_key, submit_fingerprint, version";

function iso(value) {
  if (value instanceof Date) return value.toISOString();
  return new Date(value).toISOString();
}
function isoOpt(value) {
  return value === null || value === undefined ? null : iso(value);
}
function json(value) {
  return typeof value === "string" ? JSON.parse(value) : value;
}

function toExam(r, questions = []) {
  return {
    tenantId: r.tenant_id, id: r.id, title: r.title,
    subject: r.subject ?? null, startsAt: isoOpt(r.starts_at),
    endsAt: isoOpt(r.ends_at), passMark: Number(r.pass_mark),
    negativeMarkPerWrong: Number(r.negative_mark_per_wrong),
    graceMinutes: Number(r.grace_minutes), maxAttempts: r.max_attempts,
    questions, totalMarks: Number(r.total_marks), status: r.status,
    resultsPublished: r.results_published,
    resultsPublishedAt: isoOpt(r.results_published_at),
    createdAt: iso(r.created_at), publishedAt: isoOpt(r.published_at),
    closedAt: isoOpt(r.closed_at),
  };
}
function examParams(e) {
  return [e.id, e.tenantId, e.title, e.subject ?? null, e.status,
    e.startsAt ?? null, e.endsAt ?? null, e.totalMarks, e.passMark,
    e.negativeMarkPerWrong, e.graceMinutes, e.maxAttempts,
    Boolean(e.resultsPublished), e.resultsPublishedAt ?? null, e.createdAt,
    e.publishedAt ?? null, e.closedAt ?? null];
}
function toAttempt(r, answers = {}, cqMarks = {}, markingHistory = []) {
  return {
    id: r.id, tenantId: r.tenant_id, examId: r.exam_id,
    studentId: r.student_id, attemptNo: r.attempt_no, status: r.status,
    startedAt: iso(r.started_at), submittedAt: isoOpt(r.submitted_at),
    answers, cqMarks, markingHistory,
    idempotencyKey: r.idempotency_key ?? null,
    submitFingerprint: r.submit_fingerprint ?? null, version: r.version,
  };
}
function attemptParams(a) {
  return [a.id, a.tenantId, a.examId, a.studentId, a.attemptNo, a.status,
    a.startedAt, a.submittedAt ?? null, a.idempotencyKey ?? null,
    a.submitFingerprint ?? null, a.version];
}

function pgCause(err) {
  return err?.cause ?? err;
}
function mapDbError(err) {
  if (err instanceof ExamError) return err;
  const cause = pgCause(err);
  if (cause?.code !== "23505") return null;
  const constraint = String(cause.constraint ?? "");
  if (constraint.includes("one_open")) {
    return new ExamError("CONFLICT",
      "student already has an open attempt for this exam; resume it");
  }
  return new ExamError("CONFLICT",
    `duplicate record (${constraint || "unique constraint"})`);
}

const placeholders = (n) => Array.from({ length: n }, (_, i) => `$${i + 1}`).join(",");

export class PostgresExamStore {
  constructor(db) {
    if (!db || typeof db.query !== "function" || typeof db.transaction !== "function") {
      throw new TypeError(
        "PostgresExamStore needs a packages/db adapter ({ query, transaction, withTenant })");
    }
    this.db = db;
  }

  async #scoped(tenantId, fn) {
    try {
      if (typeof this.db.withTenant === "function") {
        return await this.db.withTenant(tenantId, fn);
      }
      return await this.db.transaction(fn);
    } catch (err) {
      throw mapDbError(err) ?? err;
    }
  }
  async #guard(fn) {
    try { return await fn(); }
    catch (err) { throw mapDbError(err) ?? err; }
  }

  // ---- exams + questions (definition JSONB, author order kept) ----
  async insertExam(exam) {
    return this.#scoped(exam.tenantId, async (tx) => {
      await tx.query(
        `INSERT INTO exam_exams (${EXAM_COLS}) VALUES (${placeholders(17)})`,
        examParams(exam));
      for (const [position, q] of exam.questions.entries()) {
        await tx.query(
          "INSERT INTO exam_questions (tenant_id, exam_id, id, type, marks, " +
            "definition, position) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7)",
          [exam.tenantId, exam.id, q.id, q.type, q.marks,
            JSON.stringify(q), position]);
      }
      return structuredClone(exam);
    });
  }

  /** Persist exam-row mutations (publish/close/publishResults). */
  async saveExam(exam) {
    const sets = EXAM_COLS.split(", ").slice(2)
      .map((col, i) => `${col} = $${i + 3}`).join(", ");
    const { rows } = await this.#scoped(exam.tenantId, (q) => q.query(
      `UPDATE exam_exams SET ${sets} WHERE tenant_id = $2 AND id = $1 ` +
        "RETURNING id",
      examParams(exam)));
    if (!rows.length) {
      throw new ExamError("NOT_FOUND",
        `exam "${exam.id}" not found in this tenant`);
    }
    return structuredClone(exam);
  }

  async getExam(tenantId, examId) {
    return this.#scoped(tenantId, async (q) => {
      const { rows } = await q.query(
        `SELECT ${EXAM_COLS} FROM exam_exams WHERE tenant_id = $1 AND id = $2`,
        [tenantId, examId]);
      if (!rows.length) return null;
      const questions = await q.query(
        "SELECT definition FROM exam_questions WHERE tenant_id = $1 " +
          "AND exam_id = $2 ORDER BY position",
        [tenantId, examId]);
      return toExam(rows[0], questions.rows.map((r) => json(r.definition)));
    });
  }

  // ---- attempts ----
  /** Insert-only; one-open / attempt_no backstops map to CONFLICT. */
  async insertAttempt(attempt) {
    await this.#scoped(attempt.tenantId, (q) => q.query(
      `INSERT INTO exam_attempts (${ATTEMPT_COLS}) VALUES (${placeholders(11)})`,
      attemptParams(attempt)));
    return structuredClone(attempt);
  }

  /**
   * Submit atomically: the status flip is conditional on
   * in_progress, so exactly one submitter wins; answers land in the
   * same transaction. Loser gets ALREADY_SUBMITTED (idempotent
   * replay with the same key is the caller's service-level check).
   */
  async submitAttempt(attempt) {
    return this.#scoped(attempt.tenantId, async (tx) => {
      const { rows } = await tx.query(
        "UPDATE exam_attempts SET status = 'submitted', submitted_at = $3, " +
          "idempotency_key = $4, submit_fingerprint = $5, version = $6 " +
          "WHERE tenant_id = $1 AND id = $2 AND status = 'in_progress' " +
          "RETURNING id",
        [attempt.tenantId, attempt.id, attempt.submittedAt,
          attempt.idempotencyKey ?? null,
          attempt.submitFingerprint ?? null, attempt.version]);
      if (!rows.length) {
        const existing = await tx.query(
          "SELECT status FROM exam_attempts WHERE tenant_id = $1 AND id = $2",
          [attempt.tenantId, attempt.id]);
        if (!existing.rows.length) {
          throw new ExamError("NOT_FOUND",
            `attempt "${attempt.id}" not found in this tenant`);
        }
        throw new ExamError("ALREADY_SUBMITTED",
          "attempt already submitted; answers cannot be changed");
      }
      for (const answer of Object.values(attempt.answers ?? {})) {
        await tx.query(
          "INSERT INTO exam_answers (tenant_id, attempt_id, question_id, answer) " +
            "VALUES ($1,$2,$3,$4::jsonb)",
          [attempt.tenantId, attempt.id, answer.questionId,
            JSON.stringify(answer)]);
      }
      return structuredClone(attempt);
    });
  }

  /**
   * Persist one markCq call atomically: version bump is conditional
   * on expectedVersion (stale marker -> VERSION_CONFLICT, nothing
   * written), marks upsert, and every entry appends to the marking
   * audit with its previous score/reason. Entries carry maxMarks
   * from the exam definition (the 0001 score <= max_marks CHECK).
   */
  async appendCqMarking({ tenantId, attemptId, expectedVersion, entries }) {
    return this.#scoped(tenantId, async (tx) => {
      const bumped = await tx.query(
        "UPDATE exam_attempts SET version = version + 1 " +
          "WHERE tenant_id = $1 AND id = $2 AND version = $3 RETURNING version",
        [tenantId, attemptId, expectedVersion]);
      if (!bumped.rows.length) {
        const existing = await tx.query(
          "SELECT version FROM exam_attempts WHERE tenant_id = $1 AND id = $2",
          [tenantId, attemptId]);
        if (!existing.rows.length) {
          throw new ExamError("NOT_FOUND",
            `attempt "${attemptId}" not found in this tenant`);
        }
        throw new ExamError("VERSION_CONFLICT",
          `attempt version is ${existing.rows[0].version}, expected ${expectedVersion}`);
      }
      for (const e of entries) {
        await tx.query(
          "INSERT INTO exam_cq_marks (tenant_id, attempt_id, question_id, " +
            "part_id, score, max_marks, marker_id, comment, marked_at) " +
            "VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) " +
            "ON CONFLICT (tenant_id, attempt_id, question_id, part_id) " +
            "DO UPDATE SET score = EXCLUDED.score, " +
            "max_marks = EXCLUDED.max_marks, marker_id = EXCLUDED.marker_id, " +
            "comment = EXCLUDED.comment, marked_at = EXCLUDED.marked_at",
          [tenantId, attemptId, e.questionId, e.partId, e.score, e.maxMarks,
            e.markerId, e.comment ?? null, e.at]);
        await tx.query(
          "INSERT INTO exam_marking_audit (tenant_id, attempt_id, " +
            "question_id, part_id, score, previous_score, marker_id, " +
            "comment, reason, created_at) " +
            "VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
          [tenantId, attemptId, e.questionId, e.partId, e.score,
            e.previousScore ?? null, e.markerId, e.comment ?? null,
            e.reason ?? null, e.at]);
      }
      return { attemptId, version: bumped.rows[0].version };
    });
  }

  // ---- kill-switch history (service connection only; see header) ----
  async appendKillSwitchHistory(record) {
    return this.#guard(async () => {
      await this.db.query(
        "INSERT INTO exam_kill_switch_history (flag, value, actor, reason, created_at) " +
          "VALUES ($1,$2,$3,$4,$5)",
        [record.flag, Boolean(record.value), record.by,
          record.reason ?? null, record.at]);
    });
  }
  async loadKillSwitchHistory(limit = 1000) {
    return this.#guard(async () => {
      const { rows } = await this.db.query(
        "SELECT flag, value, actor, reason, created_at " +
          "FROM exam_kill_switch_history ORDER BY id LIMIT $1",
        [limit]);
      return rows.map((r) => ({
        flag: r.flag, value: r.value, by: r.actor,
        reason: r.reason ?? null, at: iso(r.created_at),
      }));
    });
  }
  /** KillSwitch with flags/history replayed from persisted history. */
  async hydrateKillSwitch(options = {}) {
    const history = await this.loadKillSwitchHistory(100000);
    const killSwitch = new KillSwitch(options);
    for (const rec of history) killSwitch.flags[rec.flag] = rec.value;
    killSwitch.history.push(...history);
    return killSwitch;
  }

  // ---- snapshot / hydrate ----

  /** One tenant's exams + attempts in the service's record shapes. */
  async loadSnapshot(tenantId) {
    return this.#scoped(tenantId, async (q) => {
      const exams = await q.query(
        `SELECT ${EXAM_COLS} FROM exam_exams WHERE tenant_id = $1 ` +
          "ORDER BY created_at, id",
        [tenantId]);
      const questions = await q.query(
        "SELECT exam_id, definition FROM exam_questions WHERE tenant_id = $1 " +
          "ORDER BY exam_id, position",
        [tenantId]);
      const byExam = new Map(exams.rows.map((r) => [r.id, []]));
      for (const r of questions.rows) {
        byExam.get(r.exam_id)?.push(json(r.definition));
      }
      const attempts = await q.query(
        `SELECT ${ATTEMPT_COLS} FROM exam_attempts WHERE tenant_id = $1 ` +
          "ORDER BY started_at, id",
        [tenantId]);
      const answers = await q.query(
        "SELECT attempt_id, question_id, answer FROM exam_answers " +
          "WHERE tenant_id = $1 ORDER BY attempt_id, question_id",
        [tenantId]);
      const marks = await q.query(
        "SELECT attempt_id, question_id, part_id, score, marker_id, comment, " +
          "marked_at FROM exam_cq_marks WHERE tenant_id = $1 " +
          "ORDER BY attempt_id, question_id, part_id",
        [tenantId]);
      const audit = await q.query(
        "SELECT attempt_id, question_id, part_id, score, previous_score, " +
          "marker_id, comment, reason, created_at FROM exam_marking_audit " +
          "WHERE tenant_id = $1 ORDER BY id",
        [tenantId]);
      const answersBy = new Map();
      for (const r of answers.rows) {
        if (!answersBy.has(r.attempt_id)) answersBy.set(r.attempt_id, {});
        answersBy.get(r.attempt_id)[r.question_id] = json(r.answer);
      }
      const marksBy = new Map();
      for (const r of marks.rows) {
        if (!marksBy.has(r.attempt_id)) marksBy.set(r.attempt_id, {});
        const byQuestion = marksBy.get(r.attempt_id);
        byQuestion[r.question_id] ??= {};
        byQuestion[r.question_id][r.part_id] = {
          score: Number(r.score), markerId: r.marker_id,
          comment: r.comment ?? null, at: iso(r.marked_at),
        };
      }
      const historyBy = new Map();
      for (const r of audit.rows) {
        if (!historyBy.has(r.attempt_id)) historyBy.set(r.attempt_id, []);
        historyBy.get(r.attempt_id).push({
          questionId: r.question_id, partId: r.part_id,
          score: Number(r.score),
          previousScore: r.previous_score === null ||
            r.previous_score === undefined
            ? null : Number(r.previous_score),
          markerId: r.marker_id, comment: r.comment ?? null,
          reason: r.reason ?? null, at: iso(r.created_at),
        });
      }
      return {
        exams: exams.rows.map((r) => toExam(r, byExam.get(r.id) ?? [])),
        attempts: attempts.rows.map((r) => toAttempt(
          r, answersBy.get(r.id) ?? {}, marksBy.get(r.id) ?? {},
          historyBy.get(r.id) ?? [])),
      };
    });
  }

  /** Load a ready-to-use ExamStore for one tenant. */
  async hydrate(tenantId, store = new ExamStore()) {
    const snapshot = await this.loadSnapshot(tenantId);
    for (const exam of snapshot.exams) store.insertExam(exam);
    for (const attempt of snapshot.attempts) store.insertAttempt(attempt);
    return store;
  }
}

export function createPostgresExamStore(db) {
  return new PostgresExamStore(db);
}
