import { test } from "node:test";
import assert from "node:assert/strict";
import { InstitutionDashboardService } from "../service.js";
import { createInstitutionDashboardRoutes } from "../routes.js";

const admin = { accountId: "admin-1", tenantId: "t1",
  role: "institution_admin", institutionId: "inst-1" };
const sources = () => ({
  enrollment: async () => ({ studentCount: 120 }),
  teachers: async () => ({ teacherCount: 12 }),
  classes: async () => ({ classes: [
    { classId: "c1", studentCount: 60 },
    { classId: "c2", studentCount: 60 }] }),
  courses: async () => ({ courseCount: 16 }),
  results: async () => ({ assessedCount: 100, passedCount: 85,
    averageScore: 72.5, byClass: [
      { classId: "c1", assessedCount: 50, passedCount: 42,
        averageScore: 70 },
      { classId: "c2", assessedCount: 50, passedCount: 43,
        averageScore: 75 }] }),
  admissions: async () => ({ pendingCount: 5 }),
});
const svc = (opts = {}) => new InstitutionDashboardService(
  { sources: sources(), ...opts });
const call = (s, actor, institutionId = "inst-1", tenantId = "t1") =>
  s.getDashboard({ tenantId, actor, institutionId });

test("other institution in same tenant: NOT_FOUND, no data", async () => {
  await assert.rejects(call(svc(), admin, "inst-2"),
    (e) => e.code === "NOT_FOUND" && e.status === 404);
});

test("cross-tenant actor: NOT_FOUND", async () => {
  await assert.rejects(call(svc(),
    { ...admin, tenantId: "t2" }), (e) => e.code === "NOT_FOUND");
  await assert.rejects(call(svc(), admin, "inst-1", "t2"),
    (e) => e.code === "NOT_FOUND");
});

test("ops gets no tenant data on any endpoint", async () => {
  const s = svc();
  const ops = { accountId: "ops-1", tenantId: "t1", role: "ops",
    institutionId: "inst-1", isOps: true };
  await assert.rejects(call(s, ops), (e) => e.code === "FORBIDDEN");
  await assert.rejects(s.getClasses(
    { tenantId: "t1", actor: ops, institutionId: "inst-1" }),
    (e) => e.code === "FORBIDDEN");
  await assert.rejects(s.getReports(
    { tenantId: "t1", actor: ops, institutionId: "inst-1" }),
    (e) => e.code === "FORBIDDEN");
  // Even an ops actor claiming an admin role is refused.
  await assert.rejects(call(s, { ...ops, role: "institution_admin" }),
    (e) => e.code === "FORBIDDEN");
});

test("guardian and student roles are refused", async () => {
  for (const role of ["guardian", "student", "parent", "creator"]) {
    await assert.rejects(call(svc(), { accountId: "x", tenantId: "t1",
      role, institutionId: "inst-1" }),
      (e) => e.code === "FORBIDDEN", role);
  }
});

test("unauthenticated refused", async () => {
  await assert.rejects(call(svc(), null),
    (e) => e.code === "UNAUTHENTICATED");
  await assert.rejects(call(svc(), { tenantId: "t1" }),
    (e) => e.code === "UNAUTHENTICATED");
});

test("teacher sees own classes only, no institution totals", async () => {
  const teacher = { accountId: "teach-1", tenantId: "t1",
    role: "teacher", institutionId: "inst-1", classIds: ["c1"] };
  const d = await call(svc(), teacher);
  assert.equal(d.scope, "own_classes");
  assert.deepEqual(d.sections.classes.data.classes
    .map((c) => c.classId), ["c1"]);
  assert.equal(d.sections.enrollment.state, "not_in_scope");
  assert.equal(d.sections.enrollment.data, null);
  assert.equal(d.sections.admissions.state, "not_in_scope");
  assert.deepEqual(d.sections.results.data.byClass
    .map((r) => r.classId), ["c1"]);
  assert.equal(d.snapshotId, null);
});

test("teacher with no classes: honest empty scope", async () => {
  const teacher = { accountId: "teach-2", tenantId: "t1",
    role: "teacher", institutionId: "inst-1", classIds: [] };
  const d = await call(svc(), teacher);
  assert.equal(d.sections.classes.data.classCount, 0);
  assert.equal(d.sections.results.data.institution.assessedCount, 0);
});

