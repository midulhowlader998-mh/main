// Refund-owned API surface (step 123), spec paths:
//   POST /api/billing/invoices/{id}/refunds   GET /api/billing/refunds
//   POST /api/admin/refunds/{id}/approve
// plus the rejection companion the in-scope approve/reject flow needs:
//   POST /api/admin/refunds/{id}/reject
// Pure handler: actor comes from the host session argument, never the
// body. Shared wiring/OpenAPI are the Coordinator's; not claimed live
// until wired. Provider registration and provider verification are
// host-only, never routed.
import { errorMessages, fail } from "./errors.js";
import { findForbiddenField } from "../adapter/forbidden-fields.js";
import { screenForRefund, screenForRefundList, screenForError } from "./screen.js";

function assertBodyClean(body) {
  const found = findForbiddenField(body);
  if (found)
    fail(found.kind === "card" ? "CARD_DATA_FORBIDDEN" : "SECRET_DATA_FORBIDDEN",
      { field: found.field });
}

export const REFUND_ROUTES = Object.freeze([
  "POST /api/billing/invoices/{id}/refunds",
  "GET /api/billing/refunds",
  "POST /api/admin/refunds/{id}/approve",
  "POST /api/admin/refunds/{id}/reject",
]);

export function createRefundRoutes(service) {
  return async function handle({ method, path, actor, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    try {
      if (!actor?.tenantId || !actor?.accountId)
        return { status: 401, body: { error: { code: "UNAUTHENTICATED",
          messages: errorMessages("UNAUTHENTICATED") },
          screen: screenForError("UNAUTHENTICATED", locale) } };
      const clean = String(path ?? "").split("?")[0];
      const invoiceMatch = /^\/api\/billing\/invoices\/([^/]+)\/refunds$/.exec(clean);
      const approveMatch = /^\/api\/admin\/refunds\/([^/]+)\/approve$/.exec(clean);
      const rejectMatch = /^\/api\/admin\/refunds\/([^/]+)\/reject$/.exec(clean);
      if (method === "POST" && invoiceMatch) {
        assertBodyClean(body);
        // body actor/paid-amount/currency fields are ignored on
        // purpose: the server reads the paid amount from the invoice.
        const { refund, deduplicated } = await service.requestRefund({ actor,
          invoiceId: decodeURIComponent(invoiceMatch[1]),
          tenantId: body.tenantId, amountMinor: body.amountMinor,
          reason: body.reason, lines: body.lines,
          providerId: body.providerId, idempotencyKey: body.idempotencyKey });
        return { status: deduplicated ? 200 : 201,
          body: { refund, deduplicated,
                  screen: screenForRefund(refund, locale, actor) } };
      }
      if (method === "GET" && clean === "/api/billing/refunds") {
        const refunds = service.listRefunds({ actor,
          tenantId: query.tenantId, invoiceId: query.invoiceId,
          status: query.status,
          limit: query.limit === undefined ? undefined : Number(query.limit) });
        return { status: 200,
          body: { refunds, screen: screenForRefundList(refunds, locale, actor) } };
      }
      if (method === "POST" && approveMatch) {
        assertBodyClean(body);
        const { refund, deduplicated } = await service.approveRefund({ actor,
          refundId: decodeURIComponent(approveMatch[1]) });
        return { status: 200,
          body: { refund, deduplicated,
                  screen: screenForRefund(refund, locale, actor) } };
      }
      if (method === "POST" && rejectMatch) {
        assertBodyClean(body);
        const { refund, deduplicated } = await service.rejectRefund({ actor,
          refundId: decodeURIComponent(rejectMatch[1]), reason: body.reason });
        return { status: 200,
          body: { refund, deduplicated,
                  screen: screenForRefund(refund, locale, actor) } };
      }
      const known = invoiceMatch || approveMatch || rejectMatch ||
        clean === "/api/billing/refunds";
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
