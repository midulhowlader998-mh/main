// Subject API surface (step 223). Pure handler; shared wiring/OpenAPI
// are the Coordinator's — not claimed live until wired. Actor and
// tenant come from the host session argument, never body/query: any
// role/tenantId/status in the payload is dropped before the service.
import { errorBody } from "./errors.js";
import { screenForSubjects } from "./screen.js";

export const SUBJECT_ROUTES = Object.freeze([
  "POST /api/academic/subjects",
  "GET /api/academic/subjects",
  "GET /api/academic/subjects/{id}",
  "PATCH /api/academic/subjects/{id}",
  "POST /api/academic/subjects/reorder",
  "POST /api/academic/subjects/{id}/deactivate",
  "POST /api/academic/subjects/{id}/reactivate",
  "GET /api/academic/subjects/{id}/audit",
  "POST /api/academic/class-subjects",
  "GET /api/academic/class-subjects",
  "GET /api/academic/class-subjects/{id}",
  "PATCH /api/academic/class-subjects/{id}",
  "POST /api/academic/class-subjects/reorder",
  "POST /api/academic/class-subjects/{id}/deactivate",
  "POST /api/academic/class-subjects/{id}/reactivate",
  "POST /api/academic/class-subjects/{id}/teachers",
  "GET /api/academic/class-subjects/{id}/teachers",
  "POST /api/academic/class-subjects/{id}/teachers/{assignmentId}/end",
  "POST /api/academic/class-subjects/{id}/choices",
  "GET /api/academic/class-subjects/{id}/choices",
  "POST /api/academic/class-subjects/{id}/choices/{choiceId}/drop",
  "GET /api/academic/teacher-subjects",
  "GET /api/academic/student-subjects",
]);

const ID = "([A-Za-z0-9][A-Za-z0-9._-]{0,127})";
const SUBJECT_PATH = new RegExp(`^/api/academic/subjects/${ID}$`);
const SUBJECT_ACTION = new RegExp(
  `^/api/academic/subjects/${ID}/(deactivate|reactivate|audit)$`);
const LINK_PATH = new RegExp(`^/api/academic/class-subjects/${ID}$`);
const LINK_ACTION = new RegExp(
  `^/api/academic/class-subjects/${ID}/(deactivate|reactivate|teachers|choices)$`);
const SUB_END = new RegExp(
  `^/api/academic/class-subjects/${ID}/(teachers|choices)/${ID}/(end|drop)$`);

// Whitelists: unknown fields (status, tenantId, role, ordinal…) drop.
const pick = (body, fields) => Object.fromEntries(
  fields.filter((f) => body?.[f] !== undefined).map((f) => [f, body[f]]));
const CREATE_FIELDS = ["institutionId", "institutionType", "category",
  "code", "nameBn", "nameEn", "idempotencyKey"];
const UPDATE_FIELDS = ["code", "nameBn", "nameEn", "category",
  "expectedVersion"];
const LINK_FIELDS = ["subjectId", "classId", "nature", "choiceGroup",
  "creditHours", "marksStructure", "idempotencyKey"];
const LINK_UPDATE_FIELDS = ["classId", "subjectId", "nature",
  "choiceGroup", "creditHours", "marksStructure", "expectedVersion"];

