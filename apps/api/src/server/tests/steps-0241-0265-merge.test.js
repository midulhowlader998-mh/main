/**
 * Steps 241-265 coordinator merge regression: academic attendance,
 * admission additions, fees additions (incl. discount routes),
 * notice, institution exam — 48 operations mounted once (35 here,
 * 13 through education-wiring on the shared services), membership-
 * derived roles with real teacher proof, audit/roster/audience
 * ports bound to real stores, calendar/attachment honestly unbound.
 * Real HTTP over createWiredApp, in-memory; live PostgreSQL
 * migration/RLS and notification delivery are NOT proven here.
 * Customers 0, revenue 0, pilot 0.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWiredApp } from "../wiring.js";
import {
  ACADEMIC_ATTENDANCE_ROUTE_PERMISSIONS, NOTICE_ROUTE_PERMISSIONS,
  INSTITUTION_EXAM_ROUTE_PERMISSIONS,
  ADMISSION_0246_ROUTE_PERMISSIONS, FEES_0251_ROUTE_PERMISSIONS,
} from "../wiring-steps-0241-0265.js";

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
  ...Object.entries(ACADEMIC_ATTENDANCE_ROUTE_PERMISSIONS),
  ...Object.entries(ADMISSION_0246_ROUTE_PERMISSIONS),
  ...Object.entries(FEES_0251_ROUTE_PERMISSIONS),
  ...Object.entries(NOTICE_ROUTE_PERMISSIONS),
  ...Object.entries(INSTITUTION_EXAM_ROUTE_PERMISSIONS),
].map(([key, permission]) => {
  const [method, path] = key.split(" ");
  return [method, path, permission];
});

test("241-265 routes mounted once with exact gates; anonymous refused", async () => {
  assert.equal(Object.keys(ACADEMIC_ATTENDANCE_ROUTE_PERMISSIONS).length, 9);
  assert.equal(Object.keys(ADMISSION_0246_ROUTE_PERMISSIONS).length, 5);
  assert.equal(Object.keys(FEES_0251_ROUTE_PERMISSIONS).length, 8);
  assert.equal(Object.keys(NOTICE_ROUTE_PERMISSIONS).length, 12);
  assert.equal(Object.keys(INSTITUTION_EXAM_ROUTE_PERMISSIONS).length, 14);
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
    for (const name of ["academic", "admission", "fees",
      "communication", "exam"])
      assert.ok(summary.wired.includes(name), name);
    for (const phantom of ["notice", "institution-exam",
      "academic-attendance"])
      assert.ok(!summary.wired.includes(phantom), phantom);
    assert.deepEqual(summary.noEntry, []);
    assert.equal(summary.discovered, 49); // +certificate, +safety (266-290) // +communication
    assert.equal(app.router.size, 3804); // +32 steps 991-1000, +86 steps 966-990, +115 steps 941-965, +120 steps 916-940, +106 steps 891-915, +94 steps 866-890, +98 steps 841-865, +96 steps 816-840, +93 steps 791-815, +69 steps 766-790, +86 steps 741-765, +93 steps 716-740, +104 steps 691-715, +76 steps 666-690, +93 steps 641-665, +69 steps 616-640, +81 steps 591-615, +90 steps 566-590, +97 steps 541-565, +89 steps 516-540, +77 steps 491-515, +87 steps 466-490, +96 steps 441-465, +100 steps 416-440, +88 steps 391-415, +49 steps 366-390, +22 steps 341-365, +34 steps 316-340 // +87 steps 291-315 // +84 steps 266-290 // 1245 + 48
    const deletes = ALL.filter(([m]) => m === "DELETE")
      .map(([, p]) => p).sort();
    assert.deepEqual(deletes, [
      "/api/v1/communication/notices/:id",
      "/api/v1/institution-exams/:id/candidates/:candidateId",
      "/api/v1/institution-exams/:id/subjects/:subjectRowId",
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
    assert.deepEqual(app.services.academicAttendanceWiring.portsBound,
      { audit: true, rosterChecker: true, calendarChecker: false });
    assert.deepEqual(app.services.noticeWiring.portsBound,
      { audit: true, audienceChecker: true, attachmentChecker: false });
    assert.deepEqual(app.services.institutionExamWiring.portsBound,
      { audit: true });
  } finally { await app.close(); }
});

test("241-265 chain: attendance roster, notice review, exam marks", async () => {
  const app = await createWiredApp(
    { loadModuleCode: false, rateLimit: false });
  try {
    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const owner = await makeUser(base, "zeta241owner");
    const tenant = await makeTenant(owner, "zeta241school");
    const student = await makeUser(base, "zeta241student");
    await addMember(owner, tenant, student, "member");
    const guardian = await makeUser(base, "zeta241guardian");
    await addMember(owner, tenant, guardian, "viewer");
    const teacher = await makeUser(base, "zeta241teacher");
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

    // Attendance: roster port proves the class list — an outsider
    // entry fails, the real roster succeeds under the teacher.
    const today = new Date().toISOString().slice(0, 10);
    res = await teacher.client.post(
      "/api/v1/academic/attendance/sessions", {
        institutionId: tenant.id, kind: "student", classId,
        date: today, periodOrdinal: 0,
        entries: [{ personId: "outsider-1", status: "present" }],
        role: "owner", tenantId: "other-tenant",
      });
    assert.equal(res.status, 422, JSON.stringify(res.json));
    assert.equal(res.error.code, "ROSTER_INCOMPLETE");
    res = await teacher.client.post(
      "/api/v1/academic/attendance/sessions", {
        institutionId: tenant.id, kind: "student", classId,
        date: today, periodOrdinal: 0,
        entries: [{ personId: student.id, status: "present",
          personNameBn: "শিক্ষার্থী", personNameEn: "Student" }],
      });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.portsBound.rosterChecker, true);
    assert.equal(res.data.portsBound.calendarChecker, false);
    const sessionId = res.data.data.id;
    res = await guardian.client.get(
      `/api/v1/academic/attendance/sessions/${sessionId}`);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.records.length, 1);
    assert.equal(res.data.data.records[0].personId, student.id);
    // Student cannot write attendance (gate + module).
    res = await student.client.post(
      "/api/v1/academic/attendance/sessions", {
        institutionId: tenant.id, kind: "student", classId,
        date: today, periodOrdinal: 1,
        entries: [{ personId: student.id, status: "present" }],
      });
    assert.equal(res.status, 403, JSON.stringify(res.json));

    // Notice: teacher drafts for own class, cannot publish own
    // draft; owner publishes; student reads and marks read.
    res = await teacher.client.post("/api/v1/communication/notices", {
      institutionId: tenant.id, titleBn: "পরীক্ষার নোটিশ",
      bodyBn: "রবিবার পরীক্ষা।", titleEn: "Exam notice",
      bodyEn: "Exam on Sunday.",
      audiences: [{ kind: "class", classId, role: "student" }],
      status: "published", role: "owner",
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "draft");
    const noticeId = res.data.data.id;
    res = await student.client.get("/api/v1/communication/notices");
    assert.equal(res.data.data.items.length, 0); // draft invisible
    res = await teacher.client.post(
      `/api/v1/communication/notices/${noticeId}/publish`, {});
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      `/api/v1/communication/notices/${noticeId}/publish`, {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await student.client.get("/api/v1/communication/notices");
    assert.equal(res.data.data.items.length, 1);
    res = await student.client.post(
      `/api/v1/communication/notices/${noticeId}/read`, {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await owner.client.get(
      `/api/v1/communication/notices/${noticeId}/read-stats`);
    assert.equal(res.data.data.readCount, 1);
    // Unknown audience class is refused by the bound checker.
    res = await owner.client.post("/api/v1/communication/notices", {
      institutionId: tenant.id, titleBn: "x", bodyBn: "y",
      audiences: [{ kind: "class", classId: "no-such-class" }],
    });
    assert.equal(res.status, 422, JSON.stringify(res.json));

    // Institution exam: owner structures, evaluator teacher marks,
    // owner cannot mark, student sees marks after completion.
    res = await owner.client.post("/api/v1/institution-exams", {
      institutionId: tenant.id, institutionType: "school", classId,
      academicYear: 2027, nameBn: "অর্ধবার্ষিক", nameEn: "Half-yearly",
      examType: "term", status: "completed", role: "student",
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "draft");
    const examId = res.data.data.id;
    res = await owner.client.post(
      `/api/v1/institution-exams/${examId}/subjects`, {
        subjectId: "math", nameBn: "গণিত", nameEn: "Mathematics",
        fullMarks: 100, passMarks: 33,
        evaluatorTeacherId: teacher.id,
        questionPaperRef: "qp-secret-241",
      });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const subjectRowId = res.data.data.id;
    res = await owner.client.post(
      `/api/v1/institution-exams/${examId}/candidates`,
      { studentId: student.id, roll: "1" });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const candidateId = res.data.data.id;
    for (const to of ["running", "marking"]) {
      res = await owner.client.post(
        `/api/v1/institution-exams/${examId}/transition`, { to });
      assert.equal(res.status, 200, JSON.stringify(res.json));
    }
    res = await owner.client.post(
      `/api/v1/institution-exams/${examId}/marks`,
      { entries: [{ candidateId, subjectId: subjectRowId, score: 50 }] });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await teacher.client.post(
      `/api/v1/institution-exams/${examId}/marks`,
      { entries: [{ candidateId, subjectId: subjectRowId, score: 88 }] });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    res = await student.client.get(`/api/v1/institution-exams/${examId}`);
    assert.equal(res.data.data.marksVisible, false);
    assert.ok(!JSON.stringify(res.json).includes("qp-secret-241"));
    res = await owner.client.post(
      `/api/v1/institution-exams/${examId}/transition`,
      { to: "completed" });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await guardian.client.get(`/api/v1/institution-exams/${examId}`);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.marks.length, 1);
    assert.equal(res.data.data.marks[0].score, 88);
  } finally { await app.close(); }
});

test("246-255 admission guardian + fees discount/statement over HTTP", async () => {
  const app = await createWiredApp(
    { loadModuleCode: false, rateLimit: false });
  try {
    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const owner = await makeUser(base, "zeta246owner");
    const tenant = await makeTenant(owner, "zeta246school");
    const applicant = await makeUser(base, "zeta246applicant");
    const guardian = await makeUser(base, "zeta246guardian");
    const manager = await makeUser(base, "zeta246manager");
    await addMember(owner, tenant, manager, "manager");
    const student = await makeUser(base, "zeta246student");
    await addMember(owner, tenant, student, "member");
    await addMember(owner, tenant, guardian, "viewer");

    // Admission: minor, guardian consent only from guardian session.
    let res = await owner.client.post("/api/v1/admission/cycles", {
      title: "ষষ্ঠ শ্রেণি ভর্তি", program: "Class 6", capacity: 2,
      institutionType: "school", classId: "class-6",
      sections: [{ sectionId: "sec-a", label: "ক", capacity: 1 },
        { sectionId: "sec-b", label: "খ", capacity: 1 }],
      requiredDocuments: [{ key: "birth_certificate",
        label: "জন্ম নিবন্ধন" }],
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const cycleId = res.data.id;
    res = await owner.client.post(
      `/api/v1/admission/cycles/${cycleId}/open`, {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await applicant.client.post(
      `/api/v1/admission/cycles/${cycleId}/applications`, {
        fullName: "শিশু শিক্ষার্থী", dateOfBirth: "2015-06-15",
        guardian: { guardianId: guardian.id, name: "অভিভাবক",
          relation: "মা", phone: "01000000000" },
        preferredSectionId: "sec-a",
      });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const applicationId = res.data.id;
    res = await applicant.client.post(
      `/api/v1/admission/applications/${applicationId}/guardian-consent`,
      { guardianId: guardian.id });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await guardian.client.post(
      `/api/v1/admission/applications/${applicationId}/guardian-consent`,
      {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await guardian.client.get(
      `/api/v1/admission/applications/${applicationId}/guardian-view`);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.ok(!JSON.stringify(res.json).includes("01000000000"));
    res = await owner.client.get(
      `/api/v1/admission/cycles/${cycleId}/decisions`);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await owner.client.get(
      `/api/v1/admission/cycles/${cycleId}/seat-allocations`);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.sections.length, 2);

    // Fees: class link proves guardian; discount four-eyes.
    res = await owner.client.post("/api/v1/academic/classes", {
      institutionId: tenant.id, institutionType: "school",
      academicYear: 2027, code: "class-6", nameBn: "ষষ্ঠ শ্রেণি",
      nameEn: "Class Six", capacity: 40,
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const classId = res.data.data.id;
    for (const [user, role] of [[student, "student"],
      [guardian, "guardian"]]) {
      res = await owner.client.post(
        `/api/v1/academic/classes/${classId}/members`,
        { accountId: user.id, role });
      assert.equal(res.status, 201, JSON.stringify(res.json));
    }
    res = await owner.client.post("/api/v1/fees/plans", {
      name: "মাসিক ফি", currency: "BDT",
      items: [{ code: "tuition", label: "Tuition",
        labelBn: "বেতন", labelEn: "Tuition", amountMinor: 100000 }],
      idempotencyKey: "zeta246-plan-1",
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const planId = res.data.id;
    res = await manager.client.post("/api/v1/fees/invoices", {
      payerAccountId: student.id, feePlanId: planId,
      periodLabel: "2027-01", dueDate: "2027-01-31", classId,
      idempotencyKey: "zeta246-inv-1",
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const invoiceId = res.data.id;
    res = await manager.client.post(
      `/api/v1/fees/invoices/${invoiceId}/issue`, {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await manager.client.post(
      `/api/v1/fees/invoices/${invoiceId}/discounts`,
      { kind: "percent", percent: 10, reason: "মেধা ছাড়",
        idempotencyKey: "zeta246-disc-1" });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.amountMinor, 10000);
    assert.equal(res.data.status, "pending");
    const discountId = res.data.id;
    // Pending discount reduces nothing in the guardian statement.
    res = await guardian.client.get(
      `/api/v1/fees/payers/${student.id}/statement`);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.outstandingMinor, 100000);
    assert.equal(res.data.discountMinor, 0);
    // Requester cannot approve; owner (different admin) can.
    res = await manager.client.post(
      `/api/v1/fees/discounts/${discountId}/approve`, {});
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      `/api/v1/fees/discounts/${discountId}/approve`, {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await guardian.client.get(
      `/api/v1/fees/payers/${student.id}/statement`);
    assert.equal(res.data.discountMinor, 10000);
    assert.equal(res.data.outstandingMinor, 90000);
    assert.equal(res.data.settledMinor, 0); // discount is not money
    res = await guardian.client.get(
      "/api/v1/fees/receipts/FORGED-1/verify");
    assert.equal(res.status, 404, JSON.stringify(res.json));
  } finally { await app.close(); }
});
