// Accessibility API surface (step 168), spec path:
//   GET /api/admin/accessibility/report   (read-only)
// Screen-level rules live in audit.js/screen.js. There is no write
// route: screens register and checks run host-side only, so a fake
// passing report cannot be planted. Actor comes from the host
// session argument, never query/body. Shared wiring/OpenAPI are the
// Coordinator's; not claimed live until wired.
import { reportScreenModel } from "./screen.js";
import { A11yError } from "./service.js";

export const ACCESSIBILITY_ROUTES = Object.freeze(
  ["GET /api/admin/accessibility/report"]);
const PATH = "/api/admin/accessibility/report";
const MESSAGES = {
  UNAUTHENTICATED: { bn: "প্রবেশ করা হয়নি।", en: "Not signed in." },
  PERMISSION_DENIED: { bn: "এই রিপোর্ট দেখার অনুমতি নেই।",
    en: "You do not have permission to view this report." },
  NOT_FOUND: { bn: "পাওয়া যায়নি।", en: "Not found." },
  METHOD_NOT_ALLOWED: { bn: "এই পদ্ধতি চলবে না।", en: "Method not allowed." },
  VALIDATION_FAILED: { bn: "তথ্য ঠিক নেই।", en: "Invalid input." },
};
const errorBody = (code) => ({ error: { code,
  message: MESSAGES[code] ?? MESSAGES.NOT_FOUND } });

export function createAccessibilityRoutes(service) {
  return async function handle({ method, path, actor, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    try {
      if (clean !== PATH)
        return { status: 404, body: errorBody("NOT_FOUND") };
      if (method !== "GET")
        return { status: 405, body: errorBody("METHOD_NOT_ALLOWED") };
      // query.role ignored on purpose; tenant scope is bound from
      // the session actor inside reportFor (platform_admin may pass
      // an explicit tenant filter, tenant_admin may not escape).
      const report = service.reportFor(actor,
        { tenantId: query.tenantId });
      return { status: 200, body: { data: report,
        screen: reportScreenModel(report, locale) } };
    } catch (e) {
      if (e instanceof A11yError)
        return { status: e.status, body: errorBody(e.code) };
      return { status: 500, body: { error: { code: "INTERNAL",
        message: { bn: "ভেতরে সমস্যা হয়েছে।", en: "Internal error." } } } };
    }
  };
}