export function createSubjectRoutes(service) {
  return async function handle({ method, path, actor, tenantId,
    query = {}, body = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const subjectMatch = clean.match(SUBJECT_PATH);
    const subjectAction = clean.match(SUBJECT_ACTION);
    const linkMatch = clean.match(LINK_PATH);
    const linkAction = clean.match(LINK_ACTION);
    const subEnd = clean.match(SUB_END);
    const known = [
      "/api/academic/subjects", "/api/academic/subjects/reorder",
      "/api/academic/class-subjects", "/api/academic/class-subjects/reorder",
      "/api/academic/teacher-subjects", "/api/academic/student-subjects",
    ].includes(clean) ||
      Boolean(subjectMatch || subjectAction || linkMatch || linkAction ||
        subEnd);
    try {
      if (method === "POST" && clean === "/api/academic/subjects") {
        const data = service.createSubject(
          { tenantId, actor, ...pick(body, CREATE_FIELDS) });
        return { status: data.duplicate ? 200 : 201, body: { data } };
      }
      if (method === "GET" && clean === "/api/academic/subjects") {
        const data = service.listSubjects({ tenantId, actor,
          institutionId: query.institutionId, status: query.status,
          category: query.category, query: query.q,
          limit: query.limit === undefined ? undefined : Number(query.limit),
          offset: query.offset === undefined ? undefined
            : Number(query.offset) });
        return { status: 200, body: { data,
          screen: screenForSubjects(data.items, locale) } };
      }
      if (method === "POST" && clean === "/api/academic/subjects/reorder") {
        const data = service.reorderSubjects({ tenantId, actor,
          ...pick(body, ["institutionId", "orderedIds"]) });
        return { status: 200, body: { data } };
      }
      if (method === "GET" && subjectMatch) {
        const data = service.getSubject(
          { tenantId, actor, subjectId: subjectMatch[1] });
        return { status: 200, body: { data,
          screen: screenForSubjects([data], locale) } };
      }
      if (method === "PATCH" && subjectMatch) {
        const data = service.updateSubject({ tenantId, actor,
          subjectId: subjectMatch[1], ...pick(body, UPDATE_FIELDS) });
        return { status: 200, body: { data } };
      }
      if (method === "POST" && subjectAction?.[2] === "deactivate") {
        const data = service.deactivateSubject({ tenantId, actor,
          subjectId: subjectAction[1],
          ...pick(body, ["reason", "acknowledgeUse"]) });
        return { status: 200, body: { data } };
      }
      if (method === "POST" && subjectAction?.[2] === "reactivate") {
        const data = service.reactivateSubject(
          { tenantId, actor, subjectId: subjectAction[1] });
        return { status: 200, body: { data } };
      }
      if (method === "GET" && subjectAction?.[2] === "audit") {
        const data = service.auditForSubject(
          { tenantId, actor, subjectId: subjectAction[1] });
        return { status: 200, body: { data } };
      }
      if (method === "POST" && clean === "/api/academic/class-subjects") {
        const data = service.linkClassSubject(
          { tenantId, actor, ...pick(body, LINK_FIELDS) });
        return { status: data.duplicate ? 200 : 201, body: { data } };
      }
      if (method === "GET" && clean === "/api/academic/class-subjects") {
        const data = service.listClassSubjects({ tenantId, actor,
          classId: query.classId, nature: query.nature,
          status: query.status });
        return { status: 200, body: { data,
          screen: screenForSubjects(data.items, locale) } };
      }
      if (method === "POST" &&
          clean === "/api/academic/class-subjects/reorder") {
        const data = service.reorderClassSubjects({ tenantId, actor,
          ...pick(body, ["classId", "orderedIds"]) });
        return { status: 200, body: { data } };
      }
      if (method === "GET" && linkMatch) {
        const data = service.getClassSubject(
          { tenantId, actor, classSubjectId: linkMatch[1] });
        return { status: 200, body: { data,
          screen: screenForSubjects([data], locale) } };
      }
      if (method === "PATCH" && linkMatch) {
        const data = service.updateClassSubject({ tenantId, actor,
          classSubjectId: linkMatch[1],
          ...pick(body, LINK_UPDATE_FIELDS) });
        return { status: 200, body: { data } };
      }
      if (method === "POST" && linkAction?.[2] === "deactivate") {
        const data = service.unlinkClassSubject({ tenantId, actor,
          classSubjectId: linkAction[1],
          ...pick(body, ["reason", "acknowledgeUse"]) });
        return { status: 200, body: { data } };
      }
      if (method === "POST" && linkAction?.[2] === "reactivate") {
        const data = service.reactivateClassSubject(
          { tenantId, actor, classSubjectId: linkAction[1] });
        return { status: 200, body: { data } };
      }
      if (method === "POST" && linkAction?.[2] === "teachers") {
        const data = service.assignTeacher({ tenantId, actor,
          classSubjectId: linkAction[1], ...pick(body, ["teacherId"]) });
        return { status: data.duplicate ? 200 : 201, body: { data } };
      }
      if (method === "GET" && linkAction?.[2] === "teachers") {
        const data = service.listSubjectTeachers({ tenantId, actor,
          classSubjectId: linkAction[1],
          includeEnded: query.includeEnded === "true" });
        return { status: 200, body: { data } };
      }
      if (method === "POST" && linkAction?.[2] === "choices") {
        const data = service.chooseOptional({ tenantId, actor,
          classSubjectId: linkAction[1], ...pick(body, ["studentId"]) });
        return { status: data.duplicate ? 200 : 201, body: { data } };
      }
      if (method === "GET" && linkAction?.[2] === "choices") {
        const data = service.listChoices({ tenantId, actor,
          classSubjectId: linkAction[1],
          includeEnded: query.includeEnded === "true" });
        return { status: 200, body: { data } };
      }
      if (method === "POST" && subEnd?.[2] === "teachers" &&
          subEnd?.[4] === "end") {
        const data = service.endTeacherAssignment({ tenantId, actor,
          classSubjectId: subEnd[1], assignmentId: subEnd[3],
          ...pick(body, ["reason"]) });
        return { status: 200, body: { data } };
      }
      if (method === "POST" && subEnd?.[2] === "choices" &&
          subEnd?.[4] === "drop") {
        const data = service.dropChoice({ tenantId, actor,
          classSubjectId: subEnd[1], choiceId: subEnd[3],
          ...pick(body, ["reason"]) });
        return { status: 200, body: { data } };
      }
      if (method === "GET" && clean === "/api/academic/teacher-subjects") {
        const data = service.teacherSubjects({ tenantId, actor,
          teacherId: query.teacherId });
        return { status: 200, body: { data,
          screen: screenForSubjects(data.items, locale) } };
      }
      if (method === "GET" && clean === "/api/academic/student-subjects") {
        const data = service.studentSubjects({ tenantId, actor,
          classId: query.classId, studentId: query.studentId });
        return { status: 200, body: { data,
          screen: screenForSubjects(data.items, locale) } };
      }
      return { status: known ? 405 : 404,
        body: errorBody(known ? "METHOD_NOT_ALLOWED" : "NOT_FOUND") };
    } catch (e) {
      const code = e?.code ?? "NOT_FOUND";
      return { status: e?.status ?? 404, body: errorBody(code) };
    }
  };
}