test("teacher cannot set widget layout or view other institution",
  async () => {
    const teacher = { accountId: "teach-1", tenantId: "t1",
      role: "teacher", institutionId: "inst-1", classIds: ["c1"] };
    await assert.rejects(svc().setWidgetLayout({ tenantId: "t1",
      actor: teacher, institutionId: "inst-1",
      widgets: [{ key: "classes", visible: true }] }),
      (e) => e.code === "FORBIDDEN");
    await assert.rejects(call(svc(), teacher, "inst-2"),
      (e) => e.code === "NOT_FOUND");
  });

test("owner without single institution: own tenant only", async () => {
  const owner = { accountId: "own-1", tenantId: "t1",
    role: "institution_owner", institutionId: null };
  const d = await call(svc(), owner, "inst-9");
  assert.equal(d.institutionId, "inst-9");
  await assert.rejects(call(svc(), { ...owner, tenantId: "t2" }),
    (e) => e.code === "NOT_FOUND");
  // Admin without an institution is not owner-equivalent.
  await assert.rejects(call(svc(), { ...admin, institutionId: null }),
    (e) => e.code === "FORBIDDEN");
});

test("payload role/tenant escalation is dropped by routes", async () => {
  const handle = createInstitutionDashboardRoutes(svc());
  const guardian = { accountId: "g1", tenantId: "t1",
    role: "guardian", institutionId: "inst-1" };
  const res = await handle({ method: "GET",
    path: "/api/dashboard/institution", actor: guardian,
    tenantId: "t1", query: { institutionId: "inst-1",
      role: "institution_admin", tenantId: "t2", isOps: false },
    body: { role: "institution_owner", classIds: ["c1", "c2"] } });
  assert.equal(res.status, 403);
  assert.equal(res.body.data, undefined);
});

test("individual child fields from a source reject the section",
  async () => {
    const s = svc();
    s.sources.classes = async () => ({ classes: [
      { classId: "c1", studentCount: 2, students: [
        { studentId: "s1", name: "Child", score: 90 }] }] });
    const d = await call(s, admin);
    assert.equal(d.sections.classes.state, "unavailable");
    assert.equal(d.sections.classes.reason,
      "source_contract_violation");
    assert.doesNotMatch(JSON.stringify(d), /Child|s1/);
  });

test("contact/guardian fields anywhere reject the section", async () => {
  const s = svc();
  s.sources.enrollment = async () => ({ studentCount: 5,
    topStudent: { email: "a@b.c", guardianId: "g1" } });
  const d = await call(s, admin);
  assert.equal(d.sections.enrollment.state, "unavailable");
  assert.doesNotMatch(JSON.stringify(d), /a@b\.c/);
});

test("audit hook receives views and denials; failure fails closed",
  async () => {
    const entries = [];
    const s = svc({ auditSink: async (e) => entries.push(e) });
    await call(s, admin);
    await assert.rejects(call(s, admin, "inst-2"));
    assert.deepEqual(entries.map((e) => e.action),
      ["dashboard.view", "dashboard.denied"]);
    const broken = svc({ auditSink: async () => {
      throw new Error("audit down"); } });
    await assert.rejects(call(broken, admin),
      (e) => e.code === "AUDIT_UNAVAILABLE" && e.status === 503);
  });

test("source port receives only tenant+institution scope", async () => {
  const seen = [];
  const s = new InstitutionDashboardService({ sources: {
    enrollment: async (scope) => { seen.push(scope);
      return { studentCount: 1 }; } } });
  await call(s, admin);
  assert.deepEqual(seen, [{ tenantId: "t1", institutionId: "inst-1" }]);
});

test("snapshots are institution-scoped in reports", async () => {
  const s = svc();
  await call(s, admin);
  const owner = { accountId: "own-1", tenantId: "t1",
    role: "institution_owner", institutionId: null };
  const other = await s.getReports(
    { tenantId: "t1", actor: owner, institutionId: "inst-2" });
  assert.equal(other.snapshots.length, 0);
});

test("rate limit brakes repeated reads", async () => {
  const s = svc();
  for (let i = 0; i < 120; i++) await call(s, admin);
  await assert.rejects(call(s, admin),
    (e) => e.code === "RATE_LIMITED");
});
