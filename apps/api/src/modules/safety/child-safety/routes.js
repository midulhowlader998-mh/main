// Child-safety API surface (step 283). Pure handler; shared
// wiring/OpenAPI are the Coordinator's — not claimed live until wired.
// Actor and tenant come from the host session argument, never
// body/query: role/tenantId/status in the payload, and any location,
// photo, address, contact or exact-date-of-birth field, are dropped
// by the whitelists before the service sees them. There is no DELETE
// route: child profiles, guardian links and reports are never
// hard-deleted, so a report cannot be suppressed by deletion.
import { errorBody, ChildSafetyError } from "./errors.js";
import { screenForChildren, screenForReviewQueue, screenForReportForm } from "./screen.js";

export const CHILD_SAFETY_ROUTES = Object.freeze([
  "POST /api/child-safety/children",
  "GET /api/child-safety/children",
  "GET /api/child-safety/children/{childUserId}",
  "POST /api/child-safety/children/{childUserId}/adult-transition",
  "POST /api/child-safety/children/{childUserId}/contact-check",
  "POST /api/child-safety/guardian-links",
  "GET /api/child-safety/guardian-links",
  "POST /api/child-safety/guardian-links/{id}/decision",
  "POST /api/child-safety/guardian-links/{id}/revoke",
  "POST /api/child-safety/reports",
  "GET /api/child-safety/reports",
  "GET /api/child-safety/reports/{id}",
  "POST /api/child-safety/reports/{id}/transition",
  "POST /api/child-safety/reports/{id}/actions",
  "GET /api/child-safety/notifications",
  "GET /api/child-safety/stats",
  "GET /api/child-safety/audit",
  "GET /api/child-safety/report-form/screen",
]);

const ID = "([A-Za-z0-9][A-Za-z0-9._-]{0,127})";
const CHILD_PATH = new RegExp(`^/api/child-safety/children/${ID}$`);
const CHILD_ACTION = new RegExp(`^/api/child-safety/children/${ID}/(adult-transition|contact-check)$`);
const LINK_ACTION = new RegExp(`^/api/child-safety/guardian-links/${ID}/(decision|revoke)$`);
const REPORT_PATH = new RegExp(`^/api/child-safety/reports/${ID}$`);
const REPORT_ACTION = new RegExp(`^/api/child-safety/reports/${ID}/(transition|actions)$`);

const pick = (body, fields) => Object.fromEntries(
  fields.filter((f) => body?.[f] !== undefined).map((f) => [f, body[f]]));

export function createChildSafetyRoutes(service) {
  return async function handle({ method, path, actor, query = {}, body = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const childMatch = clean.match(CHILD_PATH);
    const childAction = clean.match(CHILD_ACTION);
    const linkAction = clean.match(LINK_ACTION);
    const reportMatch = clean.match(REPORT_PATH);
    const reportAction = clean.match(REPORT_ACTION);
    const known = clean.startsWith("/api/child-safety/") &&
      Boolean(childMatch || childAction || linkAction || reportMatch || reportAction ||
        ["/api/child-safety/children", "/api/child-safety/guardian-links",
         "/api/child-safety/reports", "/api/child-safety/notifications",
         "/api/child-safety/stats", "/api/child-safety/audit",
         "/api/child-safety/report-form/screen"].includes(clean));
    try {
      if (method === "POST" && clean === "/api/child-safety/children") {
        const data = service.registerChild(actor, pick(body,
          ["childUserId", "institutionId", "institutionType", "classId",
           "displayNameBn", "displayNameEn", "birthYear", "idempotencyKey"]));
        return { status: data.duplicate ? 200 : 201, body: { data } };
      }
      if (method === "GET" && clean === "/api/child-safety/children") {
        const data = service.listChildren(actor, pick(query, ["institutionId"]));
        if (query.format === "screen")
          return { status: 200, body: { html: screenForChildren(data, locale) } };
        return { status: 200, body: { data } };
      }
      if (childMatch && method === "GET")
        return { status: 200, body: { data: service.getChild(actor, childMatch[1]) } };
      if (childAction && method === "POST" && childAction[2] === "adult-transition")
        return { status: 200, body: { data: service.transitionToAdult(
          actor, childAction[1], pick(body, ["expectedVersion"])) } };
      if (childAction && method === "POST" && childAction[2] === "contact-check")
        return { status: 200, body: { data: service.authorizeContact(actor,
          { childUserId: childAction[1], ...pick(body, ["channel", "purpose"]) }) } };
      if (method === "POST" && clean === "/api/child-safety/guardian-links") {
        const data = service.requestGuardianLink(actor, pick(body,
          ["childUserId", "relation", "evidenceRef", "idempotencyKey"]));
        return { status: data.duplicate ? 200 : 201, body: { data } };
      }
      if (method === "GET" && clean === "/api/child-safety/guardian-links")
        return { status: 200, body: { data: service.listGuardianLinks(
          actor, pick(query, ["childUserId", "status"])) } };
      if (linkAction && method === "POST" && linkAction[2] === "decision")
        return { status: 200, body: { data: service.decideGuardianLink(
          actor, linkAction[1], pick(body, ["decision", "expectedVersion"])) } };
      if (linkAction && method === "POST" && linkAction[2] === "revoke")
        return { status: 200, body: { data: service.revokeGuardianLink(
          actor, linkAction[1], pick(body, ["expectedVersion"])) } };
      if (method === "POST" && clean === "/api/child-safety/reports") {
        const data = service.fileReport(actor, pick(body,
          ["institutionId", "category", "severity", "description", "childUserId",
           "subjectUserId", "evidenceRefs", "anonymous", "incidentKey", "idempotencyKey"]));
        return { status: data.duplicate ? 200 : 201, body: { data } };
      }
      if (method === "GET" && clean === "/api/child-safety/reports") {
        const data = service.listReports(actor, pick(query, ["institutionId", "status"]));
        if (query.format === "screen")
          return { status: 200, body: { html: screenForReviewQueue(data, locale) } };
        return { status: 200, body: { data } };
      }
      if (reportMatch && method === "GET")
        return { status: 200, body: { data: service.getReport(actor, reportMatch[1]) } };
      if (reportAction && method === "POST" && reportAction[2] === "transition")
        return { status: 200, body: { data: service.transitionReport(
          actor, reportAction[1],
          pick(body, ["to", "reason", "confirmedBy", "expectedVersion"])) } };
      if (reportAction && method === "POST" && reportAction[2] === "actions")
        return { status: 201, body: { data: service.recordAction(
          actor, reportAction[1], pick(body, ["type", "note", "subjectUserId"])) } };
      if (method === "GET" && clean === "/api/child-safety/notifications")
        return { status: 200, body: { data: service.listNotifications(actor) } };
      if (method === "GET" && clean === "/api/child-safety/stats")
        return { status: 200, body: { data: service.stats(actor) } };
      if (method === "GET" && clean === "/api/child-safety/audit")
        return { status: 200, body: { data: service.auditTrail(actor) } };
      if (method === "GET" && clean === "/api/child-safety/report-form/screen")
        return { status: 200, body: { html: screenForReportForm(locale) } };
      if (known) return { status: 405, body: errorBody("METHOD_NOT_ALLOWED") };
      return { status: 404, body: errorBody("NOT_FOUND") };
    } catch (e) {
      if (e instanceof ChildSafetyError)
        return { status: e.status, body: errorBody(e.code, e.extra) };
      throw e;
    }
  };
}
