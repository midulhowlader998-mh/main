/**
 * Steps 216-240 coordinator merge regression: sections, subjects,
 * teacher invitations, website draft, routine — 88 operations
 * mounted once under academic/institution/site-builder, membership-
 * derived roles, audit + class/subject ports bound to real stores,
 * invitation notifier/institution/account directories honestly
 * unbound by default (fake ports prove wiring only). Real HTTP over
 * createWiredApp, in-memory; live PostgreSQL migration/RLS, a real
 * mail provider and media upload are NOT proven here.
 * Customers 0, revenue 0, pilot 0.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWiredApp } from "../wiring.js";
import {
  SECTION_ROUTE_PERMISSIONS, SUBJECT_ROUTE_PERMISSIONS,
  ROUTINE_ROUTE_PERMISSIONS, TEACHER_INVITATION_ROUTE_PERMISSIONS,
  WEBSITE_DRAFT_ROUTE_PERMISSIONS,
} from "../wiring-steps-0216-0240.js";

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
    password: PW, dateOfBirth: "2000-01-15", termsAccepted: true, termsVersion: "v1",
  });
  assert.equal(reg.status, 202, JSON.stringify(reg.json));
  const login = await client.post("/api/v1/auth/login", {
    email: `${handle}@example.com`, password: PW, dateOfBirth: "2000-01-15", termsAccepted: true, termsVersion: "v1",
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
  ...Object.entries(SECTION_ROUTE_PERMISSIONS),
  ...Object.entries(SUBJECT_ROUTE_PERMISSIONS),
  ...Object.entries(TEACHER_INVITATION_ROUTE_PERMISSIONS),
  ...Object.entries(WEBSITE_DRAFT_ROUTE_PERMISSIONS),
  ...Object.entries(ROUTINE_ROUTE_PERMISSIONS),
].map(([key, permission]) => {
  const [method, path] = key.split(" ");
  return [method, path, permission];
});

test("216-240 routes mounted once with exact gates; anonymous refused except public", async () => {
  assert.equal(Object.keys(SECTION_ROUTE_PERMISSIONS).length, 16);
  assert.equal(Object.keys(SUBJECT_ROUTE_PERMISSIONS).length, 23);
  assert.equal(Object.keys(TEACHER_INVITATION_ROUTE_PERMISSIONS).length, 12);
  assert.equal(Object.keys(WEBSITE_DRAFT_ROUTE_PERMISSIONS).length, 21);
  assert.equal(Object.keys(ROUTINE_ROUTE_PERMISSIONS).length, 16);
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
    // Spot-check the non-obvious gates.
    const gate = (m, p) => list.find(
      (r) => r.method === m && r.path === p).permission;
    assert.equal(gate("POST",
      "/api/v1/academic/class-subjects/:id/choices"),
      "tenant.institution.read"); // student self-choice
    assert.equal(gate("POST",
      "/api/v1/institution/teacher-invitations/:id/accept"),
      "authenticated"); // invitee is not a member yet
    assert.equal(gate("POST",
      "/api/v1/site/website-draft/publish-request/:requestId/approve"),
      "platform.tenant.review");
    assert.equal(gate("GET", "/api/v1/site/public/:tenantId/:institutionId"),
      "public");
    assert.equal(gate("PATCH",
      "/api/v1/site/website-draft/:id/pages/:slug"),
      "tenant.resource.update"); // staff editor
    const summary = app.registry.summary();
    for (const name of ["academic", "institution", "site-builder"])
      assert.ok(summary.wired.includes(name), name);
    for (const phantom of ["sections", "subjects", "routine",
      "teacher-invitations", "website-draft"])
      assert.ok(!summary.wired.includes(phantom), phantom);
    assert.deepEqual(summary.noEntry, []);
    assert.equal(summary.discovered, 49); // +certificate, +safety (266-290) // no new module name
    assert.equal(app.router.size, 3804); // +32 steps 991-1000, +86 steps 966-990, +115 steps 941-965, +120 steps 916-940, +106 steps 891-915, +94 steps 866-890, +98 steps 841-865, +96 steps 816-840, +93 steps 791-815, +69 steps 766-790, +86 steps 741-765, +93 steps 716-740, +104 steps 691-715, +76 steps 666-690, +93 steps 641-665, +69 steps 616-640, +81 steps 591-615, +90 steps 566-590, +97 steps 541-565, +89 steps 516-540, +77 steps 491-515, +87 steps 466-490, +96 steps 441-465, +100 steps 416-440, +88 steps 391-415, +49 steps 366-390, +22 steps 341-365, +34 steps 316-340 // +87 steps 291-315 // +84 steps 266-290 // 1157 + 88
    // No hard-delete except the routine draft-slot removal.
    const deletes = ALL.filter(([m]) => m === "DELETE");
    assert.deepEqual(deletes.map(([, p]) => p),
      ["/api/v1/academic/routines/:id/slots/:slotId"]);

    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const anon = new Client(base);
    for (const [method, path, permission] of ALL) {
      const concrete = path.replace(/:[A-Za-z]+/g, "x");
      const res = await anon.req(method, concrete,
        { body: method === "GET" ? undefined : {} });
      assert.equal(res.status, permission === "public" ? 404 : 401,
        `${method} ${path}: ${res.status}`);
    }
    assert.deepEqual(app.services.sectionWiring.portsBound,
      { audit: true, classLookup: true });
    assert.deepEqual(app.services.subjectWiring.portsBound,
      { audit: true, classDirectory: true,
        enrollmentDirectory: true, guardianDirectory: true });
    assert.deepEqual(app.services.routineWiring.portsBound,
      { audit: true, assignmentChecker: true });
    assert.deepEqual(app.services.teacherInvitationWiring.portsBound,
      { audit: true, notifier: false, institutionDirectory: false,
        subjectDirectory: true, accountDirectory: false });
    assert.deepEqual(app.services.websiteDraftWiring.portsBound,
      { audit: true });
  } finally { await app.close(); }
});

test("216-240 academic chain: class -> section -> subject -> routine, student-scoped", async () => {
  const app = await createWiredApp(
    { loadModuleCode: false, rateLimit: false });
  try {
    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const owner = await makeUser(base, "zeta216owner");
    const tenant = await makeTenant(owner, "zeta216school");
    const student = await makeUser(base, "zeta216student");
    await addMember(owner, tenant, student, "member");
    const teacher = await makeUser(base, "zeta216teacher");

    let res = await owner.client.post("/api/v1/academic/classes", {
      institutionId: tenant.id, institutionType: "school",
      academicYear: 2027, code: "class-6", nameBn: "ষষ্ঠ শ্রেণি",
      nameEn: "Class Six", capacity: 40,
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const classId = res.data.data.id;
    res = await owner.client.post(
      `/api/v1/academic/classes/${classId}/members`,
      { accountId: student.id, role: "student" });
    assert.equal(res.status, 201, JSON.stringify(res.json));

    // Section creation proves the class through the bound lookup:
    // an unknown class is NOT_FOUND, the real class succeeds.
    res = await owner.client.post("/api/v1/academic/sections", {
      institutionId: tenant.id, classId: "no-such-class", code: "a",
      nameBn: "ক শাখা", nameEn: "Section A", capacity: 30,
    });
    assert.equal(res.status, 404, JSON.stringify(res.json));
    res = await owner.client.post("/api/v1/academic/sections", {
      institutionId: tenant.id, classId, code: "a",
      nameBn: "ক শাখা", nameEn: "Section A", capacity: 30,
      status: "inactive", tenantId: "other-tenant",
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "active");
    assert.equal(res.data.data.primaryTeacherId, null); // honest
    const sectionId = res.data.data.id;
    res = await owner.client.post(
      `/api/v1/academic/sections/${sectionId}/members`,
      { accountId: student.id });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    // Student sees own section, never the member list or writes.
    res = await student.client.get(
      `/api/v1/academic/sections?classId=${classId}`);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.items.length, 1);
    assert.equal((await student.client.get(
      `/api/v1/academic/sections/${sectionId}/members`)).status, 403);
    assert.equal((await student.client.post("/api/v1/academic/sections",
      { institutionId: tenant.id, classId, code: "b",
        nameBn: "খ", nameEn: "B" })).status, 403);

    // Subject + class link + teacher assignment (ports bound).
    res = await owner.client.post("/api/v1/academic/subjects", {
      institutionId: tenant.id, institutionType: "school",
      category: "mathematics", code: "math", nameBn: "গণিত",
      nameEn: "Mathematics",
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const subjectId = res.data.data.id;
    res = await owner.client.post("/api/v1/academic/class-subjects", {
      subjectId, classId, nature: "compulsory",
      marksStructure: { fullMarks: 100 },
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const linkId = res.data.data.id;
    res = await owner.client.post(
      `/api/v1/academic/class-subjects/${linkId}/teachers`,
      { teacherId: teacher.id });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    res = await student.client.get(
      `/api/v1/academic/student-subjects?classId=${classId}`);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.total, 1);

    // Routine: assignmentChecker proves teacher-subject-class; a
    // wrong teacher is refused, the assigned one publishes, and
    // the student reads only the published own-section slot.
    res = await owner.client.post("/api/v1/academic/routines", {
      institutionId: tenant.id, academicYear: 2027,
      nameBn: "সাধারণ রুটিন", nameEn: "General routine",
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const routineId = res.data.data.id;
    const slotBody = {
      kind: "lesson", classId, sectionId, subjectId,
      subjectNameBn: "গণিত", subjectNameEn: "Mathematics",
      mode: "physical", roomId: "room-1", roomLabel: "১০১",
      dayOfWeek: 1, periodOrdinal: 1,
      startTime: "09:00", endTime: "09:45",
    };
    res = await owner.client.post(
      `/api/v1/academic/routines/${routineId}/slots`,
      { ...slotBody, teacherId: student.id });
    assert.equal(res.status, 409, JSON.stringify(res.json));
    assert.equal(res.error.code, "ASSIGNMENT_MISMATCH");
    res = await owner.client.post(
      `/api/v1/academic/routines/${routineId}/slots`,
      { ...slotBody, teacherId: teacher.id });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    // Draft invisible to the student; published visible, scoped.
    res = await student.client.get(
      `/api/v1/academic/routines/${routineId}`);
    assert.equal(res.status, 404, JSON.stringify(res.json));
    res = await owner.client.post(
      `/api/v1/academic/routines/${routineId}/publish`, {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await student.client.get(
      `/api/v1/academic/routines/${routineId}`);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.slotCount, 1);
    // Publish notification is a pending intent, never claimed sent.
    res = await owner.client.get(
      `/api/v1/academic/routines/${routineId}/notifications`);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.ok(res.data.data.every((n) => n.status === "pending"));
  } finally { await app.close(); }
});

test("226-235 invitation + website: honest mail, pending verification, ops publish", async () => {
  const app = await createWiredApp(
    { loadModuleCode: false, rateLimit: false });
  try {
    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const owner = await makeUser(base, "zeta226owner");
    const tenant = await makeTenant(owner, "zeta226school");
    const invitee = await makeUser(base, "zeta226teacher");
    const ops = await makeUser(base, "zeta226ops");
    app.services.rbac.bootstrapPlatformSuperAdmin(owner.id,
      { reason: "steps 216-240 merge test" });
    app.services.rbac.assignRole(owner.id,
      { userId: ops.id, roleCode: "platform_ops", reason: "merge test" });

    // Account invitation: no notifier, so delivery is honestly
    // not_sent_no_provider; the invitee (no tenant context) still
    // sees it in mine and accepts into pending_verification.
    let res = await owner.client.post(
      "/api/v1/institution/teacher-invitations", {
        institutionId: tenant.id, institutionType: "school",
        inviteeAccountId: invitee.id, role: "teacher",
        subjectDuties: [], status: "accepted",
      });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "pending");
    assert.equal(res.data.data.deliveryStatus, "not_sent_no_provider");
    assert.ok(!JSON.stringify(res.json).includes("tokenHash"));
    const invitationId = res.data.data.id;
    res = await invitee.client.get(
      "/api/v1/institution/teacher-invitations/mine");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.length, 1);
    res = await invitee.client.post(
      `/api/v1/institution/teacher-invitations/${invitationId}/accept`,
      { role: "owner", status: "active" });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.member.status, "pending_verification");
    assert.equal(res.data.data.member.childDataAccess, false);
    // Email invitation without an account directory: creation is
    // honest not-sent; nobody can accept it over HTTP yet.
    res = await owner.client.post(
      "/api/v1/institution/teacher-invitations", {
        institutionId: tenant.id, institutionType: "school",
        inviteeEmail: "someone@example.com", role: "teacher",
        subjectDuties: [],
      });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.deliveryStatus, "not_sent_no_provider");
    const emailInvitationId = res.data.data.id;
    res = await invitee.client.post(
      `/api/v1/institution/teacher-invitations/${emailInvitationId}/accept`,
      {});
    assert.ok([403, 404].includes(res.status), JSON.stringify(res.json));

    // Website draft: draft is not public; ops approval publishes
    // the snapshot; the owner cannot approve their own request.
    res = await owner.client.post("/api/v1/site/website-draft", {
      institutionId: tenant.id, institutionType: "school",
      facts: { nameBn: "উদাহরণ বিদ্যালয়", nameEn: "Example School",
        email: "office@example.edu.bd", source: "institution-profile" },
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const draftId = res.data.data.id;
    assert.equal((await new Client(base).get(
      `/api/v1/site/public/${tenant.id}/${tenant.id}`)).status, 404);
    res = await owner.client.patch(
      `/api/v1/site/website-draft/${draftId}/pages/home`, {
        bodyBn: "আমাদের বিদ্যালয়ে স্বাগতম।",
        bodyEn: "Welcome to our school.",
      });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await owner.client.post(
      `/api/v1/site/website-draft/${draftId}/publish-request`, {});
    assert.ok([200, 201].includes(res.status), JSON.stringify(res.json));
    const requestId = res.data.data.id;
    assert.equal((await owner.client.post(
      `/api/v1/site/website-draft/publish-request/${requestId}/approve`,
      {})).status, 403);
    res = await ops.client.post(
      `/api/v1/site/website-draft/publish-request/${requestId}/approve`,
      { note: "reviewed" });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await new Client(base).get(
      `/api/v1/site/public/${tenant.id}/${tenant.id}`);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.facts.nameEn, "Example School");
  } finally { await app.close(); }
});

test("216-240 fake ports prove wiring: notifier queued, email invite accepts", async () => {
  const dispatched = [];
  const app = await createWiredApp({
    loadModuleCode: false, rateLimit: false,
    teacherInvitationDeps: {
      notifier: async (msg) => {
        dispatched.push(msg);
        return { outboxId: "outbox-1" };
      },
      accountDirectory: async (accountId) => ({
        email: "zeta240teacher@example.com", emailVerified: true,
        identityVerified: false, accountId,
      }),
    },
  });
  try {
    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const owner = await makeUser(base, "zeta240owner");
    const tenant = await makeTenant(owner, "zeta240school");
    const invitee = await makeUser(base, "zeta240teacher");

    let res = await owner.client.post(
      "/api/v1/institution/teacher-invitations", {
        institutionId: tenant.id, institutionType: "school",
        inviteeEmail: "zeta240teacher@example.com", role: "teacher",
        subjectDuties: [],
      });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    // Queued is the strongest claim; the raw token went only to
    // the notifier, never into the HTTP answer.
    assert.equal(res.data.data.deliveryStatus, "queued");
    assert.equal(dispatched.length, 1);
    assert.ok(dispatched[0].token);
    assert.ok(!JSON.stringify(res.json).includes(dispatched[0].token));
    const invitationId = res.data.data.id;
    res = await invitee.client.get(
      "/api/v1/institution/teacher-invitations/mine");
    assert.equal(res.data.data.length, 1);
    res = await invitee.client.post(
      `/api/v1/institution/teacher-invitations/${invitationId}/accept`,
      { token: dispatched[0].token });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.member.status, "pending_verification");
    // Token is single-use: replay is refused.
    res = await invitee.client.post(
      `/api/v1/institution/teacher-invitations/${invitationId}/accept`,
      { token: dispatched[0].token });
    assert.ok(res.status >= 400, JSON.stringify(res.json));
  } finally { await app.close(); }
});
