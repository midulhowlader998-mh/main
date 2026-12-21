// Review API surface (step 428). Pure handler factory; shared
// wiring/OpenAPI are the Coordinator's — not claimed live until
// wired. Actor, tenant and role come from the host session
// argument, never body/query. Fake aggregate/identity fields are
// forwarded on purpose so the service rejects them loudly instead
// of silently ignoring them; seller/buyer/tenant spoofs in the
// payload are likewise forwarded to be rejected, never trusted.
import { errorBody, ReviewError } from "./errors.js";
import { screenForProductReviews, screenForReviewForm,
  screenForSellerResponse, screenForModerationQueue } from "./screen.js";

export const REVIEW_ROUTES = Object.freeze([
  "POST /api/reviews",
  "GET /api/reviews/mine",
  "GET /api/reviews/moderation-queue",
  "GET /api/reviews/moderation-queue/screen",
  "GET /api/reviews/write/screen",
  "GET /api/products/{id}/reviews",
  "GET /api/products/{id}/reviews/screen",
  "GET /api/reviews/{id}",
  "PUT /api/reviews/{id}",
  "DELETE /api/reviews/{id}",
  "POST /api/reviews/{id}/report",
  "POST /api/reviews/{id}/respond",
  "PUT /api/reviews/{id}/respond",
  "DELETE /api/reviews/{id}/respond",
  "GET /api/reviews/{id}/respond/screen",
  "POST /api/reviews/{id}/helpful",
  "DELETE /api/reviews/{id}/helpful",
  "POST /api/reviews/{id}/moderate",
  "POST /api/reviews/{id}/moderate-response",
  "POST /api/review-reports/{id}/decide",
  "GET /api/reviews/{id}/reports",
  "GET /api/reviews/{id}/edits",
  "GET /api/reviews/{id}/audit",
  "POST /api/reviews/purchase-refunded",
]);

const ID = "([A-Za-z0-9][A-Za-z0-9._-]{0,127})";
const PRODUCT_PATH = new RegExp(`^/api/products/${ID}/reviews(/screen)?$`);
const ITEM_PATH = new RegExp(`^/api/reviews/${ID}$`);
const ACTION_PATH = new RegExp(
  `^/api/reviews/${ID}/(report|respond|helpful|moderate|` +
  `moderate-response|reports|edits|audit)$`);
const RESPOND_SCREEN = new RegExp(`^/api/reviews/${ID}/respond/screen$`);
const REPORT_DECIDE = new RegExp(`^/api/review-reports/${ID}/decide$`);

const pick = (body, fields) => Object.fromEntries(
  fields.filter((f) => body?.[f] !== undefined).map((f) => [f, body[f]]));

// Forwarded so the service can reject them, never store them.
const FAKE = [
  "averageRating", "ratingCount", "reviewCount", "salesCount",
  "buyerCount", "helpfulCount", "verified", "verifiedPurchase",
  "isVerified", "sellerId", "buyerId", "tenantId", "status",
  "purchaseId", "purchaseRefunded", "refunded",
];
const CREATE_FIELDS = ["productId", "purchaseRef", "rating", "body",
  "locale", "idempotencyKey", ...FAKE];
const EDIT_FIELDS = ["rating", "body", "locale", "expectedVersion", ...FAKE];
const RESPONSE_FIELDS = ["body", "locale", "expectedVersion", ...FAKE];

