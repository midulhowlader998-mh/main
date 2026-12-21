// Teacher dashboard service (steps 341-345): TeacherDashboardQuery +
// ClassSummaryBuilder. Every number is counted from rows returned by
// bound source ports — never caller-supplied, never invented. A port
// that is unbound, throws, or returns malformed data yields an honest
// "blocked" section with a null count; the rest of the dashboard still
// renders (partial-load edge). The one exception is the assignment
// scope itself: without it we do not know whose classes these are, so
// the whole read is 503. Teachers see only their own assigned classes;
// other teachers' rows returned by a faulty port are filtered out
// again here (defence in depth). Child-data minimisation: views carry
// class/subject ids, titles, counts and submission references only —
// no learner name, contact, age, device or personal id, even if a
// port returns them. Small-group suppression: averages and weak-topic
// counts for groups under SMALL_GROUP_THRESHOLD are suppressed with a
// null number, so a tiny class cannot be reverse-identified. There is
// no write path in this module: marks cannot be changed from here.
//
// Ports (injected by the Coordinator when wiring; unbound = honest
// blocked, never a guessed success):
//   assignments.listForTeacher(tenantId, teacherId)
//     -> [{ classId, subjectId?, classTitleBn, classTitleEn,
//           subjectTitleBn?, subjectTitleEn?, status? }]
//   assignments.listForTenant(tenantId)          (admin aggregate)
//   roster.countForClass(tenantId, classId) -> { learnerCount } | int
//   marking.listPending(tenantId, { teacherId, classIds })
//     -> [{ id, classId, subjectId?, kind, submittedAt? }]
//   weakTopics.listForClass(tenantId, classId)
//     -> [{ topicId, titleBn, titleEn, affectedLearners, mistakeCount? }]
//   results.summaryForClass(tenantId, classId)
//     -> { assessedLearners, averagePercent }
//   upcoming.listForTeacher(tenantId, teacherId, classIds)
//     -> [{ id, classId, kind, titleBn, titleEn, dueAt? }]
//   widgets.listForTeacher(tenantId, teacherId)
//     -> [{ key, position, visible }]
//   auditSink(row)  (optional hook; failure fails the read closed)
//
// Actor, tenant and role come from the host session argument only;
// payload tenant/teacher/role/count claims are never trusted.
import { randomUUID } from "node:crypto";
import { fail } from "./errors.js";

export const SMALL_GROUP_THRESHOLD = 5;
export const WIDGET_KEYS = Object.freeze(
  ["classes", "pending_marking", "weak_topics", "upcoming"]);
const TEACHER_ROLES = new Set(["teacher"]);
const ADMIN_ROLES = new Set(["institution_admin", "owner"]);
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const RATE_LIMIT = 240;
const RATE_WINDOW_MS = 60_000;
const PENDING_KINDS = new Set(["assignment", "exam", "homework", "quiz"]);
const UPCOMING_KINDS = new Set(
  ["class", "exam", "assignment_deadline", "meeting"]);

const isId = (v) => typeof v === "string" && ID_RE.test(v);
const isCount = (v) => Number.isInteger(v) && v >= 0;
const optTitle = (v) =>
  typeof v === "string" && v.trim() && v.length <= 200 ? v.trim() : null;
const optStamp = (v) =>
  typeof v === "string" && v.length <= 40 && !Number.isNaN(Date.parse(v))
    ? v : null;

function reqId(v) {
  if (!isId(v)) fail("VALIDATION");
  return v;
}
function page(input = {}) {
  const limit = input.limit === undefined ? 50 : Number(input.limit);
  const offset = input.offset === undefined ? 0 : Number(input.offset);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100 ||
      !Number.isInteger(offset) || offset < 0) fail("VALIDATION");
  return { limit, offset };
}

export class TeacherDashboardService {
  constructor({
    assignments = null, roster = null, marking = null,
    weakTopics = null, results = null, upcoming = null,
    widgets = null, auditSink = null, now = () => Date.now(),
  } = {}) {
    this.assignments = assignments;
    this.roster = roster;
    this.marking = marking;
    this.weakTopics = weakTopics;
    this.results = results;
    this.upcoming = upcoming;
    this.widgets = widgets;
    this.auditSink = auditSink;
    this.now = now;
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
    if (hits.length >= RATE_LIMIT) fail("RATE_LIMITED");
    hits.push(t);
    this.rate.set(key, hits);
  }
  audit(a, action, classId = null) {
    const row = {
      id: randomUUID(), tenantId: a.tenantId, actorId: a.userId,
      role: a.role, action, classId,
      at: new Date(this.now()).toISOString(),
    };
    if (this.auditSink) {
      try { this.auditSink(structuredClone(row)); }
      catch { fail("AUDIT_UNAVAILABLE"); }
    }
    this.auditLog.push(row);
  }

