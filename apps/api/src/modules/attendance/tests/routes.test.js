/**
 * Wave 12 Dev2: attendance HTTP routes — dotted gates declared,
 * scope forced to the bound tenant (cross-tenant ids are 404),
 * actor/isAdmin derived from membership, own-record scoping for
 * non-staff, leave self-approval refused. Gate enforcement itself
 * is proven over real HTTP in server/tests/education-wiring.test.js.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { AttendanceService, createAttendanceRoutes } from "../index.js";

function setup() {
  const svc = new AttendanceService({ now: () => "2026-12-20T10:00:00.000Z" });
  return { svc, routes: createAttendanceRoutes(svc) };
}
function handler(routes, method, pattern) {
  const route = routes.find((r) => r.method === method && r.path === pattern);
  assert.ok(route, `${method} ${pattern} exists`);
  return route;
}
const ctx = (over = {}) => ({
  accountId: "admin-1", tenantId: "tenant-1", tenantRole: "admin",
  permissions: ["tenant.attendance.read", "tenant.attendance.self",
    "tenant.attendance.write", "tenant.attendance.manage"],
  params: {}, query: {}, body: {}, headers: {}, ...over,
});
const teacher = (over = {}) => ctx({
  accountId: "teacher-1", tenantRole: "manager",
  permissions: ["tenant.attendance.read", "tenant.attendance.self",
    "tenant.attendance.write"], ...over,
});
const student = (id = "student-1", over = {}) => ctx({
  accountId: id, tenantRole: "member",
  permissions: ["tenant.attendance.read", "tenant.attendance.self"], ...over,
});

async function sessionWithRoster(routes) {
  const routine = await handler(routes, "POST", "/api/v1/attendance/routines")
    .handler(teacher({ body: {
      groupId: "class-6a", title: "Term routine",
      startsOn: "2026-12-01", endsOn: "2026-12-31",
      scopeId: "victim-tenant", actorId: "spoofed",
    } }));
  assert.equal(routine.body.scopeId, "tenant-1", "body scopeId ignored");
  assert.equal(routine.body.createdBy, "teacher-1", "body actorId ignored");
  const slot = await handler(routes, "POST", "/api/v1/attendance/routines/:id/slots")
    .handler(teacher({ params: { id: routine.body.id }, body: {
      weekday: 0, startMinute: 540, endMinute: 600,
      title: "Math", teacherId: "teacher-1",
    } }));
  await handler(routes, "POST", "/api/v1/attendance/routines/:id/publish")
    .handler(teacher({ params: { id: routine.body.id } }));
  for (const personId of ["student-1", "student-2"]) {
    await handler(routes, "POST", "/api/v1/attendance/members")
      .handler(ctx({ body: { groupId: "class-6a", personId, joinedOn: "2026-12-01" } }));
  }
  const session = await handler(routes, "POST", "/api/v1/attendance/slots/:slotId/sessions")
    .handler(teacher({ params: { slotId: slot.body.id }, body: { date: "2026-12-20" } }));
  return { routineId: routine.body.id, slotId: slot.body.id, sessionId: session.body.id };
}

test("route table: 31 routes, only attendance read/self/write/manage gates", () => {
  const { routes } = setup();
  assert.equal(routes.length, 31);
  for (const r of routes) {
    assert.match(r.permission, /^tenant\.attendance\.(read|self|write|manage)$/,
      `${r.method} ${r.path}`);
  }
});

test("marking, self check-in and own-record scoping", async () => {
  const { routes } = setup();
  const { sessionId } = await sessionWithRoster(routes);
  const marked = await handler(routes, "POST", "/api/v1/attendance/sessions/:id/mark")
    .handler(teacher({ params: { id: sessionId },
      body: { personId: "student-1", status: "present", isAdmin: true } }));
  assert.equal(marked.body.markedBy, "teacher-1");
  const checkedIn = await handler(routes, "POST", "/api/v1/attendance/sessions/:id/check-in")
    .handler(student("student-2", { params: { id: sessionId }, body: { actorId: "student-1" } }));
  assert.equal(checkedIn.body.personId, "student-2", "check-in is always self");
  assert.equal(checkedIn.body.source, "self_checkin");

  const ownRecords = await handler(routes, "GET", "/api/v1/attendance/sessions/:id/records")
    .handler(student("student-1", { params: { id: sessionId } }));
  assert.deepEqual(ownRecords.body.records.map((r) => r.personId), ["student-1"],
    "non-staff never see the class record list");
  const staffRecords = await handler(routes, "GET", "/api/v1/attendance/sessions/:id/records")
    .handler(teacher({ params: { id: sessionId } }));
  assert.equal(staffRecords.body.records.length, 2);

  await assert.rejects(
    handler(routes, "GET", "/api/v1/attendance/people/:personId/summary")
      .handler(student("student-1", {
        params: { personId: "student-2" }, query: { from: "2026-12-01", to: "2026-12-31" },
      })),
    (err) => err.code === "FORBIDDEN" && err.status === 403);
});

test("cross-tenant ids are 404 for reads and writes", async () => {
  const { routes } = setup();
  const { routineId, sessionId } = await sessionWithRoster(routes);
  const other = (over = {}) => ctx({ tenantId: "tenant-2", accountId: "admin-2", ...over });
  await assert.rejects(
    handler(routes, "GET", "/api/v1/attendance/routines/:id")
      .handler(other({ params: { id: routineId } })),
    (err) => err.code === "ROUTINE_NOT_FOUND" && err.status === 404);
  await assert.rejects(
    handler(routes, "POST", "/api/v1/attendance/sessions/:id/mark")
      .handler(other({ params: { id: sessionId },
        body: { personId: "student-1", status: "absent" } })),
    (err) => err.code === "SESSION_NOT_FOUND");
  const list = await handler(routes, "GET", "/api/v1/attendance/routines").handler(other());
  assert.deepEqual(list.body.routines, [], "lists are bound-tenant only");
});

test("leave for someone else needs admin; body isAdmin is ignored", async () => {
  const { routes } = setup();
  await assert.rejects(
    handler(routes, "POST", "/api/v1/attendance/leave")
      .handler(student("student-1", { body: {
        type: "sick", startsOn: "2026-12-21", endsOn: "2026-12-21", reason: "fever",
        personId: "student-2", isAdmin: true,
      } })),
    (err) => err.code === "FORBIDDEN" && err.status === 403);
});

test("leave flow: request, decide, own-list scoping", async () => {
  const { routes } = setup();
  const leave = await handler(routes, "POST", "/api/v1/attendance/leave")
    .handler(student("student-1", { body: {
      type: "sick", startsOn: "2026-12-21", endsOn: "2026-12-21", reason: "fever",
    } }));
  assert.equal(leave.status, 201);
  assert.equal(leave.body.personId, "student-1");

  const ownList = await handler(routes, "GET", "/api/v1/attendance/leave")
    .handler(student("student-2", { query: { personId: "student-1" } }));
  assert.deepEqual(ownList.body.leave, [], "non-staff list is forced to self");

  // The requester cannot decide their own leave even as admin.
  const adminLeave = await handler(routes, "POST", "/api/v1/attendance/leave")
    .handler(ctx({ body: {
      type: "casual", startsOn: "2026-12-22", endsOn: "2026-12-22", reason: "work",
    } }));
  await assert.rejects(
    handler(routes, "POST", "/api/v1/attendance/leave/:id/decide")
      .handler(ctx({ params: { id: adminLeave.body.id }, body: { decision: "approved" } })),
    (err) => err.code === "SELF_APPROVAL_FORBIDDEN");

  const decided = await handler(routes, "POST", "/api/v1/attendance/leave/:id/decide")
    .handler(ctx({ params: { id: leave.body.id }, body: { decision: "approved" } }));
  assert.equal(decided.body.status, "approved");
  assert.equal(decided.body.decidedBy, "admin-1");
});
