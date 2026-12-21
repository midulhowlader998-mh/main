// Institution dashboard (steps 351-355): aggregate-only picture for
// an institution admin/owner — students, teachers, classes, courses,
// results, admissions — strictly their own tenant/institution. A
// teacher sees only their own classes' aggregates. Guardian, student
// and ops get nothing (ops never sees tenant data here).
//
// No fake data: every number comes from a bound source port.
// An unbound port yields section state "blocked_no_source" with null
// values (never a fabricated zero); a bound port returning zero is
// an honest zero; a failing port yields "unavailable" and stale
// numbers are never presented as fresh. Port payloads are validated
// as aggregates only — any individual-child field (studentId, name,
// contact, guardian, individual score, ...) rejects the whole
// section as a contract violation and nothing from it is shown.
//
// Small-group suppression (k = 5): a result breakdown whose assessed
// group is 1..4 is suppressed (metrics nulled, flag set), with
// secondary suppression of the next-smallest class so the suppressed
// value cannot be derived by subtraction from the institution total;
// with a single class, the institution result breakdown is
// suppressed too. Branch enrollment breakdowns follow the same rule.
//
// Actor/tenant come from the host session argument only; role,
// tenantId or institutionId in a payload are never trusted (the
// requested institutionId must match the actor's own institution,
// except a tenant owner with no single institution). Every allowed
// read and every denial goes through the audit hook; if the bound
// audit sink throws, the read fails closed (AUDIT_UNAVAILABLE).
// Routes are a factory, NOT wired into the shared router — the
// Coordinator wires sources, audit and RLS policy.
import { randomUUID } from "node:crypto";
import { fail } from "./errors.js";

export const SUPPRESSION_K = 5;
export const WIDGET_KEYS = Object.freeze([
  "enrollment", "teachers", "classes", "courses", "results",
  "admissions", "branches", "reports"]);
export const SOURCE_KEYS = Object.freeze([
  "enrollment", "teachers", "classes", "courses", "results",
  "admissions"]);
const MAX_CLASSES = 1000;
const MAX_BRANCHES = 200;
const MAX_SNAPSHOTS_PER_INSTITUTION = 100;
const RATE_LIMIT = 120; // reads per actor per minute
const RATE_WINDOW_MS = 60_000;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
// Individual-level fields must never appear in an aggregate payload.
const FORBIDDEN_KEYS = new Set([
  "studentid", "childid", "learnerid", "userid", "accountid",
  "name", "fullname", "email", "phone", "mobile", "guardianid",
  "parentid", "dateofbirth", "dob", "address", "photo", "photourl",
  "score", "marks", "grade", "individualscore", "attendance",
  "present", "absent", "roll", "rollnumber", "nid", "birthreg"]);

function reqId(v) {
  if (typeof v !== "string" || !ID_RE.test(v)) fail("VALIDATION");
  return v;
}
function count(v) {
  if (!Number.isSafeInteger(v) || v < 0 || v > 100_000_000)
    throw new Error("contract");
  return v;
}
function optCount(v) {
  return v === undefined || v === null ? null : count(v);
}
function score(v) {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 100)
    throw new Error("contract");
  return Math.round(v * 100) / 100;
}
function assertAggregateOnly(value, depth = 0) {
  if (depth > 6) throw new Error("contract");
  if (Array.isArray(value)) {
    if (value.length > MAX_CLASSES) throw new Error("contract");
    for (const item of value) assertAggregateOnly(item, depth + 1);
    return;
  }
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      if (FORBIDDEN_KEYS.has(k.toLowerCase())) throw new Error("contract");
      assertAggregateOnly(v, depth + 1);
    }
  }
}
function branchRows(raw) {
  if (raw === undefined || raw === null) return null;
  if (!Array.isArray(raw) || raw.length > MAX_BRANCHES)
    throw new Error("contract");
  const seen = new Set();
  return raw.map((r) => {
    if (!r || typeof r !== "object") throw new Error("contract");
    const branchId = reqId(r.branchId);
    if (seen.has(branchId)) throw new Error("contract");
    seen.add(branchId);
    return { branchId, studentCount: count(r.studentCount) };
  });
}

