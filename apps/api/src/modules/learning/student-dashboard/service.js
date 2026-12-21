// Student dashboard service (steps 346-350):
// StudentDashboardQuery + NextLessonRecommender. Every number on
// the dashboard comes from a bound source port; nothing is
// invented, cached-as-fresh, or copied from the caller. The core
// enrollment port unbound/failing = honest blocked (503), never a
// fabricated empty dashboard. Optional widget ports (progress,
// streak, mistake notebook, language path) unbound/failing/invalid
// = that card alone is blocked with no numbers, the rest loads,
// and the view is marked partial — old data is never shown as new.
//
// Ports (injected by the Coordinator when wiring):
//   enrollments.listForLearner(tenantId, learnerId) -> rows
//     { courseId, title (string|{bn,en}), status,
//       totalLessons, completedLessons,
//       nextLesson: { lessonId, title, position, completed }|null,
//       lastActivityAt?, learnerId? }
//   progress.getSummary(tenantId, learnerId)
//     -> { completedLessons, totalLessons } | null
//   streak.getSummary(tenantId, learnerId)
//     -> { currentStreak, bestStreak } | null
//   mistakes.getSummary(tenantId, learnerId)
//     -> { openCount, dueReviewCount } | null
//   languagePath.getSummary(tenantId, learnerId)
//     -> { languageCode, level, completedUnits, totalUnits } | null
//   guardianLinks.isVerifiedGuardian(tenantId, guardianId, learnerId)
//     -> bool   (guardian summary form only; unbound = blocked)
//   auditSink(row)  (optional hook; bound-but-failing = fail closed)
//
// Actor, tenant and role come from the host session argument only;
// payload tenant/role/count claims are never trusted. Learner reads
// own dashboard only. Guardian reads a verified-linked learner's
// summary form (aggregates + course progress; no mistake detail,
// no next-lesson detail). Teacher/admin/ops never see this
// personal screen. No ranking, no other learner's data, no ads:
// the next-lesson suggestion comes only from the learner's own
// incomplete enrollments, and extra fields returned by any port
// (rank, classmates, sponsored items) are dropped by whitelist.
// Child-data minimisation: ids, titles, counts and states only —
// no name, contact, age, photo, device or source references.
import { randomUUID } from "node:crypto";
import { fail } from "./errors.js";

export const COURSE_STATUSES = Object.freeze(["active", "completed", "paused"]);
export const WIDGET_KEYS = Object.freeze(
  ["progress", "streak", "mistakes", "languagePath"]);
const LEARNER_ROLES = new Set(["learner", "student"]);
const GUARDIAN_ROLES = new Set(["guardian", "parent"]);
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const RATE_LIMIT = 240;
const RATE_WINDOW_MS = 60_000;
const MAX_COURSES = 200;
const MAX_TITLE = 200;

const isId = (v) => typeof v === "string" && ID_RE.test(v);
const isCount = (v) => Number.isInteger(v) && v >= 0 && v <= 1_000_000;

function titleOf(v) {
  const clean = (s) => (typeof s === "string" && s.trim()
    ? s.trim().slice(0, MAX_TITLE) : null);
  if (typeof v === "string") {
    const t = clean(v);
    return t ? { bn: t, en: t } : null;
  }
  if (v && typeof v === "object") {
    const bn = clean(v.bn); const en = clean(v.en);
    if (bn || en) return { bn: bn ?? en, en: en ?? bn };
  }
  return null;
}

