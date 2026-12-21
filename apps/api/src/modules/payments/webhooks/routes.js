// Webhook-owned API surface (step 118), spec paths:
//   POST /api/webhooks/payments/{provider}
//   GET  /api/admin/webhooks/events
// plus the detail/reprocess pair the admin screen needs:
//   GET  /api/admin/webhooks/events/{id}
//   POST /api/admin/webhooks/events/{id}/reprocess
// Pure handler: the webhook route takes the RAW body exactly as received
// (a parsed object is refused — re-serializing breaks signature proof);
// admin actor comes from the host session argument, never the body.
// Shared wiring/OpenAPI are the Coordinator's; not claimed live until
// wired with raw-body preservation.
import { errorMessages } from "./errors.js";
import { screenForEventDetail, screenForEventList } from "./screen.js";

export const WEBHOOK_ROUTES = Object.freeze([
  "POST /api/webhooks/payments/{provider}",
  "GET /api/admin/webhooks/events",
  "GET /api/admin/webhooks/events/{id}",
  "POST /api/admin/webhooks/events/{id}/reprocess",
]);

const OUTCOME_CODE = {
  rejected_signature: "SIGNATURE_INVALID",
  rejected_stale: "TIMESTAMP_STALE",
  rejected_malformed: "MALFORMED_BODY",
  rejected_too_large: "PAYLOAD_TOO_LARGE",
  provider_not_configured: "PROVIDER_NOT_CONFIGURED",
  provider_disabled: "PROVIDER_DISABLED",
  quarantined_conflict: "EVENT_CONFLICT",
  rate_limited: "RATE_LIMITED",
  settlement_pending: "SETTLEMENT_PENDING",
};

export function createWebhookRoutes(service) {
  return async function handle({ method, path, actor, rawBody, headers = {},
                                 body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    try {
      const clean = String(path ?? "").split("?")[0];
      const hookMatch = /^\/api\/webhooks\/payments\/([^/]+)$/.exec(clean);
      const detailMatch = /^\/api\/admin\/webhooks\/events\/([^/]+)$/.exec(clean);
      const reprocessMatch = /^\/api\/admin\/webhooks\/events\/([^/]+)\/reprocess$/.exec(clean);

      if (method === "POST" && hookMatch) {
        const signatureHeader = headers["x-webhook-signature"] ??
          headers["x-signature"] ?? headers.signature ?? null;
        const result = await service.receive({
          providerId: decodeURIComponent(hookMatch[1]), rawBody, signatureHeader });
        const code = OUTCOME_CODE[result.outcome];
        return { status: result.httpStatus, body: {
          outcome: result.outcome, deduplicated: result.deduplicated,
          event: result.event,
          ...(code ? { error: { code, messages: errorMessages(code) } } : {}),
        } };
      }
      if (method === "GET" && clean === "/api/admin/webhooks/events") {
        const { events, total, nextCursor } = service.listEvents({ actor,
          providerId: query.providerId ?? null, status: query.status ?? null,
          limit: query.limit ? Number(query.limit) : 50,
          beforeSeq: query.beforeSeq ? Number(query.beforeSeq) : null });
        return { status: 200, body: { events, total, nextCursor,
          screen: screenForEventList(events, locale) } };
      }
      if (method === "GET" && detailMatch) {
        const event = service.getEvent(
          { actor, recordId: decodeURIComponent(detailMatch[1]) });
        return { status: 200, body: { event, screen: screenForEventDetail(event, locale) } };
      }
      if (method === "POST" && reprocessMatch) {
        const result = await service.reprocess(
          { actor, recordId: decodeURIComponent(reprocessMatch[1]) });
        return { status: result.httpStatus, body: {
          outcome: result.outcome, deduplicated: result.deduplicated,
          event: result.event, screen: screenForEventDetail(result.event, locale) } };
      }
      const known = hookMatch || detailMatch || reprocessMatch ||
        clean === "/api/admin/webhooks/events";
      const code = known ? "METHOD_NOT_ALLOWED" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) } } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      return { status: e.statusCode ?? 500,
        body: { error: { code, messages: errorMessages(code),
                ...(e.details ? { details: e.details } : {}) } } };
    }
  };
}