// Secondary suppression: hide 1..k-1 groups; if exactly one group is
// hidden and others remain visible, also hide the smallest visible
// non-zero group so subtraction from a known total cannot reveal it.
// Returns {rows, suppressedCount}; each row gets `suppressed` flag
// and its metric fields nulled by `nullify`.
function suppressSmallGroups(rows, sizeOf, nullify) {
  const out = rows.map((r) => ({ ...r, suppressed: false }));
  const small = out.filter((r) => {
    const n = sizeOf(r);
    return n > 0 && n < SUPPRESSION_K;
  });
  for (const r of small) { r.suppressed = true; nullify(r); }
  if (small.length === 1) {
    const visible = out.filter((r) => !r.suppressed && sizeOf(r) >= SUPPRESSION_K)
      .sort((a, b) => sizeOf(a) - sizeOf(b));
    if (visible.length) {
      visible[0].suppressed = true;
      visible[0].secondarySuppression = true;
      nullify(visible[0]);
    }
  }
  return { rows: out, suppressedCount: out.filter((r) => r.suppressed).length };
}

// Pure aggregate builder: validated section payloads in, dashboard
// model out. Exported for direct QA of totals/suppression.
export const AggregateBuilder = Object.freeze({
  build(sections) {
    const s = sections;
    const ready = (k) => s[k]?.state === "ready";
    // Classes + reconciliation against enrollment headline.
    let classStudentSum = null;
    if (ready("classes")) {
      classStudentSum = s.classes.data.classes
        .reduce((a, c) => a + c.studentCount, 0);
    }
    const reconciliation = {
      classStudentSum,
      enrollmentCount: ready("enrollment")
        ? s.enrollment.data.studentCount : null,
      matches: classStudentSum !== null && ready("enrollment")
        ? classStudentSum === s.enrollment.data.studentCount : null,
    };
    // Result suppression across classes + institution total.
    let results = s.results;
    if (ready("results")) {
      const d = s.results.data;
      const { rows, suppressedCount } = suppressSmallGroups(
        d.byClass, (r) => r.assessedCount ?? 0,
        (r) => { r.assessedCount = null; r.passedCount = null;
          r.averageScore = null; });
      let institution = {
        assessedCount: d.assessedCount, passedCount: d.passedCount,
        averageScore: d.averageScore, suppressed: false };
      const singleClass = rows.length <= 1;
      if ((d.assessedCount > 0 && d.assessedCount < SUPPRESSION_K) ||
          (suppressedCount > 0 && singleClass)) {
        institution = { assessedCount: null, passedCount: null,
          averageScore: null, suppressed: true };
      }
      results = { state: "ready", data: { institution, byClass: rows,
        suppressedClassCount: suppressedCount } };
    }
    // Branch enrollment suppression (same rule).
    let enrollment = s.enrollment;
    if (ready("enrollment") && s.enrollment.data.byBranch) {
      const { rows, suppressedCount } = suppressSmallGroups(
        s.enrollment.data.byBranch, (r) => r.studentCount ?? 0,
        (r) => { r.studentCount = null; });
      enrollment = { state: "ready", data: {
        studentCount: s.enrollment.data.studentCount,
        byBranch: rows, suppressedBranchCount: suppressedCount } };
    }
    const out = { ...s, enrollment, results, reconciliation };
    const states = SOURCE_KEYS.map((k) => out[k].state);
    out.status = states.every((x) => x === "ready") ? "ready"
      : states.some((x) => x === "ready") ? "partial" : "blocked";
    out.empty = out.status !== "blocked" &&
      (!ready("enrollment") || out.enrollment.data.studentCount === 0) &&
      (!ready("classes") || out.classes.data.classes.length === 0) &&
      (!ready("teachers") || out.teachers.data.teacherCount === 0);
    return out;
  },
});

