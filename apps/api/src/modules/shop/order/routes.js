// Order API surface (step 398). Pure handler factory; shared
// wiring/OpenAPI are the Coordinator's — not claimed live until
// wired. Actor, tenant and role come from the host session
// argument, never body/query: role/tenantId/status spoofs are
// dropped by the field whitelists before the service sees them,
// while fake-state fields (delivered, paymentVerified, discount,
// shipping…) are forwarded on purpose so the service rejects
// them loudly instead of silently ignoring them.
import { errorBody, OrderError } from "./errors.js";
import { screenForOrder, screenForOrders, screenForReceipt,
  screenForRefundRequest } from "./screen.js";

export const ORDER_ROUTES = Object.freeze([
  "POST /api/orders",
  "GET /api/orders/me",
  "GET /api/orders/sold",
  "GET /api/orders",
  "GET /api/orders/me/screen",
  "GET /api/orders/{id}",
  "POST /api/orders/{id}/verify-payment",
  "POST /api/orders/{id}/fulfil",
  "POST /api/orders/{id}/cancel",
  "POST /api/orders/{id}/refund-request",
  "POST /api/orders/{id}/refund-decision",
  "POST /api/orders/{id}/refund-process",
  "POST /api/orders/{id}/dispute",
  "POST /api/orders/{id}/dispute-resolve",
  "GET /api/orders/{id}/receipt",
  "POST /api/orders/{id}/receipt/export",
  "GET /api/orders/{id}/access",
  "GET /api/orders/{id}/audit",
  "GET /api/orders/{id}/screen",
  "GET /api/orders/{id}/refund-screen",
]);

const ID = "([A-Za-z0-9][A-Za-z0-9._-]{0,127})";
const ORDER_PATH = new RegExp(`^/api/orders/${ID}$`);
const ACTION_PATH = new RegExp(
  `^/api/orders/${ID}/(verify-payment|fulfil|cancel|refund-request|` +
  `refund-decision|refund-process|dispute|dispute-resolve|receipt|` +
  `access|audit|screen|refund-screen)$`);
const EXPORT_PATH = new RegExp(`^/api/orders/${ID}/receipt/export$`);

const pick = (body, fields) => Object.fromEntries(
  fields.filter((f) => body?.[f] !== undefined)
    .map((f) => [f, body[f]]));

// Forwarded so the service can reject them, never store them.
const FORBIDDEN = [
  "status", "paymentVerified", "verified", "paid", "delivered",
  "fulfilled", "entitlementRef", "entitlementId", "refundedMinor",
  "discountMinor", "discountPercent", "compareAtMinor", "compareAt",
  "assetRef", "downloadUrl", "licenceKey", "licenseKey",
  "shippingAddress", "shipping", "weightGrams", "trackingNumber",
  "deliveryAddress", "salesCount", "rating",
];
const CREATE_FIELDS = [
  "buyerId", "sellerId", "checkoutRef", "paymentRef", "currency",
  "isFree", "totalMinor", "items", "idempotencyKey",
  "buyerIsChild", "buyerGuardianConsent", "buyerAgeYears",
  ...FORBIDDEN,
];