  // ---- scope: the teacher's own assignments (core, fail-closed) ---------
  async scope(a) {
    const isTeacher = TEACHER_ROLES.has(a.role);
    const isAdmin = ADMIN_ROLES.has(a.role);
    if (!isTeacher && !isAdmin) fail("FORBIDDEN");
    let rows;
    try {
      if (isTeacher) {
        if (!this.assignments?.listForTeacher) fail("ASSIGNMENTS_UNAVAILABLE");
        rows = await this.assignments.listForTeacher(a.tenantId, a.userId);
      } else {
        if (!this.assignments?.listForTenant) fail("ADMIN_SCOPE_UNAVAILABLE");
        rows = await this.assignments.listForTenant(a.tenantId);
      }
    } catch (e) {
      if (e?.code === "ASSIGNMENTS_UNAVAILABLE" ||
          e?.code === "ADMIN_SCOPE_UNAVAILABLE") throw e;
      fail(isTeacher ? "ASSIGNMENTS_UNAVAILABLE" : "ADMIN_SCOPE_UNAVAILABLE");
    }
    if (!Array.isArray(rows))
      fail(isTeacher ? "ASSIGNMENTS_UNAVAILABLE" : "ADMIN_SCOPE_UNAVAILABLE");
    const seen = new Set();
    const classes = [];
    let degraded = false;
    for (const r of rows) {
      if (!r || typeof r !== "object" || !isId(r.classId) ||
          (r.subjectId != null && !isId(r.subjectId))) { degraded = true; continue; }
      if (r.status === "inactive") continue;
      const key = `${r.classId}:${r.subjectId ?? ""}`;
      if (seen.has(key)) continue;
      seen.add(key);
      classes.push({
        classId: r.classId,
        subjectId: r.subjectId ?? null,
        classTitleBn: optTitle(r.classTitleBn),
        classTitleEn: optTitle(r.classTitleEn),
        subjectTitleBn: optTitle(r.subjectTitleBn),
        subjectTitleEn: optTitle(r.subjectTitleEn),
      });
    }
    return { isTeacher, classes, degraded,
             classIds: [...new Set(classes.map((c) => c.classId))] };
  }

  // ---- section builders (each independently honest) ---------------------
  async rosterCount(a, classId) {
    if (!this.roster?.countForClass) return { status: "blocked", learnerCount: null };
    try {
      const raw = await this.roster.countForClass(a.tenantId, classId);
      const n = typeof raw === "number" ? raw : raw?.learnerCount;
      if (!isCount(n)) return { status: "blocked", learnerCount: null };
      return { status: "ok", learnerCount: n };
    } catch { return { status: "blocked", learnerCount: null }; }
  }

  // Pending rows, re-filtered to the caller's own class scope and
  // stripped to minimised fields. null = section blocked.
  async pendingRows(a, s) {
    if (!this.marking?.listPending) return null;
    let rows;
    try {
      rows = await this.marking.listPending(a.tenantId, {
        teacherId: s.isTeacher ? a.userId : null, classIds: [...s.classIds],
      });
    } catch { return null; }
    if (!Array.isArray(rows)) return null;
    const own = new Set(s.classIds);
    const seen = new Set();
    const out = [];
    for (const r of rows) {
      if (!r || typeof r !== "object" || !isId(r.id) || !own.has(r.classId))
        continue;
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      out.push({
        id: r.id, classId: r.classId,
        subjectId: isId(r.subjectId) ? r.subjectId : null,
        kind: PENDING_KINDS.has(r.kind) ? r.kind : "other",
        submittedAt: optStamp(r.submittedAt),
      });
    }
    return out;
  }