const VALIDATORS = {
  enrollment(raw) {
    return { studentCount: count(raw.studentCount),
      byBranch: branchRows(raw.byBranch) };
  },
  teachers(raw) {
    return { teacherCount: count(raw.teacherCount),
      activeTeacherCount: optCount(raw.activeTeacherCount) };
  },
  classes(raw) {
    if (!Array.isArray(raw.classes) || raw.classes.length > MAX_CLASSES)
      throw new Error("contract");
    const seen = new Set();
    const classes = raw.classes.map((c) => {
      if (!c || typeof c !== "object") throw new Error("contract");
      const classId = reqId(c.classId);
      if (seen.has(classId)) throw new Error("contract");
      seen.add(classId);
      const label = c.label === undefined || c.label === null ? null
        : (typeof c.label === "string" && c.label.length <= 120
          ? c.label : (() => { throw new Error("contract"); })());
      return { classId, label,
        branchId: c.branchId ? reqId(c.branchId) : null,
        studentCount: count(c.studentCount),
        teacherCount: optCount(c.teacherCount),
        courseCount: optCount(c.courseCount) };
    });
    return { classes, classCount: classes.length };
  },
  courses(raw) {
    return { courseCount: count(raw.courseCount),
      activeCourseCount: optCount(raw.activeCourseCount) };
  },
  results(raw) {
    const byClassRaw = raw.byClass ?? [];
    if (!Array.isArray(byClassRaw) || byClassRaw.length > MAX_CLASSES)
      throw new Error("contract");
    const assessed = count(raw.assessedCount);
    const passed = optCount(raw.passedCount);
    if (passed !== null && passed > assessed) throw new Error("contract");
    const byClass = byClassRaw.map((r) => {
      const a = count(r.assessedCount);
      const p = optCount(r.passedCount);
      if (p !== null && p > a) throw new Error("contract");
      return { classId: reqId(r.classId), assessedCount: a,
        passedCount: p,
        averageScore: a === 0 || r.averageScore == null
          ? null : score(r.averageScore) };
    });
    return { assessedCount: assessed, passedCount: passed,
      averageScore: assessed === 0 || raw.averageScore == null
        ? null : score(raw.averageScore), byClass };
  },
  admissions(raw) {
    return { pendingCount: count(raw.pendingCount),
      approvedCount: optCount(raw.approvedCount),
      rejectedCount: optCount(raw.rejectedCount) };
  },
};

export class InstitutionDashboardService {
  // Ports (host-wired by the Coordinator):
  //  sources.{enrollment,teachers,classes,courses,results,admissions}
  //    async ({tenantId, institutionId}) -> aggregate payload above.
  //    Absent = that section honestly blocked, never zero-filled.
  //  auditSink(entry) — throwing fails the read closed.
  constructor({ now = () => new Date(), sources = {},
    auditSink = null } = {}) {
    this.now = now;
    this.sources = sources ?? {};
    this.auditSink = auditSink;
    this.snapshots = new Map(); // tenant\0institution -> [snapshot]
    this.widgets = new Map(); // tenant\0account -> layout
    this.audit = [];
    this.rate = new Map();
  }

