// Progress report service (steps 376-380): ReportBuilder +
// ReportExporter. A report is a snapshot of recorded data only:
// every number is counted or summed from rows returned by bound
// source ports at creation, stored frozen, and never recomputed or
// edited afterwards. Caller-supplied counts, percents and grades are
// never read; no letter grade is ever derived or emitted — only the
// recorded score/maximum and the percent computed from them. A port
// that is unbound, throws, or returns malformed data yields an
// honest "blocked" section with null numbers (partial report); if
// every section is blocked no report is created at all (503) rather
// than an empty shell. Bound-but-empty sources yield honest zeros.
//
// Access: learner own report only; guardian only with a verified
// link (re-verified on every read, so a revoked link stops access);
// teacher only own class/learner scope; institution admin own
// tenant. Recipients must each be authorized for the subject or the
// whole creation fails and nothing is stored. Aggregate (class /
// institution) reports carry no per-learner rows or ids, and groups
// under SMALL_GROUP_THRESHOLD are suppressed with null numbers.
// Child-data minimisation: course/assessment/topic titles and counts
// only — learner name, contact, age and device fields are dropped
// even if a port returns them.
//
// Ports (injected by the Coordinator when wiring; unbound = honest
// blocked/503, never a guessed success):
//   progressSource.listForLearner(tenantId, learnerId, period)
//     -> [{ courseId, titleBn?, titleEn?, lessonsTotal,
//           lessonsCompleted }]
//   assessmentSource.listForLearner(tenantId, learnerId, period)
//     -> [{ assessmentId, titleBn?, titleEn?, score, maxScore,
//           status: "released" | "pending" }]
//   mistakeSource.summaryForLearner(tenantId, learnerId, period)
//     -> { openCount, learnedCount,
//          byTopic: [{ topicId, titleBn?, titleEn?, openCount }] }
//   guardianLinks.isVerifiedGuardian(tenantId, guardianId, learnerId)
//   teacherScope.listClasses(tenantId, teacherId) -> [classId]
//   teacherScope.listLearners(tenantId, teacherId, classId)
//   teacherScope.isTeacherOfLearner(tenantId, teacherId, learnerId)
//   classRoster.listLearners(tenantId, classId)      (admin class)
//   institutionScope.listLearners(tenantId)          (admin total)
//   fileExporter.exportReport({ tenantId, reportId, format, snapshot })
//     -> { fileRef, contentType }   (PDF/file port; unbound = 503)
//   auditSink(row)  (optional hook; failure fails closed)
//
// Actor, tenant and role come from the host session argument only;
// payload tenant/role/count/grade claims are never trusted.
import { randomUUID } from "node:crypto";
import { fail } from "./errors.js";

export const SMALL_GROUP_THRESHOLD = 5;
export const MAX_SCOPE_LEARNERS = 200;
export const EXPORT_FORMATS = Object.freeze(["pdf", "csv"]);
const LEARNER_ROLES = new Set(["learner", "student"]);
const GUARDIAN_ROLES = new Set(["guardian", "parent"]);
const ADMIN_ROLES = new Set(["institution_admin", "owner"]);
const RECIPIENT_ROLES = new Set(
  ["learner", "guardian", "teacher", "institution_admin"]);
const SUBJECT_TYPES = new Set(["learner", "class", "institution"]);
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const RATE_WINDOW_MS = 60_000;
const LIST_CAP = 50;
const MAX_RECIPIENTS = 20;

const isId = (v) => typeof v === "string" && ID_RE.test(v);
const isCount = (v) => Number.isInteger(v) && v >= 0;
const optTitle = (v) =>
  typeof v === "string" && v.trim() && v.length <= 200 ? v.trim() : null;
const percent = (done, total) =>
  total > 0 ? Math.round((done / total) * 1000) / 10 : null;

