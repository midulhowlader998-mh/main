/**
 * HTTP route table for the attendance module (Wave 12 Dev2).
 *
 * Shape matches the server registry: [{ method, path, permission,
 * handler(ctx) -> { status, body } }]. ctx.accountId / ctx.tenantId /
 * ctx.tenantRole / ctx.permissions come only from the verified
 * session + tenant membership + RBAC effective permissions (the
 * wiring layer overwrites tenantRole/permissions per request); body
 * fields naming a scope/actor/isAdmin are never read — handlers
 * allowlist what they forward, force scopeId to the session-bound
 * tenant and actorId to ctx.accountId, and derive isAdmin from
 * owner/admin membership (tenant.attendance.manage). Target ids in
 * the body (personId, teacherId) name other people, never the
 * caller, and the service re-checks who may act on them.
 *
 * Scope isolation: the service stores routines/sessions/leave by id
 * across scopes, so every by-id route first proves the record's
 * scopeId is the bound tenant — another tenant's record is the same
 * 404 as a missing one, for reads and writes alike.
 *
 * Permissions (RBAC catalog):
 *  - tenant.attendance.read   viewer+ : routines/sessions/summaries,
 *    own records/leave only (staff see everyone's).
 *  - tenant.attendance.self   member+ : self check-in, own leave
 *    request/cancel, ending own roster membership.
 *  - tenant.attendance.write  manager+ (delegatable teacher role):
 *    routines/slots/sessions, marking, roster list.
 *  - tenant.attendance.manage owner/admin: roster add, reopen
 *    session, decide leave (service also refuses self-approval).
 * The global audit log and kill-switch are not routed.
 */
import { AttendanceError, fail } from "./errors.js";

const STATUS_BY_CODE = {
  VALIDATION_FAILED: 400, ACTOR_REQUIRED: 400, REASON_REQUIRED: 400,
  UNKNOWN_FLAG: 400, DATE_OUT_OF_RANGE: 400, WEEKDAY_MISMATCH: 400,
  LEAVE_REQUIRED: 400, CORRECTION_REASON_REQUIRED: 400,
  FORBIDDEN: 403, MARKER_NOT_AUTHORIZED: 403, SELF_APPROVAL_FORBIDDEN: 403,
  ROUTINE_NOT_FOUND: 404, SLOT_NOT_FOUND: 404, SESSION_NOT_FOUND: 404,
  MEMBER_NOT_FOUND: 404, LEAVE_NOT_FOUND: 404, NOT_IN_ROSTER: 404,
  ROUTINE_CONFLICT: 409, MEMBER_OVERLAP: 409, LEAVE_OVERLAP: 409,
  SESSION_EXISTS: 409, ALREADY_MARKED: 409,
  INVALID_STATE: 422, ROUTINE_NOT_DRAFT: 422, ROUTINE_NOT_PUBLISHED: 422,
  ROUTINE_EMPTY: 422, SESSION_CLOSED: 422, FUTURE_SESSION: 422,
  CHECKIN_DATE_MISMATCH: 422, LEAVE_NOT_APPROVED: 422,
  MODULE_DISABLED: 503,
};

const BN_BY_STATUS = {
  400: "তথ্য ঠিকভাবে দেওয়া হয়নি",
  403: "এই কাজের অনুমতি আপনার নেই",
  404: "খুঁজে পাওয়া যায়নি",
  409: "একই তথ্য আগেই আছে বা অবস্থা বদলে গেছে",
  422: "বর্তমান অবস্থায় এই কাজ করা যাবে না",
  503: "এই সেবা সাময়িকভাবে বন্ধ আছে",
};

/** Translate an AttendanceError into the server error shape. */
export function attendanceHttpError(err) {
  if (err instanceof AttendanceError) {
    const status = STATUS_BY_CODE[err.code] ?? 400;
    const out = new Error(err.message);
    out.status = status;
    out.code = err.code;
    out.messageBn = BN_BY_STATUS[status] ?? BN_BY_STATUS[400];
    if (err.details !== undefined) out.details = err.details;
    return out;
  }
  return err;
}

const pick = (obj, keys) => {
  const out = {};
  for (const k of keys) if (obj && obj[k] !== undefined) out[k] = obj[k];
  return out;
};

