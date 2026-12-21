import { test } from "node:test";
import assert from "node:assert/strict";
import { InstitutionDashboardService, AggregateBuilder,
  SUPPRESSION_K } from "../service.js";
import { createInstitutionDashboardRoutes } from "../routes.js";
import { screenForDashboard, screenForClasses, screenForReports }
  from "../screen.js";

const admin = { accountId: "admin-1", tenantId: "t1",
  role: "institution_admin", institutionId: "inst-1" };
const fullSources = () => ({
  enrollment: async () => ({ studentCount: 120, byBranch: [
    { branchId: "b1", studentCount: 80 },
    { branchId: "b2", studentCount: 40 }] }),
  teachers: async () => ({ teacherCount: 12, activeTeacherCount: 11 }),
  classes: async () => ({ classes: [
    { classId: "c1", label: "ষষ্ঠ <ক>", branchId: "b1",
      studentCount: 60, teacherCount: 6, courseCount: 8 },
    { classId: "c2", label: "সপ্তম", branchId: "b2",
      studentCount: 60, teacherCount: 6, courseCount: 8 }] }),
  courses: async () => ({ courseCount: 16, activeCourseCount: 14 }),
  results: async () => ({ assessedCount: 100, passedCount: 85,
    averageScore: 72.5, byClass: [
      { classId: "c1", assessedCount: 50, passedCount: 42,
        averageScore: 70 },
      { classId: "c2", assessedCount: 50, passedCount: 43,
        averageScore: 75 }] }),
  admissions: async () => ({ pendingCount: 5, approvedCount: 20,
    rejectedCount: 2 }),
});
const svc = (opts = {}) => new InstitutionDashboardService(
  { sources: fullSources(), ...opts });

test("admin dashboard: all sections ready, totals reconcile", async () => {
  const d = await svc().getDashboard(
    { tenantId: "t1", actor: admin, institutionId: "inst-1" });
  assert.equal(d.status, "ready");
  assert.equal(d.empty, false);
  assert.equal(d.sections.enrollment.data.studentCount, 120);
  assert.equal(d.reconciliation.matches, true);
  assert.equal(d.reconciliation.classStudentSum, 120);
  assert.ok(d.snapshotId);
});

test("reconciliation mismatch is flagged, not hidden", async () => {
  const s = svc();
  s.sources.enrollment = async () => ({ studentCount: 999 });
  const d = await s.getDashboard(
    { tenantId: "t1", actor: admin, institutionId: "inst-1" });
  assert.equal(d.reconciliation.matches, false);
  assert.match(screenForDashboard(d, "bn"), /মেলেনি/);
});

test("unbound sources: honest blocked, nulls not zeros", async () => {
  const s = new InstitutionDashboardService({});
  const d = await s.getDashboard(
    { tenantId: "t1", actor: admin, institutionId: "inst-1" });
  assert.equal(d.status, "blocked");
  for (const sec of Object.values(d.sections)) {
    assert.equal(sec.state, "blocked_no_source");
    assert.equal(sec.data, null);
  }
  assert.match(screenForDashboard(d, "en"), /No data source/);
  assert.doesNotMatch(screenForDashboard(d, "en"), /<strong>0<\/strong>/);
});

test("partial: one unbound source, rest ready", async () => {
  const sources = fullSources();
  delete sources.courses;
  const d = await new InstitutionDashboardService({ sources })
    .getDashboard({ tenantId: "t1", actor: admin,
      institutionId: "inst-1" });
  assert.equal(d.status, "partial");
  assert.equal(d.sections.courses.state, "blocked_no_source");
  assert.equal(d.sections.enrollment.data.studentCount, 120);
});

test("failing source: unavailable, no stale/fake number", async () => {
  const s = svc();
  s.sources.results = async () => { throw new Error("db down"); };
  const d = await s.getDashboard(
    { tenantId: "t1", actor: admin, institutionId: "inst-1" });
  assert.equal(d.sections.results.state, "unavailable");
  assert.equal(d.sections.results.data, null);
  assert.equal(d.status, "partial");
});

