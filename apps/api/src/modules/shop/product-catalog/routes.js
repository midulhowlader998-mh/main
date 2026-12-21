// Product-catalog API surface (step 388). Pure handler factory;
// shared wiring/OpenAPI are the Coordinator's — not claimed live
// until wired. Actor, tenant, role and child/age claims come from
// the host session argument, never body/query: any role/tenantId/
// status/ownerId in the payload is dropped by the field whitelists
// before the service sees it. Physical-goods and fake discount/
// sales fields are forwarded on purpose so the service rejects them
// loudly instead of silently ignoring them.
import { errorBody, ProductCatalogError } from "./errors.js";
import { screenForProduct, screenForProducts, screenForReviewQueue } from "./screen.js";

export const PRODUCT_CATALOG_ROUTES = Object.freeze([
  "POST /api/store/products",
  "GET /api/store/products",
  "PUT /api/store/products/{id}",
  "POST /api/store/products/{id}/publish",
  "GET /api/store/products/{slug}",
  "POST /api/store/products/{id}/assets",
  "DELETE /api/store/products/{id}/assets/{assetId}",
  "POST /api/store/products/{id}/assets/{assetId}/delivery",
  "POST /api/store/products/{id}/withdraw-review",
  "POST /api/store/products/{id}/review",
  "POST /api/store/products/{id}/price",
  "POST /api/store/products/{id}/pause",
  "POST /api/store/products/{id}/resume",
  "POST /api/store/products/{id}/archive",
  "POST /api/store/products/{id}/suspend",
  "POST /api/store/products/{id}/edition",
  "POST /api/store/products/{id}/quote",
  "GET /api/store/products/{id}/reviews",
  "GET /api/store/products/{id}/versions",
  "GET /api/store/products/{id}/prices",
  "GET /api/store/products/{id}/audit",
  "GET /api/store/products/{id}/screen",
  "GET /api/store/review-queue/screen",
]);

const ID = "([A-Za-z0-9][A-Za-z0-9._-]{0,127})";
const PRODUCT_PATH = new RegExp(`^/api/store/products/${ID}$`);
const ACTION_PATH = new RegExp(
  `^/api/store/products/${ID}/(publish|assets|withdraw-review|review|price|pause|resume|archive|suspend|edition|quote|reviews|versions|prices|audit|screen)$`);
const ASSET_PATH = new RegExp(`^/api/store/products/${ID}/assets/${ID}$`);
const DELIVERY_PATH = new RegExp(`^/api/store/products/${ID}/assets/${ID}/delivery$`);

const pick = (body, fields) => Object.fromEntries(
  fields.filter((f) => body?.[f] !== undefined).map((f) => [f, body[f]]));

// Forwarded so the service can reject them, never store them.
const FORBIDDEN = [
  "shippingAddress", "shipping", "weightGrams", "weight", "dimensions",
  "trackingNumber", "inventoryLocation", "stockLocation", "deliveryAddress",
  "compareAtMinor", "compareAt", "discountPercent", "discount",
  "salesCount", "buyerCount", "soldCount", "rating", "ratingCount",
  "reviewCount", "bestSeller",
];
const CREATE_FIELDS = ["slug", "titleBn", "titleEn", "descriptionBn",
  "descriptionEn", "kind", "deliveryType", "category", "coverRef",
  "priceMinor", "currency", "isFree", "licenceTermsBn", "licenceTermsEn",
  "rightsBasis", "rightsStatement", "licenceRef", "audience", "minAge",
  "idempotencyKey", ...FORBIDDEN];
const UPDATE_FIELDS = ["titleBn", "titleEn", "descriptionBn", "descriptionEn",
  "category", "coverRef", "licenceTermsBn", "licenceTermsEn", "rightsBasis",
  "rightsStatement", "licenceRef", "audience", "minAge", "expectedVersion",
  ...FORBIDDEN];

