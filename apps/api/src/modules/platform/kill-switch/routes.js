// Kill-switch API surface (step 193), spec paths:
//   GET   /api/admin/flags
//   PATCH /api/admin/flags/{key}
//   GET   /api/flags/effective
// Actor (and tenant) come from the host session argument, never the
// query/body. Shared wiring/OpenAPI are the Coordinator's; not
// claimed live until wired.
import { errorMessages } from "./errors.js";
import {
  screenForEffective, screenForError, screenForFlags,
} from "./screen.js";

export const KILL_SWITCH_ROUTES = Object.freeze([
  "GET /api/admin/flags",
  "PATCH /api/admin/flags/{key}",
  "GET /api/flags/effective",
]);

const FLAG = /^\/api\/admin\/flags\/([^/]+)$/;

export function createKillSwitchRoutes(service) {
  return async function handle({ method, path, actor, body = {},
                                 query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    try {
      const clean = String(path ?? "").split("?")[0];
      // body.role / body.accountId / body.status are ignored on
      // purpose: identity is the host session and state is derived
      // server-side. body.tenantId is honoured ONLY as the target of
      // a platform-admin tenant exception on PATCH; the effective
      // view always uses the session tenant.
      if (method === "GET" && clean === "/api/admin/flags") {
        const limit = query.limit === undefined ? 20 : Number(query.limit);
        const result = service.listFlags(actor, { limit });
        return { status: 200,
          body: { ...result, screen: screenForFlags(result, locale) } };
      }
      if (method === "GET" && clean === "/api/flags/effective") {
        const result = service.effective(actor);
        return { status: 200,
          body: { ...result, screen: screenForEffective(result, locale) } };
      }
      const patch = method === "PATCH" ? clean.match(FLAG) : null;
      if (patch) {
        const result = await service.changeFlag(
          actor, decodeURIComponent(patch[1]), {
            enabled: body.enabled,
            reason: body.reason,
            expectedVersion: body.expectedVersion,
            scope: body.scope,
            tenantId: body.tenantId,
            idempotencyKey: body.idempotencyKey,
          });
        const list = service.listFlags(actor, { limit: 20 });
        return { status: 200,
          body: { ...result, screen: screenForFlags(list, locale) } };
      }
      const known = clean === "/api/admin/flags"
        || clean === "/api/flags/effective" || FLAG.test(clean);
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
