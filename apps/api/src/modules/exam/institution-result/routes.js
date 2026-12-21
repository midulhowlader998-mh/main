// Institution-result API surface (step 268). Pure handler; shared
// wiring/OpenAPI are the Coordinator's — not claimed live until wired.
// Actor and tenant come from the host session argument, never
// body/query: any role/tenantId/status in the payload is dropped by
// the field whitelists before the service sees it. Computed fields
// (total/grade/rank/gpa) are not accepted from callers at all.
import { errorBody, InstitutionResultError } from "./errors.js";
import { screenForSheet, screenForSheets } from "./screen.js";

export const INSTITUTION_RESULT_ROUTES = Object.freeze([
  "POST /api/institution-results",
  "GET /api/institution-results",
  "GET /api/institution-results/{id}",
  "POST /api/institution-results/{id}/publish",
  "POST /api/institution-results/{id}/withdraw",
  "POST /api/institution-results/{id}/corrections",
  "POST /api/institution-results/{id}/corrections/{correctionId}/approve",
  "POST /api/institution-results/{id}/corrections/{correctionId}/reject",
  "GET /api/institution-results/{id}/revisions",
  "GET /api/institution-results/{id}/verify",
  "GET /api/institution-results/{id}/audit",
  "GET /api/institution-results/{id}/screen",
]);

const ID = "([A-Za-z0-9][A-Za-z0-9._-]{0,127})";
const SHEET_PATH = new RegExp(`^/api/institution-results/${ID}$`);
const ACTION_PATH = new RegExp(
  `^/api/institution-results/${ID}/(publish|withdraw|corrections|revisions|verify|audit|screen)$`);
const DECIDE_PATH = new RegExp(
  `^/api/institution-results/${ID}/corrections/${ID}/(approve|reject)$`);

const pick = (body, fields) => Object.fromEntries(
  fields.filter((f) => body?.[f] !== undefined).map((f) => [f, body[f]]));
const pickEach = (rows, fields) => Array.isArray(rows)
  ? rows.map((r) => pick(r, fields)) : rows;

export function createInstitutionResultRoutes(service) {
  return async function handle({ method, path, actor, query = {}, body = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const sheetMatch = clean.match(SHEET_PATH);
    const actionMatch = clean.match(ACTION_PATH);
    const decideMatch = clean.match(DECIDE_PATH);
    const known = clean === "/api/institution-results" ||
      Boolean(sheetMatch || actionMatch || decideMatch);
    try {
      if (method === "POST" && clean === "/api/institution-results") {
        const candidates = Array.isArray(body?.candidates)
          ? body.candidates.map((c) => ({
              ...pick(c, ["studentId", "roll"]),
              marks: pickEach(c?.marks, ["subjectId", "score", "absent", "sourceMarkId"]),
            }))
          : body?.candidates;
        const data = service.createSheet(actor, {
          ...pick(body, ["institutionId", "institutionType", "classId",
            "academicYear", "examId", "nameBn", "nameEn", "idempotencyKey"]),
          subjects: pickEach(body?.subjects,
            ["subjectId", "nameBn", "nameEn", "fullMarks", "passMarks"]),
          gradeBands: pickEach(body?.gradeBands,
            ["minPercentage", "grade", "gradePoint"]),
          candidates,
        });
        return { status: data.duplicate ? 200 : 201, body: { data } };
      }
      if (method === "GET" && clean === "/api/institution-results") {
        const data = service.listSheets(actor,
          pick(query, ["institutionId", "classId", "status"]));
        if (query.format === "screen")
          return { status: 200, body: { html: screenForSheets(data, locale) } };
        return { status: 200, body: { data } };
      }
      if (sheetMatch && method === "GET")
        return { status: 200, body: { data: service.getSheet(actor, sheetMatch[1]) } };
      if (actionMatch && method === "POST" && actionMatch[2] === "publish")
        return { status: 200, body: { data: service.publish(actor, actionMatch[1],
          pick(body, ["expectedVersion"])) } };
      if (actionMatch && method === "POST" && actionMatch[2] === "withdraw")
        return { status: 200, body: { data: service.withdraw(actor, actionMatch[1],
          pick(body, ["reason", "expectedVersion"])) } };
      if (actionMatch && method === "POST" && actionMatch[2] === "corrections") {
        const data = service.requestCorrection(actor, actionMatch[1], {
          ...pick(body, ["reason", "expectedVersion", "idempotencyKey"]),
          changes: pickEach(body?.changes,
            ["studentId", "subjectId", "score", "absent"]),
        });
        return { status: data.duplicate ? 200 : 201, body: { data } };
      }
      if (decideMatch && method === "POST")
        return { status: 200, body: { data: service.decideCorrection(
          actor, decideMatch[1], decideMatch[2], decideMatch[3] === "approve") } };
      if (actionMatch && method === "GET" && actionMatch[2] === "revisions")
        return { status: 200, body: { data: service.revisions(actor, actionMatch[1]) } };
      if (actionMatch && method === "GET" && actionMatch[2] === "verify")
        return { status: 200, body: { data: service.verify(actor, actionMatch[1]) } };
      if (actionMatch && method === "GET" && actionMatch[2] === "audit")
        return { status: 200, body: { data: service.auditTrail(actor, actionMatch[1]) } };
      if (actionMatch && method === "GET" && actionMatch[2] === "screen")
        return { status: 200, body: {
          html: screenForSheet(service.getSheet(actor, actionMatch[1]), locale) } };
      if (known) return { status: 405, body: errorBody("METHOD_NOT_ALLOWED") };
      return { status: 404, body: errorBody("NOT_FOUND") };
    } catch (e) {
      if (e instanceof InstitutionResultError)
        return { status: e.status, body: errorBody(e.code, e.extra) };
      throw e;
    }
  };
}