export function createAttendanceRoutes(svc) {
  const wrap = (status, fn) => async (ctx) => {
    try {
      return { status, body: await fn(ctx) };
    } catch (err) {
      throw attendanceHttpError(err);
    }
  };
  const isAdmin = (ctx) =>
    ["owner", "admin"].includes(ctx.tenantRole) ||
    (ctx.permissions ?? []).includes("tenant.attendance.manage");
  const isStaff = (ctx) =>
    isAdmin(ctx) || ctx.tenantRole === "manager" ||
    (ctx.permissions ?? []).includes("tenant.attendance.write");
  const actor = (ctx) => ({ actorId: ctx.accountId, isAdmin: isAdmin(ctx) });

  // By-id scope proof: another tenant's record = missing record.
  const scoped = (ctx, record, code, what) => {
    if (!record || record.scopeId !== ctx.tenantId) fail(code, `${what} not found`);
    return record;
  };
  const routine = (ctx, id) => scoped(ctx, svc.getRoutine(id), "ROUTINE_NOT_FOUND", "routine");
  const session = (ctx, id) => scoped(ctx, svc.getSession(id), "SESSION_NOT_FOUND", "session");
  const leave = (ctx, id) => scoped(ctx, svc.getLeave(id), "LEAVE_NOT_FOUND", "leave");
  const slotRoutine = (ctx, slotId) => {
    const slot = svc.getSlot(slotId);
    routine(ctx, slot.routineId); // 404s when the slot is another tenant's
    return slot;
  };
  const selfOrStaff = (ctx, personId) => {
    if (personId !== ctx.accountId && !isStaff(ctx)) {
      fail("FORBIDDEN", "only the person themselves or attendance staff may view this");
    }
  };

  return [
    // ---- routines & slots ----
    { method: "POST", path: "/api/v1/attendance/routines", permission: "tenant.attendance.write",
      handler: wrap(201, (ctx) => svc.createRoutine({
        actorId: ctx.accountId, scopeId: ctx.tenantId,
        ...pick(ctx.body, ["groupId", "title", "startsOn", "endsOn"]),
      })) },
    { method: "GET", path: "/api/v1/attendance/routines", permission: "tenant.attendance.read",
      handler: wrap(200, (ctx) => ({ routines: svc.listRoutines({
        scopeId: ctx.tenantId,
        groupId: ctx.query?.groupId || undefined,
        status: ctx.query?.status || undefined,
      }) })) },
    { method: "GET", path: "/api/v1/attendance/routines/:id", permission: "tenant.attendance.read",
      handler: wrap(200, (ctx) => routine(ctx, ctx.params.id)) },
    { method: "POST", path: "/api/v1/attendance/routines/:id/slots",
      permission: "tenant.attendance.write",
      handler: wrap(201, (ctx) => {
        routine(ctx, ctx.params.id);
        return svc.addSlot(ctx.params.id, {
          ...actor(ctx),
          ...pick(ctx.body, ["weekday", "startMinute", "endMinute", "title", "teacherId", "room"]),
        });
      }) },
    { method: "GET", path: "/api/v1/attendance/routines/:id/slots",
      permission: "tenant.attendance.read",
      handler: wrap(200, (ctx) => {
        routine(ctx, ctx.params.id);
        return { slots: svc.listSlots(ctx.params.id) };
      }) },
    { method: "DELETE", path: "/api/v1/attendance/slots/:slotId",
      permission: "tenant.attendance.write",
      handler: wrap(200, (ctx) => {
        slotRoutine(ctx, ctx.params.slotId);
        return svc.removeSlot(ctx.params.slotId, actor(ctx));
      }) },
    { method: "POST", path: "/api/v1/attendance/routines/:id/publish",
      permission: "tenant.attendance.write",
      handler: wrap(200, (ctx) => {
        routine(ctx, ctx.params.id);
        return svc.publishRoutine(ctx.params.id, actor(ctx));
      }) },
    { method: "POST", path: "/api/v1/attendance/routines/:id/archive",
      permission: "tenant.attendance.write",
      handler: wrap(200, (ctx) => {
        routine(ctx, ctx.params.id);
        return svc.archiveRoutine(ctx.params.id, actor(ctx));
      }) },

    // ---- roster ----
    { method: "POST", path: "/api/v1/attendance/members", permission: "tenant.attendance.manage",
      handler: wrap(201, (ctx) => svc.addMember({
        ...actor(ctx), scopeId: ctx.tenantId,
        ...pick(ctx.body, ["groupId", "personId", "joinedOn", "leftOn"]),
      })) },
    { method: "GET", path: "/api/v1/attendance/members", permission: "tenant.attendance.write",
      handler: wrap(200, (ctx) => ({ members: svc.listMembers({
        scopeId: ctx.tenantId, groupId: ctx.query?.groupId,
        onDate: ctx.query?.onDate || null,
      }) })) },
    { method: "DELETE", path: "/api/v1/attendance/members/:id", permission: "tenant.attendance.self",
      handler: wrap(200, (ctx) => {
        scoped(ctx, svc.getMember(ctx.params.id), "MEMBER_NOT_FOUND", "membership");
        return svc.endMembership(ctx.params.id,
          { ...actor(ctx), ...pick(ctx.body, ["leftOn"]) });
      }) },

    // ---- sessions ----
    { method: "POST", path: "/api/v1/attendance/slots/:slotId/sessions",
      permission: "tenant.attendance.write",
      handler: wrap(201, (ctx) => {
        slotRoutine(ctx, ctx.params.slotId);
        return svc.createSessionFromSlot(ctx.params.slotId,
          { ...actor(ctx), ...pick(ctx.body, ["date"]) });
      }) },
    { method: "POST", path: "/api/v1/attendance/sessions", permission: "tenant.attendance.write",
      handler: wrap(201, (ctx) => svc.createAdHocSession({
        ...actor(ctx), scopeId: ctx.tenantId,
        ...pick(ctx.body, ["groupId", "date", "title", "teacherId", "startMinute", "endMinute"]),
      })) },
    { method: "GET", path: "/api/v1/attendance/sessions", permission: "tenant.attendance.read",
      handler: wrap(200, (ctx) => ({ sessions: svc.listSessions({
        scopeId: ctx.tenantId,
        groupId: ctx.query?.groupId || undefined,
        from: ctx.query?.from || null, to: ctx.query?.to || null,
      }) })) },
    { method: "GET", path: "/api/v1/attendance/sessions/:id", permission: "tenant.attendance.read",
      handler: wrap(200, (ctx) => session(ctx, ctx.params.id)) },
    { method: "POST", path: "/api/v1/attendance/sessions/:id/persons",
      permission: "tenant.attendance.write",
      handler: wrap(200, (ctx) => {
        session(ctx, ctx.params.id);
        return svc.addPersonToSession(ctx.params.id,
          { ...actor(ctx), ...pick(ctx.body, ["personId", "reason"]) });
      }) },
    { method: "POST", path: "/api/v1/attendance/sessions/:id/close",
      permission: "tenant.attendance.write",
      handler: wrap(200, (ctx) => {
        session(ctx, ctx.params.id);
        return svc.closeSession(ctx.params.id, actor(ctx));
      }) },
    { method: "POST", path: "/api/v1/attendance/sessions/:id/reopen",
      permission: "tenant.attendance.manage",
      handler: wrap(200, (ctx) => {
        session(ctx, ctx.params.id);
        return svc.reopenSession(ctx.params.id,
          { ...actor(ctx), ...pick(ctx.body, ["reason"]) });
      }) },

    // ---- marking ----
    { method: "POST", path: "/api/v1/attendance/sessions/:id/mark",
      permission: "tenant.attendance.write",
      handler: wrap(200, (ctx) => {
        session(ctx, ctx.params.id);
        return svc.mark(ctx.params.id, {
          ...actor(ctx),
          ...pick(ctx.body, ["personId", "status", "leaveId", "note", "correctionReason"]),
        });
      }) },
    { method: "POST", path: "/api/v1/attendance/sessions/:id/check-in",
      permission: "tenant.attendance.self",
      handler: wrap(200, (ctx) => {
        session(ctx, ctx.params.id);
        return svc.selfCheckIn(ctx.params.id, { actorId: ctx.accountId });
      }) },
    { method: "POST", path: "/api/v1/attendance/sessions/:id/mark-unmarked-absent",
      permission: "tenant.attendance.write",
      handler: wrap(200, (ctx) => {
        session(ctx, ctx.params.id);
        return svc.markUnmarkedAbsent(ctx.params.id,
          { ...actor(ctx), ...pick(ctx.body, ["reason"]) });
      }) },
    { method: "POST", path: "/api/v1/attendance/sessions/:id/apply-approved-leave",
      permission: "tenant.attendance.write",
      handler: wrap(200, (ctx) => {
        session(ctx, ctx.params.id);
        return svc.applyApprovedLeave(ctx.params.id, actor(ctx));
      }) },
    { method: "GET", path: "/api/v1/attendance/sessions/:id/records",
      permission: "tenant.attendance.read",
      handler: wrap(200, (ctx) => {
        session(ctx, ctx.params.id);
        const records = svc.listRecords(ctx.params.id);
        // Non-staff see only their own record, never the class list.
        return { records: isStaff(ctx)
          ? records : records.filter((r) => r.personId === ctx.accountId) };
      }) },
    { method: "GET", path: "/api/v1/attendance/sessions/:id/summary",
      permission: "tenant.attendance.read",
      handler: wrap(200, (ctx) => {
        session(ctx, ctx.params.id);
        return svc.sessionSummary(ctx.params.id);
      }) },
    { method: "GET", path: "/api/v1/attendance/people/:personId/summary",
      permission: "tenant.attendance.read",
      handler: wrap(200, (ctx) => {
        selfOrStaff(ctx, ctx.params.personId);
        return svc.personSummary({
          scopeId: ctx.tenantId, personId: ctx.params.personId,
          from: ctx.query?.from, to: ctx.query?.to,
        });
      }) },

    // ---- leave ----
    { method: "POST", path: "/api/v1/attendance/leave", permission: "tenant.attendance.self",
      handler: wrap(201, (ctx) => svc.requestLeave({
        ...actor(ctx), scopeId: ctx.tenantId,
        ...pick(ctx.body, ["personId", "type", "startsOn", "endsOn", "reason"]),
      })) },
    { method: "GET", path: "/api/v1/attendance/leave", permission: "tenant.attendance.read",
      handler: wrap(200, (ctx) => ({ leave: svc.listLeave({
        scopeId: ctx.tenantId,
        // Non-staff are forced to their own leave, whatever they ask.
        personId: isStaff(ctx) ? (ctx.query?.personId || null) : ctx.accountId,
        status: ctx.query?.status || null,
      }) })) },
    { method: "GET", path: "/api/v1/attendance/leave/:id", permission: "tenant.attendance.read",
      handler: wrap(200, (ctx) => {
        const record = leave(ctx, ctx.params.id);
        if (!isStaff(ctx) && record.personId !== ctx.accountId &&
            record.requestedBy !== ctx.accountId) {
          fail("LEAVE_NOT_FOUND", "leave not found");
        }
        return record;
      }) },
    { method: "POST", path: "/api/v1/attendance/leave/:id/decide",
      permission: "tenant.attendance.manage",
      handler: wrap(200, (ctx) => {
        leave(ctx, ctx.params.id);
        return svc.decideLeave(ctx.params.id,
          { ...actor(ctx), ...pick(ctx.body, ["decision", "note"]) });
      }) },
    { method: "POST", path: "/api/v1/attendance/leave/:id/cancel",
      permission: "tenant.attendance.self",
      handler: wrap(200, (ctx) => {
        leave(ctx, ctx.params.id);
        return svc.cancelLeave(ctx.params.id,
          { ...actor(ctx), ...pick(ctx.body, ["reason"]) });
      }) },
    { method: "GET", path: "/api/v1/attendance/people/:personId/leave-summary",
      permission: "tenant.attendance.read",
      handler: wrap(200, (ctx) => {
        selfOrStaff(ctx, ctx.params.personId);
        return svc.leaveSummary({
          scopeId: ctx.tenantId, personId: ctx.params.personId,
          from: ctx.query?.from, to: ctx.query?.to,
        });
      }) },
  ];
}