  #authorize(tenantId, actor, institutionId) {
    if (!actor || typeof actor.accountId !== "string" || !actor.accountId)
      fail("UNAUTHENTICATED");
    if (!tenantId || actor.tenantId !== tenantId) fail("NOT_FOUND");
    if (actor.isOps) fail("FORBIDDEN"); // ops: no tenant data
    const role = actor.role;
    if (!["institution_admin", "institution_owner", "teacher"]
      .includes(role)) fail("FORBIDDEN");
    reqId(institutionId);
    // Own institution only. A tenant owner without a single
    // institution may view any institution inside their own tenant.
    const own = actor.institutionId ?? null;
    if (own !== null && own !== institutionId) fail("NOT_FOUND");
    if (own === null && role !== "institution_owner") fail("FORBIDDEN");
    return role;
  }

  #rateLimit(actor) {
    const t = this.now().getTime();
    const key = actor.accountId;
    const hits = (this.rate.get(key) ?? [])
      .filter((x) => t - x < RATE_WINDOW_MS);
    if (hits.length >= RATE_LIMIT) fail("RATE_LIMITED");
    hits.push(t);
    this.rate.set(key, hits);
  }

  async #audit(entry, { failClosed = true } = {}) {
    const full = { id: randomUUID(), at: this.now().toISOString(),
      ...entry };
    if (this.auditSink) {
      try { await this.auditSink(full); }
      catch { if (failClosed) fail("AUDIT_UNAVAILABLE"); }
    }
    this.audit.push(full);
    return full;
  }

  async #section(key, tenantId, institutionId) {
    const port = this.sources[key];
    if (typeof port !== "function")
      return { state: "blocked_no_source", data: null };
    let raw;
    try {
      raw = await port({ tenantId, institutionId });
    } catch {
      return { state: "unavailable", data: null };
    }
    try {
      if (!raw || typeof raw !== "object" || Array.isArray(raw))
        throw new Error("contract");
      assertAggregateOnly(raw);
      return { state: "ready", data: VALIDATORS[key](raw) };
    } catch {
      // Contract violation (incl. individual child fields): show
      // nothing from this section, never partially leak it.
      return { state: "unavailable", data: null,
        reason: "source_contract_violation" };
    }
  }

  async #build(tenantId, actor, institutionId) {
    const role = this.#authorize(tenantId, actor, institutionId);
    this.#rateLimit(actor);
    const sections = {};
    for (const key of SOURCE_KEYS)
      sections[key] = await this.#section(key, tenantId, institutionId);
    if (role === "teacher") {
      // Own classes only; institution-wide sections are out of scope.
      const own = new Set(Array.isArray(actor.classIds)
        ? actor.classIds.filter((c) => typeof c === "string") : []);
      for (const key of ["enrollment", "teachers", "courses",
        "admissions"])
        sections[key] = { state: "not_in_scope", data: null };
      if (sections.classes.state === "ready") {
        const classes = sections.classes.data.classes
          .filter((c) => own.has(c.classId));
        sections.classes = { state: "ready",
          data: { classes, classCount: classes.length } };
      }
      if (sections.results.state === "ready") {
        const byClass = sections.results.data.byClass
          .filter((r) => own.has(r.classId));
        const assessedCount = byClass
          .reduce((a, r) => a + r.assessedCount, 0);
        const passedCount = byClass.every((r) => r.passedCount !== null)
          ? byClass.reduce((a, r) => a + r.passedCount, 0) : null;
        sections.results = { state: "ready", data: {
          assessedCount, passedCount, averageScore: null, byClass } };
      }
    }
    const built = AggregateBuilder.build(sections);
    return { role, built };
  }

  #recordSnapshot(tenantId, institutionId, built) {
    const key = `${tenantId}\0${institutionId}`;
    const list = this.snapshots.get(key) ?? [];
    const snap = {
      id: randomUUID(), capturedAt: this.now().toISOString(),
      status: built.status, empty: built.empty,
      studentCount: built.enrollment.state === "ready"
        ? built.enrollment.data.studentCount : null,
      teacherCount: built.teachers.state === "ready"
        ? built.teachers.data.teacherCount : null,
      classCount: built.classes.state === "ready"
        ? built.classes.data.classCount : null,
      courseCount: built.courses.state === "ready"
        ? built.courses.data.courseCount : null,
      assessedCount: built.results.state === "ready"
        ? built.results.data.institution.assessedCount : null,
      reconciliationMatches: built.reconciliation.matches,
    };
    list.push(snap);
    while (list.length > MAX_SNAPSHOTS_PER_INSTITUTION) list.shift();
    this.snapshots.set(key, list);
    return snap;
  }

  async getDashboard({ tenantId, actor, institutionId } = {}) {
    let role, built;
    try {
      ({ role, built } = await this.#build(tenantId, actor, institutionId));
    } catch (e) {
      await this.#audit({ tenantId: tenantId ?? null,
        actorId: actor?.accountId ?? null, action: "dashboard.denied",
        institutionId: institutionId ?? null, code: e?.code ?? "ERROR" },
        { failClosed: false });
      throw e;
    }
    await this.#audit({ tenantId, actorId: actor.accountId,
      action: "dashboard.view", institutionId, role,
      status: built.status });
    const snapshot = role === "teacher" ? null
      : this.#recordSnapshot(tenantId, institutionId, built);
    return {
      institutionId, scope: role === "teacher" ? "own_classes"
        : "institution",
      status: built.status, empty: built.empty,
      sections: Object.fromEntries(SOURCE_KEYS.map((k) =>
        [k, built[k]])),
      reconciliation: built.reconciliation,
      widgets: this.#layout(tenantId, actor),
      snapshotId: snapshot?.id ?? null,
      generatedAt: this.now().toISOString(),
    };
  }

  async getClasses({ tenantId, actor, institutionId, limit, offset } = {}) {
    const lim = limit === undefined ? 50 : limit;
    const off = offset === undefined ? 0 : offset;
    if (!Number.isSafeInteger(lim) || lim < 1 || lim > 200 ||
        !Number.isSafeInteger(off) || off < 0) fail("VALIDATION");
    let role, built;
    try {
      ({ role, built } = await this.#build(tenantId, actor, institutionId));
    } catch (e) {
      await this.#audit({ tenantId: tenantId ?? null,
        actorId: actor?.accountId ?? null, action: "classes.denied",
        institutionId: institutionId ?? null, code: e?.code ?? "ERROR" },
        { failClosed: false });
      throw e;
    }
    await this.#audit({ tenantId, actorId: actor.accountId,
      action: "dashboard.classes.view", institutionId, role });
    const section = built.classes;
    const resultsByClass = new Map(
      built.results.state === "ready"
        ? built.results.data.byClass.map((r) => [r.classId, r]) : []);
    const all = section.state === "ready"
      ? section.data.classes.map((c) => ({ ...c,
          result: resultsByClass.get(c.classId) ?? null })) : [];
    return {
      institutionId, scope: role === "teacher" ? "own_classes"
        : "institution",
      state: section.state,
      total: all.length, limit: lim, offset: off,
      items: all.slice(off, off + lim),
      reconciliation: built.reconciliation,
    };
  }

  async getReports({ tenantId, actor, institutionId, limit } = {}) {
    const lim = limit === undefined ? 20 : limit;
    if (!Number.isSafeInteger(lim) || lim < 1 || lim > 100)
      fail("VALIDATION");
    let role, built;
    try {
      ({ role, built } = await this.#build(tenantId, actor, institutionId));
    } catch (e) {
      await this.#audit({ tenantId: tenantId ?? null,
        actorId: actor?.accountId ?? null, action: "reports.denied",
        institutionId: institutionId ?? null, code: e?.code ?? "ERROR" },
        { failClosed: false });
      throw e;
    }
    await this.#audit({ tenantId, actorId: actor.accountId,
      action: "dashboard.reports.view", institutionId, role });
    // Report descriptors reflect real section availability only;
    // snapshots are this institution's own recorded aggregates.
    const reports = SOURCE_KEYS.map((key) => ({
      key, state: built[key].state,
      available: built[key].state === "ready" }));
    const snaps = role === "teacher" ? []
      : [...(this.snapshots.get(`${tenantId}\0${institutionId}`) ?? [])]
        .reverse().slice(0, lim);
    return { institutionId, status: built.status, reports,
      snapshots: snaps };
  }

  #layout(tenantId, actor) {
    return this.widgets.get(`${tenantId}\0${actor.accountId}`) ??
      WIDGET_KEYS.map((key, i) => ({ key, visible: true, position: i }));
  }

  async setWidgetLayout({ tenantId, actor, institutionId, widgets } = {}) {
    const role = this.#authorize(tenantId, actor, institutionId);
    if (role === "teacher") fail("FORBIDDEN");
    if (!Array.isArray(widgets) || widgets.length > WIDGET_KEYS.length)
      fail("VALIDATION");
    const seen = new Set();
    const layout = widgets.map((w, i) => {
      if (!w || !WIDGET_KEYS.includes(w.key) || seen.has(w.key) ||
          typeof w.visible !== "boolean") fail("VALIDATION");
      seen.add(w.key);
      return { key: w.key, visible: w.visible, position: i };
    });
    await this.#audit({ tenantId, actorId: actor.accountId,
      action: "dashboard.widgets.update", institutionId, role });
    this.widgets.set(`${tenantId}\0${actor.accountId}`, layout);
    return { institutionId, widgets: layout };
  }
}
