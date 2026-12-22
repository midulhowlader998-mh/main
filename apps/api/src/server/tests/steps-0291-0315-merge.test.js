/**
 * Steps 291-315 coordinator merge regression: lesson, book
 * catalog, learning progress, course assessment, language
 * learning — 87 operations mounted once under learning/books/
 * language, membership-derived roles with real teacher proof,
 * guardian links verified-only, audit sinks bound to the tenant
 * chain, lesson/progress/assessment bound to the real
 * course-catalog enrollment truth, book entitlement + file
 * delivery and language content/evidence/speech honestly
 * unbound. Real HTTP over createWiredApp, in-memory; live
 * PostgreSQL migration/RLS is NOT proven here.
 * Customers 0, revenue 0, pilot 0.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWiredApp } from "../wiring.js";
import {
  LESSON_ROUTE_PERMISSIONS, BOOK_CATALOG_ROUTE_PERMISSIONS,
  PROGRESS_ROUTE_PERMISSIONS, ASSESSMENT_ROUTE_PERMISSIONS,
  LANGUAGE_LEARNING_ROUTE_PERMISSIONS,
} from "../wiring-steps-0291-0315.js";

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
  patch(p, b = {}, o) { return this.req("PATCH", p, { body: b, ...o }); }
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
  ...Object.entries(LESSON_ROUTE_PERMISSIONS),
  ...Object.entries(BOOK_CATALOG_ROUTE_PERMISSIONS),
  ...Object.entries(PROGRESS_ROUTE_PERMISSIONS),
  ...Object.entries(ASSESSMENT_ROUTE_PERMISSIONS),
  ...Object.entries(LANGUAGE_LEARNING_ROUTE_PERMISSIONS),
].map(([key, permission]) => {
  const [method, path] = key.split(" ");
  return [method, path, permission];
});

test("291-315 routes mounted once with exact gates; anonymous refused", async () => {
  assert.equal(Object.keys(LESSON_ROUTE_PERMISSIONS).length, 19);
  assert.equal(Object.keys(BOOK_CATALOG_ROUTE_PERMISSIONS).length, 23);
  assert.equal(Object.keys(PROGRESS_ROUTE_PERMISSIONS).length, 6);
  assert.equal(Object.keys(ASSESSMENT_ROUTE_PERMISSIONS).length, 19);
  assert.equal(
    Object.keys(LANGUAGE_LEARNING_ROUTE_PERMISSIONS).length, 20);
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
    const summary = app.registry.summary();
    for (const name of ["learning", "books", "language"])
      assert.ok(summary.wired.includes(name), name);
    for (const phantom of ["lesson", "book-catalog", "progress",
      "assessment", "language-learning", "library", "academy"])
      assert.ok(!summary.wired.includes(phantom), phantom);
    assert.deepEqual(summary.noEntry, []);
    assert.equal(summary.discovered, 49); // no new top-level module
    assert.equal(app.router.size, 3804); // +32 steps 991-1000, +86 steps 966-990, +115 steps 941-965, +120 steps 916-940, +106 steps 891-915, +94 steps 866-890, +98 steps 841-865, +96 steps 816-840, +93 steps 791-815, +69 steps 766-790, +86 steps 741-765, +93 steps 716-740, +104 steps 691-715, +76 steps 666-690, +93 steps 641-665, +69 steps 616-640, +81 steps 591-615, +90 steps 566-590, +97 steps 541-565, +89 steps 516-540, +77 steps 491-515, +87 steps 466-490, +96 steps 441-465, +100 steps 416-440, +88 steps 391-415, 1520 + 49 steps 366-390 (1498 + 22 steps 341-365) (1464 + 34 steps 316-340) (1377 + 87)
    const deletes = ALL.filter(([m]) => m === "DELETE")
      .map(([, p]) => p).sort();
    assert.deepEqual(deletes, [
      "/api/v1/book-catalog/books/:id/chapters/:chapterId",
      "/api/v1/learning/assessments/:id/questions/:questionId",
      "/api/v1/lesson-experiences/:id/blocks/:blockId",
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
    assert.deepEqual(app.services.lessonWiring.portsBound,
      { audit: true, enrollmentAccess: true, exercises: false,
        media: false, ageClaims: true });
    assert.deepEqual(app.services.bookCatalogWiring.portsBound,
      { audit: true, entitlements: false, fileDelivery: false,
        ageClaims: true });
    assert.deepEqual(app.services.progressWiring.portsBound,
      { audit: true, structure: true, enrollments: true,
        guardianLinks: true, teacherScope: true,
        completionVerifier: false });
    assert.deepEqual(app.services.assessmentWiring.portsBound,
      { audit: true, courseAccess: true });
    assert.deepEqual(app.services.languageLearningWiring.portsBound,
      { audit: true, contentSource: false, evidenceVerifier: false,
        speechJudge: false, childSafety: true, srsPort: false,
        ageClaims: true });
  } finally { await app.close(); }
});

test("291-315 chain: lesson, book, progress, assessment, language", async () => {
  const app = await createWiredApp(
    { loadModuleCode: false, rateLimit: false });
  try {
    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const owner = await makeUser(base, "zeta291owner");
    const tenant = await makeTenant(owner, "zeta291school");
    const admin = await makeUser(base, "zeta291admin");
    await addMember(owner, tenant, admin, "admin");
    const student = await makeUser(base, "zeta291student");
    await addMember(owner, tenant, student, "member");
    const guardian = await makeUser(base, "zeta291guardian");
    await addMember(owner, tenant, guardian, "viewer");
    const teacher = await makeUser(base, "zeta291teacher");
    await addMember(owner, tenant, teacher, "manager");
    const staff = await makeUser(base, "zeta291staff");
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

    // Child profile + verified guardian link (the only guardian
    // proof this cycle uses).
    const birthYear = new Date().getUTCFullYear() - 12;
    res = await owner.client.post("/api/v1/child-safety/children", {
      childUserId: student.id, institutionId: tenant.id,
      institutionType: "school", classId,
      displayNameBn: "রাফি", displayNameEn: "Rafi", birthYear,
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    res = await guardian.client.post(
      "/api/v1/child-safety/guardian-links", {
        childUserId: student.id, relation: "mother",
        evidenceRef: "evidence://doc291",
      });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const linkId = res.data.data.id;
    // Before verification the guardian sees no progress.
    res = await guardian.client.get(
      `/api/v1/learning/progress/learners/${student.id}`);
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      `/api/v1/child-safety/guardian-links/${linkId}/decision`,
      { decision: "verified" });
    assert.equal(res.status, 200, JSON.stringify(res.json));

    // Free course (286-290) is the enrollment truth for this cycle.
    res = await teacher.client.post("/api/v1/course-catalog/courses", {
      slug: "spoken-english-291", titleBn: "কথ্য ইংরেজি",
      titleEn: "Spoken English", descriptionBn: "প্রতিদিনের ইংরেজি",
      descriptionEn: "Everyday English", subject: "English",
      level: "beginner", institutionType: "coaching",
      coverRef: "files/cover-291", childSuitability: "all_ages",
      priceMinor: 0,
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const courseId = res.data.data.id;
    res = await teacher.client.post(
      `/api/v1/course-catalog/courses/${courseId}/modules`,
      { titleBn: "ভিত্তি", titleEn: "Basics" });
    const moduleId = res.data.data.id;
    res = await teacher.client.post(
      `/api/v1/course-catalog/courses/${courseId}/modules/${moduleId}/lessons`,
      { titleBn: "পরিচিতি", titleEn: "Intro", freePreview: true,
        contentRef: "files/lesson-291" });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const catalogLessonId = res.data.data.id;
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

    // Lesson: teacher authors blocks and publishes; enrolled
    // student opens them, evidence counts, exercise/media ports
    // honestly blocked (503), never a fake completion.
    res = await teacher.client.post("/api/v1/lesson-experiences", {
      courseId, lessonId: catalogLessonId,
      titleBn: "পরিচিতি", titleEn: "Intro",
      childSuitability: "all_ages", status: "published",
      role: "owner",
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "draft");
    const expId = res.data.data.id;
    res = await teacher.client.post(
      `/api/v1/lesson-experiences/${expId}/blocks`, {
        type: "text", titleBn: "পড়ুন", titleEn: "Read",
        bodyBn: "বাংলা লেখা", bodyEn: "English text",
        freePreview: true,
      });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const textBlock = res.data.data.blocks[0].id;
    res = await teacher.client.post(
      `/api/v1/lesson-experiences/${expId}/blocks`, {
        type: "video", titleBn: "দেখুন", titleEn: "Watch",
        mediaRef: "files/v291", sourceAttribution: "নিজের রেকর্ডিং",
        rightsDeclaration: "own",
      });
    const videoBlock = res.data.data.blocks[1].id;
    res = await teacher.client.post(
      `/api/v1/lesson-experiences/${expId}/blocks`, {
        type: "exercise", titleBn: "অনুশীলন", titleEn: "Practice",
        exerciseRef: "ex-291", sourceAttribution: "নিজের প্রশ্ন",
        rightsDeclaration: "own",
      });
    const exerciseBlock = res.data.data.blocks[2].id;
    res = await student.client.post(
      `/api/v1/lesson-experiences/${expId}/publish`, {});
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await teacher.client.post(
      `/api/v1/lesson-experiences/${expId}/publish`, {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await student.client.get(`/api/v1/lesson-experiences/${expId}`);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.blocks[1].locked, false);
    res = await student.client.post(
      `/api/v1/lesson-experiences/${expId}/progress`,
      { blockId: textBlock, readConfirmed: true });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.completedRequired, 1);
    res = await student.client.post(
      `/api/v1/lesson-experiences/${expId}/progress`,
      { blockId: exerciseBlock, attemptRef: "attempt-291",
        scorePercent: 100 });
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "EXERCISE_NOT_CONFIGURED");
    res = await student.client.post(
      `/api/v1/lesson-experiences/${expId}/blocks/${videoBlock}/media`,
      {});
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "MEDIA_NOT_CONFIGURED");
    res = await owner.client.get(
      `/api/v1/lesson-experiences/${expId}/audit`);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.ok(res.data.data.length >= 1);

    // Progress: events against the real catalog structure;
    // self-reported raises percent only, verified stays 0;
    // verified guardian and class teacher read, admin aggregate
    // carries no learner id, guardian cannot write events.
    res = await student.client.post("/api/v1/learning/progress/events", {
      courseId, lessonId: catalogLessonId, type: "lesson_started",
      percent: 100, role: "teacher",
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    res = await student.client.post("/api/v1/learning/progress/events", {
      courseId, lessonId: catalogLessonId, type: "lesson_completed",
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.percent, 100);
    assert.equal(res.data.data.verifiedPercent, 0);
    res = await student.client.get("/api/v1/learning/progress/me");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.percent, 100);
    assert.equal(res.data.data.verifiedPercent, 0);
    res = await guardian.client.get(
      `/api/v1/learning/progress/learners/${student.id}`);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.percent, 100);
    res = await guardian.client.post("/api/v1/learning/progress/events", {
      courseId, lessonId: catalogLessonId, type: "lesson_started",
    });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await teacher.client.get(
      `/api/v1/learning/progress/courses/${courseId}/summary`);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.scope, "teacher_class");
    assert.equal(res.data.data.learnerCount, 1);
    res = await admin.client.get(
      `/api/v1/learning/progress/courses/${courseId}/summary`);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.scope, "institution_aggregate");
    assert.ok(!JSON.stringify(res.json).includes(student.id));

    // Assessment: teacher authors, enrolled student attempts with
    // no answer key, server scores; guardian holds no attempt
    // gate and sees only the released result scope.
    res = await teacher.client.post("/api/v1/learning/assessments", {
      courseId, kind: "quiz", titleBn: "কুইজ", titleEn: "Quiz",
      passPercent: 50, maxAttempts: 2, score: 100,
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "draft");
    const asmId = res.data.data.id;
    res = await teacher.client.post(
      `/api/v1/learning/assessments/${asmId}/questions`, {
        type: "mcq", promptBn: "২+২ কত?", promptEn: "2+2?",
        marks: 2,
        options: [{ id: "a", textBn: "৩", textEn: "3" },
          { id: "b", textBn: "৪", textEn: "4" }],
        correctOptionIds: ["b"],
        explanationBn: "২+২=৪", explanationEn: "2+2=4",
      });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const questionId = res.data.data.id;
    res = await teacher.client.post(
      `/api/v1/learning/assessments/${asmId}/publish`, {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await guardian.client.post(
      `/api/v1/learning/assessments/${asmId}/attempts`, {});
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await student.client.post(
      `/api/v1/learning/assessments/${asmId}/attempts`,
      { score: 100, passed: true });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.ok(!JSON.stringify(res.json).includes("correctOptionIds"));
    const attemptId = res.data.data.attemptId;
    res = await student.client.post(
      `/api/v1/learning/attempts/${attemptId}/submit`, {
        score: 100, passed: true, percent: 100,
        answers: [{ questionId, selectedOptionIds: ["b"] }],
      });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.total, 2);
    assert.equal(res.data.data.passed, true);
    res = await student.client.get("/api/v1/learning/results/me");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.length, 1);

    // Book: staff (manager, no teacher proof) publishes as
    // publisher, owner reviews (never self), paid access stays
    // pending_payment and file delivery is an honest 503.
    res = await staff.client.post("/api/v1/book-catalog/books", {
      slug: "bangla-golpo-291", titleBn: "বাংলা গল্প",
      titleEn: "Bangla Stories", authorName: "লেখক এক",
      publisherName: "প্রকাশনী এক", descriptionBn: "গল্পের বই",
      descriptionEn: "A book of stories", language: "bn",
      category: "fiction", coverRef: "files/cover-291",
      childSuitability: "all_ages", rightsBasis: "own_work",
      rightsStatement: "নিজের লেখা", priceMinor: 50000,
      status: "published", readerCount: 9999,
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "draft");
    assert.equal(res.data.data.readerCount, 0);
    const bookId = res.data.data.id;
    let sampleChapter = null;
    for (let i = 1; i <= 5; i++) {
      res = await staff.client.post(
        `/api/v1/book-catalog/books/${bookId}/chapters`, {
          titleBn: `অধ্যায় ${i}`, titleEn: `Chapter ${i}`,
          isSample: i === 1, contentRef: `files/ch291-${i}`,
        });
      assert.equal(res.status, 201, JSON.stringify(res.json));
      if (i === 1)
        sampleChapter = res.data.data.id;
    }
    res = await staff.client.post(
      `/api/v1/book-catalog/books/${bookId}/submit`, {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await staff.client.post(
      `/api/v1/book-catalog/books/${bookId}/review`,
      { decision: "approve" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      `/api/v1/book-catalog/books/${bookId}/review`,
      { decision: "approve" });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "published");
    res = await student.client.post(
      `/api/v1/book-catalog/books/${bookId}/acquire`,
      { paid: true, status: "active" });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "pending_payment");
    res = await student.client.post(
      `/api/v1/book-catalog/books/${bookId}/chapters/${sampleChapter}/file`,
      {});
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "FILE_DELIVERY_BLOCKED");
    assert.ok(!JSON.stringify(res.json).includes("files/ch291-1"));

    // Language: teacher authors a path; publishing honestly
    // blocks on the unbound content port (503, stays draft) and
    // lookup is unavailable, never invented meanings. The child
    // lookup passes the bound child-safety check first.
    res = await teacher.client.post("/api/v1/learning/language/paths", {
      slug: "spoken-english-a1-291", titleBn: "কথ্য ইংরেজি",
      titleEn: "Spoken English", targetLanguage: "en",
      cefrLevel: "A2", childSuitability: "all_ages",
      status: "published",
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "draft");
    const pathId = res.data.data.id;
    res = await teacher.client.post(
      `/api/v1/learning/language/paths/${pathId}/units`,
      { titleBn: "ভিত্তি", titleEn: "Basics", cefr: "A1" });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const unitId = res.data.data.id;
    res = await teacher.client.post(
      `/api/v1/learning/language/paths/${pathId}/units/${unitId}/lessons`,
      { titleBn: "পরিচিতি", titleEn: "Intro", kind: "mixed",
        contentRefs: [{ kind: "vocab", refId: "vocab-291" }] });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    res = await teacher.client.post(
      `/api/v1/learning/language/paths/${pathId}/publish`, {});
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await admin.client.post(
      `/api/v1/learning/language/paths/${pathId}/publish`, {});
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "CONTENT_UNAVAILABLE");
    res = await teacher.client.get(
      `/api/v1/learning/language/paths/${pathId}`);
    assert.equal(res.data.data.status, "draft");
    res = await student.client.get(
      "/api/v1/learning/language/lookup?targetLanguage=en&term=hello");
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "CONTENT_UNAVAILABLE");
    res = await guardian.client.get(
      `/api/v1/learning/language/child-level?childId=${student.id}`);
    assert.equal(res.status, 200, JSON.stringify(res.json));
  } finally { await app.close(); }
});