function reqId(v) {
  if (!isId(v)) fail("VALIDATION");
  return v;
}
function optPeriod(input) {
  const start = input.periodStart ?? null;
  const end = input.periodEnd ?? null;
  for (const v of [start, end])
    if (v !== null &&
        (typeof v !== "string" || v.length > 40 ||
         Number.isNaN(Date.parse(v)))) fail("VALIDATION");
  if (start && end && Date.parse(start) > Date.parse(end))
    fail("VALIDATION");
  return { periodStart: start, periodEnd: end };
}
// A source row belonging to another tenant/learner is dropped, never
// counted (defence in depth against a faulty port).
const rowBelongs = (r, tenantId, learnerId) =>
  (r.tenantId === undefined || r.tenantId === tenantId) &&
  (r.learnerId === undefined || r.learnerId === learnerId);

export class ProgressReportService {
  constructor({
    progressSource = null, assessmentSource = null,
    mistakeSource = null, guardianLinks = null, teacherScope = null,
    classRoster = null, institutionScope = null, fileExporter = null,
    auditSink = null, now = () => Date.now(), rateLimit = 240,
  } = {}) {
    this.progressSource = progressSource;
    this.assessmentSource = assessmentSource;
    this.mistakeSource = mistakeSource;
    this.guardianLinks = guardianLinks;
    this.teacherScope = teacherScope;
    this.classRoster = classRoster;
    this.institutionScope = institutionScope;
    this.fileExporter = fileExporter;
    this.auditSink = auditSink;
    this.now = now;
    this.rateLimit = rateLimit;
    this.reports = new Map(); // `${tenantId}:${reportId}` -> frozen row
    this.exports = [];
    this.auditLog = [];
    this.rate = new Map();
  }

  // ---- actor / guards ---------------------------------------------------
  actor(actor) {
    if (!actor || typeof actor !== "object") fail("UNAUTHENTICATED");
    const role = typeof actor.role === "string" ? actor.role.trim() : "";
    if (!role || role.length > 40) fail("VALIDATION");
    return { tenantId: reqId(actor.tenantId), userId: reqId(actor.userId), role };
  }
  checkRate(a) {
    const key = `${a.tenantId}:${a.userId}`;
    const t = this.now();
    const hits = (this.rate.get(key) ?? []).filter((x) => t - x < RATE_WINDOW_MS);
    if (hits.length >= this.rateLimit) fail("RATE_LIMITED");
    hits.push(t);
    this.rate.set(key, hits);
  }
  audit(a, action, reportId = null) {
    const row = {
      id: randomUUID(), tenantId: a.tenantId, actorId: a.userId,
      role: a.role, action, reportId,
      at: new Date(this.now()).toISOString(),
    };
    if (this.auditSink) {
      try { this.auditSink(structuredClone(row)); }
      catch { fail("AUDIT_UNAVAILABLE"); }
    }
    this.auditLog.push(row);
  }

  // ---- authorization helpers (all fail closed) --------------------------
  async verifiedGuardian(a, guardianId, learnerId) {
    if (!this.guardianLinks?.isVerifiedGuardian)
      fail("GUARDIAN_LINK_UNAVAILABLE");
    let ok;
    try {
      ok = await this.guardianLinks.isVerifiedGuardian(
        a.tenantId, guardianId, learnerId);
    } catch { fail("GUARDIAN_LINK_UNAVAILABLE"); }
    return ok === true;
  }
  async teacherOfLearner(a, teacherId, learnerId) {
    if (!this.teacherScope?.isTeacherOfLearner)
      fail("TEACHER_SCOPE_UNAVAILABLE");
    let ok;
    try {
      ok = await this.teacherScope.isTeacherOfLearner(
        a.tenantId, teacherId, learnerId);
    } catch { fail("TEACHER_SCOPE_UNAVAILABLE"); }
    return ok === true;
  }
  async learnerIdsFrom(port, call, unavailableCode) {
    if (!port) fail(unavailableCode);
    let rows;
    try { rows = await call(); } catch { fail(unavailableCode); }
    if (!Array.isArray(rows)) fail(unavailableCode);
    const ids = [...new Set(rows.filter(isId))];
    if (ids.length > MAX_SCOPE_LEARNERS)
      fail("REPORT_TOO_LARGE",
        { learnerCount: ids.length, maxLearners: MAX_SCOPE_LEARNERS });
    return ids;
  }

