/**
 * Wave 12 Dev2: institution + exam + attendance + fees + admission
 * wired end to end over real HTTP — session auth, tenant context,
 * dotted permission gates (catalog-backed), membership-derived
 * roles, own-record scoping, cross-tenant 404s, custom-role
 * delegation, and body-spoofing attempts (actorId/isAdmin/tenantId/
 * role in the body must never grant anything).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWiredApp } from "../wiring.js";
import { EDUCATION_ROUTE_PERMISSIONS } from "../education-wiring.js";
import { PERMISSION_BY_CODE } from "../../modules/rbac/catalog.js";
import { isValidPermission } from "../permissions.js";

async function withWired(options, fn) {
  const app = await createWiredApp({ loadModuleCode: false, rateLimit: false, ...options });
  const { port } = await app.start(0);
  try {
    return await fn(app, `http://127.0.0.1:${port}`);
  } finally {
    await app.close();
  }
}

class Client {
  constructor(base) {
    this.base = base;
    this.cookies = new Map();
  }
  async req(method, path, { body, csrf = true, headers = {} } = {}) {
    const h = { ...headers };
    if (this.cookies.size) {
      h.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    }
    if (csrf && !["GET", "HEAD"].includes(method)) {
      const token = [...this.cookies].find(([k]) => k.endsWith("csrf"))?.[1];
      if (token) h["x-csrf-token"] = token;
    }
    if (body !== undefined) h["content-type"] = "application/json";
    const res = await fetch(`${this.base}${path}`, {
      method, headers: h, body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const setCookie of res.headers.getSetCookie()) {
      const [pair] = setCookie.split(";");
      const eq = pair.indexOf("=");
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (value === "" || /max-age=0/i.test(setCookie)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    const json = await res.json().catch(() => null);
    return { status: res.status, json, data: json?.data, error: json?.error, headers: res.headers };
  }
  get(p, opts) { return this.req("GET", p, opts); }
  post(p, body = {}, opts) { return this.req("POST", p, { body, ...opts }); }
  patch(p, body = {}, opts) { return this.req("PATCH", p, { body, ...opts }); }
  delete(p, opts) { return this.req("DELETE", p, opts); }
}

const PASSWORD = "correct-horse-9";
async function makeUser(base, handle) {
  const client = new Client(base);
  const registered = await client.post("/api/v1/auth/register", {
    email: `${handle}@example.com`, handle, displayName: handle,
    password: PASSWORD, dateOfBirth: "2000-01-15",
    termsAccepted: true, termsVersion: "v1",
  });
  assert.equal(registered.status, 202, JSON.stringify(registered.json));
  const login = await client.post("/api/v1/auth/login", {
    email: `${handle}@example.com`, password: PASSWORD,
  });
  assert.equal(login.status, 200, JSON.stringify(login.json));
  return { client, accountId: login.data.accountId };
}
async function makeTenant(client, slug) {
  const created = await client.post("/api/v1/tenants", {
    slug, kind: "school", displayName: slug,
    idempotencyKey: `tenant-create-${slug}`,
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  return created.data;
}
async function addMember(owner, tenant, user, role) {
  const invited = await owner.client.post(`/api/v1/tenants/${tenant.id}/members`,
    { accountId: user.accountId, role });
  assert.equal(invited.status, 202, JSON.stringify(invited.json));
  const accepted = await user.client.post(
    `/api/v1/tenants/invites/${invited.data.id}/accept`, {});
  assert.equal(accepted.status, 201, JSON.stringify(accepted.json));
  const ctx = await user.client.post("/api/v1/tenants/context", { tenantId: tenant.id });
  assert.equal(ctx.status, 200, JSON.stringify(ctx.json));
}

/** Owner + manager (staff) + 2 members (students) + viewer in one tenant. */
async function makeSchool(base, slug, { students = 2, viewer: withViewer = true } = {}) {
  const owner = await makeUser(base, `${slug}_owner`);
  const manager = await makeUser(base, `${slug}_manager`);
  const tenant = await makeTenant(owner.client, slug);
  await addMember(owner, tenant, manager, "manager");
  const out = { owner, manager, tenant };
  for (let i = 0; i < students; i += 1) {
    const key = i === 0 ? "student" : `student${i + 1}`;
    out[key] = await makeUser(base, `${slug}_${key}`);
    await addMember(owner, tenant, out[key], "member");
  }
  if (withViewer) {
    out.viewer = await makeUser(base, `${slug}_viewer`);
    await addMember(owner, tenant, out.viewer, "viewer");
  }
  return out;
}

