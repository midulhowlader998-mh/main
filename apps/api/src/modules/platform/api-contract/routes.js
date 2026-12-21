// API-contract routes (step 173), spec paths:
//   GET  /api/openapi.json                            (published only)
//   GET  /api/developer/api-contract/versions          (dev/qa/admin)
//   POST /api/developer/api-contract/versions          (dev/admin)
//   POST /api/developer/api-contract/versions/:v/publish
//   GET  /api/developer/api-contract/test-results      (tenant-scoped)
//   POST /api/developer/api-contract/test-results      (qa/admin)
// Actor comes from the host session argument, never query/body, so a
// forged role/tenant in the request cannot widen permission. Shared
// wiring/OpenAPI/PROGRESS are the Coordinator's; not claimed live.
import { randomUUID } from "node:crypto";
import { ApiContractError } from "./service.js";
import { docsScreen, testResultsScreen } from "./screen.js";

export const API_CONTRACT_ROUTES = Object.freeze([
  "GET /api/openapi.json",
  "GET /api/developer/api-contract/versions",
  "POST /api/developer/api-contract/versions",
  "POST /api/developer/api-contract/versions/:version/publish",
  "GET /api/developer/api-contract/test-results",
  "POST /api/developer/api-contract/test-results",
]);

const KNOWN = [
  /^\/api\/openapi\.json$/,
  /^\/api\/developer\/api-contract\/versions$/,
  /^\/api\/developer\/api-contract\/versions\/[^/]+\/publish$/,
  /^\/api\/developer\/api-contract\/test-results$/,
];

export function createApiContractRoutes(service) {
  const ok = (status, data) =>
    ({ status, body: { data, requestId: randomUUID() } });
  const errBody = (code, status, bn, en, details) => ({
    status,
    body: { error: { code, message: { bn, en },
      ...(details ? { details } : {}) }, requestId: randomUUID() },
  });

  return async function handle({ method, path, actor, query = {},
      body = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    try {
      if (method === "GET" && clean === "/api/openapi.json")
        return ok(200, service.openApiDocument());
      if (method === "GET" &&
          clean === "/api/developer/api-contract/versions") {
        const versions = service.listVersions(actor);
        const contract = service.publishedContract();
        return ok(200, { versions,
          screen: docsScreen(contract, { locale,
            published: Boolean(contract) }) });
      }
      if (method === "POST" &&
          clean === "/api/developer/api-contract/versions")
        return ok(201, service.registerVersion(actor, body?.contract));
      const publish = clean.match(
        /^\/api\/developer\/api-contract\/versions\/([^/]+)\/publish$/);
      if (method === "POST" && publish)
        return ok(200, service.publish(actor,
          decodeURIComponent(publish[1])));
      if (method === "GET" &&
          clean === "/api/developer/api-contract/test-results") {
        const results = service.listTestResults(actor,
          { version: query.version });
        return ok(200, { results,
          screen: testResultsScreen(results, { locale }) });
      }
      if (method === "POST" &&
          clean === "/api/developer/api-contract/test-results")
        return ok(201, service.recordTestResult(actor, body));
      if (KNOWN.some((re) => re.test(clean)))
        return errBody("METHOD_NOT_ALLOWED", 405,
          "এই পথে এই পদ্ধতি চলবে না।",
          "This method is not allowed on this path.");
      return errBody("NOT_FOUND", 404, "খুঁজে পাওয়া যায়নি।", "Not found.");
    } catch (e) {
      if (e instanceof ApiContractError)
        return errBody(e.code, e.status, e.messageBnEn.bn,
          e.messageBnEn.en, e.details);
      return errBody("INTERNAL_ERROR", 500,
        "ভেতরে সমস্যা হয়েছে, কাজটি হয়নি।",
        "Something went wrong inside; nothing was saved.");
    }
  };
}
