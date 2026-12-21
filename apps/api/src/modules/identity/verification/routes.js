// Identity-verification API surface (step 203), spec paths:
//   POST /api/identity/verifications
//   GET  /api/identity/verifications/queue
//   GET  /api/identity/verifications/{id}
//   POST /api/identity/verifications/{id}/claim
//   POST /api/identity/verifications/{id}/decisions
//   POST /api/identity/verifications/{id}/resubmit
//   POST /api/identity/verifications/{id}/provider-check
//   POST /api/identity/verifications/{id}/documents/{docId}/access
// Actor comes from the host session argument, never the query/body.
// Shared wiring/OpenAPI are the Coordinator's; the older stub route
// POST /api/v1/identity/verifications must be retired onto this
// handler by the Coordinator — not claimed live until wired.
import { errorMessages } from "./errors.js";
import { screenForCase, screenForError, screenForQueue }
  from "./screen.js";

export const VERIFICATION_ROUTES = Object.freeze([
  "POST /api/identity/verifications",
  "GET /api/identity/verifications/queue",
  "GET /api/identity/verifications/{id}",
  "POST /api/identity/verifications/{id}/claim",
  "POST /api/identity/verifications/{id}/decisions",
  "POST /api/identity/verifications/{id}/resubmit",
  "POST /api/identity/verifications/{id}/provider-check",
  "POST /api/identity/verifications/{id}/documents/{docId}/access",
]);

const BASE = "/api/identity/verifications";
const DETAIL = /^\/api\/identity\/verifications\/([^/]+)$/;
const ACTION = /^\/api\/identity\/verifications\/([^/]+)\/(claim|decisions|resubmit|provider-check)$/;
const ACCESS = /^\/api\/identity\/verifications\/([^/]+)\/documents\/([^/]+)\/access$/;

export function createVerificationRoutes(service) {
  return async function handle({ method, path, actor, body = {},
                                 query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    try {
      const clean = String(path ?? "").split("?")[0];
      // body.role / body.tenantId / body.status / body.applicantId are
      // ignored on purpose: identity is the host session and state is
      // derived server-side.
      if (method === "POST" && clean === BASE) {
        const view = await service.submitCase(actor, {
          subjectType: body.subjectType, subjectId: body.subjectId,
          documents: body.documents,
          idempotencyKey: body.idempotencyKey ?? null,
        });
        return { status: 201,
          body: { case: view, screen: screenForCase(view, locale) } };
      }
      if (method === "GET" && clean === `${BASE}/queue`) {
        const queue = service.listQueue(actor, {
          status: query.status ?? "submitted",
          limit: query.limit === undefined ? 20 : Number(query.limit),
        });
        return { status: 200,
          body: { queue, screen: screenForQueue(queue, locale) } };
      }
      const access = method === "POST" ? clean.match(ACCESS) : null;
      if (access) {
        const grant = await service.issueDocumentAccess(actor,
          decodeURIComponent(access[1]), decodeURIComponent(access[2]));
        return { status: 201, body: { grant } };
      }
      const action = method === "POST" ? clean.match(ACTION) : null;
      if (action) {
        const id = decodeURIComponent(action[1]);
        let view;
        if (action[2] === "claim") {
          view = await service.claimCase(actor, id, body.expectedVersion);
        } else if (action[2] === "decisions") {
          view = await service.decideCase(actor, id, {
            decision: body.decision, reasonCode: body.reasonCode ?? null,
            reasonDetail: body.reasonDetail ?? null,
            expectedVersion: body.expectedVersion,
          });
        } else if (action[2] === "resubmit") {
          view = await service.resubmitCase(actor, id, {
            documents: body.documents,
            expectedVersion: body.expectedVersion,
          });
        } else {
          view = await service.requestProviderCheck(actor, id);
        }
        return { status: 200,
          body: { case: view, screen: screenForCase(view, locale) } };
      }
      const detail = method === "GET" ? clean.match(DETAIL) : null;
      if (detail && detail[1] !== "queue") {
        const view = service.getCase(actor,
          decodeURIComponent(detail[1]));
        return { status: 200,
          body: { case: view, screen: screenForCase(view, locale) } };
      }
      const known = clean === BASE || clean === `${BASE}/queue`
        || DETAIL.test(clean) || ACTION.test(clean) || ACCESS.test(clean);
      const code = known ? "METHOD_NOT_ALLOWED" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: screenForError(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      return { status: e.statusCode ?? 500,
        body: { error: { code, messages: errorMessages(code),
                ...(e.details ? { details: e.details } : {}) },
                screen: screenForError(code, locale) } };
    }
  };
}
