// Migration API surface (step 183), spec path:
//   GET /api/admin/migrations/status   (platform_admin only, read-only)
// There is deliberately NO apply/write route: applying a migration is
// a host release-process action (service.apply), so an untested
// migration cannot be pushed to production by calling the API, with
// any role. Actor comes from the host session argument, never
// query/body. Shared wiring/OpenAPI are the Coordinator's; not
// claimed live until wired.
import { errorMessages } from "./errors.js";
import { screenForMigrationStatus, screenForMigrationError }
  from "./screen.js";

// Detail keys safe to return: ids, kinds, counts. Never SQL, never a
// raw runner/database message, never row data.
const SAFE_DETAIL_KEYS = ["runId", "scope", "blockers", "appliedNow",
  "failed", "partialDdlPossible", "counts", "retryAfterSeconds",
  "problems"];
function safeDetails(details) {
  if (!details || typeof details !== "object") return undefined;
  const out = {};
  for (const key of SAFE_DETAIL_KEYS)
    if (details[key] !== undefined) out[key] = details[key];
  return Object.keys(out).length ? out : undefined;
}

export const MIGRATION_ROUTES = Object.freeze(
  ["GET /api/admin/migrations/status"]);

export function createMigrationRoutes(service) {
  return async function handle({ method, path, actor, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    try {
      if (method === "GET" && clean === "/api/admin/migrations/status") {
        // query.role / query.tenantId ignored on purpose: permission
        // is bound from the session actor server-side.
        const status = await service.status(actor);
        return { status: 200,
          body: { data: status,
            screen: screenForMigrationStatus(status, locale) } };
      }
      const known = clean === "/api/admin/migrations/status";
      const code = known ? "METHOD_NOT_ALLOWED" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: screenForMigrationError(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = safeDetails(e.details);
      return { status: e.statusCode ?? 500,
        body: { error: { code, messages: errorMessages(code),
                ...(details ? { details } : {}) },
                screen: screenForMigrationError(code, locale) } };
    }
  };
}
