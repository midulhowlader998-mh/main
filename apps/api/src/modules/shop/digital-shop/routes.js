// Digital shop HTTP surface (step 383). Pure handler factory — NOT wired
// into the shared server; the Coordinator wires it. Actor and tenant come
// from the host session argument only; body fields naming a user or tenant
// (ownerId, tenantId, sellerId, isReviewer…) are never read — handlers
// allowlist what they forward. Physical-goods fields are forwarded on
// purpose so the service rejects them loudly (digital-only is a rule,
// not a filter). Reviewer powers are checked in the service via the
// host-injected can(); mounting without it can never mint a reviewer.
import { DigitalShopError } from "./errors.js";
import { screenForStorefront, screenForSettings } from "./screen.js";

export const DIGITAL_SHOP_ROUTES = Object.freeze([
  "GET /api/store", "GET /api/store/categories", "GET /api/store/listings",
  "PUT /api/store/settings", "POST /api/store", "POST /api/store/open",
  "POST /api/store/close", "POST /api/store/seller-verification",
  "POST /api/store/categories", "POST /api/store/listings",
  "POST /api/store/listings/{id}/submit-review",
  "POST /api/store/listings/{id}/review",
  "POST /api/store/listings/{id}/publish",
  "POST /api/store/listings/{id}/pause",
  "POST /api/store/purchase-intents",
  "POST /api/store/purchase-intents/{id}/confirm",
  "POST /api/store/purchase-intents/{id}/cancel",
  "GET /api/store/screen",
]);

const STATUS_BY_CODE = {
  VALIDATION: 400, PHYSICAL_GOODS_FORBIDDEN: 400, REASON_REQUIRED: 400,
  ACTOR_REQUIRED: 401, FORBIDDEN: 403, SELF_REVIEW_FORBIDDEN: 403,
  SELF_PURCHASE_FORBIDDEN: 403, NOT_FOUND: 404, SLUG_TAKEN: 409,
  INVALID_STATE: 409, IDEMPOTENCY_CONFLICT: 409, SELLER_NOT_VERIFIED: 422,
  STORE_NOT_OPEN: 422, AMOUNT_MISMATCH: 422, PAYMENT_NOT_VERIFIED: 422,
  LIMIT_EXCEEDED: 422, PAYMENT_PORT_UNBOUND: 503, ENTITLEMENT_PORT_UNBOUND: 503,
};

const PHYSICAL_FIELDS = [
  "weightGrams", "weight", "dimensions", "shippingAddress", "shippingMethod",
  "shippingMinor", "deliveryAddress", "inventoryLocation", "stock", "inventory",
  "courier", "trackingNumber", "warehouseId",
];
const pick = (body, fields) => Object.fromEntries(
  [...fields, ...PHYSICAL_FIELDS]
    .filter((f) => body?.[f] !== undefined).map((f) => [f, body[f]]));

const ID = "([A-Za-z0-9][A-Za-z0-9._-]{0,127})";
const LISTING_ACTION = new RegExp(`^/api/store/listings/${ID}/(submit-review|review|publish|pause)$`);
const INTENT_ACTION = new RegExp(`^/api/store/purchase-intents/${ID}/(confirm|cancel)$`);