  // Resolve who the report is about and prove the actor may build it.
  // Returns { subjectType, learnerId, classId, learnerIds } where
  // learnerIds is the exact recorded scope the numbers cover.
  async resolveSubject(a, input) {
    const subjectType = input.subjectType ?? "learner";
    if (!SUBJECT_TYPES.has(subjectType)) fail("VALIDATION");
    if (subjectType === "learner") {
      if (!LEARNER_ROLES.has(a.role) && !GUARDIAN_ROLES.has(a.role) &&
          a.role !== "teacher" && !ADMIN_ROLES.has(a.role))
        fail("FORBIDDEN");
      const learnerId = input.learnerId === undefined
        ? (LEARNER_ROLES.has(a.role) ? a.userId : reqId(input.learnerId))
        : reqId(input.learnerId);
      if (LEARNER_ROLES.has(a.role)) {
        if (learnerId !== a.userId) fail("FORBIDDEN");
      } else if (GUARDIAN_ROLES.has(a.role)) {
        if (!(await this.verifiedGuardian(a, a.userId, learnerId)))
          fail("FORBIDDEN");
      } else if (a.role === "teacher") {
        if (!(await this.teacherOfLearner(a, a.userId, learnerId)))
          fail("FORBIDDEN");
      } else if (!ADMIN_ROLES.has(a.role)) fail("FORBIDDEN");
      return { subjectType, learnerId, classId: null, learnerIds: [learnerId] };
    }
    if (subjectType === "class") {
      const classId = reqId(input.classId);
      let learnerIds;
      if (a.role === "teacher") {
        if (!this.teacherScope?.listClasses)
          fail("TEACHER_SCOPE_UNAVAILABLE");
        let classes;
        try { classes = await this.teacherScope.listClasses(a.tenantId, a.userId); }
        catch { fail("TEACHER_SCOPE_UNAVAILABLE"); }
        if (!Array.isArray(classes)) fail("TEACHER_SCOPE_UNAVAILABLE");
        // A class outside the teacher's own scope is indistinguishable
        // from a missing one.
        if (!classes.includes(classId)) fail("NOT_FOUND");
        learnerIds = await this.learnerIdsFrom(
          this.teacherScope?.listLearners,
          () => this.teacherScope.listLearners(a.tenantId, a.userId, classId),
          "TEACHER_SCOPE_UNAVAILABLE");
      } else if (ADMIN_ROLES.has(a.role)) {
        learnerIds = await this.learnerIdsFrom(
          this.classRoster?.listLearners,
          () => this.classRoster.listLearners(a.tenantId, classId),
          "ROSTER_UNAVAILABLE");
      } else fail("FORBIDDEN");
      return { subjectType, learnerId: null, classId, learnerIds };
    }
    // institution aggregate: admin of this tenant only.
    if (!ADMIN_ROLES.has(a.role)) fail("FORBIDDEN");
    const learnerIds = await this.learnerIdsFrom(
      this.institutionScope?.listLearners,
      () => this.institutionScope.listLearners(a.tenantId),
      "ROSTER_UNAVAILABLE");
    return { subjectType, learnerId: null, classId: null, learnerIds };
  }

