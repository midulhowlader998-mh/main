// Restore-drill API surface (step 158), spec paths:
//   POST /api/admin/restore-drills
//   GET  /api/admin/restore-drills/{id}
// plus GET /api/admin/restore-drills backing the drill list screen.
// Pure handler: actor comes from the host session argument, never the
// query/body. Shared wiring/OpenAPI are the Coordinator's; not claimed
// live until wired.
import { errorMessages } from "./errors.js";
import { screenForDrill, screenForDrillList, screenForError }
  from "./screen.js";

export const RESTORE_DRILL_ROUTES = Object.freeze([
  "POST /api/admin/restore-drills",
  "GET /api/admin/restore-drills",
  "GET /api/admin/restore-drills/{id}",
]);

const DETAIL = /^\/api\/admin\/restore-drills\/([^/]+)$/;

export function createRestoreDrillRoutes(service) {
  return async function handle({ method, path, actor, body = {},
                                 query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    try {
      const clean = String(path ?? "").split("?")[0];
      if (method === "POST" && clean === "/api/admin/restore-drills") {
        // body.status / body.tableCounts / body.role / body.tenantId
        // are ignored on purpose: the report is derived server-side
        // from the backup manifest and the checks that actually ran.
        const drill = await service.runDrill(actor, {
          backupArtifactId: body.backupArtifactId,
          environmentId: body.environmentId,
          idempotencyKey: body.idempotencyKey ?? null,
        });
        return { status: 201,
          body: { drill, screen: screenForDrill(drill, locale) } };
      }
      if (method === "GET" && clean === "/api/admin/restore-drills") {
        const limit = query.limit === undefined ? 20 : Number(query.limit);
        const result = service.listDrills(actor, { limit });
        return { status: 200,
          body: { ...result, screen: screenForDrillList(result, locale) } };
      }
      const detail = method === "GET" ? clean.match(DETAIL) : null;
      if (detail) {
        const drill = service.getDrill(actor,
          decodeURIComponent(detail[1]));
        return { status: 200,
          body: { drill, screen: screenForDrill(drill, locale) } };
      }
      const known = clean === "/api/admin/restore-drills"
        || DETAIL.test(clean);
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