  async weakTopicsFor(a, classId, learnerCount) {
    if (learnerCount !== null && learnerCount < SMALL_GROUP_THRESHOLD)
      return { status: "suppressed", topics: [] };
    if (!this.weakTopics?.listForClass) return { status: "blocked", topics: [] };
    let rows;
    try { rows = await this.weakTopics.listForClass(a.tenantId, classId); }
    catch { return { status: "blocked", topics: [] }; }
    if (!Array.isArray(rows)) return { status: "blocked", topics: [] };
    const topics = [];
    let suppressedAny = false;
    for (const r of rows) {
      if (!r || typeof r !== "object" || !isId(r.topicId) ||
          !isCount(r.affectedLearners)) continue;
      if (r.affectedLearners < SMALL_GROUP_THRESHOLD) {
        suppressedAny = true; continue;
      }
      topics.push({
        topicId: r.topicId,
        titleBn: optTitle(r.titleBn), titleEn: optTitle(r.titleEn),
        affectedLearners: r.affectedLearners,
        mistakeCount: isCount(r.mistakeCount) ? r.mistakeCount : null,
      });
    }
    topics.sort((x, y) => y.affectedLearners - x.affectedLearners ||
      (y.mistakeCount ?? 0) - (x.mistakeCount ?? 0));
    return { status: "ok", topics: topics.slice(0, 20),
             suppressedAny };
  }

  async averageFor(a, classId, learnerCount) {
    if (learnerCount !== null && learnerCount < SMALL_GROUP_THRESHOLD)
      return { status: "suppressed", assessedLearners: null, averagePercent: null };
    if (!this.results?.summaryForClass)
      return { status: "blocked", assessedLearners: null, averagePercent: null };
    let raw;
    try { raw = await this.results.summaryForClass(a.tenantId, classId); }
    catch { return { status: "blocked", assessedLearners: null, averagePercent: null }; }
    if (!raw || typeof raw !== "object" || !isCount(raw.assessedLearners) ||
        typeof raw.averagePercent !== "number" ||
        !Number.isFinite(raw.averagePercent) ||
        raw.averagePercent < 0 || raw.averagePercent > 100)
      return { status: "blocked", assessedLearners: null, averagePercent: null };
    if (raw.assessedLearners === 0)
      return { status: "empty", assessedLearners: 0, averagePercent: null };
    if (raw.assessedLearners < SMALL_GROUP_THRESHOLD)
      return { status: "suppressed", assessedLearners: null, averagePercent: null };
    return { status: "ok", assessedLearners: raw.assessedLearners,
             averagePercent: Math.round(raw.averagePercent * 10) / 10 };
  }

  async upcomingFor(a, s) {
    if (!this.upcoming?.listForTeacher)
      return { status: "blocked", items: [], total: null };
    let rows;
    try {
      rows = await this.upcoming.listForTeacher(
        a.tenantId, s.isTeacher ? a.userId : null, [...s.classIds]);
    } catch { return { status: "blocked", items: [], total: null }; }
    if (!Array.isArray(rows)) return { status: "blocked", items: [], total: null };
    const own = new Set(s.classIds);
    const seen = new Set();
    const items = [];
    for (const r of rows) {
      if (!r || typeof r !== "object" || !isId(r.id) || !own.has(r.classId) ||
          seen.has(r.id)) continue;
      seen.add(r.id);
      items.push({
        id: r.id, classId: r.classId,
        kind: UPCOMING_KINDS.has(r.kind) ? r.kind : "other",
        titleBn: optTitle(r.titleBn), titleEn: optTitle(r.titleEn),
        dueAt: optStamp(r.dueAt),
      });
    }
    return { status: "ok", items: items.slice(0, 20), total: items.length };
  }

  async widgetOrder(a, s) {
    const fallback = { source: "default",
      order: WIDGET_KEYS.map((key, i) => ({ key, position: i, visible: true })) };
    if (!s.isTeacher || !this.widgets?.listForTeacher) return fallback;
    let rows;
    try { rows = await this.widgets.listForTeacher(a.tenantId, a.userId); }
    catch { return fallback; }
    if (!Array.isArray(rows)) return fallback;
    const seen = new Set();
    const order = [];
    for (const r of rows) {
      if (!r || !WIDGET_KEYS.includes(r.key) || seen.has(r.key) ||
          !Number.isInteger(r.position) || r.position < 0) continue;
      seen.add(r.key);
      order.push({ key: r.key, position: r.position, visible: r.visible !== false });
    }
    if (!order.length) return fallback;
    for (const key of WIDGET_KEYS)
      if (!seen.has(key))
        order.push({ key, position: order.length, visible: true });
    order.sort((x, y) => x.position - y.position);
    return { source: "teacher", order };
  }

  classCard(c, roster, pendingForClass) {
    return {
      ...c,
      learnerCount: roster.learnerCount,
      rosterStatus: roster.status,
      pendingCount: pendingForClass,
      href: `/api/dashboard/teacher/classes/${c.classId}`,
    };
  }