  // Every recipient must be authorized for this exact subject; one
  // wrong recipient fails the whole creation, nothing is stored.
  async checkRecipients(a, subject, input) {
    const raw = input.recipients ?? [];
    if (!Array.isArray(raw) || raw.length > MAX_RECIPIENTS)
      fail("VALIDATION");
    const seen = new Set();
    const recipients = [];
    for (const r of raw) {
      if (!r || typeof r !== "object" || !isId(r.userId) ||
          !RECIPIENT_ROLES.has(r.role)) fail("VALIDATION");
      const key = `${r.role}:${r.userId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      let ok = false;
      if (r.role === "institution_admin") ok = true; // same tenant by construction
      else if (subject.subjectType === "learner") {
        if (r.role === "learner") ok = r.userId === subject.learnerId;
        else if (r.role === "guardian")
          ok = await this.verifiedGuardian(a, r.userId, subject.learnerId);
        else if (r.role === "teacher")
          ok = await this.teacherOfLearner(a, r.userId, subject.learnerId);
      } else if (r.role === "teacher" && subject.subjectType === "class") {
        if (!this.teacherScope?.listClasses)
          fail("TEACHER_SCOPE_UNAVAILABLE");
        let classes;
        try { classes = await this.teacherScope.listClasses(a.tenantId, r.userId); }
        catch { fail("TEACHER_SCOPE_UNAVAILABLE"); }
        ok = Array.isArray(classes) && classes.includes(subject.classId);
      }
      // Learner/guardian recipients of an aggregate are never allowed:
      // an aggregate is not one child's report.
      if (!ok) fail("RECIPIENT_NOT_AUTHORIZED");
      recipients.push({ userId: r.userId, role: r.role });
    }
    return recipients;
  }

  // ---- section builders (each independently honest) ---------------------
  async progressFor(a, learnerId, period) {
    if (!this.progressSource?.listForLearner) return null;
    let rows;
    try {
      rows = await this.progressSource.listForLearner(
        a.tenantId, learnerId, period);
    } catch { return null; }
    if (!Array.isArray(rows)) return null;
    const courses = [];
    let skipped = 0;
    const seen = new Set();
    for (const r of rows) {
      if (!r || typeof r !== "object" || !isId(r.courseId) ||
          !isCount(r.lessonsTotal) || !isCount(r.lessonsCompleted) ||
          r.lessonsCompleted > r.lessonsTotal ||
          !rowBelongs(r, a.tenantId, learnerId) || seen.has(r.courseId)) {
        skipped += 1; continue;
      }
      seen.add(r.courseId);
      courses.push({
        courseId: r.courseId,
        titleBn: optTitle(r.titleBn), titleEn: optTitle(r.titleEn),
        lessonsTotal: r.lessonsTotal,
        lessonsCompleted: r.lessonsCompleted,
      });
    }
    return { courses, skipped };
  }

  async assessmentFor(a, learnerId, period) {
    if (!this.assessmentSource?.listForLearner) return null;
    let rows;
    try {
      rows = await this.assessmentSource.listForLearner(
        a.tenantId, learnerId, period);
    } catch { return null; }
    if (!Array.isArray(rows)) return null;
    const items = [];
    let pendingCount = 0;
    let skipped = 0;
    const seen = new Set();
    for (const r of rows) {
      if (!r || typeof r !== "object" || !isId(r.assessmentId) ||
          !rowBelongs(r, a.tenantId, learnerId) ||
          seen.has(r.assessmentId) ||
          (r.status !== "released" && r.status !== "pending")) {
        skipped += 1; continue;
      }
      seen.add(r.assessmentId);
      if (r.status === "pending") { pendingCount += 1; continue; }
      // Only released, recorded scores count. Any grade field on the
      // row is ignored: this module never emits a letter grade.
      if (typeof r.score !== "number" || !Number.isFinite(r.score) ||
          typeof r.maxScore !== "number" || !Number.isFinite(r.maxScore) ||
          r.maxScore <= 0 || r.score < 0 || r.score > r.maxScore) {
        skipped += 1; continue;
      }
      items.push({
        assessmentId: r.assessmentId,
        titleBn: optTitle(r.titleBn), titleEn: optTitle(r.titleEn),
        score: r.score, maxScore: r.maxScore,
        percent: percent(r.score, r.maxScore),
      });
    }
    return { items, pendingCount, skipped };
  }

  async mistakesFor(a, learnerId, period) {
    if (!this.mistakeSource?.summaryForLearner) return null;
    let raw;
    try {
      raw = await this.mistakeSource.summaryForLearner(
        a.tenantId, learnerId, period);
    } catch { return null; }
    if (!raw || typeof raw !== "object" || !isCount(raw.openCount) ||
        !isCount(raw.learnedCount) || !Array.isArray(raw.byTopic) ||
        !rowBelongs(raw, a.tenantId, learnerId)) return null;
    const byTopic = [];
    let skipped = 0;
    const seen = new Set();
    for (const r of raw.byTopic) {
      if (!r || typeof r !== "object" || !isId(r.topicId) ||
          !isCount(r.openCount) || seen.has(r.topicId)) {
        skipped += 1; continue;
      }
      seen.add(r.topicId);
      byTopic.push({
        topicId: r.topicId,
        titleBn: optTitle(r.titleBn), titleEn: optTitle(r.titleEn),
        openCount: r.openCount,
      });
    }
    return { openCount: raw.openCount, learnedCount: raw.learnedCount,
             byTopic, skipped };
  }

  // Build the three snapshot sections over the resolved scope. For an
  // aggregate, a section is blocked if the source failed for ANY
  // learner in scope — a partial sum would be a wrong number.
  async buildSections(a, subject, period) {
    const aggregate = subject.subjectType !== "learner";
    const suppressed = aggregate &&
      subject.learnerIds.length < SMALL_GROUP_THRESHOLD;
    const per = [];
    for (const learnerId of subject.learnerIds) {
      per.push({
        learnerId,
        progress: await this.progressFor(a, learnerId, period),
        assessment: await this.assessmentFor(a, learnerId, period),
        mistakes: await this.mistakesFor(a, learnerId, period),
      });
    }
    const section = (source, build) => {
      if (suppressed)
        return { source, status: "suppressed", ...build(null) };
      if (per.some((p) => p[source === "progress" ? "progress"
          : source === "assessment" ? "assessment" : "mistakes"] === null))
        return { source, status: "blocked", ...build(null) };
      return build(per);
    };
    const nullProgress = {
      courseCount: null, lessonsTotal: null, lessonsCompleted: null,
      percent: null, courses: [], skippedSourceRows: null,
    };
    const progress = section("progress", (rows) => {
      if (!rows) return nullProgress;
      let total = 0, done = 0, skipped = 0;
      const courseIds = new Set();
      const courses = [];
      for (const p of rows) {
        skipped += p.progress.skipped;
        for (const c of p.progress.courses) {
          total += c.lessonsTotal; done += c.lessonsCompleted;
          courseIds.add(c.courseId);
          if (!aggregate) courses.push({
            ...c, percent: percent(c.lessonsCompleted, c.lessonsTotal) });
        }
      }
      return {
        source: "progress",
        status: total === 0 && courseIds.size === 0 ? "empty" : "ok",
        courseCount: courseIds.size, lessonsTotal: total,
        lessonsCompleted: done, percent: percent(done, total),
        courses: courses.slice(0, LIST_CAP),
        coursesTotal: aggregate ? null : courses.length,
        skippedSourceRows: skipped,
      };
    });
    const nullAssessment = {
      releasedCount: null, pendingCount: null, totalScore: null,
      totalMaxScore: null, percent: null, items: [],
      skippedSourceRows: null,
    };
    const assessment = section("assessment", (rows) => {
      if (!rows) return nullAssessment;
      let score = 0, max = 0, released = 0, pending = 0, skipped = 0;
      const items = [];
      for (const p of rows) {
        skipped += p.assessment.skipped;
        pending += p.assessment.pendingCount;
        for (const it of p.assessment.items) {
          released += 1; score += it.score; max += it.maxScore;
          if (!aggregate) items.push(it);
        }
      }
      return {
        source: "assessment",
        status: released === 0 && pending === 0 ? "empty" : "ok",
        releasedCount: released, pendingCount: pending,
        totalScore: released ? score : 0,
        totalMaxScore: released ? max : 0,
        percent: percent(score, max),
        items: items.slice(0, LIST_CAP),
        itemsTotal: aggregate ? null : items.length,
        skippedSourceRows: skipped,
      };
    });
    const nullMistakes = {
      openCount: null, learnedCount: null, byTopic: [],
      skippedSourceRows: null,
    };
    const mistakes = section("mistakes", (rows) => {
      if (!rows) return nullMistakes;
      let open = 0, learned = 0, skipped = 0;
      const topics = new Map();
      for (const p of rows) {
        skipped += p.mistakes.skipped;
        open += p.mistakes.openCount; learned += p.mistakes.learnedCount;
        for (const t of p.mistakes.byTopic) {
          const cur = topics.get(t.topicId) ?? {
            topicId: t.topicId, titleBn: t.titleBn, titleEn: t.titleEn,
            openCount: 0, affected: new Set(),
          };
          cur.openCount += t.openCount;
          if (t.openCount > 0) cur.affected.add(p.learnerId);
          topics.set(t.topicId, cur);
        }
      }
      let suppressedAny = false;
      const byTopic = [];
      for (const t of topics.values()) {
        // Aggregate topic cells covering a small group are suppressed.
        if (aggregate && t.affected.size < SMALL_GROUP_THRESHOLD) {
          suppressedAny = true; continue;
        }
        byTopic.push({
          topicId: t.topicId, titleBn: t.titleBn, titleEn: t.titleEn,
          openCount: t.openCount,
          affectedLearners: aggregate ? t.affected.size : null,
        });
      }
      byTopic.sort((x, y) => y.openCount - x.openCount);
      return {
        source: "mistakes",
        status: open === 0 && learned === 0 ? "empty" : "ok",
        openCount: open, learnedCount: learned,
        byTopic: byTopic.slice(0, LIST_CAP), suppressedAny,
        skippedSourceRows: skipped,
      };
    });
    return [progress, assessment, mistakes];
  }

  view(row) {
    const v = structuredClone(row);
    v.export = {
      available: Boolean(this.fileExporter?.exportReport),
      formats: [...EXPORT_FORMATS],
    };
    return v;
  }

  // ---- create -------------------------------------------------------------
  async createReport(actor, input = {}) {
    const a = this.actor(actor);
    this.checkRate(a);
    if (!input || typeof input !== "object") fail("VALIDATION");
    const locale = input.locale === undefined ? "bn" : input.locale;
    if (locale !== "bn" && locale !== "en") fail("VALIDATION");
    const period = optPeriod(input);
    const idempotencyKey = input.idempotencyKey === undefined
      ? null : reqId(input.idempotencyKey);
    if (idempotencyKey) {
      for (const row of this.reports.values())
        if (row.tenantId === a.tenantId && row.createdBy === a.userId &&
            row.idempotencyKey === idempotencyKey)
          return this.view(row);
    }
    const subject = await this.resolveSubject(a, input);
    const recipients = await this.checkRecipients(a, subject, input);
    const sections = await this.buildSections(a, subject, period);
    if (sections.every((s) => s.status === "blocked"))
      fail("REPORT_DATA_UNAVAILABLE");
    const aggregate = subject.subjectType !== "learner";
    const row = {
      id: randomUUID(),
      tenantId: a.tenantId,
      subjectType: subject.subjectType,
      learnerId: subject.learnerId,
      classId: subject.classId,
      // Aggregate scope size is itself suppressed for a small group.
      learnerCount: aggregate &&
        subject.learnerIds.length < SMALL_GROUP_THRESHOLD
        ? null : subject.learnerIds.length,
      locale,
      periodStart: period.periodStart,
      periodEnd: period.periodEnd,
      status: sections.some((s) => s.status === "blocked")
        ? "partial" : "complete",
      degraded: sections.some((s) => (s.skippedSourceRows ?? 0) > 0),
      sections,
      recipients,
      createdBy: a.userId,
      creatorRole: a.role,
      idempotencyKey,
      createdAt: new Date(this.now()).toISOString(),
      snapshot: true,
    };
    this.audit(a, "progress_report.create", row.id);
    // Frozen snapshot: source changes afterwards never alter it, and
    // no update path exists in this module.
    this.reports.set(`${a.tenantId}:${row.id}`,
      Object.freeze(structuredClone(row)));
    return this.view(row);
  }

  // ---- read / export --------------------------------------------------------
  async loadAuthorized(a, reportId) {
    reqId(reportId);
    const row = this.reports.get(`${a.tenantId}:${reportId}`);
    // Missing, other-tenant and unauthorized are indistinguishable.
    if (!row) fail("NOT_FOUND");
    if (row.createdBy === a.userId) return row;
    if (row.recipients.some((r) => r.userId === a.userId &&
        ((r.role === "learner" && LEARNER_ROLES.has(a.role)) ||
         (r.role === "guardian" && GUARDIAN_ROLES.has(a.role)) ||
         (r.role === "teacher" && a.role === "teacher") ||
         (r.role === "institution_admin" && ADMIN_ROLES.has(a.role))))) {
      // A guardian recipient is re-verified on every read.
      if (GUARDIAN_ROLES.has(a.role) && row.subjectType === "learner" &&
          !(await this.verifiedGuardian(a, a.userId, row.learnerId)))
        fail("NOT_FOUND");
      return row;
    }
    if (row.subjectType === "learner") {
      if (LEARNER_ROLES.has(a.role) && row.learnerId === a.userId)
        return row;
      if (GUARDIAN_ROLES.has(a.role) &&
          await this.verifiedGuardian(a, a.userId, row.learnerId))
        return row;
    }
    if (ADMIN_ROLES.has(a.role)) return row;
    fail("NOT_FOUND");
  }

  async getReport(actor, reportId) {
    const a = this.actor(actor);
    this.checkRate(a);
    const row = await this.loadAuthorized(a, reportId);
    this.audit(a, "progress_report.view", row.id);
    return this.view(row);
  }

  async exportReport(actor, reportId, input = {}) {
    const a = this.actor(actor);
    this.checkRate(a);
    const format = input.format ?? "pdf";
    if (!EXPORT_FORMATS.includes(format)) fail("VALIDATION");
    const idempotencyKey = input.idempotencyKey === undefined
      ? null : reqId(input.idempotencyKey);
    const row = await this.loadAuthorized(a, reportId);
    if (idempotencyKey) {
      const prior = this.exports.find((e) =>
        e.tenantId === a.tenantId && e.reportId === row.id &&
        e.requestedBy === a.userId &&
        e.idempotencyKey === idempotencyKey && e.status === "ready");
      if (prior) return structuredClone(prior);
    }
    const attempt = {
      id: randomUUID(), tenantId: a.tenantId, reportId: row.id,
      format, status: "failed", fileRef: null, contentType: null,
      requestedBy: a.userId, idempotencyKey,
      at: new Date(this.now()).toISOString(),
    };
    // PDF/file port unbound or failing: honest 503, no invented link,
    // and the failed attempt is recorded as failed.
    if (!this.fileExporter?.exportReport) {
      this.exports.push(attempt);
      fail("EXPORT_UNAVAILABLE");
    }
    let out;
    try {
      out = await this.fileExporter.exportReport({
        tenantId: a.tenantId, reportId: row.id, format,
        snapshot: structuredClone(row),
      });
    } catch {
      this.exports.push(attempt);
      fail("EXPORT_UNAVAILABLE");
    }
    const fileRef = out?.fileRef;
    if (typeof fileRef !== "string" || !fileRef.trim() ||
        fileRef.length > 512 ||
        /^(javascript|data|vbscript):/i.test(fileRef.trim())) {
      this.exports.push(attempt);
      fail("EXPORT_UNAVAILABLE");
    }
    attempt.status = "ready";
    attempt.fileRef = fileRef.trim();
    attempt.contentType = typeof out.contentType === "string" &&
      out.contentType.length <= 100 ? out.contentType : null;
    this.audit(a, "progress_report.export", row.id);
    this.exports.push(attempt);
    return structuredClone(attempt);
  }
}

export { ProgressReportService as ReportBuilder };
export { ProgressReportService as ReportExporter };
