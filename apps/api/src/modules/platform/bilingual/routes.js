// Bilingual API surface (step 368), spec paths only:
//   GET /api/i18n/catalog/{locale}   (any signed-in role)
//   PUT /api/users/me/locale         (own preference only)
// Factory only -- NOT wired into shared routing/OpenAPI; that is the
// Coordinator's step, and nothing here is claimed live until then.
// The actor comes from the host session argument, never from query
// or body: a body naming another account/tenant/role is ignored, so
// nobody can change another person's language setting through here.
// There is no write route for the catalog itself: translation values
// enter only through host-side registration with validation, so
// harmful text cannot be planted via the API.
import { languageToggle, screenForLanguageSettings } from "./screen.js";

export const BILINGUAL_ROUTES = Object.freeze([
  "GET /api/i18n/catalog/{locale}",
  "PUT /api/users/me/locale",
]);

const ERRORS = {
  UNAUTHENTICATED: { status: 401, bn: "প্রবেশ করুন", en: "Sign in required" },
  FORBIDDEN: { status: 403, bn: "অনুমতি নেই", en: "Forbidden" },
  VALIDATION_FAILED: { status: 400, bn: "ভুল অনুরোধ", en: "Invalid request" },
  NOT_FOUND: { status: 404, bn: "পাওয়া যায়নি", en: "Not found" },
  METHOD_NOT_ALLOWED: { status: 405, bn: "এই পদ্ধতি চলবে না", en: "Method not allowed" },
};

export function createBilingualRoutes(service) {
  return async function handle({ method, path, actor, body = {} } = {}) {
    const clean = String(path ?? "").split("?")[0];
    const errorBody = (code) => {
      const e = ERRORS[code] ?? ERRORS.VALIDATION_FAILED;
      return { status: e.status,
        body: { error: { code, message: { bn: e.bn, en: e.en } } } };
    };
    try {
      const catalogMatch = clean.match(/^\/api\/i18n\/catalog\/([A-Za-z-]{2,10})$/);
      if (method === "GET" && catalogMatch) {
        // Invalid locale (e.g. "fr") fails in the service with a
        // bilingual 400; the input itself is never echoed.
        const data = service.catalogFor({ actor, locale: catalogMatch[1] });
        return { status: 200, body: { data,
          screen: { controls: [languageToggle(data.locale)], toggleCount: 1 } } };
      }
      if (method === "PUT" && clean === "/api/users/me/locale") {
        const locale = body && typeof body === "object" ? body.locale : undefined;
        const preference = service.setPreference(actor, locale);
        return { status: 200, body: { data: { preference },
          screen: screenForLanguageSettings(
            { locale: preference.locale, preference }) } };
      }
      const known = Boolean(catalogMatch) ||
        clean === "/api/users/me/locale" ||
        /^\/api\/i18n\/catalog\//.test(clean);
      return errorBody(known ? "METHOD_NOT_ALLOWED" : "NOT_FOUND");
    } catch (e) {
      return errorBody(ERRORS[e?.code] ? e.code : "VALIDATION_FAILED");
    }
  };
}
