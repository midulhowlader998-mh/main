// Refund HTTP surface (step 403). Pure handler factory, NOT wired into
// the shared server; the Coordinator binds it and the ports/can().
// Actor/tenant come from the host session only; body fields naming a
// user/tenant/amount-paid/status are never read — handlers allowlist.
import { RefundFlowError } from "./errors.js";
import { screenForRefund, screenForRefundList } from "./screen.js";

export const REFUND_FLOW_ROUTES = Object.freeze([
  "POST /api/refunds", "GET /api/refunds", "GET /api/refunds/{id}",
  "POST /api/refunds/{id}/decide", "POST /api/refunds/{id}/execute",
  "POST /api/refunds/{id}/request-info", "POST /api/refunds/{id}/respond-info",
  "POST /api/refunds/{id}/evidence", "POST /api/refunds/{id}/retry-revocation",
  "GET /api/refunds/{id}/screen",
]);
const STATUS_BY_CODE = {
  VALIDATION: 400, REASON_REQUIRED: 400, REVOCATION_RULE: 400,
  ACTOR_REQUIRED: 401, FORBIDDEN: 403, SELF_DECISION_FORBIDDEN: 403,
  SAME_APPROVER: 403, EXECUTOR_MUST_DIFFER: 403, NOT_FOUND: 404,
  INVALID_STATE: 409, DUPLICATE_REFUND: 409, IDEMPOTENCY_CONFLICT: 409,
  ORDER_NOT_REFUNDABLE: 422, POLICY_EXPIRED: 422, AMOUNT_EXCEEDS_PAID: 422,
  PROVIDER_RESULT_MISMATCH: 422, PROVIDER_PORT_UNBOUND: 503,
  LEDGER_PORT_UNBOUND: 503, ENTITLEMENT_PORT_UNBOUND: 503,
};
const ID = "([A-Za-z0-9][A-Za-z0-9._-]{0,127})";
const ACTION = new RegExp(`^/api/refunds/${ID}/(decide|execute|request-info|respond-info|evidence|retry-revocation)$`);
const ONE = new RegExp(`^/api/refunds/${ID}$`);
const SCREEN = new RegExp(`^/api/refunds/${ID}/screen$`);

export function createRefundFlowRoutes(service) {
  return async function handle({ method, path, actor, query = {}, body = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    try {
      if (method === "POST" && clean === "/api/refunds")
        return created(await service.createRefund(actor, {
          orderId: body?.orderId, amountMinor: body?.amountMinor,
          reasonCode: body?.reasonCode, note: body?.note,
          evidenceRefs: body?.evidenceRefs ?? [],
          idempotencyKey: body?.idempotencyKey }));
      if (method === "GET" && clean === "/api/refunds") {
        const data = service.listRefunds(actor, { scope: query.scope ?? "mine" });
        return query.format === "screen"
          ? { status: 200, body: { html: screenForRefundList(data, locale) } } : ok(data);
      }
      const sm = clean.match(SCREEN);
      if (method === "GET" && sm)
        return { status: 200, body: { html: screenForRefund(
          service.getRefund(actor, { refundId: sm[1] }), locale) } };
      const one = clean.match(ONE);
      if (method === "GET" && one)
        return ok(service.getRefund(actor, { refundId: one[1] }));
      const am = clean.match(ACTION);
      if (method === "POST" && am) {
        const [, refundId, action] = am;
        if (action === "decide") return ok(service.decide(actor, { refundId,
          decision: body?.decision, reasonCode: body?.reasonCode,
          revokeEntitlementIds: body?.revokeEntitlementIds ?? null }));
        if (action === "execute") {
          const data = await service.execute(actor,
            { refundId, idempotencyKey: body?.idempotencyKey });
          // Blocked is an honest 503 with the record, never a success claim.
          return data.blocked ? { status: 503, body: { data, error: {
            code: data.blocked } } } : ok(data);
        }
        if (action === "request-info") return ok(service.requestInfo(actor,
          { refundId, reasonCode: body?.reasonCode }));
        if (action === "respond-info") return ok(service.respondInfo(actor,
          { refundId, note: body?.note }));
        if (action === "evidence") return ok(service.addEvidence(actor,
          { refundId, ref: body?.ref, shared: body?.shared }));
        return ok(await service.retryRevocation(actor, { refundId }));
      }
      return { status: 404, body: { error: { code: "NOT_FOUND",
        messageBn: "খুঁজে পাওয়া যায়নি", messageEn: "Not found" } } };
    } catch (err) {
      if (err instanceof RefundFlowError)
        return { status: STATUS_BY_CODE[err.code] ?? 400, body: { error: {
          code: err.code, messageBn: err.messageBn, messageEn: err.messageEn,
          ...(err.detail ? { detail: err.detail } : {}) } } };
      throw err;
    }
  };
}
const ok = (data) => ({ status: 200, body: { data } });
const created = (data) => ({ status: 201, body: { data } });