export function createProductCatalogRoutes(service) {
  return async function handle({ method, path, actor, query = {}, body = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const productMatch = clean.match(PRODUCT_PATH);
    const actionMatch = clean.match(ACTION_PATH);
    const assetMatch = clean.match(ASSET_PATH);
    const deliveryMatch = clean.match(DELIVERY_PATH);
    const known = clean === "/api/store/products" ||
      clean === "/api/store/review-queue/screen" ||
      Boolean(productMatch || actionMatch || assetMatch || deliveryMatch);
    try {
      if (method === "POST" && clean === "/api/store/products") {
        const data = service.createProduct(actor, pick(body, CREATE_FIELDS));
        return { status: data.duplicate ? 200 : 201, body: { data } };
      }
      if (method === "GET" && clean === "/api/store/products") {
        const data = service.listProducts(actor,
          pick(query, ["status", "kind", "category", "mine"]));
        if (query.format === "screen")
          return { status: 200, body: { html: screenForProducts(data, locale) } };
        return { status: 200, body: { data } };
      }
      if (method === "GET" && clean === "/api/store/review-queue/screen") {
        const data = service.listProducts(actor, { status: "in_review" });
        return { status: 200, body: { html: screenForReviewQueue(data, locale) } };
      }
      // PUT updates by id; GET reads by slug (spec paths). A slug that
      // happens to look like an id still resolves through getBySlug.
      if (productMatch && method === "PUT")
        return { status: 200, body: { data: service.updateProduct(actor, productMatch[1], pick(body, UPDATE_FIELDS)) } };
      if (productMatch && method === "GET")
        return { status: 200, body: { data: service.getBySlug(actor, productMatch[1]) } };
      if (assetMatch && method === "DELETE")
        return { status: 200, body: { data: service.removeAsset(actor, assetMatch[1], assetMatch[2]) } };
      if (deliveryMatch && method === "POST")
        return { status: 200, body: { data: await service.requestAssetDelivery(actor, deliveryMatch[1], deliveryMatch[2]) } };
      if (actionMatch) {
        const [, id, action] = actionMatch;
        if (method === "POST" && action === "assets")
          return { status: 201, body: { data: service.addAsset(actor, id,
            pick(body, ["assetRef", "fileName", "mimeType", "sizeBytes", "checksumSha256", ...FORBIDDEN])) } };
        if (method === "POST" && action === "publish")
          return { status: 200, body: { data: service.submitForReview(actor, id, pick(body, ["expectedVersion"])) } };
        if (method === "POST" && action === "withdraw-review")
          return { status: 200, body: { data: service.withdrawReview(actor, id) } };
        if (method === "POST" && action === "review")
          return { status: 200, body: { data: service.reviewProduct(actor, id, pick(body, ["decision", "reason", "expectedVersion"])) } };
        if (method === "POST" && action === "price")
          return { status: 200, body: { data: service.setPrice(actor, id,
            pick(body, ["priceMinor", "currency", "isFree", "expectedVersion", ...FORBIDDEN])) } };
        if (method === "POST" && action === "pause")
          return { status: 200, body: { data: service.pauseProduct(actor, id) } };
        if (method === "POST" && action === "resume")
          return { status: 200, body: { data: service.resumeProduct(actor, id) } };
        if (method === "POST" && action === "archive")
          return { status: 200, body: { data: service.archiveProduct(actor, id, pick(body, ["reason"])) } };
        if (method === "POST" && action === "suspend")
          return { status: 200, body: { data: service.suspendProduct(actor, id, pick(body, ["reason"])) } };
        if (method === "POST" && action === "edition")
          return { status: 201, body: { data: service.createEdition(actor, id, pick(body, ["slug"])) } };
        // Quote takes no price from the caller, by construction.
        if (method === "POST" && action === "quote")
          return { status: 200, body: { data: service.quote(actor, id) } };
        if (method === "GET" && action === "reviews")
          return { status: 200, body: { data: service.listReviews(actor, id) } };
        if (method === "GET" && action === "versions")
          return { status: 200, body: { data: service.listVersions(actor, id) } };
        if (method === "GET" && action === "prices")
          return { status: 200, body: { data: service.listPrices(actor, id) } };
        if (method === "GET" && action === "audit")
          return { status: 200, body: { data: service.listAudit(actor, id) } };
        if (method === "GET" && action === "screen")
          return { status: 200, body: { html: screenForProduct(service.getProduct(actor, id), locale) } };
      }
      if (known) return { status: 405, body: errorBody("METHOD_NOT_ALLOWED") };
      return { status: 404, body: errorBody("NOT_FOUND") };
    } catch (e) {
      if (e instanceof ProductCatalogError)
        return { status: e.status, body: errorBody(e.code, e.extra) };
      throw e;
    }
  };
}
