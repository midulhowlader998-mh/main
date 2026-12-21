// Class API surface (step 213). Pure handler; shared wiring/OpenAPI
// are the Coordinator's — not claimed live until wired. Actor and
// tenant come from the host session argument, never body/query: any
// role/tenantId/status in the payload is dropped before the service.
import { errorBody } from "./errors.js";
import { screenForClasses } from "./screen.js";

export const CLASS_ROUTES = Object.freeze([
  "POST /api/academic/classes",
  "GET /api/academic/classes",
  "GET /api/academic/classes/{id}",
  "PATCH /api/academic/classes/{id}",
  "POST /api/academic/classes/reorder",
  "POST /api/academic/classes/{id}/deactivate",
  "POST /api/academic/classes/{id}/reactivate",
  "POST /api/academic/classes/{id}/members",
  "GET /api/academic/classes/{id}/members",
  "POST /api/academic/classes/{id}/members/{membershipId}/end",
  "GET /api/academic/classes/{id}/audit",
  "POST /api/academic/class-levels",
  "GET /api/academic/class-levels",
]);

const ID = "([A-Za-z0-9][A-Za-z0-9._-]{0,127})";
const CLASS_PATH = new RegExp(`^/api/academic/classes/${ID}$`);
const ACTION_PATH = new RegExp(
  `^/api/academic/classes/${ID}/(deactivate|reactivate|members|audit)$`);
const END_PATH = new RegExp(
  `^/api/academic/classes/${ID}/members/${ID}/end$`);

// Whitelists: unknown fields (status, tenantId, role, ordinal…) drop.
const pick = (body, fields) => Object.fromEntries(
  fields.filter((f) => body?.[f] !== undefined).map((f) => [f, body[f]]));
const CREATE_FIELDS = ["institutionId", "institutionType", "kind",
  "academicYear", "code", "nameBn", "nameEn", "capacity",
  "homeroomTeacherId", "levelId", "idempotencyKey"];
const UPDATE_FIELDS = ["code", "kind", "institutionType", "academicYear",
  "nameBn", "nameEn", "capacity", "homeroomTeacherId", "levelId",
  "expectedVersion"];

export function createClassRoutes(service) {
  return async function handle({ method, path, actor, tenantId,
    query = {}, body = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const classMatch = clean.match(CLASS_PATH);
    const actionMatch = clean.match(ACTION_PATH);
    const endMatch = clean.match(END_PATH);
    const known = clean === "/api/academic/classes" ||
      clean === "/api/academic/classes/reorder" ||
      clean === "/api/academic/class-levels" ||
      Boolean(classMatch || actionMatch || endMatch);
    try {
      if (method === "POST" && clean === "/api/academic/classes") {
        const data = service.createClass(
          { tenantId, actor, ...pick(body, CREATE_FIELDS) });
        return { status: data.duplicate ? 200 : 201, body: { data } };
      }
      if (method === "GET" && clean === "/api/academic/classes") {
        const data = service.listClasses({ tenantId, actor,
          institutionId: query.institutionId,
          academicYear: query.academicYear === undefined ? undefined
            : Number(query.academicYear),
          status: query.status, kind: query.kind, query: query.q,
          limit: query.limit === undefined ? undefined : Number(query.limit),
          offset: query.offset === undefined ? undefined
            : Number(query.offset) });
        return { status: 200, body: { data,
          screen: screenForClasses(data.items, locale) } };
      }
      if (method === "POST" && clean === "/api/academic/classes/reorder") {
        const data = service.reorderClasses({ tenantId, actor,
          ...pick(body, ["institutionId", "academicYear", "orderedIds"]) });
        return { status: 200, body: { data } };
      }
      if (method === "POST" && clean === "/api/academic/class-levels") {
        const data = service.createLevel({ tenantId, actor,
          ...pick(body, ["institutionId", "code", "nameBn", "nameEn",
            "ordinal"]) });
        return { status: 201, body: { data } };
      }
      if (method === "GET" && clean === "/api/academic/class-levels") {
        const data = service.listLevels({ tenantId, actor,
          institutionId: query.institutionId });
        return { status: 200, body: { data } };
      }
      if (method === "GET" && classMatch) {
        const data = service.getClass(
          { tenantId, actor, classId: classMatch[1] });
        return { status: 200, body: { data,
          screen: screenForClasses([data], locale) } };
      }
      if (method === "PATCH" && classMatch) {
        const data = service.updateClass({ tenantId, actor,
          classId: classMatch[1], ...pick(body, UPDATE_FIELDS) });
        return { status: 200, body: { data } };
      }
      if (method === "POST" && actionMatch?.[2] === "deactivate") {
        const data = service.deactivateClass({ tenantId, actor,
          classId: actionMatch[1],
          ...pick(body, ["reason", "acknowledgeMembers"]) });
        return { status: 200, body: { data } };
      }
      if (method === "POST" && actionMatch?.[2] === "reactivate") {
        const data = service.reactivateClass(
          { tenantId, actor, classId: actionMatch[1] });
        return { status: 200, body: { data } };
      }
      if (method === "POST" && actionMatch?.[2] === "members") {
        const data = service.addMember({ tenantId, actor,
          classId: actionMatch[1], ...pick(body, ["accountId", "role"]) });
        return { status: data.duplicate ? 200 : 201, body: { data } };
      }
      if (method === "GET" && actionMatch?.[2] === "members") {
        const data = service.listMembers({ tenantId, actor,
          classId: actionMatch[1],
          includeEnded: query.includeEnded === "true" });
        return { status: 200, body: { data } };
      }
      if (method === "GET" && actionMatch?.[2] === "audit") {
        const data = service.auditForClass(
          { tenantId, actor, classId: actionMatch[1] });
        return { status: 200, body: { data } };
      }
      if (method === "POST" && endMatch) {
        const data = service.endMember({ tenantId, actor,
          classId: endMatch[1], membershipId: endMatch[2],
          ...pick(body, ["reason"]) });
        return { status: 200, body: { data } };
      }
      return { status: known ? 405 : 404,
        body: errorBody(known ? "METHOD_NOT_ALLOWED" : "NOT_FOUND") };
    } catch (e) {
      const code = e?.code ?? "NOT_FOUND";
      return { status: e?.status ?? 404, body: errorBody(code) };
    }
  };
}