  // ---- reads -------------------------------------------------------------
  async getDashboard(actor, input = {}) {
    const a = this.actor(actor);
    this.checkRate(a);
    const { limit, offset } = page(input);
    const s = await this.scope(a);
    const [pending, upcoming, widgets] = await Promise.all([
      this.pendingRows(a, s), this.upcomingFor(a, s), this.widgetOrder(a, s),
    ]);
    const pendingByClass = new Map();
    if (pending) for (const p of pending)
      pendingByClass.set(p.classId, (pendingByClass.get(p.classId) ?? 0) + 1);
    const cards = [];
    let learnerTotal = 0;
    let learnerTotalBlocked = false;
    const countedClasses = new Set();
    for (const c of s.classes) {
      const roster = await this.rosterCount(a, c.classId);
      // A teacher may hold two subjects in one class; learners are
      // counted once per class, never once per subject.
      if (!countedClasses.has(c.classId)) {
        countedClasses.add(c.classId);
        if (roster.status === "ok") learnerTotal += roster.learnerCount;
        else learnerTotalBlocked = true;
      }
      cards.push(this.classCard(c, roster,
        pending ? (pendingByClass.get(c.classId) ?? 0) : null));
    }
    const view = {
      scope: s.isTeacher ? "own_classes" : "institution_aggregate",
      empty: s.classes.length === 0,
      degraded: s.degraded,
      cards: {
        classCount: s.classIds.length,
        assignmentCount: s.classes.length,
        learnerTotal: learnerTotalBlocked ? null : learnerTotal,
        learnerTotalStatus: learnerTotalBlocked ? "blocked" : "ok",
        pendingCount: pending ? pending.length : null,
        pendingStatus: pending ? "ok" : "blocked",
        pendingHref: "/api/dashboard/teacher/pending",
      },
      classes: cards.slice(offset, offset + limit),
      classesTotal: cards.length,
      limit, offset,
      pendingPreview: pending ? pending.slice(0, 20) : [],
      upcoming,
      widgets,
    };
    this.audit(a, "teacher_dashboard.view");
    return view;
  }

  async getClass(actor, classId) {
    const a = this.actor(actor);
    this.checkRate(a);
    reqId(classId);
    const s = await this.scope(a);
    const mine = s.classes.filter((c) => c.classId === classId);
    if (!mine.length) fail("NOT_FOUND");
    const roster = await this.rosterCount(a, classId);
    const [pending, weak, average] = await Promise.all([
      this.pendingRows(a, s),
      this.weakTopicsFor(a, classId, roster.learnerCount),
      this.averageFor(a, classId, roster.learnerCount),
    ]);
    const classPending = pending
      ? pending.filter((p) => p.classId === classId) : null;
    const view = {
      classId,
      subjects: mine.map((c) => ({
        subjectId: c.subjectId,
        classTitleBn: c.classTitleBn, classTitleEn: c.classTitleEn,
        subjectTitleBn: c.subjectTitleBn, subjectTitleEn: c.subjectTitleEn,
      })),
      empty: roster.status === "ok" && roster.learnerCount === 0,
      learnerCount: roster.learnerCount,
      rosterStatus: roster.status,
      pending: classPending
        ? { status: "ok", total: classPending.length,
            items: classPending.slice(0, 20),
            href: `/api/dashboard/teacher/pending?classId=${classId}` }
        : { status: "blocked", total: null, items: [],
            href: `/api/dashboard/teacher/pending?classId=${classId}` },
      weakTopics: weak,
      average,
    };
    this.audit(a, "teacher_dashboard.class_view", classId);
    return view;
  }

  async getPending(actor, input = {}) {
    const a = this.actor(actor);
    this.checkRate(a);
    const { limit, offset } = page(input);
    const classId = input.classId === undefined ? null : reqId(input.classId);
    const s = await this.scope(a);
    if (classId !== null && !s.classIds.includes(classId)) fail("NOT_FOUND");
    const pending = await this.pendingRows(a, s);
    if (!pending) fail("MARKING_UNAVAILABLE");
    const rows = classId ? pending.filter((p) => p.classId === classId) : pending;
    const view = {
      classId,
      total: rows.length,
      empty: rows.length === 0,
      items: rows.slice(offset, offset + limit),
      limit, offset,
    };
    this.audit(a, "teacher_dashboard.pending_view", classId);
    return view;
  }
}

export { TeacherDashboardService as TeacherDashboardQuery };
export { TeacherDashboardService as ClassSummaryBuilder };
