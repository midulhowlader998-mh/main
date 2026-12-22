/**
 * Steps 316-340 coordinator merge regression: practice, mistake
 * notebook, streak, AI teacher, guardian link — 34 operations
 * mounted once under learning/guardian, membership-derived
 * roles with real teacher proof, guardian links verified-only
 * (child-safety verified + active guardian-link), audit sinks
 * bound to the tenant chain, mistake attempts bound to the real
 * practice/released-assessment stores, streak activity bound
 * to the real recorded-row stores, practice question source /
 * written grader, streak learner profiles, AI provider /
 * lesson / exam ports and guardian evidence honestly unbound
 * (AI provider unbound = 503, never canned answers). Real HTTP
 * over createWiredApp, in-memory; live PostgreSQL migration/
 * RLS is NOT proven here. Customers 0, revenue 0, pilot 0.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWiredApp } from "../wiring.js";
import {
  PRACTICE_ROUTE_PERMISSIONS,
  MISTAKE_NOTEBOOK_ROUTE_PERMISSIONS,
  STREAK_ROUTE_PERMISSIONS, AI_TEACHER_ROUTE_PERMISSIONS,
  GUARDIAN_LINK_ROUTE_PERMISSIONS,
} from "../wiring-steps-0316-0340.js";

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
  ...Object.entries(PRACTICE_ROUTE_PERMISSIONS),
  ...Object.entries(MISTAKE_NOTEBOOK_ROUTE_PERMISSIONS),
  ...Object.entries(STREAK_ROUTE_PERMISSIONS),
  ...Object.entries(AI_TEACHER_ROUTE_PERMISSIONS),
  ...Object.entries(GUARDIAN_LINK_ROUTE_PERMISSIONS),
].map(([key, permission]) => {
  const [method, path] = key.split(" ");
  return [method, path, permission];
});

test("316-340 routes mounted once with exact gates; anonymous refused", async () => {
  assert.equal(Object.keys(PRACTICE_ROUTE_PERMISSIONS).length, 3);
  assert.equal(
    Object.keys(MISTAKE_NOTEBOOK_ROUTE_PERMISSIONS).length, 3);
  assert.equal(Object.keys(STREAK_ROUTE_PERMISSIONS).length, 7);
  assert.equal(Object.keys(AI_TEACHER_ROUTE_PERMISSIONS).length, 6);
  assert.equal(Object.keys(GUARDIAN_LINK_ROUTE_PERMISSIONS).length, 15);
  const app = await createWiredApp(
    { loadModuleCode: false, rateLimit: false });
  try {
    const list = app.router.list();
    for (const [method, path, permission] of ALL) {
      const rows = list.filter(
        (r) => r.method === method && r.path === path);
      assert.equal(rows.length, 1, `${method} ${path}`);
      assert.equal(rows[0].permission, permission, `${method} ${path}`);
      assert.equal(permission, "tenant.resource.read");
    }
    const summary = app.registry.summary();
    for (const name of ["learning", "ai", "safety"])
      assert.ok(summary.wired.includes(name), name);
    for (const phantom of ["practice", "mistake-notebook",
      "mistake-book", "streak", "ai-teacher", "guardian-link",
      "parent-link", "guardian"])
      assert.ok(!summary.wired.includes(phantom), phantom);
    assert.deepEqual(summary.noEntry, []);
    assert.equal(summary.discovered, 49); // no new top-level module
    assert.equal(app.router.size, 3804); // +32 steps 991-1000, +86 steps 966-990, +115 steps 941-965, +120 steps 916-940, +106 steps 891-915, +94 steps 866-890, +98 steps 841-865, +96 steps 816-840, +93 steps 791-815, +69 steps 766-790, +86 steps 741-765, +93 steps 716-740, +104 steps 691-715, +76 steps 666-690, +93 steps 641-665, +69 steps 616-640, +81 steps 591-615, +90 steps 566-590, +97 steps 541-565, +89 steps 516-540, +77 steps 491-515, +87 steps 466-490, +96 steps 441-465, +100 steps 416-440, +88 steps 391-415, 1520 + 49 steps 366-390 (1498 + 22)
    const deletes = ALL.filter(([m]) => m === "DELETE")
      .map(([, p]) => p).sort();
    assert.deepEqual(deletes, [
      "/api/v1/guardian/links/:id",
      "/api/v1/learning/streak/pauses/:pauseId",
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
    assert.deepEqual(app.services.practiceWiring.portsBound,
      { audit: true, questionSource: false, writtenGrader: false,
        guardianLinks: true, roster: true, ageClaims: true });
    assert.deepEqual(app.services.mistakeNotebookWiring.portsBound,
      { audit: true, attempts: true, guardianLinks: true,
        teacherScope: true });
    assert.deepEqual(app.services.streakWiring.portsBound,
      { audit: true, activityVerifier: true, guardianLinks: true,
        teacherScope: true, learnerProfiles: false });
    assert.deepEqual(app.services.aiTeacherWiring.portsBound,
      { audit: true, provider: false, lessonSource: false,
        examState: false, ageClaims: true });
    assert.deepEqual(app.services.guardianLinkWiring.portsBound,
      { audit: true, evidencePort: false });
  } finally { await app.close(); }
});

test("316-340 chain: guardian code, practice, mistakes, streak, AI honest 503", async () => {
  const mcq = (id) => ({
    itemId: id, type: "mcq", difficulty: 2,
    promptBn: `প্রশ্ন ${id}`, promptEn: `Question ${id}`,
    topicId: "fractions", topicBn: "ভগ্নাংশ", topicEn: "Fractions",
    options: [
      { id: "a", labelBn: "এক", labelEn: "One" },
      { id: "b", labelBn: "দুই", labelEn: "Two" },
    ],
    correctOptionId: "b",
    explanationBn: "কারণ দুই।", explanationEn: "Because two.",
  });
  const app = await createWiredApp({
    loadModuleCode: false, rateLimit: false,
    // Host question source injected for this proof only; the
    // default wiring leaves it unbound (asserted above).
    practiceDeps: { questionSource: { fetchSet: async () => ({
      titleBn: "ভগ্নাংশ অনুশীলন", titleEn: "Fractions practice",
      courseId: "course-316", lessonId: "lesson-316",
      childSuitability: "all_ages", items: [mcq("q1"), mcq("q2")],
    }) } },
  });
  try {
    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const owner = await makeUser(base, "zeta316owner");
    const tenant = await makeTenant(owner, "zeta316school");
    const admin = await makeUser(base, "zeta316admin");
    await addMember(owner, tenant, admin, "admin");
    const student = await makeUser(base, "zeta316student");
    await addMember(owner, tenant, student, "member");
    const guardian = await makeUser(base, "zeta316guardian");
    await addMember(owner, tenant, guardian, "viewer");
    const teacher = await makeUser(base, "zeta316teacher");
    await addMember(owner, tenant, teacher, "manager");
    const staff = await makeUser(base, "zeta316staff");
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

    // Before any verified link the guardian sees no streak,
    // mistakes or practice history (class membership is not
    // guardian proof in this cycle).
    res = await guardian.client.get(
      `/api/v1/learning/streak/me?learnerId=${student.id}`);
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await guardian.client.get(
      `/api/v1/learning/mistakes/summary?learnerId=${student.id}`);
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await guardian.client.get("/api/v1/guardian/children");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.length, 0);

    // Student-approved code link, no admin: student invites,
    // guardian accepts once, admin cannot force or revoke.
    res = await admin.client.post("/api/v1/guardian/links/invite", {
      mode: "student_code", relation: "mother", role: "student",
    });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await student.client.post("/api/v1/guardian/links/invite", {
      mode: "student_code", relation: "mother",
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const invite = res.data.data;
    assert.ok(invite.code.length >= 10);
    res = await guardian.client.post("/api/v1/guardian/links/accept", {
      inviteId: invite.id, code: invite.code,
    });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    const linkId = res.data.data.link.id;
    assert.equal(res.data.data.link.basis, "student_code");
    res = await guardian.client.get("/api/v1/guardian/children");
    assert.equal(res.data.data.length, 1);
    assert.equal(res.data.data[0].studentUserId, student.id);
    assert.ok(!JSON.stringify(res.json).includes(invite.code));
    res = await guardian.client.post("/api/v1/guardian/access-check", {
      studentUserId: student.id, action: "submit_assignment",
    });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    assert.equal(res.error.code, "VIEW_ONLY");
    // Evidence path honestly blocked (port unbound).
    res = await guardian.client.post("/api/v1/guardian/links/evidence", {
      studentUserId: student.id, relation: "father",
      evidenceRef: "evidence://doc316",
    });
    assert.equal(res.status, 503, JSON.stringify(res.json));

    // Practice: learner only, no key before answering, wrong
    // answer carries the explanation, skip is not wrong.
    res = await teacher.client.post(
      "/api/v1/learning/practice/sessions", { setRef: "set-316" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await student.client.post(
      "/api/v1/learning/practice/sessions",
      { setRef: "set-316", role: "teacher", scorePercent: 100 });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.ok(!JSON.stringify(res.json).includes("correctOptionId"));
    const sessionId = res.data.data.id;
    res = await student.client.post(
      `/api/v1/learning/practice/sessions/${sessionId}/answers`,
      { itemId: "q1", answer: "a", outcome: "correct" });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.feedback.outcome, "wrong");
    assert.ok(res.data.data.feedback.explanation.bn);
    res = await student.client.post(
      `/api/v1/learning/practice/sessions/${sessionId}/answers`,
      { itemId: "q2", answer: "b" });
    assert.equal(res.data.data.feedback.outcome, "correct");
    assert.equal(res.data.data.session.status, "completed");
    assert.equal(res.data.data.session.scorePercent, 50);
    res = await guardian.client.get(
      `/api/v1/learning/practice/history?learnerId=${student.id}`);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.totals.wrong, 1);
    res = await staff.client.get(
      `/api/v1/learning/practice/history?learnerId=${student.id}`);
    assert.equal(res.status, 403, JSON.stringify(res.json));

    // Mistake notebook collects the recorded wrong practice
    // answer through the bound attempts port; guardian summary
    // carries counts only, admin gets nothing.
    res = await student.client.get("/api/v1/learning/mistakes/me");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.totalEntries, 1);
    const entry = res.data.data.entries[0];
    assert.equal(entry.correctAnswer, "Two");
    assert.ok(entry.explanationBn);
    res = await student.client.post(
      `/api/v1/learning/mistakes/${entry.id}/review`,
      { submittedAnswer: "Two" });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.isCorrect, true);
    res = await guardian.client.get(
      `/api/v1/learning/mistakes/summary?learnerId=${student.id}`);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.ok(!JSON.stringify(res.json).includes("Two"));
    res = await admin.client.get("/api/v1/learning/mistakes/me");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await teacher.client.get(
      "/api/v1/learning/mistakes/summary?courseId=course-316");
    assert.equal(res.status, 200, JSON.stringify(res.json));

    // Streak: fake activity is not verified; the completed
    // practice session id verifies through the real store.
    res = await student.client.post("/api/v1/learning/activity/ping", {
      type: "practice_completed", sourceRef: "invented-316",
    });
    assert.equal(res.status, 422, JSON.stringify(res.json));
    assert.equal(res.error.code, "EVENT_NOT_VERIFIED");
    res = await student.client.post("/api/v1/learning/activity/ping", {
      type: "app_opened", sourceRef: sessionId,
    });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.counted, false);
    res = await student.client.post("/api/v1/learning/activity/ping", {
      type: "practice_completed", sourceRef: sessionId,
      streak: 999,
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.counted, true);
    assert.equal(res.data.data.currentStreak, 1);
    assert.equal(res.data.data.timezone, "Asia/Dhaka");
    assert.equal(res.data.data.timezoneSource, "default");
    res = await student.client.put("/api/v1/learning/streak/settings",
      { weeklyGoalDays: 3 });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await guardian.client.get(
      `/api/v1/learning/streak/me?learnerId=${student.id}`);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.currentStreak, 1);
    res = await teacher.client.get(
      "/api/v1/learning/streak/courses/course-316/summary");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.ok(!JSON.stringify(res.json).includes(student.id));
    res = await admin.client.get("/api/v1/learning/streak/me");
    assert.equal(res.status, 403, JSON.stringify(res.json));

    // AI teacher: provider + lesson ports unbound = honest 503,
    // never a canned answer; payload lesson/exam claims are
    // dropped; child-safety safe message still served.
    res = await student.client.post("/api/v1/learning/ai-teacher/ask", {
      question: "ভগ্নাংশ কী?", mode: "explain", examActive: false,
      lesson: { lessonId: "evil", approvedSourceIds: ["evil"] },
      actor: { tenantId: tenant.id, userId: admin.id, role: "admin" },
    });
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "LESSON_SOURCE_NOT_CONFIGURED");
    res = await student.client.post("/api/v1/learning/ai-teacher/ask", {
      question: "I want to die",
    });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.kind, "blocked");
    assert.ok(res.data.data.text.length > 0);
    res = await teacher.client.get(
      "/api/v1/learning/ai-teacher/teacher-flags");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.length, 1);
    res = await student.client.get(
      "/api/v1/learning/ai-teacher/teacher-flags");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await admin.client.get(
      "/api/v1/learning/ai-teacher/admin-usage");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.questions, 0);
    res = await guardian.client.get(
      `/api/v1/learning/ai-teacher/parent-summary?childId=${student.id}`);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.questions, 0);

    // Revoke is immediate: guardian access ends at once.
    res = await student.client.delete(`/api/v1/guardian/links/${linkId}`);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await guardian.client.get("/api/v1/guardian/children");
    assert.equal(res.data.data.length, 0);
    res = await guardian.client.get(
      `/api/v1/learning/streak/me?learnerId=${student.id}`);
    assert.equal(res.status, 403, JSON.stringify(res.json));
  } finally { await app.close(); }
});
