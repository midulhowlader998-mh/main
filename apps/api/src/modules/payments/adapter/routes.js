// Adapter-owned API surface (step 113), spec paths:
//   POST /api/payments/checkout        POST /api/payments/verify
//   GET  /api/payments/attempts/{id}
// Pure handler: actor comes from the host session argument, never the
// body. Shared wiring/OpenAPI are the Coordinator's; not claimed live
// until wired. Provider registration is host-only, never routed.
import { errorMessages, fail } from "./errors.js";
import { findForbiddenField } from "./forbidden-fields.js";
import { screenForAttempt, screenForError } from "./screen.js";

/* Card/secret fields anywhere in the body (arrays included) are
 * refused before the allowlist drops the rest; field-name matching
 * is boundary-based, so companyName passes (forbidden-fields.js). */
function assertBodyClean(body) {
  const found = findForbiddenField(body);
  if (found)
    fail(found.kind === "card" ? "CARD_DATA_FORBIDDEN" : "SECRET_DATA_FORBIDDEN",
      { field: found.field });
}

export const PAYMENT_ADAPTER_ROUTES = Object.freeze([
  "POST /api/payments/checkout",
  "POST /api/payments/verify",
  "GET /api/payments/attempts/{id}",
]);

export function createPaymentAdapterRoutes(service) {
  return async function handle({ method, path, actor, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    try {
      if (!actor?.tenantId || !actor?.accountId)
        return { status: 401, body: { error: { code: "UNAUTHENTICATED",
          messages: errorMessages("UNAUTHENTICATED") }, screen: screenForError("UNAUTHENTICATED", locale) } };
      const clean = String(path ?? "").split("?")[0];
      const attemptMatch = /^\/api\/payments\/attempts\/([^/]+)$/.exec(clean);
      if (method === "POST" && clean === "/api/payments/checkout") {
        assertBodyClean(body);
        // body actor/tenant/amount fields are ignored on purpose: the
        // server reads amount/currency from the invoice itself.
        const { attempt, deduplicated } = await service.checkout({ actor,
          invoiceId: body.invoiceId, providerId: body.providerId,
          idempotencyKey: body.idempotencyKey, returnUrl: body.returnUrl });
        return { status: deduplicated ? 200 : 201,
          body: { attempt, deduplicated, screen: screenForAttempt(attempt, locale) } };
      }
      if (method === "POST" && clean === "/api/payments/verify") {
        assertBodyClean(body);
        const { attempt, deduplicated } = await service.verify(
          { actor, attemptId: body.attemptId });
        return { status: 200,
          body: { attempt, deduplicated, screen: screenForAttempt(attempt, locale) } };
      }
      if (method === "GET" && attemptMatch) {
        const attempt = service.getAttempt(
          { actor, attemptId: decodeURIComponent(attemptMatch[1]) });
        return { status: 200, body: { attempt, screen: screenForAttempt(attempt, locale) } };
      }
      const known = clean === "/api/payments/checkout" || clean === "/api/payments/verify" || attemptMatch;
      const code = known ? "METHOD_NOT_ALLOWED" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) } } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      return { status: e.statusCode ?? 500,
        body: { error: { code, messages: errorMessages(code),
                ...(e.details ? { details: e.details } : {}) },
                screen: screenForError(code, locale) } };
    }
  };
}