const isoDay = (offsetDays) => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + offsetDays);
  return d.toISOString().slice(0, 10);
};

test("route tables: 122 education routes, every gate catalog-backed", () => {
  const entries = Object.entries(EDUCATION_ROUTE_PERMISSIONS);
  assert.equal(entries.length, 122);
  for (const [key, permission] of entries) {
    assert.ok(isValidPermission(permission), `${key} -> ${permission}`);
    if (permission.includes(".")) {
      assert.ok(PERMISSION_BY_CODE.has(permission),
        `${permission} exists in the RBAC catalog (not unknown_permission)`);
    }
  }
  // Staff codes delegatable (teacher/accountant/reviewer custom
  // roles); manage powers are owner/admin only, never delegatable.
  for (const code of ["tenant.exam.manage", "tenant.attendance.write",
    "tenant.fees.collect", "tenant.admission.review"]) {
    assert.equal(PERMISSION_BY_CODE.get(code).delegatable, true, code);
  }
  for (const code of ["tenant.institution.manage", "tenant.attendance.manage",
    "tenant.fees.manage", "tenant.admission.manage"]) {
    assert.equal(PERMISSION_BY_CODE.get(code).delegatable, false, code);
  }
});

test("institution + exam: gates, membership roles, answer-key hiding", async () => {
  await withWired({}, async (_app, base) => {
    const { owner, manager, student, student2, viewer, tenant } =
      await makeSchool(base, "edu1");
    const anon = new Client(base);
    assert.equal((await anon.get("/api/v1/institution/classes")).status, 401);
    const outsider = await makeUser(base, "edu1_outsider");
    const noCtx = await outsider.client.get("/api/v1/institution/classes");
    assert.equal(noCtx.status, 403);
    assert.equal(noCtx.error.details.reason, "tenant_required");

    // Member cannot onboard, even spoofing role/tenant in the body.
    const memberOnboard = await student.client.post("/api/v1/institution/onboarding", {
      type: "school", name: "Nope", academicYear: new Date().getUTCFullYear(),
      idempotencyKey: "edu1-onboard", tenantRole: "owner", isOps: true,
    });
    assert.equal(memberOnboard.status, 403);
    assert.equal(memberOnboard.error.details.permission, "tenant.institution.manage");

    const onboarded = await owner.client.post("/api/v1/institution/onboarding", {
      type: "school", name: "Edu One School",
      academicYear: new Date().getUTCFullYear(),
      idempotencyKey: "edu1-onboard", tenantId: "victim-tenant",
    });
    assert.equal(onboarded.status, 201, JSON.stringify(onboarded.json));
    assert.equal(onboarded.data.institution.tenantId, tenant.id);
    assert.ok(!JSON.stringify(onboarded.data).includes("idempotencyKey"));
    assert.equal((await student.client.get("/api/v1/institution/summary")).status, 200);
    assert.equal((await viewer.client.get("/api/v1/institution/classes")).status, 200);
    assert.equal((await manager.client.post("/api/v1/institution/classes",
      { code: "class-11", nameEn: "Class 11" })).status, 403,
      "manager is staff, not institution admin");
    assert.equal((await student.client.get("/api/v1/institution/audit")).status, 403);

    // Exam: member cannot author; manager authors + publishes.
    const examBody = {
      title: "Physics", questions: [
        { id: "m1", type: "mcq", prompt: "2+2?", marks: 1,
          options: [{ id: "a", text: "4" }, { id: "b", text: "5" }],
          correctOptionIds: ["a"] },
        { id: "cq1", type: "cq", prompt: "Explain", marks: 2, stimulus: "s",
          parts: [{ id: "ka", label: "ক", maxMarks: 2, rubric: "secret" }] },
      ],
    };
    assert.equal((await student.client.post("/api/v1/exams", examBody)).status, 403);
    const exam = await manager.client.post("/api/v1/exams", examBody);
    assert.equal(exam.status, 201, JSON.stringify(exam.json));
    const examId = exam.data.id;
    const draftList = await student.client.get("/api/v1/exams");
    assert.deepEqual(draftList.data.exams, [], "draft hidden from students");
    assert.equal((await manager.client.post(`/api/v1/exams/${examId}/publish`, {})).status, 200);
    const seen = await student.client.get(`/api/v1/exams/${examId}?view=author`);
    assert.equal(seen.status, 200);
    assert.ok(!JSON.stringify(seen.data).includes("correctOptionIds"));
    assert.ok(!JSON.stringify(seen.data).includes("secret"));

    // Viewer cannot attempt; student attempts + submits own only.
    assert.equal((await viewer.client.post(`/api/v1/exams/${examId}/attempts`, {})).status, 403);
    const attempt = await student.client.post(`/api/v1/exams/${examId}/attempts`,
      { studentId: student2.accountId });
    assert.equal(attempt.status, 201, JSON.stringify(attempt.json));
    assert.equal(attempt.data.studentId, student.accountId);
    const attemptId = attempt.data.id;
    assert.equal((await student2.client.get(`/api/v1/exams/attempts/${attemptId}`)).status, 404);
    const submitted = await student.client.post(
      `/api/v1/exams/attempts/${attemptId}/submit`, {
        answers: [
          { questionId: "m1", selectedOptionIds: ["a"] },
          { questionId: "cq1", partResponses: { ka: "because" } },
        ], idempotencyKey: "edu1-submit",
      });
    assert.equal(submitted.status, 200, JSON.stringify(submitted.json));
    assert.equal(submitted.data.result.total, null, "pending CQ is not a final total");
    assert.equal((await student.client.get(
      `/api/v1/exams/attempts/${attemptId}/result`)).status, 422,
      "result not published yet");
    const marked = await manager.client.post(
      `/api/v1/exams/attempts/${attemptId}/mark-cq`,
      { questionId: "cq1", partScores: { ka: 2 }, markerId: "spoofed" });
    assert.equal(marked.status, 200, JSON.stringify(marked.json));
    assert.equal(marked.data.attempt.cqMarks.cq1.ka.markerId, manager.accountId);
    assert.equal((await manager.client.post(
      `/api/v1/exams/${examId}/publish-results`, {})).status, 200);
    const result = await student.client.get(`/api/v1/exams/attempts/${attemptId}/result`);
    assert.equal(result.data.total, 3);

    // Custom delegatable role: student2 becomes an examiner
    // (author view) but gains no institution manage power.
    const role = await owner.client.post("/api/v1/rbac/custom-roles", {
      code: "examiner", name: "Examiner",
      permissions: ["tenant.exam.read", "tenant.exam.manage"],
    });
    assert.equal(role.status, 201, JSON.stringify(role.json));
    const granted = await owner.client.post("/api/v1/rbac/assignments",
      { userId: student2.accountId, roleCode: "examiner", reason: "marking duty" });
    assert.equal(granted.status, 201, JSON.stringify(granted.json));
    const authorView = await student2.client.get(`/api/v1/exams/${examId}`);
    assert.ok(JSON.stringify(authorView.data).includes("correctOptionIds"),
      "delegated exam.manage opens the author view");
    assert.equal((await student2.client.post("/api/v1/institution/classes",
      { code: "class-12", nameEn: "Class 12" })).status, 403);
  });
});

