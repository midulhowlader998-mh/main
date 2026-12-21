// Guardian-link API surface (step 338). Pure handler factory; NOT
// wired into the shared router/OpenAPI — the Coordinator wires it.
// Actor and tenant come from the host session argument, never
// body/query: role/tenantId/status in the payload, and any
// birthdate, contact, address or photo field, are dropped by the
// whitelists before the service sees them. DELETE unlinks (status
// change, immediate); rows are never hard-deleted, so the consent
// and access history cannot be erased.
import { errorBody, GuardianLinkError } from "./errors.js";
import {
  screenForInvite, screenForConsent, screenForChildren, screenForUnlink,
} from "./screen.js";

export const GUARDIAN_LINK_ROUTES = Object.freeze([
  "POST /api/guardian/links/invite",
  "POST /api/guardian/links/accept",
  "POST /api/guardian/links/decline",
  "POST /api/guardian/links/evidence",
  "POST /api/guardian/links/{id}/evidence-decision",
  "DELETE /api/guardian/links/{id}",
  "GET /api/guardian/children",
  "GET /api/guardian/links",
  "GET /api/guardian/invites",
  "GET /api/guardian/links/{id}/access-log",
  "POST /api/guardian/access-check",
  "GET /api/guardian/screens/invite",
  "GET /api/guardian/screens/consent",
  "GET /api/guardian/screens/children",
  "GET /api/guardian/screens/unlink",
]);

const ID = "([A-Za-z0-9][A-Za-z0-9._-]{0,127})";
const LINK_PATH = new RegExp(`^/api/guardian/links/${ID}$`);
const LINK_ACTION = new RegExp(
  `^/api/guardian/links/${ID}/(evidence-decision|access-log)$`);
const STATIC = [
  "/api/guardian/links/invite", "/api/guardian/links/accept",
  "/api/guardian/links/decline", "/api/guardian/links/evidence",
  "/api/guardian/children", "/api/guardian/links",
  "/api/guardian/invites", "/api/guardian/access-check",
  "/api/guardian/screens/invite", "/api/guardian/screens/consent",
  "/api/guardian/screens/children", "/api/guardian/screens/unlink",
];

const pick = (body, fields) => Object.fromEntries(
  fields.filter((f) => body?.[f] !== undefined).map((f) => [f, body[f]]));

export function createGuardianLinkRoutes(service) {
  return async function handle({ method, path, actor, query = {}, body = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const linkMatch = clean.match(LINK_PATH);
    const linkAction = clean.match(LINK_ACTION);
    const known = STATIC.includes(clean) || Boolean(linkMatch || linkAction);
    try {
      if (method === "POST" && clean === "/api/guardian/links/invite") {
        const data = service.createInvite(actor, pick(body,
          ["mode", "studentUserId", "guardianUserId", "relation",
           "ttlMinutes", "idempotencyKey"]));
        return { status: data.duplicate ? 200 : 201, body: { data } };
      }
      if (method === "POST" && clean === "/api/guardian/links/accept")
        return { status: 200, body: { data: service.acceptInvite(actor,
          pick(body, ["inviteId", "code", "expectedVersion"])) } };
      if (method === "POST" && clean === "/api/guardian/links/decline")
        return { status: 200, body: { data: service.declineInvite(actor,
          pick(body, ["inviteId", "expectedVersion"])) } };
      if (method === "POST" && clean === "/api/guardian/links/evidence") {
        const data = service.submitEvidence(actor, pick(body,
          ["studentUserId", "relation", "evidenceRef", "idempotencyKey"]));
        return { status: data.duplicate ? 200 : 201, body: { data } };
      }
      if (linkAction && method === "POST" && linkAction[2] === "evidence-decision")
        return { status: 200, body: { data: service.decideEvidence(
          actor, linkAction[1], pick(body, ["decision", "expectedVersion"])) } };
      if (linkMatch && method === "DELETE")
        return { status: 200, body: { data: service.revokeLink(
          actor, linkMatch[1], pick(body, ["expectedVersion", "reasonCode"])) } };
      if (method === "GET" && clean === "/api/guardian/children") {
        const data = service.listChildren(actor);
        if (query.format === "screen")
          return { status: 200, body: { html: screenForChildren(data, locale) } };
        return { status: 200, body: { data } };
      }
      if (method === "GET" && clean === "/api/guardian/links")
        return { status: 200, body: { data: service.listLinks(
          actor, pick(query, ["status"])) } };
      if (method === "GET" && clean === "/api/guardian/invites")
        return { status: 200, body: { data: service.listInvites(actor) } };
      if (linkAction && method === "GET" && linkAction[2] === "access-log")
        return { status: 200, body: { data: service.accessLog(actor, linkAction[1]) } };
      if (method === "POST" && clean === "/api/guardian/access-check")
        return { status: 200, body: { data: service.authorizeGuardianAccess(
          actor, pick(body, ["studentUserId", "action"])) } };
      if (method === "GET" && clean === "/api/guardian/screens/invite")
        return { status: 200, body: { html: screenForInvite(locale) } };
      if (method === "GET" && clean === "/api/guardian/screens/consent")
        return { status: 200, body: { html: screenForConsent(
          service.listInvites(actor), locale) } };
      if (method === "GET" && clean === "/api/guardian/screens/children")
        return { status: 200, body: { html: screenForChildren(
          service.listChildren(actor), locale) } };
      if (method === "GET" && clean === "/api/guardian/screens/unlink") {
        const links = service.listLinks(actor, { status: "active" });
        const link = links.find((l) => l.id === query.linkId) ?? null;
        return { status: 200, body: { html: screenForUnlink(link, locale) } };
      }
      if (known) return { status: 405, body: errorBody("METHOD_NOT_ALLOWED") };
      return { status: 404, body: errorBody("NOT_FOUND") };
    } catch (e) {
      if (e instanceof GuardianLinkError)
        return { status: e.status, body: errorBody(e.code, e.extra) };
      throw e;
    }
  };
}
