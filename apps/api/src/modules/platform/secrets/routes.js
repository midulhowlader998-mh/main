// Secret-protection API surface (step 198), spec paths:
//   GET  /api/admin/secrets/status
//   POST /api/admin/secrets/rotate   (value never on screen/request)
// Actor comes from the host session argument, never the query/body.
// A request carrying a value-bearing field is rejected outright —
// values enter only through the vault. Shared wiring/OpenAPI are
// the Coordinator's; not claimed live until wired.
import { errorMessages, fail } from "./errors.js";
import {
  screenForError, screenForRotation, screenForStatus,
} from "./screen.js";

export const SECRET_ROUTES = Object.freeze([
  "GET /api/admin/secrets/status",
  "POST /api/admin/secrets/rotate",
]);

const VALUE_FIELDS = new Set([
  "value", "secret", "secretvalue", "token", "password", "passwd",
  "apikey", "api_key", "accesskey", "privatekey", "key", "credential",
]);

function rejectValueFields(input, depth = 0) {
  if (depth > 4 || input === null || typeof input !== "object") return;
  for (const [k, v] of Object.entries(input)) {
    if (VALUE_FIELDS.has(k.toLowerCase().replace(/[-_]/g, ""))
        || VALUE_FIELDS.has(k.toLowerCase())) {
      fail("SECRET_VALUE_IN_REQUEST");
    }
    rejectValueFields(v, depth + 1);
  }
}

export function createSecretsRoutes(service) {
  return async function handle({ method, path, actor, body = {},
                                 query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    try {
      const clean = String(path ?? "").split("?")[0];
      // body.role / body.tenantId are ignored on purpose: identity is
      // the host session. Value-bearing fields are not ignored —
      // they are rejected, so a value is never accepted or logged.
      rejectValueFields(body);
      rejectValueFields(query);
      if (method === "GET" && clean === "/api/admin/secrets/status") {
        const result = await service.status(actor);
        return { status: 200,
          body: { ...result, screen: screenForStatus(result, locale) } };
      }
      if (method === "POST" && clean === "/api/admin/secrets/rotate") {
        const rotation = await service.rotate(actor, {
          name: body.name,
          environment: body.environment,
          emergency: body.emergency === true,
          idempotencyKey: body.idempotencyKey ?? null,
        });
        return { status: 200,
          body: { rotation, screen: screenForRotation(rotation, locale) } };
      }
      const known = clean === "/api/admin/secrets/status"
        || clean === "/api/admin/secrets/rotate";
      const code = known ? "METHOD_NOT_ALLOWED" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: screenForError(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      return { status: e.statusCode ?? 500,
        body: { error: { code, messages: errorMessages(code) },
                screen: screenForError(code, locale) } };
    }
  };
}