test("attendance + fees: staff writes, own records, four-eyes money", async () => {
  await withWired({}, async (_app, base) => {
    const { owner, manager, student, student2, tenant } = await makeSchool(base, "edu2", { viewer: false });
    const today = isoDay(0);
    const weekday = new Date(`${today}T00:00:00.000Z`).getUTCDay();

    assert.equal((await student.client.post("/api/v1/attendance/routines", {
      groupId: "class-6a", title: "R", startsOn: isoDay(-7), endsOn: isoDay(7),
    })).status, 403, "student cannot create routines");
    const routine = await manager.client.post("/api/v1/attendance/routines", {
      groupId: "class-6a", title: "Term routine",
      startsOn: isoDay(-7), endsOn: isoDay(7), scopeId: "victim",
    });
    assert.equal(routine.status, 201, JSON.stringify(routine.json));
    assert.equal(routine.data.scopeId, tenant.id);
    const slot = await manager.client.post(
      `/api/v1/attendance/routines/${routine.data.id}/slots`, {
        weekday, startMinute: 540, endMinute: 600,
        title: "Math", teacherId: manager.accountId,
      });
    assert.equal(slot.status, 201, JSON.stringify(slot.json));
    assert.equal((await manager.client.post(
      `/api/v1/attendance/routines/${routine.data.id}/publish`, {})).status, 200);
    // Roster add is owner/admin (manage), not manager.
    assert.equal((await manager.client.post("/api/v1/attendance/members", {
      groupId: "class-6a", personId: student.accountId, joinedOn: isoDay(-7),
    })).status, 403);
    for (const person of [student, student2]) {
      const added = await owner.client.post("/api/v1/attendance/members", {
        groupId: "class-6a", personId: person.accountId, joinedOn: isoDay(-7),
      });
      assert.equal(added.status, 201, JSON.stringify(added.json));
    }
    const session = await manager.client.post(
      `/api/v1/attendance/slots/${slot.data.id}/sessions`, { date: today });
    assert.equal(session.status, 201, JSON.stringify(session.json));
    const sessionId = session.data.id;
    assert.equal((await student.client.post(
      `/api/v1/attendance/sessions/${sessionId}/mark`,
      { personId: student2.accountId, status: "absent" })).status, 403);
    const marked = await manager.client.post(
      `/api/v1/attendance/sessions/${sessionId}/mark`,
      { personId: student.accountId, status: "present" });
    assert.equal(marked.status, 200, JSON.stringify(marked.json));
    const records = await student.client.get(
      `/api/v1/attendance/sessions/${sessionId}/records`);
    assert.deepEqual(records.data.records.map((r) => r.personId), [student.accountId]);

    // Leave: student requests, manager cannot decide, owner can.
    const leave = await student.client.post("/api/v1/attendance/leave", {
      type: "sick", startsOn: isoDay(1), endsOn: isoDay(1), reason: "fever",
    });
    assert.equal(leave.status, 201, JSON.stringify(leave.json));
    assert.equal((await manager.client.post(
      `/api/v1/attendance/leave/${leave.data.id}/decide`,
      { decision: "approved" })).status, 403);
    const decided = await owner.client.post(
      `/api/v1/attendance/leave/${leave.data.id}/decide`, { decision: "approved" });
    assert.equal(decided.status, 200, JSON.stringify(decided.json));
    assert.equal(decided.data.status, "approved");

    // Fees: owner plan, manager (accountant) invoices + collects,
    // four-eyes verification by owner, payer own-only reads.
    const plan = await owner.client.post("/api/v1/fees/plans", {
      name: "Monthly", currency: "BDT",
      items: [{ code: "tuition", label: "Tuition", amountMinor: 50000 }],
      idempotencyKey: "edu2-plan",
    });
    assert.equal(plan.status, 201, JSON.stringify(plan.json));
    assert.equal((await manager.client.post("/api/v1/fees/plans", {
      name: "Nope", currency: "BDT",
      items: [{ code: "x", label: "X", amountMinor: 1 }],
      idempotencyKey: "edu2-plan-2",
    })).status, 403, "plans are owner/admin");
    const invoice = await manager.client.post("/api/v1/fees/invoices", {
      payerAccountId: student.accountId, feePlanId: plan.data.id,
      periodLabel: "current", dueDate: isoDay(14), idempotencyKey: "edu2-inv",
    });
    assert.equal(invoice.status, 201, JSON.stringify(invoice.json));
    assert.equal((await manager.client.post(
      `/api/v1/fees/invoices/${invoice.data.id}/issue`, {})).status, 200);
    assert.equal((await student.client.get(
      `/api/v1/fees/invoices/${invoice.data.id}`)).status, 200);
    assert.equal((await student2.client.get(
      `/api/v1/fees/invoices/${invoice.data.id}`)).status, 404);
    assert.equal((await student.client.get("/api/v1/fees/summary")).status, 403);
    const recorded = await manager.client.post(
      `/api/v1/fees/invoices/${invoice.data.id}/collections`, {
        method: "cash", amountMinor: 50000, reference: "cash-1",
        idempotencyKey: "edu2-col",
      });
    assert.equal(recorded.status, 201, JSON.stringify(recorded.json));
    assert.equal(recorded.data.invoice.status, "issued", "recording never pays");
    const selfVerify = await manager.client.post(
      `/api/v1/fees/collections/${recorded.data.id}/verify`, {});
    assert.equal(selfVerify.status, 403);
    assert.equal(selfVerify.error.code, "FOUR_EYES_REQUIRED");
    const verified = await owner.client.post(
      `/api/v1/fees/collections/${recorded.data.id}/verify`, {});
    assert.equal(verified.status, 200, JSON.stringify(verified.json));
    assert.equal(verified.data.invoice.status, "paid");
    const receipt = await student.client.get(
      `/api/v1/fees/collections/${recorded.data.id}/receipt`);
    assert.equal(receipt.status, 200);
    assert.ok(receipt.data.receiptNumber.startsWith("RCPT-"));
    // Gateway collection with no verifier configured: honest 503.
    const invoice2 = await manager.client.post("/api/v1/fees/invoices", {
      payerAccountId: student.accountId, feePlanId: plan.data.id,
      periodLabel: "next", dueDate: isoDay(44), idempotencyKey: "edu2-inv-2",
    });
    await manager.client.post(`/api/v1/fees/invoices/${invoice2.data.id}/issue`, {});
    const gateway = await manager.client.post(
      `/api/v1/fees/invoices/${invoice2.data.id}/collections`, {
        method: "gateway", amountMinor: 50000, reference: "gw-1",
        idempotencyKey: "edu2-col-gw",
      });
    assert.equal(gateway.status, 503);
    assert.equal(gateway.error.code, "PROVIDER_NOT_CONFIGURED");
  });
});

