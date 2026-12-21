// Tax-owned API surface (step 133): exactly the three spec paths.
// Pure handler; actor comes from the host session argument, never the body.
// Shared wiring/OpenAPI are the Coordinator's; not claimed live until wired.
import { errorBody } from "./errors.js";

export function createTaxRoutes(service) {
  return async function handle({ method, path, actor, body = {}, query = {}, headers = {} } = {}) {
    try {
      if (!actor?.accountId || !actor?.role)
        return { status: 401, body: { error: { code: "UNAUTHENTICATED",
          message: { bn: "সাইন ইন প্রয়োজন।", en: "Sign in required." } } } };
      const clean = String(path ?? "").split("?")[0];
      if (clean === "/api/admin/tax/rules" && method === "GET")
        return { status: 200, body: service.listRules(actor,
          { serviceType: query.serviceType, country: query.country,
            limit: query.limit, cursor: query.cursor }) };
      if (clean === "/api/admin/tax/rules" && method === "POST") {
        // Body actor/tenant/role fields are ignored on purpose.
        const r = await service.createRule(actor, { ...body,
          idempotencyKey: headers["idempotency-key"] ?? body?.idempotencyKey });
        return { status: 201, body: r };
      }
      if (clean === "/api/billing/tax/preview" && method === "POST")
        return { status: 200, body: await service.preview(actor, body) };
      if (clean === "/api/admin/tax/rules" || clean === "/api/billing/tax/preview")
        return { status: 405, body: { error: { code: "METHOD_NOT_ALLOWED",
          message: { bn: "পদ্ধতি অনুমোদিত নয়।", en: "Method not allowed." } } } };
      return { status: 404, body: { error: { code: "NOT_FOUND",
        message: { bn: "পাওয়া যায়নি।", en: "Not found." } } } };
    } catch (e) {
      return { status: e.status ?? 500, body: errorBody(e) };
    }
  };
}
