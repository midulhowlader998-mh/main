/**
 * Steps 266-290 coordinator merge regression: institution result,
 * question bank, certificate, child safety, course catalog — 84
 * operations mounted once under exam/exam/certificate/safety/
 * learning, membership-derived roles with real teacher proof,
 * audit sinks bound to the tenant chain, certificate verify
 * public, safety_officer/course_reviewer honestly unbound,
 * entitlements unbound (paid = pending_payment). Real HTTP over
 * createWiredApp, in-memory; live PostgreSQL migration/RLS and
 * notification delivery are NOT proven here.
 * Customers 0, revenue 0, pilot 0.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWiredApp } from "../wiring.js";
import {
  INSTITUTION_RESULT_ROUTE_PERMISSIONS,
  QUESTION_BANK_ROUTE_PERMISSIONS, CERTIFICATE_ROUTE_PERMISSIONS,
  CHILD_SAFETY_ROUTE_PERMISSIONS, COURSE_CATALOG_ROUTE_PERMISSIONS,
} from "../wiring-steps-0266-0290.js";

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
  ...Object.entries(INSTITUTION_RESULT_ROUTE_PERMISSIONS),
  ...Object.entries(QUESTION_BANK_ROUTE_PERMISSIONS),
  ...Object.entries(CERTIFICATE_ROUTE_PERMISSIONS),
  ...Object.entries(CHILD_SAFETY_ROUTE_PERMISSIONS),
  ...Object.entries(COURSE_CATALOG_ROUTE_PERMISSIONS),
].map(([key, permission]) => {
  const [method, path] = key.split(" ");
  return [method, path, permission];
});

test("266-290 routes mounted once with exact gates; anonymous refused except public verify", async () => {
  assert.equal(Object.keys(INSTITUTION_RESULT_ROUTE_PERMISSIONS).length, 12);
  assert.equal(Object.keys(QUESTION_BANK_ROUTE_PERMISSIONS).length, 14);
  assert.equal(Object.keys(CERTIFICATE_ROUTE_PERMISSIONS).length, 16);
  assert.equal(Object.keys(CHILD_SAFETY_ROUTE_PERMISSIONS).length, 18);
  assert.equal(Object.keys(COURSE_CATALOG_ROUTE_PERMISSIONS).length, 24);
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
    for (const name of ["exam", "certificate", "safety", "learning"])
      assert.ok(summary.wired.includes(name), name);
    for (const phantom of ["institution-result", "question-bank",
      "child-safety", "course-catalog"])
      assert.ok(!summary.wired.includes(phantom), phantom);
    assert.deepEqual(summary.noEntry, []);
    assert.equal(summary.discovered, 49); // +certificate, +safety
    assert.equal(app.router.size, 3804); // +32 steps 991-1000, +86 steps 966-990, +115 steps 941-965, +120 steps 916-940, +106 steps 891-915, +94 steps 866-890, +98 steps 841-865, +96 steps 816-840, +93 steps 791-815, +69 steps 766-790, +86 steps 741-765, +93 steps 716-740, +104 steps 691-715, +76 steps 666-690, +93 steps 641-665, +69 steps 616-640, +81 steps 591-615, +90 steps 566-590, +97 steps 541-565, +89 steps 516-540, +77 steps 491-515, +87 steps 466-490, +96 steps 441-465, +100 steps 416-440, +88 steps 391-415, +49 steps 366-390, +22 steps 341-365, +34 steps 316-340 // +87 steps 291-315 // 1293 + 84
    const deletes = ALL.filter(([m]) => m === "DELETE")
      .map(([, p]) => p).sort();
    assert.deepEqual(deletes, [
      "/api/v1/course-catalog/courses/:id/modules/:moduleId",
      "/api/v1/course-catalog/courses/:id/modules/:moduleId/lessons/:lessonId",
      "/api/v1/question-bank/exam-selections/:linkId",
    ]);

    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const anon = new Client(base);
    for (const [method, path, permission] of ALL) {
      const concrete = path.replace(/:[A-Za-z]+/g, "x");
      const res = await anon.req(method, concrete,
        { body: method === "GET" ? undefined : {} });
      if (permission === "public") {
        // Unknown code: generic invalid, no oracle, no session.
        assert.equal(res.status, 200, `${method} ${path}`);
        assert.equal(res.data.data.status, "invalid");
      } else {
        assert.equal(res.status, 401, `${method} ${path}: ${res.status}`);
      }
    }
    assert.deepEqual(app.services.institutionResultWiring.portsBound,
      { audit: true, marksPull: false });
    assert.deepEqual(app.services.questionBankWiring.portsBound,
      { audit: true, imageStorage: false });
    assert.deepEqual(app.services.certificateWiring.portsBound,
      { audit: true, pdf: false, completionAutoLink: false });
    assert.deepEqual(app.services.childSafetyWiring.portsBound,
      { audit: true, safetyOfficerGrant: false,
        evidenceStorage: false, guardianVerification: false,
        notificationDelivery: false });
    assert.deepEqual(app.services.courseCatalogWiring.portsBound,
      { audit: true, entitlements: false, ageClaims: true,
        contentStorage: false });
  } finally { await app.close(); }
});

test("266-290 chain: result, question bank, certificate, child safety, course", async () => {
  const app = await createWiredApp(
    { loadModuleCode: false, rateLimit: false });
  try {
    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const owner = await makeUser(base, "zeta266owner");
    const tenant = await makeTenant(owner, "zeta266school");
    const admin = await makeUser(base, "zeta266admin");
    await addMember(owner, tenant, admin, "admin");
    const student = await makeUser(base, "zeta266student");
    await addMember(owner, tenant, student, "member");
    const guardian = await makeUser(base, "zeta266guardian");
    await addMember(owner, tenant, guardian, "viewer");
    const teacher = await makeUser(base, "zeta266teacher");
    await addMember(owner, tenant, teacher, "manager");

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

    // Result: owner computes, cannot publish own sheet; admin
    // publishes; student/guardian see only the own card.
    res = await owner.client.post("/api/v1/institution-results", {
      institutionId: tenant.id, institutionType: "school", classId,
      academicYear: 2027, examId: "exam-266",
      nameBn: "অর্ধবার্ষিক ফল", nameEn: "Half-yearly Result",
      subjects: [{ subjectId: "math", nameBn: "গণিত",
        nameEn: "Mathematics", fullMarks: 100, passMarks: 33 }],
      candidates: [{ studentId: student.id, roll: "1",
        marks: [{ subjectId: "math", score: 88 }] }],
      status: "published", role: "student",
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "draft");
    const sheetId = res.data.data.id;
    res = await student.client.get(
      `/api/v1/institution-results/${sheetId}`);
    assert.equal(res.status, 404, JSON.stringify(res.json));
    res = await owner.client.post(
      `/api/v1/institution-results/${sheetId}/publish`, {});
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await admin.client.post(
      `/api/v1/institution-results/${sheetId}/publish`, {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await student.client.get(
      `/api/v1/institution-results/${sheetId}`);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.entries.length, 1);
    assert.equal(res.data.data.entries[0].total, 88);
    res = await guardian.client.get(
      `/api/v1/institution-results/${sheetId}`);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.entries.length, 1);

    // Question bank: teacher authors, owner reviews, admin
    // publishes; student sees publishable without the answer key.
    res = await teacher.client.post("/api/v1/question-bank/questions", {
      subjectId: "math", chapterId: "algebra-1",
      subjectNameBn: "গণিত", subjectNameEn: "Mathematics",
      chapterNameBn: "বীজগণিত", chapterNameEn: "Algebra",
      type: "mcq", difficulty: "medium",
      stemBn: "x + 2 = 5 হলে x-এর মান কত?",
      stemEn: "If x + 2 = 5, what is x?",
      options: [{ textBn: "২", textEn: "2" },
        { textBn: "৩", textEn: "3", isCorrect: true }],
      explanationBn: "x = 3।", explanationEn: "x = 3.",
      defaultMarks: 1,
      source: { title: "নিজের তৈরি", licenceType: "own" },
      status: "publishable", role: "admin",
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "draft");
    const questionId = res.data.data.id;
    res = await teacher.client.post(
      `/api/v1/question-bank/questions/${questionId}/transition`,
      { to: "reviewed", childLanguageChecked: true });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      `/api/v1/question-bank/questions/${questionId}/transition`,
      { to: "reviewed", childLanguageChecked: true });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await admin.client.post(
      `/api/v1/question-bank/questions/${questionId}/transition`,
      { to: "publishable" });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await student.client.get("/api/v1/question-bank/questions");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.items.length, 1);
    assert.ok(!JSON.stringify(res.json).includes("isCorrect"));
    assert.ok(!JSON.stringify(res.json).includes("x = 3"));

    // Certificate: teacher records completion, owner issues
    // (issuer differs), anonymous public verify masks the minor.
    res = await owner.client.post("/api/v1/certificates/templates", {
      institutionId: tenant.id, nameBn: "সাধারণ ছাঁচ",
      nameEn: "Standard",
      bodyBn: "{studentName} {title} সম্পন্ন করেছে। ক্রমিক {serial}",
      bodyEn: "{studentName} completed {title}. Serial {serial}",
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const templateId = res.data.data.id;
    res = await teacher.client.post("/api/v1/certificates/completions", {
      institutionId: tenant.id, institutionType: "school",
      institutionNameBn: "আদর্শ বিদ্যালয়",
      institutionNameEn: "Ideal School",
      studentId: student.id, studentNameBn: "রহিম উদ্দিন",
      studentNameEn: "Rahim Uddin", isMinor: true,
      sourceType: "exam", sourceId: "exam-266",
      titleBn: "বার্ষিক পরীক্ষা", titleEn: "Annual Examination",
      resultLabel: "A", completedOn: "2026-12-10",
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const completionId = res.data.data.id;
    res = await owner.client.post("/api/v1/certificates/issue", {
      completionId, templateId, studentNameEn: "Forged Name",
      resultLabel: "A+",
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.studentNameEn, "Rahim Uddin");
    assert.equal(res.data.data.resultLabel, "A");
    const code = res.data.data.verificationCode;
    const anon = new Client(base);
    res = await anon.post("/api/v1/certificates/verify", { code });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "valid");
    assert.equal(res.data.data.studentNameEn, "Rahim ***");
    assert.ok(!JSON.stringify(res.json).includes("resultLabel"));
    res = await student.client.get("/api/v1/certificates");
    assert.equal(res.data.data.length, 1);

    // Child safety: register, guardian link verified by owner,
    // guardian sees age band only; report filed by student; owner
    // cannot review it (safety_officer unbound, honest 403) and
    // the manager view hides the reporter.
    const birthYear = new Date().getUTCFullYear() - 12;
    res = await owner.client.post("/api/v1/child-safety/children", {
      childUserId: student.id, institutionId: tenant.id,
      institutionType: "school", classId,
      displayNameBn: "রাফি", displayNameEn: "Rafi", birthYear,
      location: "secret-place",
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.ok(!JSON.stringify(res.json).includes(String(birthYear)));
    assert.ok(!JSON.stringify(res.json).includes("secret-place"));
    res = await guardian.client.post(
      "/api/v1/child-safety/guardian-links", {
        childUserId: student.id, relation: "mother",
        evidenceRef: "evidence://doc266",
      });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const linkId = res.data.data.id;
    res = await guardian.client.get(
      `/api/v1/child-safety/children/${student.id}`);
    assert.equal(res.status, 404, JSON.stringify(res.json));
    res = await owner.client.post(
      `/api/v1/child-safety/guardian-links/${linkId}/decision`,
      { decision: "verified" });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await guardian.client.get(
      `/api/v1/child-safety/children/${student.id}`);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.ok(res.data.data.ageBand);
    assert.ok(!JSON.stringify(res.json).includes("evidence://"));
    res = await student.client.post("/api/v1/child-safety/reports", {
      institutionId: tenant.id, category: "bullying",
      severity: "medium",
      description: "বারবার উৎপীড়নের ঘটনা দেখা গেছে।",
      childUserId: student.id,
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const reportId = res.data.data.id;
    res = await owner.client.post(
      `/api/v1/child-safety/reports/${reportId}/transition`,
      { to: "triaged" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get("/api/v1/child-safety/reports");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.length, 1);
    assert.ok(!JSON.stringify(res.json).includes(student.id) ||
      !("reporterId" in res.data.data[0]));

    // Course: teacher authors, owner reviews, student (child with
    // verified guardian link) enrolls free and completes; paid
    // course stays pending_payment without entitlements.
    res = await teacher.client.post("/api/v1/course-catalog/courses", {
      slug: "spoken-english-266", titleBn: "কথ্য ইংরেজি",
      titleEn: "Spoken English", descriptionBn: "প্রতিদিনের ইংরেজি",
      descriptionEn: "Everyday English", subject: "English",
      level: "beginner", institutionType: "coaching",
      coverRef: "files/cover-266", childSuitability: "all_ages",
      priceMinor: 0, learnerCount: 9999, status: "published",
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "draft");
    assert.equal(res.data.data.learnerCount, 0);
    const courseId = res.data.data.id;
    res = await teacher.client.post(
      `/api/v1/course-catalog/courses/${courseId}/modules`,
      { titleBn: "ভিত্তি", titleEn: "Basics" });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const moduleId = res.data.data.id;
    res = await teacher.client.post(
      `/api/v1/course-catalog/courses/${courseId}/modules/${moduleId}/lessons`,
      { titleBn: "পরিচিতি", titleEn: "Intro", freePreview: true,
        contentRef: "files/lesson-266" });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const lessonId = res.data.data.id;
    res = await teacher.client.post(
      `/api/v1/course-catalog/courses/${courseId}/submit`, {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await teacher.client.post(
      `/api/v1/course-catalog/courses/${courseId}/review`,
      { decision: "approve" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      `/api/v1/course-catalog/courses/${courseId}/review`,
      { decision: "approve" });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await student.client.post(
      `/api/v1/course-catalog/courses/${courseId}/enroll`, {});
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "active");
    res = await student.client.post(
      `/api/v1/course-catalog/courses/${courseId}/lessons/${lessonId}/complete`,
      {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.progressPercent, 100);
  } finally { await app.close(); }
});