test("new institution: bound zeros are honest empty state", async () => {
  const s = new InstitutionDashboardService({ sources: {
    enrollment: async () => ({ studentCount: 0 }),
    teachers: async () => ({ teacherCount: 0 }),
    classes: async () => ({ classes: [] }),
  } });
  const d = await s.getDashboard(
    { tenantId: "t1", actor: admin, institutionId: "inst-1" });
  assert.equal(d.empty, true);
  assert.equal(d.sections.enrollment.data.studentCount, 0);
  assert.match(screenForDashboard(d, "bn"), /এখনো কোনো তথ্য নেই/);
});

test("single class institution works", async () => {
  const s = svc();
  s.sources.classes = async () => ({ classes: [
    { classId: "c1", studentCount: 30 }] });
  s.sources.enrollment = async () => ({ studentCount: 30 });
  const d = await s.getDashboard(
    { tenantId: "t1", actor: admin, institutionId: "inst-1" });
  assert.equal(d.sections.classes.data.classCount, 1);
  assert.equal(d.reconciliation.matches, true);
});

test("small class results suppressed + secondary suppression", async () => {
  const s = svc();
  s.sources.results = async () => ({ assessedCount: 63,
    passedCount: 50, averageScore: 70, byClass: [
      { classId: "c1", assessedCount: 3, passedCount: 3,
        averageScore: 99 },
      { classId: "c2", assessedCount: 20, passedCount: 15,
        averageScore: 65 },
      { classId: "c3", assessedCount: 40, passedCount: 32,
        averageScore: 72 }] });
  const d = await s.getDashboard(
    { tenantId: "t1", actor: admin, institutionId: "inst-1" });
  const by = d.sections.results.data.byClass;
  assert.equal(by[0].suppressed, true);
  assert.equal(by[0].averageScore, null);
  assert.equal(by[0].passedCount, null);
  // Next-smallest also hidden: subtraction cannot reveal c1.
  assert.equal(by[1].suppressed, true);
  assert.equal(by[1].secondarySuppression, true);
  assert.equal(by[2].suppressed, false);
  assert.equal(d.sections.results.data.suppressedClassCount, 2);
  assert.equal(SUPPRESSION_K, 5);
});

test("single small class: institution breakdown suppressed too",
  async () => {
    const s = svc();
    s.sources.results = async () => ({ assessedCount: 3,
      passedCount: 3, averageScore: 99, byClass: [
        { classId: "c1", assessedCount: 3, passedCount: 3,
          averageScore: 99 }] });
    const d = await s.getDashboard(
      { tenantId: "t1", actor: admin, institutionId: "inst-1" });
    const inst = d.sections.results.data.institution;
    assert.equal(inst.suppressed, true);
    assert.equal(inst.assessedCount, null);
    assert.equal(inst.averageScore, null);
  });

test("zero assessed is honest zero, not suppressed", async () => {
  const s = svc();
  s.sources.results = async () => ({ assessedCount: 0,
    passedCount: 0, averageScore: null, byClass: [] });
  const d = await s.getDashboard(
    { tenantId: "t1", actor: admin, institutionId: "inst-1" });
  assert.equal(d.sections.results.data.institution.assessedCount, 0);
  assert.equal(d.sections.results.data.institution.suppressed, false);
});

test("small branch enrollment suppressed with secondary", async () => {
  const s = svc();
  s.sources.enrollment = async () => ({ studentCount: 52, byBranch: [
    { branchId: "b1", studentCount: 2 },
    { branchId: "b2", studentCount: 10 },
    { branchId: "b3", studentCount: 40 }] });
  const d = await s.getDashboard(
    { tenantId: "t1", actor: admin, institutionId: "inst-1" });
  const by = d.sections.enrollment.data.byBranch;
  assert.equal(by[0].studentCount, null);
  assert.equal(by[1].studentCount, null);
  assert.equal(by[2].studentCount, 40);
});

test("many branches/classes: pagination bounds enforced", async () => {
  const s = svc();
  s.sources.classes = async () => ({ classes: Array.from(
    { length: 300 }, (_, i) => ({ classId: `c${i}`,
      studentCount: 10 })) });
  const page = await s.getClasses({ tenantId: "t1", actor: admin,
    institutionId: "inst-1", limit: 200, offset: 200 });
  assert.equal(page.total, 300);
  assert.equal(page.items.length, 100);
  await assert.rejects(s.getClasses({ tenantId: "t1", actor: admin,
    institutionId: "inst-1", limit: 201 }),
    (e) => e.code === "VALIDATION");
  await assert.rejects(s.getClasses({ tenantId: "t1", actor: admin,
    institutionId: "inst-1", limit: 0 }),
    (e) => e.code === "VALIDATION");
});

