import { JobsError } from "./errors.js";
import { JobsService } from "./service.js";
import { KillSwitch } from "./kill-switch.js";

/**
 * PostgreSQL persistence for Jobs over the packages/db adapter port.
 *
 * Host wiring (coordinator-owned):
 *   import { createPostgresAdapter } from ".../packages/db/src/index.js";
 *   const pg = new PostgresJobsStore(createPostgresAdapter({ env }));
 *   const service = await pg.hydrate();    // JobsService, state restored
 * Requires migrations 0001 + 0002 applied (0002 adds the kill-switch
 * table 0001 lacked).
 *
 * Honest scope: JobsService is synchronous over in-memory Maps, so
 * this adapter is the durable layer beside it, NOT a drop-in store:
 * hydrate() loads a snapshot at boot and the write methods persist
 * each record in the exact shapes the service produces. Wiring
 * every service mutation through to these writes (or making the
 * service async) is host/coordinator work; nothing here claims the
 * live service is already database-backed, and no live PostgreSQL
 * has been exercised by the tests (recording fake pool). This
 * records hiring state only: no applicant fees, no salary payments.
 *
 * Embedded collections are synced atomically with their parent:
 * employer members[] <-> jobs_employer_members, application
 * internalNotes[] <-> jobs_application_notes (notes stay
 * employer-internal; hydrate re-embeds them and the service still
 * strips them from the applicant view). Verification evidence and
 * resumes remain opaque refs -- document numbers never land here.
 *
 * Isolation: jobs_* tables have no tenant_id and no RLS in 0001
 * (rows are employer/applicant-scoped by the service; contact email
 * and member lists are private), so this adapter must only run on
 * the service connection, never a user-facing one. DB backstops map
 * to service codes: taken slug SLUG_TAKEN, one-live-application
 * DUPLICATE_APPLICATION, one-open-report DUPLICATE_REPORT. Salary
 * bigint columns come back from pg as strings; converted with a
 * safe-integer check, never rounded.
 */

const EMPLOYER_COLS =
  "id, owner_id, name, slug, website_url, description, industry, country, " +
  "contact_email, verification_status, verification_evidence_refs, " +
  "verification_submitted_at, verified_at, verification_expires_at, " +
  "verification_decision_reason, suspended_at, suspension_reason, " +
  "created_at, updated_at";
const MEMBER_COLS = "employer_id, user_id, role, added_at";
const JOB_COLS =
  "id, employer_id, created_by, title, description, category, " +
  "employment_type, experience_level, work_mode, skills, languages, " +
  "eligible_countries, timezone_overlap_hours, salary_min_minor, " +
  "salary_max_minor, salary_currency, salary_period, openings, " +
  "screening_questions, application_deadline, status, published_at, " +
  "closed_reason, created_at, updated_at";
const APPLICATION_COLS =
  "id, job_id, employer_id, applicant_id, cover_letter, resume_ref, " +
  "resume_url, portfolio_url, answers, expected_salary_minor, " +
  "expected_salary_currency, status, rejection_reason, rejection_note, " +
  "history, created_at, updated_at";
const NOTE_COLS = "id, application_id, author_id, note, created_at";
const SAVED_COLS = "user_id, job_id, saved_at";
const REPORT_COLS =
  "id, reporter_id, target_type, target_id, employer_id, reason, detail, " +
  "status, action, resolution, reviewed_by, created_at, updated_at";
const AUDIT_COLS = "id, actor_id, action, entity_kind, entity_id, detail, created_at";

function iso(value) {
  if (value instanceof Date) return value.toISOString();
  return new Date(value).toISOString();
}
function isoOpt(value) {
  return value === null || value === undefined ? null : iso(value);
}
function num(value, field) {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(n)) {
    throw new Error(`jobs ${field} is not a safe integer: ${String(value)}`);
  }
  return n;
}
function numOpt(value, field) {
  return value === null || value === undefined ? null : num(value, field);
}
function json(value) {
  return typeof value === "string" ? JSON.parse(value) : value;
}
const placeholders = (n) =>
  Array.from({ length: n }, (_, i) => `$${i + 1}`).join(",");

