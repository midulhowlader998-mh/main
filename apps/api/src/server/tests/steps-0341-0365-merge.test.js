/**
 * Steps 341-365 coordinator merge regression: teacher dashboard,
 * student dashboard, institution dashboard, mobile learning,
 * empty states — 22 operations mounted once under
 * learning/institution/platform, membership-derived roles with
 * real teacher proof, guardian links verified-only, audit sinks
 * bound to the tenant chain, dashboard ports bound to the real
 * class/subject/course-catalog/streak/mistake/language/result/
 * admission stores (every number counted from recorded rows,
 * small-group suppression kept, ops gets no tenant data),
 * teacher upcoming/widgets, mobile progress recorder / device
 * registry / push and empty-state list facts honestly unbound
 * (503 / blocked / pending, never fake success or completion).
 * Real HTTP over createWiredApp, in-memory; live PostgreSQL
 * migration/RLS is NOT proven here. Customers 0, revenue 0,
 * pilot 0.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWiredApp } from "../wiring.js";
import {
  TEACHER_DASHBOARD_ROUTE_PERMISSIONS,
  STUDENT_DASHBOARD_ROUTE_PERMISSIONS,
  INSTITUTION_DASHBOARD_ROUTE_PERMISSIONS,
  MOBILE_LEARNING_ROUTE_PERMISSIONS,
  EMPTY_STATE_ROUTE_PERMISSIONS,
} from "../wiring-steps-0341-0365.js";

const PW = "correct-horse-9";

class Client {
  constructor(base) { this.base = base; this.cookies = new Map(); }
  async req(method, path, { body, headers = {} } = {}) {
    const h = { ...headers };
    if (this.cookies.size)
      h.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    if (!["GET", "HEAD"].includes(method)) {
      const token = [...this.cookies].find(([k]) => k.endsWith("csrf"))?.[1];
      if (token) h["x-csrf-token"] = token;
    }
    if (body !== undefined) h["content-type"] = "application/json";
    const res = await fetch(`${this.base}${path}`, {
      method, headers: h,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const sc of res.headers.getSetCookie()) {
      const [pair] = sc.split(";");
      const eq = pair.indexOf("=");
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (value === "" || /max-age=0/i.test(sc)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    const json = await res.json().catch(() => null);
    return { status: res.status, json, data: json?.data,
      error: json?.error };
  }
  get(p, o) { return this.req("GET", p, o); }
  post(p, b = {}, o) { return this.req("POST", p, { body: b, ...o }); }
  put(p, b = {}, o) { return this.req("PUT", p, { body: b, ...o }); }
  delete(p, o) { return this.req("DELETE", p, o); }
}

async function makeUser(base, handle) {
  const client = new Client(base);
  const reg = await client.post("/api/v1/auth/register", {
    email: `${handle}@example.com`, handle, displayName: handle,
    password: PW, dateOfBirth: "2000-01-15",
    termsAccepted: true, termsVersion: "v1",
  });
  assert.equal(reg.status, 202, JSON.stringify(reg.json));
  const login = await client.post("/api/v1/auth/login", {
    email: `${handle}@example.com`, password: PW,
    dateOfBirth: "2000-01-15", termsAccepted: true, termsVersion: "v1",
  });
  assert.equal(login.status, 200, JSON.stringify(login.json));
  return { client, id: login.data.accountId };
}

async function makeTenant(user, slug) {
  const created = await user.client.post("/api/v1/tenants", {
    slug, kind: "school", displayName: slug,
    idempotencyKey: `tenant-create-${slug}`,
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  return created.data;
}

async function addMember(owner, tenant, user, role) {
  const invited = await owner.client.post(
    `/api/v1/tenants/${tenant.id}/members`,
    { accountId: user.id, role });
  assert.equal(invited.status, 202, JSON.stringify(invited.json));
  const accepted = await user.client.post(
    `/api/v1/tenants/invites/${invited.data.id}/accept`, {});
  assert.equal(accepted.status, 201, JSON.stringify(accepted.json));
  const ctx = await user.client.post("/api/v1/tenants/context",
    { tenantId: tenant.id });
  assert.equal(ctx.status, 200, JSON.stringify(ctx.json));
}


const ALL = [
  ...Object.entries(TEACHER_DASHBOARD_ROUTE_PERMISSIONS),
  ...Object.entries(STUDENT_DASHBOARD_ROUTE_PERMISSIONS),
  ...Object.entries(INSTITUTION_DASHBOARD_ROUTE_PERMISSIONS),
  ...Object.entries(MOBILE_LEARNING_ROUTE_PERMISSIONS),
  ...Object.entries(EMPTY_STATE_ROUTE_PERMISSIONS),
].map(([key, permission]) => {
  const [method, path] = key.split(" ");
  return [method, path, permission];
});

test("341-365 routes mounted once with exact gates; anonymous refused", async () => {
  assert.equal(Object.keys(TEACHER_DASHBOARD_ROUTE_PERMISSIONS).length, 3);
  assert.equal(Object.keys(STUDENT_DASHBOARD_ROUTE_PERMISSIONS).length, 3);
  assert.equal(
    Object.keys(INSTITUTION_DASHBOARD_ROUTE_PERMISSIONS).length, 4);
  assert.equal(Object.keys(MOBILE_LEARNING_ROUTE_PERMISSIONS).length, 10);
  assert.equal(Object.keys(EMPTY_STATE_ROUTE_PERMISSIONS).length, 2);
  const app = await createWiredApp(
    { loadModuleCode: false, rateLimit: false });
  try {
    const list = app.router.list();
    for (const [method, path, permission] of ALL) {
      const rows = list.filter(
        (r) => r.method === method && r.path === path);
      assert.equal(rows.length, 1, `${method} ${path}`);
      assert.equal(rows[0].permission, permission, `${method} ${path}`);
    }
    for (const [method, path, permission] of ALL) {
      if (path.startsWith("/api/v1/dashboard/") ||
          path.startsWith("/api/v1/learning/mobile") ||
          path.startsWith("/api/v1/learning/lessons/"))
        assert.equal(permission, "tenant.resource.read",
          `${method} ${path}`);
    }
    assert.equal(
      EMPTY_STATE_ROUTE_PERMISSIONS[
        "GET /api/v1/ui/empty-states/:context"], "authenticated");
    assert.equal(
      EMPTY_STATE_ROUTE_PERMISSIONS[
        "GET /api/v1/admin/empty-states/templates"],
      "platform.system.configure");
    const summary = app.registry.summary();
    for (const name of ["learning", "institution", "platform"])
      assert.ok(summary.wired.includes(name), name);
    for (const phantom of ["teacher-dashboard", "student-dashboard",
      "institution-dashboard", "mobile-learning", "empty-states",
      "dashboard", "ui"])
      assert.ok(!summary.wired.includes(phantom), phantom);
    assert.deepEqual(summary.noEntry, []);
    assert.equal(summary.discovered, 49); // no new top-level module
    assert.equal(app.router.size, 3804); // +32 steps 991-1000, +86 steps 966-990, +115 steps 941-965, +120 steps 916-940, +106 steps 891-915, +94 steps 866-890, +98 steps 841-865, +96 steps 816-840, +93 steps 791-815, +69 steps 766-790, +86 steps 741-765, +93 steps 716-740, +104 steps 691-715, +76 steps 666-690, +93 steps 641-665, +69 steps 616-640, +81 steps 591-615, +90 steps 566-590, +97 steps 541-565, +89 steps 516-540, +77 steps 491-515, +87 steps 466-490, +96 steps 441-465, +100 steps 416-440, +88 steps 391-415, 1520 + 49 steps 366-390 (1498 + 22)
    const deletes = ALL.filter(([m]) => m === "DELETE")
      .map(([, p]) => p).sort();
    assert.deepEqual(deletes, [
      "/api/v1/learning/mobile/devices/:deviceId",
    ]);

    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const anon = new Client(base);
    for (const [method, path] of ALL) {
      const concrete = path.replace(/:[A-Za-z]+/g, "x");
      const res = await anon.req(method, concrete,
        { body: method === "GET" ? undefined : {} });
      assert.equal(res.status, 401, `${method} ${path}: ${res.status}`);
    }
    assert.deepEqual(app.services.teacherDashboardWiring.portsBound,
      { audit: true, assignments: true, roster: true, marking: true,
        weakTopics: true, results: true, upcoming: false,
        widgets: false });
    assert.deepEqual(app.services.studentDashboardWiring.portsBound,
      { audit: true, enrollments: true, progress: true, streak: true,
        mistakes: true, languagePath: true, guardianLinks: true });
    assert.deepEqual(
      app.services.institutionDashboardWiring.portsBound,
      { audit: true, enrollment: true, teachers: true, classes: true,
        courses: true, results: true, admissions: true });
    assert.deepEqual(app.services.mobileLearningWiring.portsBound,
      { audit: true, lessonCatalog: true, progressRecorder: false,
        deviceRegistry: false, pushPort: false, guardianLinks: true });
    assert.deepEqual(app.services.emptyStateWiring.portsBound,
      { templateRegistry: true, listFacts: false, audit: false });
  } finally { await app.close(); }
});

test("341-365 chain: dashboards from real rows, suppression, honest blocked", async () => {
  const app = await createWiredApp(
    { loadModuleCode: false, rateLimit: false });
  try {
    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const owner = await makeUser(base, "zeta341owner");
    const tenant = await makeTenant(owner, "zeta341school");
    const admin = await makeUser(base, "zeta341admin");
    await addMember(owner, tenant, admin, "admin");
    const student = await makeUser(base, "zeta341student");
    await addMember(owner, tenant, student, "member");
    const guardian = await makeUser(base, "zeta341guardian");
    await addMember(owner, tenant, guardian, "viewer");
    const teacher = await makeUser(base, "zeta341teacher");
    await addMember(owner, tenant, teacher, "manager");
    const staff = await makeUser(base, "zeta341staff");
    await addMember(owner, tenant, staff, "manager");

    let res = await owner.client.post("/api/v1/academic/classes", {
      institutionId: tenant.id, institutionType: "school",
      academicYear: 2027, code: "class-6", nameBn: "ষষ্ঠ শ্রেণি",
      nameEn: "Class Six", capacity: 40,
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const classId = res.data.data.id;
    for (const [user, role] of [[student, "student"],
      [guardian, "guardian"], [teacher, "teacher"]]) {
      res = await owner.client.post(
        `/api/v1/academic/classes/${classId}/members`,
        { accountId: user.id, role });
      assert.equal(res.status, 201, JSON.stringify(res.json));
    }

    // Teacher dashboard: own class from real membership, counts
    // from recorded rows, upcoming/widgets honestly blocked/
    // default; staff without teacher proof and student refused;
    // another class is invisible.
    res = await teacher.client.get(
      "/api/v1/dashboard/teacher?role=owner&learnerTotal=999");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.scope, "own_classes");
    assert.equal(res.data.data.cards.classCount, 1);
    assert.equal(res.data.data.cards.learnerTotal, 1);
    assert.equal(res.data.data.cards.pendingCount, 0);
    assert.equal(res.data.data.upcoming.status, "blocked");
    assert.equal(res.data.data.upcoming.total, null);
    assert.equal(res.data.data.widgets.source, "default");
    assert.equal(res.data.portsBound.upcoming, false);
    res = await staff.client.get("/api/v1/dashboard/teacher");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await student.client.get("/api/v1/dashboard/teacher");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await teacher.client.get(
      "/api/v1/dashboard/teacher/classes/no-such-class");
    assert.equal(res.status, 404, JSON.stringify(res.json));
    res = await admin.client.get("/api/v1/dashboard/teacher");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.scope, "institution_aggregate");
    assert.equal(res.data.data.cards.classCount, 1);

    // Free course with two lessons is the enrollment truth.
    res = await teacher.client.post("/api/v1/course-catalog/courses", {
      slug: "spoken-english-341", titleBn: "কথ্য ইংরেজি",
      titleEn: "Spoken English", descriptionBn: "প্রতিদিনের ইংরেজি",
      descriptionEn: "Everyday English", subject: "English",
      level: "beginner", institutionType: "coaching",
      coverRef: "files/cover-341", childSuitability: "all_ages",
      priceMinor: 0,
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const courseId = res.data.data.id;
    res = await teacher.client.post(
      `/api/v1/course-catalog/courses/${courseId}/modules`,
      { titleBn: "ভিত্তি", titleEn: "Basics" });
    const moduleId = res.data.data.id;
    const lessonIds = [];
    for (const [titleBn, titleEn] of [["পরিচিতি", "Intro"],
        ["অভিবাদন", "Greetings"]]) {
      res = await teacher.client.post(
        `/api/v1/course-catalog/courses/${courseId}/modules/${moduleId}/lessons`,
        { titleBn, titleEn, freePreview: true,
          contentRef: `files/${titleEn}` });
      assert.equal(res.status, 201, JSON.stringify(res.json));
      lessonIds.push(res.data.data.id);
    }
    await teacher.client.post(
      `/api/v1/course-catalog/courses/${courseId}/submit`, {});
    res = await owner.client.post(
      `/api/v1/course-catalog/courses/${courseId}/review`,
      { decision: "approve" });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await student.client.post(
      `/api/v1/course-catalog/courses/${courseId}/enroll`, {});
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "active");

    // Student dashboard from the real enrollment; guardian has
    // no access before a verified link (class membership is
    // not guardian proof), teacher/admin get no personal screen.
    res = await student.client.get(
      "/api/v1/dashboard/student?completedLessons=99");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.form, "full");
    assert.equal(res.data.data.summary.enrolledCourses, 1);
    assert.equal(res.data.data.summary.totalLessons, 2);
    assert.equal(res.data.data.summary.completedLessons, 0);
    assert.equal(res.data.data.next.lesson.lessonId, lessonIds[0]);
    const widget = (key) => res.data.data.widgets
      .find((w) => w.key === key);
    assert.deepEqual(widget("streak").data,
      { currentStreak: 0, bestStreak: 0 });
    assert.deepEqual(widget("mistakes").data,
      { openCount: 0, dueReviewCount: 0 });
    assert.equal(widget("languagePath").state, "empty");
    res = await guardian.client.get(
      `/api/v1/dashboard/student?learnerId=${student.id}`);
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await teacher.client.get("/api/v1/dashboard/student");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await admin.client.get("/api/v1/dashboard/student");
    assert.equal(res.status, 403, JSON.stringify(res.json));

    // Student-approved code link, then guardian summary form:
    // aggregates only, no mistake detail, no next-lesson detail.
    res = await student.client.post("/api/v1/guardian/links/invite", {
      mode: "student_code", relation: "mother",
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const invite = res.data.data;
    res = await guardian.client.post("/api/v1/guardian/links/accept", {
      inviteId: invite.id, code: invite.code,
    });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await guardian.client.get(
      `/api/v1/dashboard/student?learnerId=${student.id}`);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.form, "guardian_summary");
    assert.equal(res.data.data.next.lesson, null);
    assert.equal(res.data.data.widgets
      .find((w) => w.key === "mistakes").state, "blocked");

    // Mobile home/lesson from the same enrollment; media and
    // duration honestly absent; device registry and push are
    // unbound (503 / binding refused), never fake success.
    res = await student.client.get("/api/v1/learning/mobile/home");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.counts.total, 2);
    assert.equal(res.data.data.counts.notStarted, 2);
    assert.equal(res.data.data.nextLessonId, lessonIds[0]);
    assert.equal(res.data.portsBound.progressRecorder, false);
    res = await student.client.get(
      `/api/v1/learning/lessons/${lessonIds[0]}/mobile`);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.durationSeconds, null);
    assert.deepEqual(res.data.data.media, []);
    assert.equal(res.data.data.recordedProgress, null);
    res = await guardian.client.get(
      `/api/v1/learning/mobile/home?learnerId=${student.id}`);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.summaryOnly, true);
    res = await student.client.post("/api/v1/learning/mobile/devices",
      { deviceId: "phone-341", label: "Phone" });
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "DEVICE_REGISTRY_UNAVAILABLE");
    res = await student.client.post("/api/v1/learning/mobile/progress", {
      deviceId: "phone-341", clientEventId: "ev-341", clientSeq: 1,
      lessonId: lessonIds[0], positionSeconds: 30, completed: true,
    });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    assert.equal(res.error.code, "DEVICE_BINDING_INVALID");
    // The completion claim recorded nothing.
    res = await student.client.get("/api/v1/dashboard/student");
    assert.equal(res.data.data.summary.completedLessons, 0);

    // Written assessment: submitted text is real pending marking
    // for the class teacher; marking it clears the queue.
    res = await teacher.client.post("/api/v1/learning/assessments", {
      courseId, kind: "written", titleBn: "লিখিত", titleEn: "Written",
      passPercent: 50, maxAttempts: 2,
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const asmId = res.data.data.id;
    res = await teacher.client.post(
      `/api/v1/learning/assessments/${asmId}/questions`, {
        type: "written", promptBn: "লিখুন", promptEn: "Write",
        marks: 10, explanationBn: "কারণ", explanationEn: "Because",
        rubric: [{ labelBn: "বিষয়বস্তু", labelEn: "Content",
          maxMarks: 10 }],
      });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const questionId = res.data.data.id;
    res = await teacher.client.post(
      `/api/v1/learning/assessments/${asmId}/publish`, {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await student.client.post(
      `/api/v1/learning/assessments/${asmId}/attempts`, {});
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const attemptId = res.data.data.attemptId;
    res = await student.client.post(
      `/api/v1/learning/attempts/${attemptId}/submit`,
      { answers: [{ questionId, text: "আমার উত্তর" }] });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await teacher.client.get("/api/v1/dashboard/teacher/pending");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.total, 1);
    assert.equal(res.data.data.items[0].classId, classId);
    res = await teacher.client.get(
      `/api/v1/dashboard/teacher/classes/${classId}`);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.learnerCount, 1);
    assert.equal(res.data.data.pending.total, 1);
    // Small class: average and weak topics suppressed, no leak.
    assert.equal(res.data.data.average.status, "suppressed");
    assert.equal(res.data.data.average.averagePercent, null);
    assert.equal(res.data.data.weakTopics.status, "suppressed");
    res = await teacher.client.post(
      `/api/v1/learning/attempts/${attemptId}/mark`,
      { marks: [{ questionId, earned: 8 }] });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await teacher.client.get("/api/v1/dashboard/teacher/pending");
    assert.equal(res.data.data.total, 0);
    assert.equal(res.data.data.empty, true);

    // Published result sheet with one assessed learner: the
    // institution aggregate suppresses the small group (the
    // score never leaks), other sections count real rows.
    res = await owner.client.post("/api/v1/institution-results", {
      institutionId: tenant.id, institutionType: "school", classId,
      academicYear: 2027, examId: "exam-341",
      nameBn: "অর্ধবার্ষিক ফল", nameEn: "Half-yearly Result",
      subjects: [{ subjectId: "math", nameBn: "গণিত",
        nameEn: "Mathematics", fullMarks: 100, passMarks: 33 }],
      candidates: [{ studentId: student.id, roll: "1",
        marks: [{ subjectId: "math", score: 88 }] }],
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const sheetId = res.data.data.id;
    res = await admin.client.post(
      `/api/v1/institution-results/${sheetId}/publish`, {});
    assert.equal(res.status, 200, JSON.stringify(res.json));

    res = await owner.client.get("/api/v1/dashboard/institution");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    const sections = res.data.data.sections;
    assert.equal(sections.enrollment.data.studentCount, 1);
    assert.equal(sections.teachers.data.teacherCount, 1);
    assert.equal(sections.classes.data.classCount, 1);
    assert.equal(sections.courses.data.courseCount, 1);
    assert.equal(sections.courses.data.activeCourseCount, 1);
    assert.equal(sections.admissions.data.pendingCount, 0);
    assert.equal(sections.results.data.institution.suppressed, true);
    assert.equal(sections.results.data.institution.assessedCount, null);
    assert.equal(sections.results.data.institution.averageScore, null);
    assert.equal(sections.results.data.byClass[0].suppressed, true);
    assert.equal(sections.results.data.byClass[0].assessedCount, null);
    assert.equal(sections.results.data.byClass[0].averageScore, null);
    assert.ok(!JSON.stringify(res.json).includes(student.id));
    assert.equal(res.data.data.reconciliation.matches, true);
    // Teacher: own classes only, institution sections out of scope.
    res = await teacher.client.get("/api/v1/dashboard/institution");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.scope, "own_classes");
    assert.equal(res.data.data.sections.enrollment.state,
      "not_in_scope");
    assert.equal(res.data.data.sections.classes.data.classCount, 1);
    // Student/guardian/staff get nothing; wrong institution
    // selector is NOT_FOUND, never another institution's data.
    for (const user of [student, guardian, staff]) {
      res = await user.client.get("/api/v1/dashboard/institution");
      assert.equal(res.status, 403, JSON.stringify(res.json));
    }
    res = await owner.client.get(
      "/api/v1/dashboard/institution?institutionId=other-tenant");
    assert.equal(res.status, 404, JSON.stringify(res.json));
    // Widget layout: owner/admin only, own layout only.
    res = await owner.client.put(
      "/api/v1/dashboard/institution/widgets",
      { widgets: [{ key: "classes", visible: true },
        { key: "results", visible: false }] });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.widgets.length, 2);
    res = await teacher.client.put(
      "/api/v1/dashboard/institution/widgets",
      { widgets: [{ key: "classes", visible: true }] });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/dashboard/institution/reports");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.ok(res.data.data.reports.every((r) => r.available));

    // Empty states: template resolution, demoData false, client
    // count claims ignored; admin catalog is platform-only.
    res = await student.client.get(
      "/api/v1/ui/empty-states/course_list?itemCount=99&role=admin");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.state, "empty");
    assert.deepEqual(res.data.data.items, []);
    assert.equal(res.data.data.demoData, false);
    assert.ok(res.data.data.title.bn.length > 0);
    assert.equal(res.data.portsBound.listFacts, false);
    res = await student.client.get(
      "/api/v1/ui/empty-states/unknown_context?locale=en");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.knownContext, false);
    assert.ok(!JSON.stringify(res.json).includes("unknown_context"));
    res = await owner.client.get(
      "/api/v1/admin/empty-states/templates");
    assert.equal(res.status, 403, JSON.stringify(res.json));
  } finally { await app.close(); }
});