test("admission: applicant own-only, staff review, cross-tenant 404", async () => {
  await withWired({}, async (_app, base) => {
    const { owner, manager, tenant } = await makeSchool(base, "edu3x", { students: 0, viewer: false });
    const applicant = await makeUser(base, "edu3_applicant");
    const applicant2 = await makeUser(base, "edu3_applicant2");
    const otherOwner = await makeUser(base, "edu3_other_owner");
    const otherTenant = await makeTenant(otherOwner.client, "edu3x-other");

    assert.equal((await manager.client.post("/api/v1/admission/cycles", {
      title: "Nope", capacity: 10,
    })).status, 403, "cycles are owner/admin");
    const cycle = await owner.client.post("/api/v1/admission/cycles", {
      title: "Class 6 Admission", program: "Class 6", capacity: 1,
      reviewerIds: [manager.accountId],
      requiredDocuments: [{ key: "transcript", label: "Transcript" }],
      institutionId: otherTenant.id,
    });
    assert.equal(cycle.status, 201, JSON.stringify(cycle.json));
    assert.equal(cycle.data.institutionId, tenant.id, "body institutionId ignored");
    const cycleId = cycle.data.id;
    // Draft cycle invisible to applicants.
    assert.equal((await applicant.client.get(
      `/api/v1/admission/cycles/${cycleId}`)).status, 404);
    assert.equal((await owner.client.post(
      `/api/v1/admission/cycles/${cycleId}/open`, {})).status, 200);
    const catalog = await applicant.client.get(
      `/api/v1/admission/cycles?institutionId=${tenant.id}`);
    assert.equal(catalog.data.cycles.length, 1);
    assert.ok(!JSON.stringify(catalog.data).includes("reviewerIds"));

    const app = await applicant.client.post(
      `/api/v1/admission/cycles/${cycleId}/applications`,
      { fullName: "Ayesha", applicantId: applicant2.accountId });
    assert.equal(app.status, 201, JSON.stringify(app.json));
    assert.equal(app.data.applicantId, applicant.accountId);
    const appId = app.data.id;
    assert.equal((await applicant2.client.get(
      `/api/v1/admission/applications/${appId}`)).status, 404);
    assert.equal((await applicant.client.post(
      `/api/v1/admission/applications/${appId}/documents/transcript`,
      { fileRef: "file-1" })).status, 200);
    assert.equal((await applicant.client.post(
      `/api/v1/admission/applications/${appId}/submit`, {})).status, 200);

    // Another tenant's owner holds review in THEIR tenant only.
    assert.equal((await otherOwner.client.get(
      `/api/v1/admission/cycles/${cycleId}/applications`)).status, 404);
    assert.equal((await otherOwner.client.post(
      `/api/v1/admission/applications/${appId}/approve`, {})).status, 404);
    // Applicant cannot review themselves (no review gate).
    assert.equal((await applicant.client.post(
      `/api/v1/admission/applications/${appId}/approve`, {})).status, 403);

    assert.equal((await manager.client.post(
      `/api/v1/admission/applications/${appId}/start-review`, {})).status, 200);
    assert.equal((await manager.client.post(
      `/api/v1/admission/applications/${appId}/documents/transcript/verify`,
      {})).status, 200);
    const offered = await manager.client.post(
      `/api/v1/admission/applications/${appId}/approve`, {});
    assert.equal(offered.status, 200, JSON.stringify(offered.json));
    assert.equal(offered.data.status, "offered");
    assert.equal((await applicant.client.post(
      `/api/v1/admission/applications/${appId}/accept-offer`, {})).status, 200);
    const enrolled = await applicant.client.post(
      `/api/v1/admission/applications/${appId}/enrol`, {});
    assert.equal(enrolled.status, 200, JSON.stringify(enrolled.json));
    assert.equal(enrolled.data.status, "enrolled");
    const summary = await manager.client.get(
      `/api/v1/admission/cycles/${cycleId}/summary`);
    assert.equal(summary.status, 200);
    assert.equal(summary.data.byStatus.enrolled, 1);
  });
});
