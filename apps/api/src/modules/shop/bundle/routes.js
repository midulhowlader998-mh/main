// Bundle HTTP surface (step 478). Pure handler factory — NOT wired into
// the shared server; the Coordinator wires it and binds the ports and
// can(). Actor and tenant come from the host session argument only;
// body fields naming a user or tenant are never read — handlers
// allowlist what they forward. Price-claim and physical-goods fields
// are forwarded on purpose so the service rejects them loudly (honest
// server-side pricing is a rule, not a filter).
import { BundleError } from "./errors.js";
import { screenForBundle, screenForLibrary, screenForBuilder } from "./screen.js";

export const BUNDLE_ROUTES = Object.freeze([
  "POST /api/bundles", "GET /api/bundles", "GET /api/bundles/mine",
  "GET /api/bundles/{slug}", "GET /api/bundles/{slug}/screen",
  "GET /api/bundles/{slug}/coupon-quote",
  "POST /api/bundles/{id}/revise", "POST /api/bundles/{id}/publish",
  "POST /api/bundles/{id}/pause", "POST /api/bundles/{id}/archive",
  "POST /api/bundles/{id}/refresh-availability",
  "POST /api/bundles/purchase-intents",
  "GET /api/bundles/purchase-intents/{id}",
  "POST /api/bundles/purchase-intents/{id}/confirm",
  "POST /api/bundles/purchase-intents/{id}/cancel",
  "POST /api/bundles/purchase-intents/{id}/refund-component",
  "POST /api/bundles/purchase-intents/{id}/dispute-component",
  "POST /api/bundles/purchase-intents/{id}/resolve-dispute",
  "GET /api/bundles/library", "GET /api/bundles/library/screen",
  "GET /api/bundles/ledger", "GET /api/bundles/audit",
]);

const STATUS_BY_CODE = {
  VALIDATION: 400, PHYSICAL_GOODS_FORBIDDEN: 400, PRICE_CLAIM_FORBIDDEN: 400,
  REASON_REQUIRED: 400, DUPLICATE_COMPONENT: 400, CURRENCY_MISMATCH: 400,
  ACTOR_REQUIRED: 401, FORBIDDEN: 403, SELF_PURCHASE_FORBIDDEN: 403,
  CO_SELLER_CONSENT_REQUIRED: 403, NOT_FOUND: 404, COMPONENT_NOT_FOUND: 404,
  SLUG_TAKEN: 409, INVALID_STATE: 409, IDEMPOTENCY_CONFLICT: 409,
  COMPONENT_NOT_PUBLISHED: 422, COMPONENT_UNAVAILABLE: 422,
  BUNDLE_PRICE_EXCEEDS_COMPONENTS: 422, ALREADY_OWNED_ALL: 422,
  AMOUNT_MISMATCH: 422, PAYMENT_NOT_VERIFIED: 422, REFUND_FAILED: 422,
  NOT_CHARGED: 422, LIMIT_EXCEEDED: 422,
  CATALOG_PORT_UNBOUND: 503, PAYMENT_PORT_UNBOUND: 503,
  ENTITLEMENT_PORT_UNBOUND: 503, REFUND_PORT_UNBOUND: 503,
};

const FORWARD_REJECT = [
  "weightGrams", "weight", "dimensions", "shippingAddress", "shippingMethod",
  "shippingMinor", "deliveryAddress", "inventoryLocation", "stock", "inventory",
  "courier", "trackingNumber", "warehouseId",
  "savingsMinor", "savings", "componentPrices", "componentPriceMinor",
  "allocations", "allocationMinor", "totalMinor", "sumMinor", "discountMinor",
  "compareAtMinor", "wasPriceMinor",
];
const pick = (body, fields) => Object.fromEntries(
  [...fields, ...FORWARD_REJECT]
    .filter((f) => body?.[f] !== undefined).map((f) => [f, body[f]]));

const ID = "([A-Za-z0-9][A-Za-z0-9._-]{0,127})";
const SLUG = "([a-z0-9]+(?:-[a-z0-9]+)*)";
const BUNDLE_ACTION = new RegExp(
  `^/api/bundles/${ID}/(revise|publish|pause|archive|refresh-availability)$`);
const INTENT_ACTION = new RegExp(
  `^/api/bundles/purchase-intents/${ID}/(confirm|cancel|refund-component|dispute-component|resolve-dispute)$`);