export function createReviewRoutes(service) {
  return async function handle({ method, path, actor, query = {}, body = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const productMatch = clean.match(PRODUCT_PATH);
    const itemMatch = clean.match(ITEM_PATH);
    const actionMatch = clean.match(ACTION_PATH);
    const respondScreen = clean.match(RESPOND_SCREEN);
    const reportDecide = clean.match(REPORT_DECIDE);
    const reserved = ["mine", "moderation-queue", "write", "purchase-refunded"];
    const known = clean === "/api/reviews" ||
      clean === "/api/reviews/mine" ||
      clean === "/api/reviews/moderation-queue" ||
      clean === "/api/reviews/moderation-queue/screen" ||
      clean === "/api/reviews/write/screen" ||
      clean === "/api/reviews/purchase-refunded" ||
      Boolean(productMatch || actionMatch || respondScreen || reportDecide) ||
      Boolean(itemMatch && !reserved.includes(itemMatch[1]));
    try {
      if (method === "POST" && clean === "/api/reviews") {
        const data = await service.createReview(actor, pick(body, CREATE_FIELDS));
        return { status: data.duplicate ? 200 : 201, body: { data } };
      }
      if (method === "GET" && clean === "/api/reviews/mine")
        return { status: 200, body: { data: service.listMyReviews(actor) } };
      if (method === "GET" && clean === "/api/reviews/moderation-queue")
        return { status: 200, body: { data: service.listModerationQueue(actor) } };
      if (method === "GET" && clean === "/api/reviews/moderation-queue/screen")
        return { status: 200, body: { html: screenForModerationQueue(
          service.listModerationQueue(actor), locale) } };
      if (method === "GET" && clean === "/api/reviews/write/screen")
        return { status: 200, body: { html: screenForReviewForm(locale) } };
      if (method === "POST" && clean === "/api/reviews/purchase-refunded")
        return { status: 200, body: { data: service.markPurchaseRefunded(
          actor, pick(body, ["purchaseId"])) } };
      if (productMatch && method === "GET") {
        const data = service.listProductReviews(actor, productMatch[1],
          pick(query, ["version", "rating"]));
        if (productMatch[2] || query.format === "screen")
          return { status: 200, body: { html: screenForProductReviews(data, locale) } };
        return { status: 200, body: { data } };
      }
      if (respondScreen && method === "GET")
        return { status: 200, body: { html: screenForSellerResponse(
          service.getReview(actor, respondScreen[1]), locale) } };
      if (reportDecide && method === "POST")
        return { status: 200, body: { data: service.decideReport(
          actor, reportDecide[1], pick(body, ["decision", "reason"])) } };
      if (itemMatch && !reserved.includes(itemMatch[1])) {
        const id = itemMatch[1];
        if (method === "GET")
          return { status: 200, body: { data: service.getReview(actor, id) } };
        if (method === "PUT")
          return { status: 200, body: { data: service.editReview(
            actor, id, pick(body, EDIT_FIELDS)) } };
        if (method === "DELETE")
          return { status: 200, body: { data: service.withdrawReview(actor, id) } };
      }
      if (actionMatch) {
        const [, id, action] = actionMatch;
        if (method === "POST" && action === "report") {
          const data = service.report(actor, id,
            pick(body, ["reasonCode", "detail"]));
          return { status: 201, body: { data } };
        }
        if (method === "POST" && action === "respond")
          return { status: 201, body: { data: service.respond(
            actor, id, pick(body, RESPONSE_FIELDS)) } };
        if (method === "PUT" && action === "respond")
          return { status: 200, body: { data: service.editResponse(
            actor, id, pick(body, RESPONSE_FIELDS)) } };
        if (method === "DELETE" && action === "respond")
          return { status: 200, body: { data: service.withdrawResponse(actor, id) } };
        if (method === "POST" && action === "helpful")
          return { status: 200, body: { data: service.voteHelpful(actor, id) } };
        if (method === "DELETE" && action === "helpful")
          return { status: 200, body: { data: service.unvoteHelpful(actor, id) } };
        if (method === "POST" && action === "moderate")
          return { status: 200, body: { data: service.moderate(
            actor, id, pick(body, ["decision", "reasonCode", "reason"])) } };
        if (method === "POST" && action === "moderate-response")
          return { status: 200, body: { data: service.moderateResponse(
            actor, id, pick(body, ["decision", "reasonCode", "reason"])) } };
        if (method === "GET" && action === "reports")
          return { status: 200, body: { data: service.listReports(actor, id) } };
        if (method === "GET" && action === "edits")
          return { status: 200, body: { data: service.listEdits(actor, id) } };
        if (method === "GET" && action === "audit")
          return { status: 200, body: { data: service.listAudit(actor, id) } };
      }
      if (known) return { status: 405, body: errorBody("METHOD_NOT_ALLOWED") };
      return { status: 404, body: errorBody("NOT_FOUND") };
    } catch (e) {
      if (e instanceof ReviewError)
        return { status: e.status, body: errorBody(e.code, e.extra) };
      throw e;
    }
  };
}
