import { CoursesError } from "./errors.js";
import { CoursesService } from "./service.js";

/**
 * PostgreSQL persistence for Courses over the packages/db adapter port.
 *
 * Host wiring (coordinator-owned):
 *   import { createPostgresAdapter } from ".../packages/db/src/index.js";
 *   const pg = new PostgresCoursesStore(createPostgresAdapter({ env }));
 *   const service = await pg.hydrate({ serviceOptions }); // CoursesService
 *   // serviceOptions carries now/idGen/killSwitch/paymentVerifier;
 *   // the payment verifier is host wiring and is never persisted.
 * Requires migrations 0001 + 0002 (Wave 18 kill-switch history) applied.
 *
 * Honest scope: CoursesService is synchronous over in-memory Maps, so
 * this adapter is the durable layer beside it, NOT a drop-in store:
 * hydrate() loads a snapshot at boot (rebuilding slugIndex,
 * certByEnrolment and paymentUse from the rows) and the write methods
 * persist each record in the exact shapes the service produces.
 * Wave 18 Dev3 wired every service mutation through to these writes
 * in the live server (server/money-content-write-through.js); no live
 * PostgreSQL has been exercised by the tests (recording fake pool).
 *
 * Isolation: courses_* tables carry no tenant_id and no RLS in 0001
 * (platform catalogue; the paid gate is the enrolment/payment rules,
 * re-checked by the 0001 CHECKs and UNIQUEs), so this adapter must
 * only run on the service connection, never a user-facing one.
 * Database backstops mapped to service errors: slug UNIQUE ->
 * SLUG_TAKEN, lesson (course, position) UNIQUE -> POSITION_TAKEN,
 * payment_id UNIQUE -> PAYMENT_ALREADY_USED (one payment activates
 * exactly one enrolment, ever), one-live-enrolment -> ENROLMENT_BLOCKED,
 * one-certificate-per-enrolment / code_hash UNIQUE -> CERTIFICATE_REVOKED
 * is NOT reused for that; it maps to VALIDATION_FAILED with the
 * constraint named, because the service pre-checks both and reaching
 * the backstop means a race the caller must re-read.
 *
 * Money: price_minor / price_minor_snapshot are BIGINT (pg returns
 * strings) and pass_score_percent is NUMERIC; converted with checks,
 * never rounded silently. Certificate code_hash is stored/loaded
 * as-is (SHA-256 hex); the secret code itself is never persisted.
 */

const COURSE_COLS =
  "id, slug, title, description, instructor_id, status, price_minor, " +
  "currency, level, language, max_enrolments, enrolment_opens_at, " +
  "enrolment_closes_at, access_duration_days, certificate_enabled, " +
  "sequential, published_at, created_at, updated_at";
const LESSON_COLS =
  "id, course_id, title, position, type, required, preview, status, " +
  "duration_seconds, content_ref, pass_score_percent, created_at, updated_at";
const ENROLMENT_COLS =
  "id, course_id, learner_id, status, price_minor_snapshot, " +
  "currency_snapshot, payment_id, enrolled_at, expires_at, completed_at, " +
  "suspended_reason, created_at, updated_at";
const PROGRESS_COLS = "id, enrolment_id, lesson_id, learner_id, evidence, completed_at";
const CERT_COLS =
  "id, enrolment_id, course_id, learner_id, code_hash, code_prefix, status, " +
  "required_lessons_at_issue, issued_at, revoked_at, revoked_reason";
const AUDIT_COLS = "id, action, entity_id, detail, created_at";

function iso(value) {
  if (value instanceof Date) return value.toISOString();
  return new Date(value).toISOString();
}
function isoOpt(value) {
  return value === null || value === undefined ? null : iso(value);
}
function bigint(value, field) {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(n)) {
    throw new Error(`courses ${field} is not a safe integer: ${String(value)}`);
  }
  return n;
}
function json(value) {
  return typeof value === "string" ? JSON.parse(value) : value;
}

