// Attendance API surface (step 243). Pure handler; shared wiring/
// OpenAPI are the Coordinator's — not claimed live until wired. Actor
// and tenant come from the host session argument, never body/query:
// any role/tenantId/status in the payload is dropped before the
// service. There is deliberately no edit/delete route: changes go
// through corrections that keep history.
import { errorBody } from "./errors.js";
import { screenForReport, screenForSession, screenForSessions }
  from "./screen.js";

export const ATTENDANCE_ROUTES = Object.freeze([
  "POST /api/academic/attendance/sessions",
  "GET /api/academic/attendance/sessions",
  "GET /api/academic/attendance/sessions/{id}",
  "POST /api/academic/attendance/records/{recordId}/corrections",
  "GET /api/academic/attendance/sessions/{id}/corrections",
  "POST /api/academic/attendance/corrections/{id}/decision",
  "GET /api/academic/attendance/report",
  "GET /api/academic/attendance/sessions/{id}/audit",
  "GET /api/academic/attendance/sessions/{id}/notifications",
]);

const ID = "([A-Za-z0-9][A-Za-z0-9._-]{0,127})";
const SESSION_PATH = new RegExp(
  `^/api/academic/attendance/sessions/${ID}$`);
const SESSION_SUB_PATH = new RegExp(
  `^/api/academic/attendance/sessions/${ID}/(corrections|audit|` +
  `notifications)$`);
const RECORD_CORRECTION_PATH = new RegExp(
  `^/api/academic/attendance/records/${ID}/corrections$`);
const DECISION_PATH = new RegExp(
  `^/api/academic/attendance/corrections/${ID}/decision$`);

// Whitelists: unknown fields (status, tenantId, role, force…) drop.
// Entry objects are rebuilt field by field for the same reason.
const pick = (body, fields) => Object.fromEntries(
  fields.filter((f) => body?.[f] !== undefined).map((f) => [f, body[f]]));
const ENTRY_FIELDS = ["personId", "personNameBn", "personNameEn",
  "status", "reason"];
const cleanEntries = (entries) => Array.isArray(entries)
  ? entries.map((e) => pick(e ?? {}, ENTRY_FIELDS)) : entries;

export function createAttendanceRoutes(service) {
  return async function handle({ method, path, actor, tenantId,
    query = {}, body = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const sessionMatch = clean.match(SESSION_PATH);
    const subMatch = clean.match(SESSION_SUB_PATH);
    const recordMatch = clean.match(RECORD_CORRECTION_PATH);
    const decisionMatch = clean.match(DECISION_PATH);
    const known = clean === "/api/academic/attendance/sessions" ||
      clean === "/api/academic/attendance/report" ||
      Boolean(sessionMatch || subMatch || recordMatch || decisionMatch);
    try {
      if (method === "POST" &&
          clean === "/api/academic/attendance/sessions") {
        const data = service.submitSession({ tenantId, actor,
          ...pick(body, ["institutionId", "kind", "classId", "sectionId",
            "date", "periodOrdinal", "idempotencyKey"]),
          entries: cleanEntries(body?.entries) });
        return { status: data.duplicate ? 200 : 201, body: { data,
          screen: screenForSession(data, locale) } };
      }
      if (method === "GET" &&
          clean === "/api/academic/attendance/sessions") {
        const data = service.listSessions({ tenantId, actor,
          institutionId: query.institutionId, kind: query.kind,
          classId: query.classId, sectionId: query.sectionId,
          date: query.date,
          limit: query.limit === undefined ? undefined : Number(query.limit),
          offset: query.offset === undefined ? undefined
            : Number(query.offset) });
        return { status: 200, body: { data,
          screen: screenForSessions(data.items, locale) } };
      }
      if (method === "GET" && sessionMatch) {
        const data = service.getSession(
          { tenantId, actor, sessionId: sessionMatch[1] });
        return { status: 200, body: { data,
          screen: screenForSession(data, locale) } };
      }
      if (method === "POST" && recordMatch) {
        const data = service.requestCorrection({ tenantId, actor,
          recordId: recordMatch[1],
          ...pick(body, ["newStatus", "reason"]) });
        return { status: 201, body: { data } };
      }
      if (method === "GET" && subMatch?.[2] === "corrections") {
        const data = service.listCorrections(
          { tenantId, actor, sessionId: subMatch[1] });
        return { status: 200, body: { data } };
      }
      if (method === "POST" && decisionMatch) {
        const data = service.decideCorrection({ tenantId, actor,
          correctionId: decisionMatch[1],
          ...pick(body, ["decision", "note"]) });
        return { status: 200, body: { data } };
      }
      if (method === "GET" && clean === "/api/academic/attendance/report") {
        const data = service.report({ tenantId, actor,
          institutionId: query.institutionId, kind: query.kind,
          classId: query.classId, sectionId: query.sectionId,
          dateFrom: query.dateFrom, dateTo: query.dateTo });
        return { status: 200, body: { data,
          screen: screenForReport(data, locale) } };
      }
      if (method === "GET" && subMatch?.[2] === "audit") {
        const data = service.auditForSession(
          { tenantId, actor, sessionId: subMatch[1] });
        return { status: 200, body: { data } };
      }
      if (method === "GET" && subMatch?.[2] === "notifications") {
        const data = service.listNotifications(
          { tenantId, actor, sessionId: subMatch[1] });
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
