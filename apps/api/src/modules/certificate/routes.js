// Certificate API surface (step 278). Pure handler; shared
// wiring/OpenAPI are the Coordinator's — not claimed live until wired.
// Actor and tenant come from the host session argument, never
// body/query: role/tenantId/name/grade/status in the payload are
// dropped by the field whitelists before the service sees them. The
// public verify route takes no actor; the host passes callerKey (e.g.
// a hashed client address) for rate limiting.
import { errorBody, CertificateError } from "./errors.js";
import {
  screenForCertificate, screenForCertificates, screenForVerification,
} from "./screen.js";

export const CERTIFICATE_ROUTES = Object.freeze([
  "POST /api/certificates/templates",
  "GET /api/certificates/templates",
  "PATCH /api/certificates/templates/{id}",
  "POST /api/certificates/completions",
  "GET /api/certificates/completions",
  "POST /api/certificates/completions/{id}/revoke",
  "POST /api/certificates/completions/{id}/correct-name",
  "POST /api/certificates/issue",
  "POST /api/certificates/verify",
  "GET /api/certificates",
  "GET /api/certificates/{id}",
  "POST /api/certificates/{id}/revoke",
  "POST /api/certificates/{id}/rotate-code",
  "GET /api/certificates/{id}/download",
  "GET /api/certificates/{id}/screen",
  "GET /api/certificates/{id}/audit",
]);

const ID = "([A-Za-z0-9][A-Za-z0-9._-]{0,127})";
const CERT_PATH = new RegExp(`^/api/certificates/${ID}$`);
const TEMPLATE_PATH = new RegExp(`^/api/certificates/templates/${ID}$`);
const COMPLETION_ACTION = new RegExp(
  `^/api/certificates/completions/${ID}/(revoke|correct-name)$`);
const CERT_ACTION = new RegExp(
  `^/api/certificates/${ID}/(revoke|rotate-code|download|screen|audit)$`);

const pick = (body, fields) => Object.fromEntries(
  fields.filter((f) => body?.[f] !== undefined).map((f) => [f, body[f]]));

export function createCertificateRoutes(service) {
  return async function handle({ method, path, actor, query = {}, body = {}, callerKey } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const certMatch = clean.match(CERT_PATH);
    const templateMatch = clean.match(TEMPLATE_PATH);
    const completionMatch = clean.match(COMPLETION_ACTION);
    const actionMatch = clean.match(CERT_ACTION);
    const known = clean === "/api/certificates" ||
      clean === "/api/certificates/templates" ||
      clean === "/api/certificates/completions" ||
      clean === "/api/certificates/issue" ||
      clean === "/api/certificates/verify" ||
      Boolean(certMatch || templateMatch || completionMatch || actionMatch);
    try {
      if (method === "POST" && clean === "/api/certificates/templates") {
        const data = service.createTemplate(actor, pick(body,
          ["institutionId", "nameBn", "nameEn", "bodyBn", "bodyEn",
           "validityDays", "idempotencyKey"]));
        return { status: data.duplicate ? 200 : 201, body: { data } };
      }
      if (method === "GET" && clean === "/api/certificates/templates")
        return { status: 200, body: { data: service.listTemplates(actor) } };
      if (templateMatch && method === "PATCH")
        return { status: 200, body: { data: service.updateTemplate(actor, templateMatch[1],
          pick(body, ["nameBn", "nameEn", "bodyBn", "bodyEn", "validityDays",
            "active", "expectedVersion"])) } };
      if (method === "POST" && clean === "/api/certificates/completions") {
        const data = service.recordCompletion(actor, pick(body,
          ["institutionId", "institutionType", "institutionNameBn",
           "institutionNameEn", "studentId", "studentNameBn", "studentNameEn",
           "isMinor", "sourceType", "sourceId", "titleBn", "titleEn",
           "resultLabel", "completedOn", "idempotencyKey"]));
        return { status: data.duplicate ? 200 : 201, body: { data } };
      }
      if (method === "GET" && clean === "/api/certificates/completions")
        return { status: 200, body: { data: service.listCompletions(actor) } };
      if (completionMatch && method === "POST" && completionMatch[2] === "revoke")
        return { status: 200, body: { data: service.revokeCompletion(actor,
          completionMatch[1], pick(body, ["reason"])) } };
      if (completionMatch && method === "POST" && completionMatch[2] === "correct-name")
        return { status: 200, body: { data: service.correctName(actor,
          completionMatch[1], pick(body, ["studentNameBn", "studentNameEn", "reason"])) } };
      if (method === "POST" && clean === "/api/certificates/issue") {
        // Only references pass the whitelist: any name/grade/institution
        // in the body is dropped here and can never reach a certificate.
        const data = service.issue(actor,
          pick(body, ["completionId", "templateId", "idempotencyKey"]));
        return { status: data.duplicate ? 200 : 201, body: { data } };
      }
      if (method === "POST" && clean === "/api/certificates/verify") {
        const data = service.verify(pick(body, ["code"]), callerKey);
        if (query.format === "screen")
          return { status: 200, body: { html: screenForVerification(data, locale) } };
        return { status: 200, body: { data } };
      }
      if (method === "GET" && clean === "/api/certificates") {
        const data = service.listCertificates(actor,
          pick(query, ["status", "institutionId"]));
        if (query.format === "screen")
          return { status: 200, body: { html: screenForCertificates(data, locale) } };
        return { status: 200, body: { data } };
      }
      if (certMatch && method === "GET")
        return { status: 200, body: { data: service.getCertificate(actor, certMatch[1]) } };
      if (actionMatch && method === "POST" && actionMatch[2] === "revoke")
        return { status: 200, body: { data: service.revoke(actor, actionMatch[1],
          pick(body, ["reason", "expectedVersion"])) } };
      if (actionMatch && method === "POST" && actionMatch[2] === "rotate-code")
        return { status: 200, body: { data: service.rotateCode(actor, actionMatch[1]) } };
      if (actionMatch && method === "GET" && actionMatch[2] === "download")
        return { status: 200, body: { data: service.download(actor, actionMatch[1], locale) } };
      if (actionMatch && method === "GET" && actionMatch[2] === "audit")
        return { status: 200, body: { data: service.auditTrail(actor, actionMatch[1]) } };
      if (actionMatch && method === "GET" && actionMatch[2] === "screen")
        return { status: 200, body: { html: screenForCertificate(
          service.getCertificate(actor, actionMatch[1]), locale) } };
      if (known) return { status: 405, body: errorBody("METHOD_NOT_ALLOWED") };
      return { status: 404, body: errorBody("NOT_FOUND") };
    } catch (e) {
      if (e instanceof CertificateError)
        return { status: e.status, body: errorBody(e.code, e.extra) };
      throw e;
    }
  };
}