function toCourse(r, prerequisiteCourseIds = []) {
  return {
    id: r.id, slug: r.slug, title: r.title, description: r.description ?? null,
    instructorId: r.instructor_id, status: r.status,
    priceMinor: bigint(r.price_minor, "price_minor"),
    currency: r.currency ?? null, level: r.level ?? null,
    language: r.language ?? null, maxEnrolments: r.max_enrolments ?? null,
    enrolmentOpensAt: isoOpt(r.enrolment_opens_at),
    enrolmentClosesAt: isoOpt(r.enrolment_closes_at),
    accessDurationDays: r.access_duration_days ?? null,
    certificateEnabled: r.certificate_enabled, sequential: r.sequential,
    prerequisiteCourseIds, createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at), publishedAt: isoOpt(r.published_at),
  };
}
function courseParams(c) {
  return [c.id, c.slug, c.title, c.description ?? null, c.instructorId,
    c.status, c.priceMinor, c.currency ?? null, c.level ?? null,
    c.language ?? null, c.maxEnrolments ?? null, c.enrolmentOpensAt ?? null,
    c.enrolmentClosesAt ?? null, c.accessDurationDays ?? null,
    Boolean(c.certificateEnabled), Boolean(c.sequential),
    c.publishedAt ?? null, c.createdAt, c.updatedAt];
}
function toLesson(r) {
  return {
    id: r.id, courseId: r.course_id, title: r.title, position: r.position,
    type: r.type, required: r.required, preview: r.preview, status: r.status,
    durationSeconds: r.duration_seconds ?? null,
    contentRef: r.content_ref ?? null,
    passScorePercent: r.pass_score_percent === null ||
      r.pass_score_percent === undefined
      ? null : Number(r.pass_score_percent),
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function lessonParams(l) {
  return [l.id, l.courseId, l.title, l.position, l.type, Boolean(l.required),
    Boolean(l.preview), l.status, l.durationSeconds ?? null,
    l.contentRef ?? null, l.passScorePercent ?? null, l.createdAt, l.updatedAt];
}
function toEnrolment(r) {
  return {
    id: r.id, courseId: r.course_id, learnerId: r.learner_id, status: r.status,
    priceMinorSnapshot: bigint(r.price_minor_snapshot, "price_minor_snapshot"),
    currencySnapshot: r.currency_snapshot ?? null,
    paymentId: r.payment_id ?? null, enrolledAt: isoOpt(r.enrolled_at),
    expiresAt: isoOpt(r.expires_at), completedAt: isoOpt(r.completed_at),
    suspendedReason: r.suspended_reason ?? null,
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function enrolmentParams(e) {
  return [e.id, e.courseId, e.learnerId, e.status, e.priceMinorSnapshot,
    e.currencySnapshot ?? null, e.paymentId ?? null, e.enrolledAt ?? null,
    e.expiresAt ?? null, e.completedAt ?? null, e.suspendedReason ?? null,
    e.createdAt, e.updatedAt];
}
function toProgress(r) {
  return {
    id: r.id, enrolmentId: r.enrolment_id, lessonId: r.lesson_id,
    learnerId: r.learner_id, evidence: json(r.evidence),
    completedAt: iso(r.completed_at),
  };
}
function toCertificate(r) {
  return {
    id: r.id, enrolmentId: r.enrolment_id, courseId: r.course_id,
    learnerId: r.learner_id, codeHash: r.code_hash,
    codePrefix: r.code_prefix, status: r.status,
    requiredLessonsAtIssue: r.required_lessons_at_issue,
    issuedAt: iso(r.issued_at), revokedAt: isoOpt(r.revoked_at),
    revokedReason: r.revoked_reason ?? null,
  };
}
function certificateParams(cert) {
  return [cert.id, cert.enrolmentId, cert.courseId, cert.learnerId,
    cert.codeHash, cert.codePrefix, cert.status,
    cert.requiredLessonsAtIssue, cert.issuedAt, cert.revokedAt ?? null,
    cert.revokedReason ?? null];
}
function toAudit(r) {
  return { id: r.id, action: r.action, entityId: r.entity_id,
    detail: json(r.detail) ?? {}, at: iso(r.created_at) };
}

function pgCause(err) {
  return err?.cause ?? err;
}

/** Map DB backstop violations to service errors; null = propagate. */
function mapDbError(err, context = {}) {
  if (err instanceof CoursesError) return err;
  const cause = pgCause(err);
  if (cause?.code !== "23505") return null;
  const constraint = String(cause.constraint ?? "");
  if (constraint.includes("slug")) {
    return new CoursesError("SLUG_TAKEN",
      `slug already in use: ${context.slug ?? ""}`.trim());
  }
  if (constraint.includes("lessons") && constraint.includes("position")) {
    return new CoursesError("POSITION_TAKEN",
      "lesson position already used in this course");
  }
  if (constraint.includes("payment_id")) {
    return new CoursesError("PAYMENT_ALREADY_USED",
      "this payment already activated another enrolment");
  }
  if (constraint.includes("enrolments_live")) {
    return new CoursesError("ENROLMENT_BLOCKED",
      "a live enrolment already exists for this learner and course");
  }
  return new CoursesError("VALIDATION_FAILED",
    `unique constraint violated (${constraint || "unknown"}); re-read and retry`);
}

const placeholders = (n) => Array.from({ length: n }, (_, i) => `$${i + 1}`).join(",");
const upsertSets = (cols) => cols.split(", ").slice(1)
  .map((col) => `${col} = EXCLUDED.${col}`).join(", ");

export class PostgresCoursesStore {
  constructor(db) {
    if (!db || typeof db.query !== "function" || typeof db.transaction !== "function") {
      throw new TypeError(
        "PostgresCoursesStore needs a packages/db adapter ({ query, transaction })");
    }
    this.db = db;
  }

  async #guard(fn, context) {
    try { return await fn(); }
    catch (err) { throw mapDbError(err, context) ?? err; }
  }

  // ---- courses (+ prerequisite links, replaced atomically) ----
  async upsertCourse(course) {
    return this.#guard(() => this.db.transaction(async (tx) => {
      await tx.query(
        `INSERT INTO courses_courses (${COURSE_COLS}) VALUES (${placeholders(19)}) ` +
          `ON CONFLICT (id) DO UPDATE SET ${upsertSets(COURSE_COLS)}`,
        courseParams(course));
      await tx.query(
        "DELETE FROM courses_prerequisites WHERE course_id = $1", [course.id]);
      for (const pid of course.prerequisiteCourseIds ?? []) {
        await tx.query(
          "INSERT INTO courses_prerequisites (course_id, prerequisite_course_id) " +
            "VALUES ($1,$2) ON CONFLICT DO NOTHING",
          [course.id, pid]);
      }
      return structuredClone(course);
    }), { slug: course.slug });
  }

  async #prerequisites(courseIds) {
    if (!courseIds.length) return new Map();
    const { rows } = await this.db.query(
      "SELECT course_id, prerequisite_course_id FROM courses_prerequisites " +
        "WHERE course_id = ANY($1::text[]) ORDER BY course_id, prerequisite_course_id",
      [courseIds]);
    const map = new Map(courseIds.map((id) => [id, []]));
    for (const r of rows) map.get(r.course_id)?.push(r.prerequisite_course_id);
    return map;
  }

  async getCourse(id) {
    return this.#guard(async () => {
      const { rows } = await this.db.query(
        `SELECT ${COURSE_COLS} FROM courses_courses WHERE id = $1`, [id]);
      if (!rows.length) return null;
      const pre = await this.#prerequisites([id]);
      return toCourse(rows[0], pre.get(id) ?? []);
    });
  }
  async getCourseBySlug(slug) {
    return this.#guard(async () => {
      const { rows } = await this.db.query(
        `SELECT ${COURSE_COLS} FROM courses_courses WHERE slug = $1`, [slug]);
      if (!rows.length) return null;
      const pre = await this.#prerequisites([rows[0].id]);
      return toCourse(rows[0], pre.get(rows[0].id) ?? []);
    });
  }
  async listCourses({ status = null, instructorId = null } = {}) {
    return this.#guard(async () => {
      const where = [];
      const params = [];
      if (status !== null) { params.push(status); where.push(`status = $${params.length}`); }
      if (instructorId !== null) {
        params.push(instructorId); where.push(`instructor_id = $${params.length}`);
      }
      const { rows } = await this.db.query(
        `SELECT ${COURSE_COLS} FROM courses_courses` +
          (where.length ? ` WHERE ${where.join(" AND ")}` : "") +
          " ORDER BY created_at, id",
        params);
      const pre = await this.#prerequisites(rows.map((r) => r.id));
      return rows.map((r) => toCourse(r, pre.get(r.id) ?? []));
    });
  }

  // ---- lessons ----
  async upsertLesson(lesson) {
    return this.#guard(async () => {
      await this.db.query(
        `INSERT INTO courses_lessons (${LESSON_COLS}) VALUES (${placeholders(13)}) ` +
          `ON CONFLICT (id) DO UPDATE SET ${upsertSets(LESSON_COLS)}`,
        lessonParams(lesson));
      return structuredClone(lesson);
    });
  }
  async listLessons(courseId = null) {
    return this.#guard(async () => {
      const { rows } = courseId === null
        ? await this.db.query(
          `SELECT ${LESSON_COLS} FROM courses_lessons ORDER BY course_id, position`)
        : await this.db.query(
          `SELECT ${LESSON_COLS} FROM courses_lessons WHERE course_id = $1 ` +
            "ORDER BY position",
          [courseId]);
      return rows.map(toLesson);
    });
  }

  // ---- enrolments (paid gate backstops live in 0001) ----
  async upsertEnrolment(enrolment) {
    return this.#guard(async () => {
      await this.db.query(
        `INSERT INTO courses_enrolments (${ENROLMENT_COLS}) VALUES (${placeholders(13)}) ` +
          `ON CONFLICT (id) DO UPDATE SET ${upsertSets(ENROLMENT_COLS)}`,
        enrolmentParams(enrolment));
      return structuredClone(enrolment);
    });
  }
  async getEnrolment(id) {
    return this.#guard(async () => {
      const { rows } = await this.db.query(
        `SELECT ${ENROLMENT_COLS} FROM courses_enrolments WHERE id = $1`, [id]);
      return rows.length ? toEnrolment(rows[0]) : null;
    });
  }
  async listEnrolments({ courseId = null, learnerId = null } = {}) {
    return this.#guard(async () => {
      const where = [];
      const params = [];
      if (courseId !== null) { params.push(courseId); where.push(`course_id = $${params.length}`); }
      if (learnerId !== null) { params.push(learnerId); where.push(`learner_id = $${params.length}`); }
      const { rows } = await this.db.query(
        `SELECT ${ENROLMENT_COLS} FROM courses_enrolments` +
          (where.length ? ` WHERE ${where.join(" AND ")}` : "") +
          " ORDER BY created_at, id",
        params);
      return rows.map(toEnrolment);
    });
  }

  // ---- progress (one row per enrolment+lesson; replay is a duplicate) ----
  async insertProgress(record) {
    return this.#guard(async () => {
      const inserted = await this.db.query(
        `INSERT INTO courses_progress (${PROGRESS_COLS}) VALUES (${placeholders(6)}) ` +
          `ON CONFLICT (enrolment_id, lesson_id) DO NOTHING RETURNING ${PROGRESS_COLS}`,
        [record.id, record.enrolmentId, record.lessonId, record.learnerId,
          JSON.stringify(record.evidence), record.completedAt]);
      if (inserted.rows.length) {
        return { record: toProgress(inserted.rows[0]), duplicate: false };
      }
      const { rows } = await this.db.query(
        `SELECT ${PROGRESS_COLS} FROM courses_progress ` +
          "WHERE enrolment_id = $1 AND lesson_id = $2",
        [record.enrolmentId, record.lessonId]);
      return { record: toProgress(rows[0]), duplicate: true };
    });
  }
  async listProgress(enrolmentId = null) {
    return this.#guard(async () => {
      const { rows } = enrolmentId === null
        ? await this.db.query(
          `SELECT ${PROGRESS_COLS} FROM courses_progress ORDER BY completed_at, id`)
        : await this.db.query(
          `SELECT ${PROGRESS_COLS} FROM courses_progress WHERE enrolment_id = $1 ` +
            "ORDER BY completed_at, id",
          [enrolmentId]);
      return rows.map(toProgress);
    });
  }

  // ---- certificates (hash only; lookup by hash for verification) ----
  async upsertCertificate(certificate) {
    return this.#guard(async () => {
      await this.db.query(
        `INSERT INTO courses_certificates (${CERT_COLS}) VALUES (${placeholders(11)}) ` +
          `ON CONFLICT (id) DO UPDATE SET ${upsertSets(CERT_COLS)}`,
        certificateParams(certificate));
      return structuredClone(certificate);
    });
  }
  async findCertificateByCodeHash(codeHash) {
    return this.#guard(async () => {
      const { rows } = await this.db.query(
        `SELECT ${CERT_COLS} FROM courses_certificates WHERE code_hash = $1`,
        [codeHash]);
      return rows.length ? toCertificate(rows[0]) : null;
    });
  }
  async listCertificates() {
    return this.#guard(async () => {
      const { rows } = await this.db.query(
        `SELECT ${CERT_COLS} FROM courses_certificates ORDER BY issued_at, id`);
      return rows.map(toCertificate);
    });
  }

  // ---- audit ----
  async appendAudit(event) {
    return this.#guard(async () => {
      await this.db.query(
        `INSERT INTO courses_audit_log (${AUDIT_COLS}) VALUES ($1,$2,$3,$4::jsonb,$5) ` +
          "ON CONFLICT (id) DO NOTHING",
        [event.id, event.action, event.entityId,
          JSON.stringify(event.detail ?? {}), event.at]);
    });
  }
  async listAudit(limit = 1000) {
    return this.#guard(async () => {
      const { rows } = await this.db.query(
        `SELECT ${AUDIT_COLS} FROM courses_audit_log ORDER BY created_at, id LIMIT $1`,
        [limit]);
      return rows.map(toAudit);
    });
  }

  // ---- kill switch (Wave 18 write-through) ----
  async setKillSwitchFlag(record) {
    return this.#guard(async () => {
      await this.db.query(
        "INSERT INTO courses_kill_switch_history " +
          "(flag, value, actor_id, reason, created_at) VALUES ($1,$2,$3,$4,$5)",
        [record.flag, Boolean(record.value), record.by,
          record.reason ?? null, record.at]);
      return { ...record };
    });
  }

  async listKillSwitchHistory() {
    return this.#guard(async () => {
      const { rows } = await this.db.query(
        "SELECT flag, value, actor_id, reason, created_at " +
          "FROM courses_kill_switch_history ORDER BY id");
      return rows.map((r) => ({
        flag: r.flag, value: r.value, by: r.actor_id,
        reason: r.reason ?? null,
        at: r.created_at instanceof Date
          ? r.created_at.toISOString() : String(r.created_at),
      }));
    });
  }

  // ---- snapshot / hydrate ----

  /** Whole-store snapshot in the service's record shapes. */
  async loadSnapshot() {
    const [courses, lessons, enrolments, progress, certificates, audit,
      killSwitchHistory] = await Promise.all([
        this.listCourses(), this.listLessons(), this.listEnrolments(),
        this.listProgress(), this.listCertificates(), this.listAudit(100000),
        this.listKillSwitchHistory(),
      ]);
    return { courses, lessons, enrolments, progress, certificates, audit,
      killSwitchHistory };
  }

  /**
   * Load a ready-to-use CoursesService. Indexes the service maintains
   * (slugIndex, certByEnrolment, paymentUse) are rebuilt from rows;
   * paymentUse therefore still refuses a second use of any payment
   * that already activated an enrolment before the restart.
   */
  async hydrate({ serviceOptions = {} } = {}) {
    const snapshot = await this.loadSnapshot();
    const service = new CoursesService(serviceOptions);
    for (const course of snapshot.courses) {
      service.courses.set(course.id, course);
      service.slugIndex.set(course.slug, course.id);
    }
    for (const lesson of snapshot.lessons) service.lessons.set(lesson.id, lesson);
    for (const e of snapshot.enrolments) {
      service.enrolments.set(e.id, e);
      if (e.paymentId) service.paymentUse.set(e.paymentId, e.id);
    }
    for (const p of snapshot.progress) {
      service.progress.set(`${p.enrolmentId}:${p.lessonId}`, p);
    }
    for (const cert of snapshot.certificates) {
      service.certificates.set(cert.id, cert);
      service.certByEnrolment.set(cert.enrolmentId, cert);
    }
    service.audit.push(...snapshot.audit);
    for (const record of snapshot.killSwitchHistory) {
      if (record.flag in service.killSwitch.flags) {
        service.killSwitch.flags[record.flag] = record.value;
      }
    }
    service.killSwitch.history = snapshot.killSwitchHistory;
    return service;
  }
}

export function createPostgresCoursesStore(db) {
  return new PostgresCoursesStore(db);
}