test("classes endpoint joins suppressed results per class", async () => {
  const s = svc();
  const r = await s.getClasses(
    { tenantId: "t1", actor: admin, institutionId: "inst-1" });
  assert.equal(r.items.length, 2);
  assert.equal(r.items[0].result.passedCount, 42);
  const html = screenForClasses(r, "bn");
  assert.match(html, /ষষ্ঠ &lt;ক&gt;/); // label escaped
  assert.doesNotMatch(html, /<ক>/);
});

test("reports reflect real availability + own snapshots", async () => {
  const s = svc();
  await s.getDashboard(
    { tenantId: "t1", actor: admin, institutionId: "inst-1" });
  const r = await s.getReports(
    { tenantId: "t1", actor: admin, institutionId: "inst-1" });
  assert.equal(r.reports.length, 6);
  assert.ok(r.reports.every((x) => x.available));
  assert.equal(r.snapshots.length, 1);
  assert.equal(r.snapshots[0].studentCount, 120);
  assert.match(screenForReports(r, "en"), /Reports/);
});

test("widget layout: allowlist, persisted per account", async () => {
  const s = svc();
  const out = await s.setWidgetLayout({ tenantId: "t1", actor: admin,
    institutionId: "inst-1", widgets: [
      { key: "results", visible: true },
      { key: "enrollment", visible: false }] });
  assert.equal(out.widgets[0].key, "results");
  const d = await s.getDashboard(
    { tenantId: "t1", actor: admin, institutionId: "inst-1" });
  assert.equal(d.widgets.length, 2);
  await assert.rejects(s.setWidgetLayout({ tenantId: "t1",
    actor: admin, institutionId: "inst-1",
    widgets: [{ key: "evil", visible: true }] }),
    (e) => e.code === "VALIDATION");
  await assert.rejects(s.setWidgetLayout({ tenantId: "t1",
    actor: admin, institutionId: "inst-1", widgets: [
      { key: "results", visible: true },
      { key: "results", visible: true }] }),
    (e) => e.code === "VALIDATION");
});

test("routes: three GETs + widgets, bn/en screens, 404/405", async () => {
  const handle = createInstitutionDashboardRoutes(svc());
  const base = { actor: admin, tenantId: "t1",
    query: { institutionId: "inst-1" } };
  const d = await handle({ method: "GET",
    path: "/api/dashboard/institution", ...base });
  assert.equal(d.status, 200);
  assert.match(d.body.screen, /প্রতিষ্ঠান ড্যাশবোর্ড/);
  const en = await handle({ method: "GET",
    path: "/api/dashboard/institution/classes",
    ...base, query: { institutionId: "inst-1", locale: "en" } });
  assert.match(en.body.screen, /Class breakdown/);
  const rep = await handle({ method: "GET",
    path: "/api/dashboard/institution/reports", ...base });
  assert.equal(rep.status, 200);
  assert.equal((await handle({ method: "POST",
    path: "/api/dashboard/institution", ...base })).status, 405);
  assert.equal((await handle({ method: "GET",
    path: "/api/dashboard/other", ...base })).status, 404);
});

test("AggregateBuilder direct: blocked when nothing ready", () => {
  const blocked = { state: "blocked_no_source", data: null };
  const built = AggregateBuilder.build({ enrollment: blocked,
    teachers: blocked, classes: blocked, courses: blocked,
    results: blocked, admissions: blocked });
  assert.equal(built.status, "blocked");
  assert.equal(built.reconciliation.matches, null);
});

test("invalid source numbers reject the section only", async () => {
  const s = svc();
  s.sources.teachers = async () => ({ teacherCount: -3 });
  s.sources.courses = async () => ({ courseCount: 2.5 });
  const d = await s.getDashboard(
    { tenantId: "t1", actor: admin, institutionId: "inst-1" });
  assert.equal(d.sections.teachers.state, "unavailable");
  assert.equal(d.sections.courses.state, "unavailable");
  assert.equal(d.sections.enrollment.data.studentCount, 120);
});