export function createOrderRoutes(service) {
  return async function handle(
      { method, path, actor, query = {}, body = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const orderMatch = clean.match(ORDER_PATH);
    const actionMatch = clean.match(ACTION_PATH);
    const exportMatch = clean.match(EXPORT_PATH);
    const reserved = ["me", "sold"].includes(orderMatch?.[1]);
    const known = clean === "/api/orders" ||
      clean === "/api/orders/me" || clean === "/api/orders/sold" ||
      clean === "/api/orders/me/screen" ||
      Boolean((orderMatch && !reserved) || actionMatch || exportMatch);
    try {
      if (method === "POST" && clean === "/api/orders") {
        const data = await service.createOrder(
          actor, pick(body, CREATE_FIELDS));
        return { status: data.duplicate ? 200 : 201, body: { data } };
      }
      if (method === "GET" && clean === "/api/orders/me") {
        const data = service.listMine(actor, pick(query, ["status"]));
        if (query.format === "screen")
          return { status: 200,
            body: { html: screenForOrders(data, locale) } };
        return { status: 200, body: { data } };
      }
      if (method === "GET" && clean === "/api/orders/me/screen")
        return { status: 200, body: { html: screenForOrders(
          service.listMine(actor, pick(query, ["status"])), locale) } };
      if (method === "GET" && clean === "/api/orders/sold")
        return { status: 200, body: { data: service.listSold(
          actor, pick(query, ["status"])) } };
      if (method === "GET" && clean === "/api/orders")
        return { status: 200, body: { data: service.listOrders(
          actor, pick(query, ["status"])) } };
      if (exportMatch && method === "POST")
        return { status: 200, body: { data: await service.exportReceipt(
          actor, exportMatch[1]) } };
      if (orderMatch && !reserved && method === "GET") {
        const data = service.getOrder(actor, orderMatch[1]);
        if (query.format === "screen")
          return { status: 200,
            body: { html: screenForOrder(data, locale) } };
        return { status: 200, body: { data } };
      }
      if (actionMatch) {
        const [, id, action] = actionMatch;
        if (method === "POST" && action === "verify-payment")
          return { status: 200, body: { data: await service.verifyPayment(
            actor, id, pick(body, ["paymentRef", ...FORBIDDEN])) } };
        if (method === "POST" && action === "fulfil")
          return { status: 200,
            body: { data: await service.fulfil(actor, id) } };
        if (method === "POST" && action === "cancel")
          return { status: 200, body: { data: service.cancel(
            actor, id, pick(body, ["reason", "expectedVersion",
              ...FORBIDDEN])) } };
        if (method === "POST" && action === "refund-request") {
          const data = service.requestRefund(actor, id,
            pick(body, ["reason", "itemIds", "amountMinor",
              "idempotencyKey", ...FORBIDDEN]));
          return { status: data.duplicate ? 200 : 201, body: { data } };
        }
        if (method === "POST" && action === "refund-decision")
          return { status: 200,
            body: { data: await service.decideRefund(actor, id,
              pick(body, ["decision", "reason", "expectedVersion",
                ...FORBIDDEN])) } };
        if (method === "POST" && action === "refund-process") {
          const data = await service.processRefund(actor, id);
          return { status: data.processing === "pending" ? 202 : 200,
            body: { data } };
        }
        if (method === "POST" && action === "dispute")
          return { status: 201, body: { data: service.openDispute(
            actor, id, pick(body, ["reason", ...FORBIDDEN])) } };
        if (method === "POST" && action === "dispute-resolve")
          return { status: 200,
            body: { data: await service.resolveDispute(actor, id,
              pick(body, ["outcome", "reason", ...FORBIDDEN])) } };
        if (method === "GET" && action === "receipt") {
          const data = service.getReceipt(actor, id);
          if (query.format === "screen")
            return { status: 200,
              body: { html: screenForReceipt(data, locale) } };
          return { status: 200, body: { data } };
        }
        if (method === "GET" && action === "access")
          return { status: 200, body: { data: service.checkAccess(
            actor, id, pick(query, ["itemId", "productId"])) } };
        if (method === "GET" && action === "audit")
          return { status: 200,
            body: { data: service.listAudit(actor, id) } };
        if (method === "GET" && action === "screen")
          return { status: 200, body: { html: screenForOrder(
            service.getOrder(actor, id), locale) } };
        if (method === "GET" && action === "refund-screen")
          return { status: 200, body: { html: screenForRefundRequest(
            service.getOrder(actor, id), locale) } };
      }
      if (known) return { status: 405, body: errorBody("METHOD_NOT_ALLOWED") };
      return { status: 404, body: errorBody("NOT_FOUND") };
    } catch (e) {
      if (e instanceof OrderError)
        return { status: e.status, body: errorBody(e.code, e.extra) };
      throw e;
    }
  };
}
