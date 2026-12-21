// Routine API surface (step 238). Pure handler; shared wiring/OpenAPI
// are the Coordinator's — not claimed live until wired. Actor and
// tenant come from the host session argument, never body/query: any
// role/tenantId/status in the payload is dropped before the service.
import { errorBody } from "./errors.js";
import { screenForRoutine, screenForRoutines } from "./screen.js";

export const ROUTINE_ROUTES = Object.freeze([
  "POST /api/academic/routines",
  "GET /api/academic/routines",
  "GET /api/academic/routines/{id}",
  "PATCH /api/academic/routines/{id}",
  "POST /api/academic/routines/{id}/slots",
  "PATCH /api/academic/routines/{id}/slots/{slotId}",
  "DELETE /api/academic/routines/{id}/slots/{slotId}",
  "POST /api/academic/routines/{id}/check-conflicts",
  "POST /api/academic/routines/{id}/publish",
  "POST /api/academic/routines/{id}/revise",
  "POST /api/academic/routines/{id}/revert",
  "POST /api/academic/routines/{id}/slots/{slotId}/substitute",
  "POST /api/academic/routines/{id}/substitutions/{subId}/cancel",
  "GET /api/academic/routines/{id}/versions",
  "GET /api/academic/routines/{id}/audit",
  "GET /api/academic/routines/{id}/notifications",
]);

const ID = "([A-Za-z0-9][A-Za-z0-9._-]{0,127})";
const ROUTINE_PATH = new RegExp(`^/api/academic/routines/${ID}$`);
const ACTION_PATH = new RegExp(
  `^/api/academic/routines/${ID}/(slots|check-conflicts|publish|revise|` +
  `revert|versions|audit|notifications)$`);
const SLOT_PATH = new RegExp(
  `^/api/academic/routines/${ID}/slots/${ID}$`);
const SUB_PATH = new RegExp(
  `^/api/academic/routines/${ID}/slots/${ID}/substitute$`);
const CANCEL_PATH = new RegExp(
  `^/api/academic/routines/${ID}/substitutions/${ID}/cancel$`);

// Whitelists: unknown fields (status, tenantId, role, version…) drop.
const pick = (body, fields) => Object.fromEntries(
  fields.filter((f) => body?.[f] !== undefined).map((f) => [f, body[f]]));
const SLOT_FIELDS = ["kind", "classId", "sectionId", "subjectId",
  "subjectNameBn", "subjectNameEn", "teacherId", "mode", "roomId",
  "roomLabel", "onlineRoomId", "onlineUrl", "dayOfWeek",
  "periodOrdinal", "startTime", "endTime", "expectedVersion"];