export function createDigitalShopRoutes(service) {
  return async function handle({ method, path, actor, query = {}, body = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    try {
      if (method === "GET" && clean === "/api/store")
        return ok(service.getStorefront(actor, { storeSlug: query.slug }));
      if (method === "GET" && clean === "/api/store/categories")
        return ok(service.listCategories(actor, { storeSlug: query.slug }));
      if (method === "GET" && clean === "/api/store/listings")
        return ok(service.listListings(actor, {
          storeSlug: query.slug, categorySlug: query.category ?? null,
          kind: query.kind ?? null, query: query.q ?? null,
          sort: query.sort ?? "title",
          limit: query.limit !== undefined ? Number(query.limit) : 50,
          offset: query.offset !== undefined ? Number(query.offset) : 0,
        }));
      if (method === "GET" && clean === "/api/store/screen") {
        const store = service.getStorefront(actor, { storeSlug: query.slug });
        const { categories } = service.listCategories(actor, { storeSlug: query.slug });
        const { listings, total } = service.listListings(actor, {
          storeSlug: query.slug, categorySlug: query.category ?? null });
        return { status: 200, body: { html: screenForStorefront(
          { store, categories, listings, total, categorySlug: query.category ?? null }, locale) } };
      }
      if (method === "POST" && clean === "/api/store")
        return created(service.createStore(actor, pick(body,
          ["slug", "nameBn", "nameEn", "descriptionBn", "descriptionEn", "currency"])));
      if (method === "PUT" && clean === "/api/store/settings") {
        const data = service.updateSettings(actor, {
          storeId: body?.storeId,
          ...pick(body, ["defaultLocale", "supportEmail", "refundPolicyBn",
            "refundPolicyEn", "nameBn", "nameEn", "descriptionBn", "descriptionEn"]),
        });
        return query.format === "screen"
          ? { status: 200, body: { html: screenForSettings(data, locale) } } : ok(data);
      }
      if (method === "POST" && clean === "/api/store/open")
        return ok(service.openStore(actor, { storeId: body?.storeId }));
      if (method === "POST" && clean === "/api/store/close")
        return ok(service.closeStore(actor, { storeId: body?.storeId }));
      if (method === "POST" && clean === "/api/store/seller-verification")
        return ok(service.decideSellerVerification(actor, {
          storeId: body?.storeId, decision: body?.decision, reason: body?.reason }));
      if (method === "POST" && clean === "/api/store/categories")
        return created(service.createCategory(actor, {
          storeId: body?.storeId,
          ...pick(body, ["slug", "nameBn", "nameEn", "sortOrder"]) }));
      if (method === "POST" && clean === "/api/store/listings")
        return created(service.createListing(actor, {
          storeId: body?.storeId,
          ...pick(body, ["categoryId", "kind", "deliveryType", "titleBn", "titleEn",
            "descriptionBn", "descriptionEn", "priceMinor", "currency", "assetRef"]) }));
      const la = clean.match(LISTING_ACTION);
      if (method === "POST" && la) {
        const [, listingId, action] = la;
        if (action === "submit-review") return ok(service.submitForReview(actor, { listingId }));
        if (action === "review") return ok(service.reviewListing(actor, {
          listingId, decision: body?.decision, reason: body?.reason }));
        if (action === "publish") return ok(service.publishListing(actor, { listingId }));
        return ok(service.pauseListing(actor, { listingId }));
      }
      if (method === "POST" && clean === "/api/store/purchase-intents")
        return created(service.createPurchaseIntent(actor, {
          listingId: body?.listingId, idempotencyKey: body?.idempotencyKey,
          ...pick(body, []) }));
      const ia = clean.match(INTENT_ACTION);
      if (method === "POST" && ia) {
        const [, intentId, action] = ia;
        if (action === "confirm")
          return ok(await service.confirmPurchaseIntent(actor,
            { intentId, paymentRef: body?.paymentRef }));
        return ok(service.cancelPurchaseIntent(actor, { intentId }));
      }
      return { status: 404, body: { error: { code: "NOT_FOUND",
        messageBn: "খুঁজে পাওয়া যায়নি", messageEn: "Not found" } } };
    } catch (err) {
      if (err instanceof DigitalShopError)
        return { status: STATUS_BY_CODE[err.code] ?? 400, body: { error: {
          code: err.code, messageBn: err.messageBn, messageEn: err.messageEn,
          ...(err.detail ? { detail: err.detail } : {}) } } };
      throw err;
    }
  };
}
const ok = (data) => ({ status: 200, body: { data } });
const created = (data) => ({ status: 201, body: { data } });
