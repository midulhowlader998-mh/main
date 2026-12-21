// Data-model API surface (step 178). Spec: no direct public screen;
// the tables/relations sit behind every API, and the admin document
// is read-only here:
//   GET /api/admin/data-model
//   GET /api/admin/data-model/tables/{table}
// No write route on purpose: definitions enter only through host-side
// registration with validation. Actor comes from the host session
// argument, never query/body. Shared wiring/OpenAPI are the
// Coordinator's; not claimed live until wired.
import { errorBody } from "./service.js";
import { screenForDataModel, screenForMigrationStatus } from "./screen.js";

export const DATA_MODEL_ROUTES = Object.freeze([
  "GET /api/admin/data-model",
  "GET /api/admin/data-model/tables/{table}",
]);
const TABLE_PATH = /^\/api\/admin\/data-model\/tables\/([a-z][a-z0-9_]{1,62})$/;

export function createDataModelRoutes(service) {
  return async function handle({ method, path, actor, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const tableMatch = clean.match(TABLE_PATH);
    const known = clean === "/api/admin/data-model" || Boolean(tableMatch);
    try {
      if (method === "GET" && clean === "/api/admin/data-model") {
        const data = service.summaryForAdmin(actor);
        return { status: 200, body: { data,
          screen: screenForDataModel(data, locale),
          migrationScreen: screenForMigrationStatus(
            data.migrationStatus, locale) } };
      }
      if (method === "GET" && tableMatch)
        return { status: 200,
          body: { data: service.tableForAdmin(actor, tableMatch[1]) } };
      return { status: known ? 405 : 404,
        body: errorBody(known ? "METHOD_NOT_ALLOWED" : "NOT_FOUND") };
    } catch (e) {
      const code = e?.code ?? "NOT_FOUND";
      return { status: e?.status ?? 404, body: errorBody(code) };
    }
  };
}