export function createRoutineRoutes(service) {
  return async function handle({ method, path, actor, tenantId,
    query = {}, body = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const routineMatch = clean.match(ROUTINE_PATH);
    const actionMatch = clean.match(ACTION_PATH);
    const slotMatch = clean.match(SLOT_PATH);
    const subMatch = clean.match(SUB_PATH);
    const cancelMatch = clean.match(CANCEL_PATH);
    const known = clean === "/api/academic/routines" ||
      Boolean(routineMatch || actionMatch || slotMatch || subMatch ||
        cancelMatch);
    try {
      if (method === "POST" && clean === "/api/academic/routines") {
        const data = service.createRoutine({ tenantId, actor,
          ...pick(body, ["institutionId", "academicYear", "nameBn",
            "nameEn", "idempotencyKey"]) });
        return { status: data.duplicate ? 200 : 201, body: { data } };
      }
      if (method === "GET" && clean === "/api/academic/routines") {
        const data = service.listRoutines({ tenantId, actor,
          institutionId: query.institutionId,
          academicYear: query.academicYear === undefined ? undefined
            : Number(query.academicYear),
          status: query.status,
          limit: query.limit === undefined ? undefined : Number(query.limit),
          offset: query.offset === undefined ? undefined
            : Number(query.offset) });
        return { status: 200, body: { data,
          screen: screenForRoutines(data.items, locale) } };
      }
      if (method === "GET" && routineMatch) {
        const data = service.getRoutine(
          { tenantId, actor, routineId: routineMatch[1] });
        return { status: 200, body: { data,
          screen: screenForRoutine(data, locale) } };
      }
      if (method === "PATCH" && routineMatch) {
        const data = service.updateRoutine({ tenantId, actor,
          routineId: routineMatch[1],
          ...pick(body, ["nameBn", "nameEn", "expectedVersion"]) });
        return { status: 200, body: { data } };
      }
      if (method === "POST" && actionMatch?.[2] === "slots") {
        const data = service.addSlot({ tenantId, actor,
          routineId: actionMatch[1],
          ...pick(body, [...SLOT_FIELDS, "idempotencyKey"]) });
        return { status: data.duplicate ? 200 : 201, body: { data } };
      }
      if (method === "PATCH" && slotMatch) {
        const data = service.updateSlot({ tenantId, actor,
          routineId: slotMatch[1], slotId: slotMatch[2],
          ...pick(body, SLOT_FIELDS) });
        return { status: 200, body: { data } };
      }
      if (method === "DELETE" && slotMatch) {
        const data = service.removeSlot({ tenantId, actor,
          routineId: slotMatch[1], slotId: slotMatch[2],
          expectedVersion: body?.expectedVersion });
        return { status: 200, body: { data } };
      }
      if (method === "POST" && actionMatch?.[2] === "check-conflicts") {
        const data = service.checkConflicts(
          { tenantId, actor, routineId: actionMatch[1] });
        return { status: 200, body: { data } };
      }
      if (method === "POST" && actionMatch?.[2] === "publish") {
        const data = service.publishRoutine({ tenantId, actor,
          routineId: actionMatch[1],
          ...pick(body, ["expectedVersion"]) });
        return { status: 200, body: { data } };
      }
      if (method === "POST" && actionMatch?.[2] === "revise") {
        const data = service.reviseRoutine({ tenantId, actor,
          routineId: actionMatch[1],
          ...pick(body, ["expectedVersion"]) });
        return { status: 200, body: { data } };
      }
      if (method === "POST" && actionMatch?.[2] === "revert") {
        const data = service.revertRoutine({ tenantId, actor,
          routineId: actionMatch[1],
          ...pick(body, ["version", "expectedVersion"]) });
        return { status: 200, body: { data } };
      }
      if (method === "POST" && subMatch) {
        const data = service.addSubstitution({ tenantId, actor,
          routineId: subMatch[1], slotId: subMatch[2],
          ...pick(body, ["date", "substituteTeacherId", "reason"]) });
        return { status: data.duplicate ? 200 : 201, body: { data } };
      }
      if (method === "POST" && cancelMatch) {
        const data = service.cancelSubstitution({ tenantId, actor,
          routineId: cancelMatch[1], substitutionId: cancelMatch[2] });
        return { status: 200, body: { data } };
      }
      if (method === "GET" && actionMatch?.[2] === "versions") {
        const data = service.listVersions(
          { tenantId, actor, routineId: actionMatch[1] });
        return { status: 200, body: { data } };
      }
      if (method === "GET" && actionMatch?.[2] === "audit") {
        const data = service.auditForRoutine(
          { tenantId, actor, routineId: actionMatch[1] });
        return { status: 200, body: { data } };
      }
      if (method === "GET" && actionMatch?.[2] === "notifications") {
        const data = service.listNotifications(
          { tenantId, actor, routineId: actionMatch[1] });
        return { status: 200, body: { data } };
      }
      return { status: known ? 405 : 404,
        body: errorBody(known ? "METHOD_NOT_ALLOWED" : "NOT_FOUND") };
    } catch (e) {
      const code = e?.code ?? "NOT_FOUND";
      return { status: e?.status ?? 404, body: errorBody(code, e?.extra) };
    }
  };
}
