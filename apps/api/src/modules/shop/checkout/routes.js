// Checkout API surface (step 393). Pure handler factory; shared
// wiring/OpenAPI are the Coordinator's — not claimed live until
// wired. Actor, tenant, role and child/age claims come from the host
// session argument, never body/query: any role/tenantId/status/
// buyerId in the payload is dropped by the field whitelists before
// the service sees it. Caller-sent amount and physical-goods fields
// are forwarded on purpose so the service rejects them loudly
// instead of silently ignoring them.
import { errorBody, CheckoutError } from "./errors.js";
import { screenForCart, screenForCheckout } from "./screen.js";

export const CHECKOUT_ROUTES = Object.freeze([
  "GET /api/checkout/cart",
  "POST /api/checkout/cart/items",
  "DELETE /api/checkout/cart/items/{productId}",
  "POST /api/checkout/cart/clear",
  "GET /api/checkout/cart/screen",
  "POST /api/checkout/coupons",
  "POST /api/checkout/coupons/{id}/deactivate",
  "POST /api/checkout/sessions",
  "GET /api/checkout/sessions/{id}",
  "POST /api/checkout/sessions/{id}/pay",
  "POST /api/checkout/sessions/{id}/cancel",
  "GET /api/checkout/sessions/{id}/audit",
  "GET /api/checkout/sessions/{id}/screen",
  "GET /api/checkout/seller/summary",
]);

const ID = "([A-Za-z0-9][A-Za-z0-9._-]{0,127})";
const ITEM_PATH = new RegExp(`^/api/checkout/cart/items/${ID}$`);
const SESSION_PATH = new RegExp(`^/api/checkout/sessions/${ID}$`);
const SESSION_ACTION_PATH = new RegExp(
  `^/api/checkout/sessions/${ID}/(pay|cancel|audit|screen)$`);
const COUPON_PATH = new RegExp(`^/api/checkout/coupons/${ID}/deactivate$`);

const pick = (body, fields) => Object.fromEntries(
  fields.filter((f) => body?.[f] !== undefined).map((f) => [f, body[f]]));

// Forwarded so the service can reject them, never store them.
const FORBIDDEN = [
  "shippingAddress", "shipping", "weightGrams", "weight", "dimensions",
  "trackingNumber", "inventoryLocation", "stockLocation", "deliveryAddress",
  "priceMinor", "unitPriceMinor", "totalMinor", "subtotalMinor",
  "discountMinor", "discountPercent", "price", "total", "amount", "discount",
];

export function createCheckoutRoutes(service) {
  return async function handle({ method, path, actor, query = {}, body = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const itemMatch = clean.match(ITEM_PATH);
    const sessionMatch = clean.match(SESSION_PATH);
    const actionMatch = clean.match(SESSION_ACTION_PATH);
    const couponMatch = clean.match(COUPON_PATH);
    const known = [
      "/api/checkout/cart", "/api/checkout/cart/items",
      "/api/checkout/cart/clear", "/api/checkout/cart/screen",
      "/api/checkout/coupons", "/api/checkout/sessions",
      "/api/checkout/seller/summary",
    ].includes(clean) ||
      Boolean(itemMatch || sessionMatch || actionMatch || couponMatch);
    try {
      if (method === "GET" && clean === "/api/checkout/cart")
        return { status: 200, body: { data: await service.getCart(actor) } };
      if (method === "GET" && clean === "/api/checkout/cart/screen")
        return { status: 200, body: { html: screenForCart(await service.getCart(actor), locale) } };
      if (method === "POST" && clean === "/api/checkout/cart/items")
        return { status: 200, body: { data: await service.addToCart(actor,
          pick(body, ["productId", "quantity", ...FORBIDDEN, "amountMinor"])) } };
      if (method === "DELETE" && itemMatch)
        return { status: 200, body: { data: await service.removeFromCart(actor, itemMatch[1]) } };
      if (method === "POST" && clean === "/api/checkout/cart/clear")
        return { status: 200, body: { data: await service.clearCart(actor) } };
      if (method === "POST" && clean === "/api/checkout/coupons")
        return { status: 201, body: { data: await service.createCoupon(actor,
          pick(body, ["code", "percent", "amountMinor", "currency",
            "minSubtotalMinor", "maxRedemptions", "expiresAt", ...FORBIDDEN])) } };
      if (method === "POST" && couponMatch)
        return { status: 200, body: { data: await service.deactivateCoupon(actor, couponMatch[1]) } };
      if (method === "POST" && clean === "/api/checkout/sessions") {
        const data = await service.createSession(actor,
          pick(body, ["couponCode", "idempotencyKey", ...FORBIDDEN, "amountMinor"]));
        return { status: data.duplicate ? 200 : 201, body: { data } };
      }
      if (method === "GET" && sessionMatch)
        return { status: 200, body: { data: service.getSession(actor, sessionMatch[1]) } };
      if (method === "GET" && clean === "/api/checkout/seller/summary")
        return { status: 200, body: { data: service.sellerSummary(actor) } };
      if (actionMatch) {
        const [, id, action] = actionMatch;
        if (method === "POST" && action === "pay") {
          const data = await service.pay(actor, id,
            pick(body, ["paymentRef", "idempotencyKey", ...FORBIDDEN, "amountMinor"]));
          return { status: 200, body: { data } };
        }
        if (method === "POST" && action === "cancel")
          return { status: 200, body: { data: await service.cancelSession(actor, id) } };
        if (method === "GET" && action === "audit")
          return { status: 200, body: { data: service.listAudit(actor, id) } };
        if (method === "GET" && action === "screen")
          return { status: 200, body: { html: screenForCheckout(service.getSession(actor, id), locale) } };
      }
      if (known) return { status: 405, body: errorBody("METHOD_NOT_ALLOWED") };
      return { status: 404, body: errorBody("NOT_FOUND") };
    } catch (e) {
      if (e instanceof CheckoutError)
        return { status: e.status, body: errorBody(e.code, e.extra) };
      throw e;
    }
  };
}
