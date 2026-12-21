// Backup API surface (step 153), spec paths:
//   POST /api/admin/backup/run
//   GET  /api/admin/backup/runs
//   POST /api/admin/backup/{id}/verify
// Pure handler: actor comes from the host session argument, never the
// query/body (a body role/tenantId is ignored on purpose). There is
// deliberately no download and no delete route. Shared wiring/OpenAPI
// are the Coordinator's; not claimed live until wired.
import { errorMessages } from "./errors.js";
import { screenForBackupList, screenForVerification, screenForError }
  from "./screen.js";

export const BACKUP_ROUTES = Object.freeze([
  "POST /api/admin/backup/run",
  "GET /api/admin/backup/runs",
  "POST /api/admin/backup/{id}/verify",
]);

const VERIFY_RE = /^\/api\/admin\/backup\/([^/]+)\/verify$/;

export function createBackupRoutes(service) {
  return async function handle({ method, path, actor, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    try {
      const clean = String(path ?? "").split("?")[0];
      if (method === "POST" && clean === "/api/admin/backup/run") {
        const run = await service.run(actor, { trigger: "manual" });
        const list = service.listRuns(actor);
        return { status: 201,
          body: { run, screen: screenForBackupList(list, locale) } };
      }
      if (method === "GET" && clean === "/api/admin/backup/runs") {
        const limit = Number(query.limit);
        const result = service.listRuns(actor,
          { limit: Number.isInteger(limit) && limit > 0 ? limit : 50 });
        return { status: 200,
          body: { ...result, screen: screenForBackupList(result, locale) } };
      }
      const m = VERIFY_RE.exec(clean);
      if (method === "POST" && m) {
        const result = await service.verify(actor, decodeURIComponent(m[1]));
        return { status: 200, body: { ...result,
          screen: screenForVerification(result, locale) } };
      }
      const known = clean === "/api/admin/backup/run"
        || clean === "/api/admin/backup/runs" || VERIFY_RE.test(clean);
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