const INTENT_GET = new RegExp(`^/api/bundles/purchase-intents/${ID}$`);
const BUNDLE_GET = new RegExp(`^/api/bundles/${SLUG}$`);
const BUNDLE_SCREEN = new RegExp(`^/api/bundles/${SLUG}/screen$`);
const COUPON_QUOTE = new RegExp(`^/api/bundles/${SLUG}/coupon-quote$`);

export function createBundleRoutes(service) {
  return async function handle({ method, path, actor, query = {}, body = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    try {
      if (method === "POST" && clean === "/api/bundles") {
        const data = await service.createBundle(actor, pick(body,
          ["slug", "titleBn", "titleEn", "descriptionBn", "descriptionEn",
           "currency", "bundlePriceMinor", "componentIds"]));
        return query.format === "screen"
          ? { status: 201, body: { html: screenForBuilder(data, locale) } }
          : created(data);
      }
      if (method === "GET" && clean === "/api/bundles")
        return ok(service.listPublishedBundles(actor));
      if (method === "GET" && clean === "/api/bundles/mine")
        return ok(service.listMyBundles(actor));
      if (method === "GET" && clean === "/api/bundles/library")
        return ok(service.getLibrary(actor));
      if (method === "GET" && clean === "/api/bundles/library/screen")
        return { status: 200, body: { html: screenForLibrary(
          service.getLibrary(actor), locale) } };
      if (method === "GET" && clean === "/api/bundles/ledger")
        return ok(service.listLedger(actor));
      if (method === "GET" && clean === "/api/bundles/audit")
        return ok(service.listAudit(actor));
      const bs = clean.match(BUNDLE_SCREEN);
      if (method === "GET" && bs)
        return { status: 200, body: { html: screenForBundle(
          service.getBundleBySlug(actor, { slug: bs[1] }), locale) } };
      const cq = clean.match(COUPON_QUOTE);
      if (method === "GET" && cq)
        return ok(service.quoteWithCoupon(actor, { slug: cq[1],
          couponDiscountMinor: Number(query.couponDiscountMinor ?? 0) }));
      if (method === "POST" && clean === "/api/bundles/purchase-intents")
        return created(await service.createPurchaseIntent(actor, {
          bundleId: body?.bundleId, slug: body?.slug,
          idempotencyKey: body?.idempotencyKey, ...pick(body, []) }));
      const ia = clean.match(INTENT_ACTION);
      if (method === "POST" && ia) {
        const [, intentId, action] = ia;
        if (action === "confirm")
          return ok(await service.confirmPurchaseIntent(actor,
            { intentId, paymentRef: body?.paymentRef }));
        if (action === "cancel")
          return ok(service.cancelPurchaseIntent(actor, { intentId }));
        if (action === "refund-component")
          return ok(await service.refundComponent(actor,
            { intentId, componentId: body?.componentId, reason: body?.reason }));
        if (action === "dispute-component")
          return ok(service.raiseComponentDispute(actor,
            { intentId, componentId: body?.componentId, reason: body?.reason }));
        return ok(service.resolveComponentDispute(actor,
          { intentId, componentId: body?.componentId }));
      }
      const ig = clean.match(INTENT_GET);
      if (method === "GET" && ig)
        return ok(service.getPurchaseIntent(actor, { intentId: ig[1] }));
      const ba = clean.match(BUNDLE_ACTION);
      if (method === "POST" && ba) {
        const [, bundleId, action] = ba;
        if (action === "revise")
          return ok(await service.reviseBundle(actor, { bundleId,
            ...pick(body, ["bundlePriceMinor", "componentIds"]) }));
        if (action === "publish")
          return ok(await service.publishBundle(actor, { bundleId }));
        if (action === "pause") return ok(service.pauseBundle(actor, { bundleId }));
        if (action === "archive") return ok(service.archiveBundle(actor, { bundleId }));
        return ok(await service.refreshAvailability(actor, { bundleId }));
      }
      const bg = clean.match(BUNDLE_GET);
      if (method === "GET" && bg)
        return ok(service.getBundleBySlug(actor, { slug: bg[1] }));
      return { status: 404, body: { error: { code: "NOT_FOUND",
        messageBn: "খুঁজে পাওয়া যায়নি", messageEn: "Not found" } } };
    } catch (err) {
      if (err instanceof BundleError)
        return { status: STATUS_BY_CODE[err.code] ?? 400, body: { error: {
          code: err.code, messageBn: err.messageBn, messageEn: err.messageEn,
          ...(err.detail ? { detail: err.detail } : {}) } } };
      throw err;
    }
  };
}
const ok = (data) => ({ status: 200, body: { data } });
const created = (data) => ({ status: 201, body: { data } });