function toEmployer(r, members = []) {
  return {
    id: r.id, ownerId: r.owner_id, name: r.name, slug: r.slug,
    websiteUrl: r.website_url, description: r.description,
    industry: r.industry ?? null, country: r.country ?? null,
    contactEmail: r.contact_email, members,
    verificationStatus: r.verification_status,
    verificationEvidenceRefs: [...(r.verification_evidence_refs ?? [])],
    verificationSubmittedAt: isoOpt(r.verification_submitted_at),
    verifiedAt: isoOpt(r.verified_at),
    verificationExpiresAt: isoOpt(r.verification_expires_at),
    verificationDecisionReason: r.verification_decision_reason ?? null,
    suspendedAt: isoOpt(r.suspended_at),
    suspensionReason: r.suspension_reason ?? null,
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function employerParams(e) {
  return [e.id, e.ownerId, e.name, e.slug, e.websiteUrl, e.description,
    e.industry ?? null, e.country ?? null, e.contactEmail,
    e.verificationStatus, [...(e.verificationEvidenceRefs ?? [])],
    e.verificationSubmittedAt ?? null, e.verifiedAt ?? null,
    e.verificationExpiresAt ?? null, e.verificationDecisionReason ?? null,
    e.suspendedAt ?? null, e.suspensionReason ?? null,
    e.createdAt, e.updatedAt];
}
function toJob(r) {
  return {
    id: r.id, employerId: r.employer_id, createdBy: r.created_by,
    title: r.title, description: r.description, category: r.category,
    employmentType: r.employment_type, experienceLevel: r.experience_level,
    workMode: r.work_mode, skills: [...(r.skills ?? [])],
    languages: [...(r.languages ?? [])],
    eligibleCountries: [...(r.eligible_countries ?? [])],
    timezoneOverlapHours: numOpt(r.timezone_overlap_hours, "timezone_overlap_hours"),
    salaryMinMinor: numOpt(r.salary_min_minor, "salary_min_minor"),
    salaryMaxMinor: numOpt(r.salary_max_minor, "salary_max_minor"),
    salaryCurrency: r.salary_currency ?? null,
    salaryPeriod: r.salary_period ?? null,
    openings: num(r.openings, "openings"),
    screeningQuestions: json(r.screening_questions) ?? [],
    applicationDeadline: iso(r.application_deadline), status: r.status,
    publishedAt: isoOpt(r.published_at), closedReason: r.closed_reason ?? null,
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function jobParams(j) {
  return [j.id, j.employerId, j.createdBy, j.title, j.description, j.category,
    j.employmentType, j.experienceLevel, j.workMode ?? "remote",
    [...(j.skills ?? [])], [...(j.languages ?? [])],
    [...(j.eligibleCountries ?? [])], j.timezoneOverlapHours ?? null,
    j.salaryMinMinor ?? null, j.salaryMaxMinor ?? null,
    j.salaryCurrency ?? null, j.salaryPeriod ?? null, j.openings,
    JSON.stringify(j.screeningQuestions ?? []), j.applicationDeadline,
    j.status, j.publishedAt ?? null, j.closedReason ?? null,
    j.createdAt, j.updatedAt];
}
function toApplication(r, internalNotes = []) {
  return {
    id: r.id, jobId: r.job_id, employerId: r.employer_id,
    applicantId: r.applicant_id, coverLetter: r.cover_letter,
    resumeRef: r.resume_ref ?? null, resumeUrl: r.resume_url ?? null,
    portfolioUrl: r.portfolio_url ?? null, answers: json(r.answers) ?? [],
    expectedSalaryMinor: numOpt(r.expected_salary_minor, "expected_salary_minor"),
    expectedSalaryCurrency: r.expected_salary_currency ?? null,
    status: r.status, rejectionReason: r.rejection_reason ?? null,
    rejectionNote: r.rejection_note ?? null, internalNotes,
    history: json(r.history) ?? [],
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function applicationParams(a) {
  return [a.id, a.jobId, a.employerId, a.applicantId, a.coverLetter,
    a.resumeRef ?? null, a.resumeUrl ?? null, a.portfolioUrl ?? null,
    JSON.stringify(a.answers ?? []), a.expectedSalaryMinor ?? null,
    a.expectedSalaryCurrency ?? null, a.status, a.rejectionReason ?? null,
    a.rejectionNote ?? null, JSON.stringify(a.history ?? []),
    a.createdAt, a.updatedAt];
}
function toReport(r) {
  const report = {
    id: r.id, reporterId: r.reporter_id, targetType: r.target_type,
    targetId: r.target_id, employerId: r.employer_id, reason: r.reason,
    detail: r.detail, status: r.status,
    resolution: r.resolution ?? null, reviewedBy: r.reviewed_by ?? null,
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
  // The service only sets action once ops resolve/dismiss.
  if (r.action !== null && r.action !== undefined) report.action = r.action;
  return report;
}
function reportParams(r) {
  return [r.id, r.reporterId, r.targetType, r.targetId, r.employerId,
    r.reason, r.detail, r.status, r.action ?? null, r.resolution ?? null,
    r.reviewedBy ?? null, r.createdAt, r.updatedAt];
}
function toAudit(r) {
  return {
    id: r.id, actorId: r.actor_id, action: r.action,
    entityKind: r.entity_kind, entityId: r.entity_id,
    detail: json(r.detail) ?? {}, at: iso(r.created_at),
  };
}

function mapDbError(err) {
  if (err instanceof JobsError) return err;
  const cause = err?.cause ?? err;
  if (cause?.code === "23505") {
    const constraint = String(cause.constraint ?? "");
    if (constraint.includes("slug")) {
      return new JobsError("SLUG_TAKEN", "employer slug already taken");
    }
    if (constraint.includes("one_live")) {
      return new JobsError("DUPLICATE_APPLICATION",
        "applicant already has a live application for this job");
    }
    if (constraint.includes("one_open")) {
      return new JobsError("DUPLICATE_REPORT",
        "reporter already has an open report on this target");
    }
    if (constraint.includes("one_owner")) {
      return new JobsError("CONFLICT", "employer already has an owner member");
    }
    return new JobsError("CONFLICT",
      `unique constraint violated (${constraint || "unknown"}); re-read and retry`);
  }
  return null;
}

export class PostgresJobsStore {
  constructor(db) {
    if (!db || typeof db.query !== "function" || typeof db.transaction !== "function") {
      throw new TypeError(
        "PostgresJobsStore needs a packages/db adapter ({ query, transaction })");
    }
    this.db = db;
  }

  async #run(fn) {
    try { return await fn(this.db); }
    catch (err) { throw mapDbError(err) ?? err; }
  }

  async #upsert(q, table, cols, params) {
    const list = cols.split(", ");
    const sets = list.slice(1).map((c) => `${c} = EXCLUDED.${c}`).join(", ");
    await q.query(
      `INSERT INTO ${table} (${cols}) VALUES (${placeholders(list.length)}) ` +
        `ON CONFLICT (id) DO UPDATE SET ${sets}`,
      params);
  }

  /** Employer row + member set, atomically (removals delete). */
  async upsertEmployer(employer) {
    return this.#run(() => this.db.transaction(async (tx) => {
      await this.#upsert(tx, "jobs_employers", EMPLOYER_COLS, employerParams(employer));
      const members = employer.members ?? [];
      await tx.query(
        "DELETE FROM jobs_employer_members WHERE employer_id = $1 " +
          "AND user_id <> ALL($2::text[])",
        [employer.id, members.map((m) => m.userId)]);
      for (const m of members) {
        await tx.query(
          `INSERT INTO jobs_employer_members (${MEMBER_COLS}) VALUES (${placeholders(4)}) ` +
            "ON CONFLICT (employer_id, user_id) DO UPDATE SET " +
            "role = EXCLUDED.role, added_at = EXCLUDED.added_at",
          [employer.id, m.userId, m.role, m.addedAt]);
      }
      return structuredClone(employer);
    }));
  }

  async upsertJob(job) {
    return this.#run(async (q) => {
      await this.#upsert(q, "jobs_listings", JOB_COLS, jobParams(job));
      return structuredClone(job);
    });
  }

  /** Application row + internal-note set, atomically. */
  async upsertApplication(application) {
    return this.#run(() => this.db.transaction(async (tx) => {
      await this.#upsert(tx, "jobs_applications", APPLICATION_COLS,
        applicationParams(application));
      const notes = application.internalNotes ?? [];
      await tx.query(
        "DELETE FROM jobs_application_notes WHERE application_id = $1 " +
          "AND id <> ALL($2::text[])",
        [application.id, notes.map((n) => n.id)]);
      for (const n of notes) {
        await tx.query(
          `INSERT INTO jobs_application_notes (${NOTE_COLS}) VALUES (${placeholders(5)}) ` +
            "ON CONFLICT (id) DO UPDATE SET author_id = EXCLUDED.author_id, " +
            "note = EXCLUDED.note, created_at = EXCLUDED.created_at",
          [n.id, application.id, n.authorId, n.note, n.at]);
      }
      return structuredClone(application);
    }));
  }

  async upsertReport(report) {
    return this.#run(async (q) => {
      await this.#upsert(q, "jobs_reports", REPORT_COLS, reportParams(report));
      return structuredClone(report);
    });
  }

  /** Idempotent save; duplicate:true when already saved. */
  async insertSavedJob(saved) {
    return this.#run(async (q) => {
      const { rows } = await q.query(
        `INSERT INTO jobs_saved (${SAVED_COLS}) VALUES ($1,$2,$3) ` +
          `ON CONFLICT (user_id, job_id) DO NOTHING RETURNING ${SAVED_COLS}`,
        [saved.userId, saved.jobId, saved.savedAt]);
      if (rows.length) {
        return { userId: rows[0].user_id, jobId: rows[0].job_id,
          savedAt: iso(rows[0].saved_at), duplicate: false };
      }
      return { ...saved, duplicate: true };
    });
  }

  async deleteSavedJob(userId, jobId) {
    return this.#run(async (q) => {
      const { rows } = await q.query(
        "DELETE FROM jobs_saved WHERE user_id = $1 AND job_id = $2 RETURNING job_id",
        [userId, jobId]);
      return rows.length > 0;
    });
  }

  async insertAudit(event) {
    return this.#run(async (q) => {
      const { rows } = await q.query(
        `INSERT INTO jobs_audit_log (${AUDIT_COLS}) VALUES (${placeholders(7)}) ` +
          "ON CONFLICT (id) DO NOTHING RETURNING id",
        [event.id, event.actorId, event.action, event.entityKind,
          event.entityId, JSON.stringify(event.detail ?? {}), event.at]);
      return rows.length > 0;
    });
  }

  async setKillSwitchFlag(flag, enabled, { by = null, reason = null, at } = {}) {
    return this.#run(async (q) => {
      await q.query(
        "INSERT INTO jobs_kill_switch (flag, enabled, changed_by, reason, changed_at) " +
          "VALUES ($1,$2,$3,$4,$5) ON CONFLICT (flag) DO UPDATE SET " +
          "enabled = EXCLUDED.enabled, changed_by = EXCLUDED.changed_by, " +
          "reason = EXCLUDED.reason, changed_at = EXCLUDED.changed_at",
        [flag, Boolean(enabled), by, reason, at ?? new Date().toISOString()]);
    });
  }

  // ---------- snapshot / hydrate ----------

  async loadSnapshot() {
    return this.#run(async (q) => {
      const employers = await q.query(
        `SELECT ${EMPLOYER_COLS} FROM jobs_employers ORDER BY created_at, id`);
      const members = await q.query(
        `SELECT ${MEMBER_COLS} FROM jobs_employer_members ORDER BY employer_id, added_at, user_id`);
      const jobs = await q.query(
        `SELECT ${JOB_COLS} FROM jobs_listings ORDER BY created_at, id`);
      const applications = await q.query(
        `SELECT ${APPLICATION_COLS} FROM jobs_applications ORDER BY created_at, id`);
      const notes = await q.query(
        `SELECT ${NOTE_COLS} FROM jobs_application_notes ORDER BY application_id, created_at, id`);
      const saved = await q.query(
        `SELECT ${SAVED_COLS} FROM jobs_saved ORDER BY user_id, job_id`);
      const reports = await q.query(
        `SELECT ${REPORT_COLS} FROM jobs_reports ORDER BY created_at, id`);
      const audit = await q.query(
        `SELECT ${AUDIT_COLS} FROM jobs_audit_log ORDER BY created_at, id`);
      const killSwitch = await q.query(
        "SELECT flag, enabled FROM jobs_kill_switch ORDER BY flag");
      const membersBy = new Map(employers.rows.map((r) => [r.id, []]));
      for (const r of members.rows) {
        membersBy.get(r.employer_id)?.push({
          userId: r.user_id, role: r.role, addedAt: iso(r.added_at),
        });
      }
      const notesBy = new Map(applications.rows.map((r) => [r.id, []]));
      for (const r of notes.rows) {
        notesBy.get(r.application_id)?.push({
          id: r.id, authorId: r.author_id, note: r.note, at: iso(r.created_at),
        });
      }
      return {
        employers: employers.rows.map((r) => toEmployer(r, membersBy.get(r.id) ?? [])),
        jobs: jobs.rows.map(toJob),
        applications: applications.rows.map(
          (r) => toApplication(r, notesBy.get(r.id) ?? [])),
        savedJobs: saved.rows.map((r) => ({
          userId: r.user_id, jobId: r.job_id, savedAt: iso(r.saved_at),
        })),
        reports: reports.rows.map(toReport),
        audit: audit.rows.map(toAudit),
        killSwitchFlags: Object.fromEntries(
          killSwitch.rows.map((r) => [r.flag, Boolean(r.enabled)])),
      };
    });
  }

  /** Load a ready-to-use JobsService (pass one to fill it instead). */
  async hydrate(service = null, serviceOptions = {}) {
    const snapshot = await this.loadSnapshot();
    const svc = service ?? new JobsService({
      ...serviceOptions,
      killSwitch: serviceOptions.killSwitch ??
        new KillSwitch({ flags: snapshot.killSwitchFlags }),
    });
    for (const e of snapshot.employers) svc.employers.set(e.id, e);
    for (const j of snapshot.jobs) svc.jobs.set(j.id, j);
    for (const a of snapshot.applications) svc.applications.set(a.id, a);
    for (const r of snapshot.reports) svc.reports.set(r.id, r);
    for (const s of snapshot.savedJobs) {
      svc.savedJobs.set(`${s.userId}:${s.jobId}`, s);
    }
    svc.audit.push(...snapshot.audit);
    return svc;
  }
}

export function createPostgresJobsStore(db) {
  return new PostgresJobsStore(db);
}
