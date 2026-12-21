// Institution-exam API surface (step 263). Pure handler; shared
// wiring/OpenAPI are the Coordinator's — not claimed live until wired.
// Actor and tenant come from the host session argument, never
// body/query: any role/tenantId/status in the payload is dropped by
// the field whitelists before the service sees it.
import { errorBody, InstitutionExamError } from "./errors.js";
import { screenForExam, screenForExams } from "./screen.js";

export const INSTITUTION_EXAM_ROUTES = Object.freeze([
  "POST /api/institution-exams",
  "GET /api/institution-exams",
  "GET /api/institution-exams/{id}",
  "PATCH /api/institution-exams/{id}",
  "POST /api/institution-exams/{id}/transition",
  "POST /api/institution-exams/{id}/subjects",
  "PATCH /api/institution-exams/{id}/subjects/{subjectRowId}",
  "DELETE /api/institution-exams/{id}/subjects/{subjectRowId}",
  "POST /api/institution-exams/{id}/candidates",
  "DELETE /api/institution-exams/{id}/candidates/{candidateId}",
  "POST /api/institution-exams/{id}/marks",
  "GET /api/institution-exams/{id}/mark-history",
  "GET /api/institution-exams/{id}/audit",
  "GET /api/institution-exams/{id}/screen",
]);

const ID = "([A-Za-z0-9][A-Za-z0-9._-]{0,127})";
const EXAM_PATH = new RegExp(`^/api/institution-exams/${ID}$`);
const ACTION_PATH = new RegExp(
  `^/api/institution-exams/${ID}/(transition|subjects|candidates|marks|mark-history|audit|screen)$`);
const SUBJECT_PATH = new RegExp(`^/api/institution-exams/${ID}/subjects/${ID}$`);
const CANDIDATE_PATH = new RegExp(`^/api/institution-exams/${ID}/candidates/${ID}$`);

const pick = (body, fields) => Object.fromEntries(
  fields.filter((f) => body?.[f] !== undefined).map((f) => [f, body[f]]));

export function createInstitutionExamRoutes(service) {
  return async function handle({ method, path, actor, query = {}, body = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const examMatch = clean.match(EXAM_PATH);
    const actionMatch = clean.match(ACTION_PATH);
    const subjectMatch = clean.match(SUBJECT_PATH);
    const candidateMatch = clean.match(CANDIDATE_PATH);
    const known = clean === "/api/institution-exams" ||
      Boolean(examMatch || actionMatch || subjectMatch || candidateMatch);
    try {
      if (method === "POST" && clean === "/api/institution-exams") {
        const data = service.createExam(actor, pick(body,
          ["institutionId", "institutionType", "classId", "academicYear",
           "nameBn", "nameEn", "examType", "startsOn", "endsOn", "idempotencyKey"]));
        return { status: data.duplicate ? 200 : 201, body: { data } };
      }
      if (method === "GET" && clean === "/api/institution-exams") {
        const data = service.listExams(actor, pick(query, ["institutionId", "classId", "status"]));
        if (query.format === "screen")
          return { status: 200, body: { html: screenForExams(data, locale) } };
        return { status: 200, body: { data } };
      }
      if (examMatch && method === "GET")
        return { status: 200, body: { data: service.getExam(actor, examMatch[1]) } };
      if (examMatch && method === "PATCH")
        return { status: 200, body: { data: service.updateExam(actor, examMatch[1],
          pick(body, ["nameBn", "nameEn", "examType", "startsOn", "endsOn", "expectedVersion"])) } };
      if (actionMatch && method === "POST" && actionMatch[2] === "transition")
        return { status: 200, body: { data: service.transition(actor, actionMatch[1],
          pick(body, ["to", "expectedVersion"])) } };
      if (actionMatch && method === "POST" && actionMatch[2] === "subjects")
        return { status: 201, body: { data: service.addSubject(actor, actionMatch[1],
          pick(body, ["subjectId", "nameBn", "nameEn", "fullMarks", "passMarks",
            "examDate", "evaluatorTeacherId", "questionPaperRef"])) } };
      if (subjectMatch && method === "PATCH")
        return { status: 200, body: { data: service.updateSubject(actor, subjectMatch[1], subjectMatch[2],
          pick(body, ["nameBn", "nameEn", "fullMarks", "passMarks", "examDate",
            "evaluatorTeacherId", "questionPaperRef"])) } };
      if (subjectMatch && method === "DELETE")
        return { status: 200, body: { data: service.removeSubject(actor, subjectMatch[1], subjectMatch[2]) } };
      if (actionMatch && method === "POST" && actionMatch[2] === "candidates") {
        const data = service.addCandidate(actor, actionMatch[1],
          pick(body, ["studentId", "roll", "idempotencyKey"]));
        return { status: data.duplicate ? 200 : 201, body: { data } };
      }
      if (candidateMatch && method === "DELETE")
        return { status: 200, body: { data: service.removeCandidate(actor, candidateMatch[1], candidateMatch[2]) } };
      if (actionMatch && method === "POST" && actionMatch[2] === "marks") {
        const entries = Array.isArray(body?.entries)
          ? body.entries.map((e) => pick(e, ["candidateId", "subjectId", "score", "absent", "reason"]))
          : body?.entries;
        const data = service.submitMarks(actor, actionMatch[1],
          { entries, idempotencyKey: body?.idempotencyKey });
        return { status: data.duplicate ? 200 : 201, body: { data } };
      }
      if (actionMatch && method === "GET" && actionMatch[2] === "mark-history")
        return { status: 200, body: { data: service.markHistory(actor, actionMatch[1]) } };
      if (actionMatch && method === "GET" && actionMatch[2] === "audit")
        return { status: 200, body: { data: service.auditTrail(actor, actionMatch[1]) } };
      if (actionMatch && method === "GET" && actionMatch[2] === "screen")
        return { status: 200, body: { html: screenForExam(service.getExam(actor, actionMatch[1]), locale) } };
      if (known) return { status: 405, body: errorBody("METHOD_NOT_ALLOWED") };
      return { status: 404, body: errorBody("NOT_FOUND") };
    } catch (e) {
      if (e instanceof InstitutionExamError)
        return { status: e.status, body: errorBody(e.code, e.extra) };
      throw e;
    }
  };
}
