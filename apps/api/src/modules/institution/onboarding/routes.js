// Institution onboarding API surface (step 208), pure handlers:
//   POST /api/institutions/onboarding
//   GET  /api/institutions/onboarding/mine
//   GET  /api/institutions/onboarding/{id}
//   PUT  /api/institutions/onboarding/{id}/steps/{step}
//   POST /api/institutions/onboarding/{id}/complete
//   POST /api/institutions/onboarding/{id}/admin/accept
//   POST /api/institutions/onboarding/{id}/transfer[/accept]
//   POST /api/institutions/onboarding/{id}/subdomain/change-request
//   POST /api/institutions/onboarding/{id}/verify-eiin
//   POST /api/institutions/onboarding/{id}/ops/approve-publication
//   POST /api/institutions/onboarding/{id}/ops/approve-subdomain-change
//   GET  /api/institutions/public/{subdomain}
// Actor comes from the host session argument, never query/body.
// Shared wiring/OpenAPI are the Coordinator's; not claimed live
// until wired.
import { errorMessages } from "./errors.js";
import {
  screenForError, screenForMine, screenForPublic, screenForWizard,
} from "./screen.js";

export const ONBOARDING_ROUTES = Object.freeze([
  "POST /api/institutions/onboarding",
  "GET /api/institutions/onboarding/mine",
  "GET /api/institutions/onboarding/{id}",
  "PUT /api/institutions/onboarding/{id}/steps/{step}",
  "POST /api/institutions/onboarding/{id}/complete",
  "POST /api/institutions/onboarding/{id}/admin/accept",
  "POST /api/institutions/onboarding/{id}/transfer",
  "POST /api/institutions/onboarding/{id}/transfer/accept",
  "POST /api/institutions/onboarding/{id}/subdomain/change-request",
  "POST /api/institutions/onboarding/{id}/verify-eiin",
  "POST /api/institutions/onboarding/{id}/ops/approve-publication",
  "POST /api/institutions/onboarding/{id}/ops/approve-subdomain-change",
  "GET /api/institutions/public/{subdomain}",
]);

const BASE = "/api/institutions/onboarding";
const ID = /^\/api\/institutions\/onboarding\/([^/]+)$/;
const STEP = /^\/api\/institutions\/onboarding\/([^/]+)\/steps\/([^/]+)$/;
const ACTION = /^\/api\/institutions\/onboarding\/([^/]+)\/(.+)$/;
const PUBLIC = /^\/api\/institutions\/public\/([^/]+)$/;
const ACTIONS = new Set(["complete", "admin/accept", "transfer",
  "transfer/accept", "subdomain/change-request", "verify-eiin",
  "ops/approve-publication", "ops/approve-subdomain-change"]);

export function createOnboardingRoutes(service) {
  return async function handle({ method, path, actor, body = {},
                                 query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const ok = (status, draft) => ({ status,
      body: { onboarding: draft,
        screen: screenForWizard(draft, locale) } });
    try {
      const clean = String(path ?? "").split("?")[0];
      // body.role / ownerAccountId / status / verified / isPublic
      // are ignored on purpose: identity is the host session and
      // state is derived server-side.
      if (method === "POST" && clean === BASE)
        return ok(201, service.create(actor, {
          idempotencyKey: body.idempotencyKey,
          profile: body.profile ?? null }));
      if (method === "GET" && clean === `${BASE}/mine`) {
        const mine = service.listMine(actor);
        return { status: 200, body: { onboarding: mine,
          screen: screenForMine(mine, locale) } };
      }
      const pub = method === "GET" ? clean.match(PUBLIC) : null;
      if (pub) {
        const view = service.publicView(decodeURIComponent(pub[1]));
        return { status: 200, body: { institution: view,
          screen: screenForPublic(view, locale) } };
      }
      const step = clean.match(STEP);
      if (method === "PUT" && step)
        return ok(200, await service.completeStep(actor,
          decodeURIComponent(step[1]), decodeURIComponent(step[2]),
          body.data ?? {}, body.expectedVersion));
      const action = clean.match(ACTION);
      if (method === "POST" && action && ACTIONS.has(action[2])) {
        const id = decodeURIComponent(action[1]);
        switch (action[2]) {
          case "complete":
            return ok(200, service.complete(actor, id,
              body.expectedVersion));
          case "admin/accept":
            return ok(200, service.acceptAdmin(actor, id));
          case "transfer":
            return ok(200, service.requestTransfer(actor, id, {
              toAccountId: body.toAccountId, reason: body.reason }));
          case "transfer/accept":
            return ok(200, service.acceptTransfer(actor, id));
          case "subdomain/change-request":
            return ok(200, await service.requestSubdomainChange(
              actor, id, { newSubdomain: body.newSubdomain,
                reason: body.reason }));
          case "verify-eiin":
            return ok(200, await service.verifyEiin(actor, id));
          case "ops/approve-publication":
            return ok(200, service.approvePublication(actor, id,
              { reason: body.reason }));
          case "ops/approve-subdomain-change":
            return ok(200, service.approveSubdomainChange(actor, id,
              { reason: body.reason }));
        }
      }
      const detail = method === "GET" ? clean.match(ID) : null;
      if (detail && detail[1] !== "mine")
        return ok(200, service.get(actor,
          decodeURIComponent(detail[1])));
      const known = clean === BASE || clean === `${BASE}/mine`
        || ID.test(clean) || STEP.test(clean) || PUBLIC.test(clean)
        || (ACTION.test(clean)
          && ACTIONS.has(clean.match(ACTION)[2]));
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
