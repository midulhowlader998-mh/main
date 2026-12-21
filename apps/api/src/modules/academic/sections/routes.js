// Section API surface (step 218). Pure handler; shared wiring/OpenAPI
// are the Coordinator's — not claimed live until wired. Actor and
// tenant come from the host session argument, never body/query: any
// role/tenantId/status/childIds in the payload is dropped before the
// service.
import { errorBody } from "./errors.js";
import { screenForSections } from "./screen.js";

export const SECTION_ROUTES = Object.freeze([
  "POST /api/academic/sections",
  "GET /api/academic/sections",
  "GET /api/academic/sections/{id}",
  "PATCH /api/academic/sections/{id}",
  "POST /api/academic/sections/reorder",
  "POST /api/academic/sections/allocate",
  "POST /api/academic/sections/{id}/deactivate",
  "POST /api/academic/sections/{id}/reactivate",
  "POST /api/academic/sections/{id}/members",
  "GET /api/academic/sections/{id}/members",
  "POST /api/academic/sections/{id}/members/{membershipId}/end",
  "POST /api/academic/sections/{id}/members/{membershipId}/move",
  "POST /api/academic/sections/{id}/teachers",
  "GET /api/academic/sections/{id}/teachers",
  "POST /api/academic/sections/{id}/teachers/{teacherId}/end",
  "GET /api/academic/sections/{id}/audit",
]);

const ID = "([A-Za-z0-9][A-Za-z0-9._-]{0,127})";
const SECTION_PATH = new RegExp(`^/api/academic/sections/${ID}$`);
const ACTION_PATH = new RegExp(
  `^/api/academic/sections/${ID}/(deactivate|reactivate|members|teachers|audit)$`);
const MEMBER_PATH = new RegExp(
  `^/api/academic/sections/${ID}/members/${ID}/(end|move)$`);
const TEACHER_END_PATH = new RegExp(
  `^/api/academic/sections/${ID}/teachers/${ID}/end$`);

// Whitelists: unknown fields (status, tenantId, role, ordinal…) drop.
const pick = (body, fields) => Object.fromEntries(
  fields.filter((f) => body?.[f] !== undefined).map((f) => [f, body[f]]));
const CREATE_FIELDS = ["institutionId", "classId", "code", "nameBn",
  "nameEn", "capacity", "idempotencyKey"];
const UPDATE_FIELDS = ["code", "nameBn", "nameEn", "capacity",
  "expectedVersion"];

export function createSectionRoutes(service) {
  return async function handle({ method, path, actor, tenantId,
    query = {}, body = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const sectionMatch = clean.match(SECTION_PATH);
    const actionMatch = clean.match(ACTION_PATH);
    const memberMatch = clean.match(MEMBER_PATH);
    const teacherEndMatch = clean.match(TEACHER_END_PATH);
    const known = clean === "/api/academic/sections" ||
      clean === "/api/academic/sections/reorder" ||
      clean === "/api/academic/sections/allocate" ||
      Boolean(sectionMatch || actionMatch || memberMatch ||
        teacherEndMatch);
    try {
      if (method === "POST" && clean === "/api/academic/sections") {
        const data = service.createSection(
          { tenantId, actor, ...pick(body, CREATE_FIELDS) });
        return { status: data.duplicate ? 200 : 201, body: { data } };
      }
      if (method === "GET" && clean === "/api/academic/sections") {
        const data = service.listSections({ tenantId, actor,
          classId: query.classId, status: query.status, query: query.q,
          limit: query.limit === undefined ? undefined : Number(query.limit),
          offset: query.offset === undefined ? undefined
            : Number(query.offset) });
        return { status: 200, body: { data,
          screen: screenForSections(data.items, locale) } };
      }
      if (method === "POST" && clean === "/api/academic/sections/reorder") {
        const data = service.reorderSections({ tenantId, actor,
          ...pick(body, ["classId", "orderedIds"]) });
        return { status: 200, body: { data } };
      }
      if (method === "POST" && clean === "/api/academic/sections/allocate") {
        const data = service.allocateStudents({ tenantId, actor,
          ...pick(body, ["classId", "studentIds", "policy", "minors"]) });
        return { status: 201, body: { data } };
      }
      if (method === "GET" && sectionMatch) {
        const data = service.getSection(
          { tenantId, actor, sectionId: sectionMatch[1] });
        return { status: 200, body: { data,
          screen: screenForSections([data], locale) } };
      }
      if (method === "PATCH" && sectionMatch) {
        const data = service.updateSection({ tenantId, actor,
          sectionId: sectionMatch[1], ...pick(body, UPDATE_FIELDS) });
        return { status: 200, body: { data } };
      }
      if (method === "POST" && actionMatch?.[2] === "deactivate") {
        const data = service.deactivateSection({ tenantId, actor,
          sectionId: actionMatch[1],
          ...pick(body, ["reason", "acknowledgeMembers"]) });
        return { status: 200, body: { data } };
      }
      if (method === "POST" && actionMatch?.[2] === "reactivate") {
        const data = service.reactivateSection(
          { tenantId, actor, sectionId: actionMatch[1] });
        return { status: 200, body: { data } };
      }
      if (method === "POST" && actionMatch?.[2] === "members") {
        const data = service.addMember({ tenantId, actor,
          sectionId: actionMatch[1],
          ...pick(body, ["accountId", "isMinor"]) });
        return { status: data.duplicate ? 200 : 201, body: { data } };
      }
      if (method === "GET" && actionMatch?.[2] === "members") {
        const data = service.listMembers({ tenantId, actor,
          sectionId: actionMatch[1],
          includeEnded: query.includeEnded === "true" });
        return { status: 200, body: { data } };
      }
      if (method === "POST" && actionMatch?.[2] === "teachers") {
        const data = service.assignTeacher({ tenantId, actor,
          sectionId: actionMatch[1], ...pick(body, ["accountId", "role"]) });
        return { status: data.duplicate ? 200 : 201, body: { data } };
      }
      if (method === "GET" && actionMatch?.[2] === "teachers") {
        const data = service.listTeachers({ tenantId, actor,
          sectionId: actionMatch[1],
          includeEnded: query.includeEnded === "true" });
        return { status: 200, body: { data } };
      }
      if (method === "GET" && actionMatch?.[2] === "audit") {
        const data = service.auditForSection(
          { tenantId, actor, sectionId: actionMatch[1] });
        return { status: 200, body: { data } };
      }
      if (method === "POST" && memberMatch?.[3] === "end") {
        const data = service.endMember({ tenantId, actor,
          sectionId: memberMatch[1], membershipId: memberMatch[2],
          ...pick(body, ["reason"]) });
        return { status: 200, body: { data } };
      }
      if (method === "POST" && memberMatch?.[3] === "move") {
        const data = service.moveMember({ tenantId, actor,
          sectionId: memberMatch[1], membershipId: memberMatch[2],
          ...pick(body, ["targetSectionId", "reason", "idempotencyKey"]) });
        return { status: data.duplicate ? 200 : 201, body: { data } };
      }
      if (method === "POST" && teacherEndMatch) {
        const data = service.endTeacher({ tenantId, actor,
          sectionId: teacherEndMatch[1], teacherId: teacherEndMatch[2] });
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