function dateOf(v) {
  if (typeof v !== "string") return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

// Whitelist one enrollment row. Returns null for a row that cannot
// be trusted (bad id/title/counts, completed > total, another
// learner's row) — dropped and counted, never repaired by guessing.
function courseOf(row, learnerId) {
  if (!row || typeof row !== "object") return null;
  if (row.learnerId !== undefined && row.learnerId !== learnerId) return null;
  if (!isId(row.courseId)) return null;
  const title = titleOf(row.title);
  if (!title) return null;
  if (!isCount(row.totalLessons) || !isCount(row.completedLessons)) return null;
  if (row.completedLessons > row.totalLessons) return null;
  let status = COURSE_STATUSES.includes(row.status) ? row.status : "active";
  // Counts win over a stale status claim in both directions: a
  // fully-counted course is completed; a "completed" claim with
  // lessons remaining is not shown as completed.
  if (row.totalLessons > 0 && row.completedLessons === row.totalLessons)
    status = "completed";
  else if (status === "completed") status = "active";
  let nextLesson = null;
  const nl = row.nextLesson;
  if (status === "active" && nl && typeof nl === "object" &&
      isId(nl.lessonId) && nl.completed !== true) {
    const lt = titleOf(nl.title);
    if (lt) nextLesson = {
      lessonId: nl.lessonId, title: lt,
      position: isCount(nl.position) ? nl.position : null,
    };
  }
  return {
    courseId: row.courseId, title, status,
    totalLessons: row.totalLessons,
    completedLessons: row.completedLessons,
    remainingLessons: row.totalLessons - row.completedLessons,
    percent: row.totalLessons > 0
      ? Math.floor((row.completedLessons * 100) / row.totalLessons) : null,
    nextLesson,
    lastActivityAt: dateOf(row.lastActivityAt),
  };
}

// NextLessonRecommender: only the learner's own active, incomplete
// courses with a real incomplete next lesson. Continue the most
// recently active in-progress course first; otherwise start the
// first untouched course. Deterministic tie-break by courseId.
// Completed courses are never suggested as a restart, and there is
// no sponsored/ad slot anywhere in this shape.
export function recommendNext(courses) {
  const active = courses.filter((c) => c.status === "active");
  if (courses.length === 0)
    return { state: "no_courses", courseId: null, lesson: null, reason: "start_path" };
  if (active.length === 0)
    return { state: "all_completed", courseId: null, lesson: null, reason: "all_completed" };
  const withLesson = active.filter((c) => c.nextLesson);
  if (withLesson.length === 0)
    return { state: "blocked", courseId: null, lesson: null, reason: "no_next_lesson_available" };
  const sorted = [...withLesson].sort((a, b) => {
    const started = (b.completedLessons > 0) - (a.completedLessons > 0);
    if (started) return started;
    const recent = String(b.lastActivityAt ?? "").localeCompare(
      String(a.lastActivityAt ?? ""));
    if (recent) return recent;
    return a.courseId.localeCompare(b.courseId);
  });
  const pick = sorted[0];
  return {
    state: "ready", courseId: pick.courseId, courseTitle: pick.title,
    lesson: pick.nextLesson,
    reason: pick.completedLessons > 0 ? "continue_course" : "start_course",
  };
}

const WIDGET_SHAPES = {
  progress: (v) => isCount(v.completedLessons) && isCount(v.totalLessons) &&
    v.completedLessons <= v.totalLessons
    ? { completedLessons: v.completedLessons, totalLessons: v.totalLessons,
        percent: v.totalLessons > 0
          ? Math.floor((v.completedLessons * 100) / v.totalLessons) : null }
    : null,
  streak: (v) => isCount(v.currentStreak) && isCount(v.bestStreak) &&
    v.bestStreak >= v.currentStreak
    ? { currentStreak: v.currentStreak, bestStreak: v.bestStreak } : null,
  mistakes: (v) => isCount(v.openCount) && isCount(v.dueReviewCount)
    ? { openCount: v.openCount, dueReviewCount: v.dueReviewCount } : null,
  languagePath: (v) => typeof v.languageCode === "string" &&
    /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(v.languageCode) &&
    typeof v.level === "string" && /^[A-C][12]$/.test(v.level) &&
    isCount(v.completedUnits) && isCount(v.totalUnits) &&
    v.completedUnits <= v.totalUnits
    ? { languageCode: v.languageCode, level: v.level,
        completedUnits: v.completedUnits, totalUnits: v.totalUnits } : null,
};

export class StudentDashboardService {
  constructor(ports = {}) {
    this.ports = ports;
    this.now = ports.now ?? (() => Date.now());
    // Snapshot/suggestion records (mirror of student_dashboard_cache
    // + next_lesson_suggestions). Written on every read, never
    // served back as fresh data — reads always recompute from ports.
    this.snapshots = new Map();
    this.suggestions = [];
    this.rate = new Map();
  }

  #actor(actor) {
    if (!actor || !isId(actor.id) || !isId(actor.tenantId) ||
        typeof actor.role !== "string") fail("UNAUTHENTICATED");
    const key = `${actor.tenantId}:${actor.id}`;
    const now = this.now();
    const hits = (this.rate.get(key) ?? []).filter(
      (t) => now - t < RATE_WINDOW_MS);
    if (hits.length >= RATE_LIMIT) fail("RATE_LIMITED");
    hits.push(now);
    this.rate.set(key, hits);
    return actor;
  }

  // Resolve whose dashboard may be read, and in which form.
  async #scope(actor, learnerId) {
    if (LEARNER_ROLES.has(actor.role)) {
      if (learnerId !== undefined && learnerId !== null &&
          learnerId !== actor.id) fail("FORBIDDEN");
      return { learnerId: actor.id, form: "full" };
    }
    if (GUARDIAN_ROLES.has(actor.role)) {
      if (!isId(learnerId)) fail("VALIDATION");
      const port = this.ports.guardianLinks;
      if (!port?.isVerifiedGuardian) fail("GUARDIAN_LINK_UNAVAILABLE");
      let ok;
      try {
        ok = await port.isVerifiedGuardian(
          actor.tenantId, actor.id, learnerId);
      } catch { fail("GUARDIAN_LINK_UNAVAILABLE"); }
      if (ok !== true) fail("FORBIDDEN");
      return { learnerId, form: "guardian_summary" };
    }
    // Teacher/admin/ops/anyone else: this personal screen is not
    // theirs, whatever learnerId they pass.
    fail("FORBIDDEN");
  }

  async #courses(tenantId, learnerId) {
    const port = this.ports.enrollments;
    if (!port?.listForLearner) fail("SOURCE_UNAVAILABLE");
    let rows;
    try {
      rows = await port.listForLearner(tenantId, learnerId);
    } catch { fail("SOURCE_UNAVAILABLE"); }
    if (!Array.isArray(rows)) fail("SOURCE_UNAVAILABLE");
    const seen = new Set();
    const courses = [];
    let dropped = 0;
    for (const row of rows.slice(0, MAX_COURSES)) {
      const c = courseOf(row, learnerId);
      if (!c || seen.has(c.courseId)) { dropped += 1; continue; }
      seen.add(c.courseId);
      courses.push(c);
    }
    if (rows.length > MAX_COURSES) dropped += rows.length - MAX_COURSES;
    return { courses, dropped };
  }

  async #widget(key, tenantId, learnerId, form) {
    if (form === "guardian_summary" &&
        (key === "mistakes" || key === "languagePath"))
      return { key, state: "blocked", reason: "not_in_summary_scope", data: null };
    const port = this.ports[key];
    if (!port?.getSummary)
      return { key, state: "blocked", reason: "source_unavailable", data: null };
    let raw;
    try {
      raw = await port.getSummary(tenantId, learnerId);
    } catch {
      return { key, state: "blocked", reason: "source_failed", data: null };
    }
    if (raw === null || raw === undefined)
      return { key, state: "empty", reason: "no_data", data: null };
    if (typeof raw !== "object" ||
        (raw.learnerId !== undefined && raw.learnerId !== learnerId))
      return { key, state: "blocked", reason: "invalid_source_data", data: null };
    const data = WIDGET_SHAPES[key](raw);
    if (!data)
      return { key, state: "blocked", reason: "invalid_source_data", data: null };
    return { key, state: "ready", reason: null, data };
  }

  async #audit(row) {
    if (!this.ports.auditSink) return "unbound";
    try {
      await this.ports.auditSink(row);
    } catch { fail("AUDIT_UNAVAILABLE"); }
    return "recorded";
  }

  async #build(actor, learnerId) {
    const a = this.#actor(actor);
    const scope = await this.#scope(a, learnerId);
    const { courses, dropped } = await this.#courses(
      a.tenantId, scope.learnerId);
    const widgets = [];
    for (const key of WIDGET_KEYS)
      widgets.push(await this.#widget(
        key, a.tenantId, scope.learnerId, scope.form));
    let next = recommendNext(courses);
    if (scope.form === "guardian_summary" && next.state === "ready")
      next = { state: next.state, courseId: next.courseId,
               courseTitle: next.courseTitle, lesson: null,
               reason: next.reason };
    const summary = {
      enrolledCourses: courses.length,
      activeCourses: courses.filter((c) => c.status === "active").length,
      completedCourses: courses.filter((c) => c.status === "completed").length,
      pausedCourses: courses.filter((c) => c.status === "paused").length,
      completedLessons: courses.reduce((s, c) => s + c.completedLessons, 0),
      totalLessons: courses.reduce((s, c) => s + c.totalLessons, 0),
    };
    const partial = widgets.some((w) => w.state === "blocked") || dropped > 0;
    const view = {
      learnerId: scope.learnerId, form: scope.form,
      state: courses.length === 0 ? "empty"
        : summary.activeCourses === 0 && summary.pausedCourses === 0
          ? "all_completed" : "ready",
      summary, courses, next, widgets, partial,
      droppedRows: dropped,
      generatedAt: new Date(this.now()).toISOString(),
    };
    const audit = await this.#audit({
      id: randomUUID(), tenantId: a.tenantId, actorId: a.id,
      role: a.role, learnerId: scope.learnerId, form: scope.form,
      action: "student_dashboard.read", partial,
      at: view.generatedAt,
    });
    view.audit = audit;
    this.snapshots.set(`${a.tenantId}:${scope.learnerId}`, {
      tenantId: a.tenantId, learnerId: scope.learnerId,
      summary, partial, generatedAt: view.generatedAt,
    });
    this.suggestions.push({
      tenantId: a.tenantId, learnerId: scope.learnerId,
      courseId: next.courseId,
      lessonId: next.lesson?.lessonId ?? null,
      reason: next.reason, state: next.state, at: view.generatedAt,
    });
    return view;
  }

  async getDashboard(actor, { learnerId } = {}) {
    return this.#build(actor, learnerId);
  }

  async getNext(actor, { learnerId } = {}) {
    const view = await this.#build(actor, learnerId);
    return { learnerId: view.learnerId, form: view.form,
             next: view.next, partial: view.partial,
             generatedAt: view.generatedAt, audit: view.audit };
  }

  async getCourses(actor, { learnerId } = {}) {
    const view = await this.#build(actor, learnerId);
    return { learnerId: view.learnerId, form: view.form,
             state: view.state, summary: view.summary,
             courses: view.courses, partial: view.partial,
             droppedRows: view.droppedRows,
             generatedAt: view.generatedAt, audit: view.audit };
  }
}
