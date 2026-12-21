// Publishing API surface (step 413). Pure handler factory; shared
// wiring/OpenAPI are the Coordinator's — not claimed live until
// wired. Actor, tenant and role come from the host session argument,
// never body/query: any role/tenantId/status/ownerId in the payload
// is dropped by the field whitelists before the service sees it.
// Fake sales/rating/discount fields are forwarded on purpose so the
// service rejects them loudly instead of silently ignoring them.
import { errorBody, PublishingError } from "./errors.js";
import { screenForPublication, screenForPublications,
  screenForReviewQueue } from "./screen.js";

export const PUBLISHING_ROUTES = Object.freeze([
  "POST /api/publications",
  "GET /api/publications",
  "GET /api/publications/search",
  "POST /api/publications/publish-due",
  "GET /api/publications/review-queue/screen",
  "GET /api/publications/{slug}",
  "PUT /api/publications/{id}",
  "POST /api/publications/{id}/submit",
  "POST /api/publications/{id}/claim-review",
  "POST /api/publications/{id}/review",
  "POST /api/publications/{id}/publish",
  "POST /api/publications/{id}/cancel-schedule",
  "POST /api/publications/{id}/typo-correction",
  "POST /api/publications/{id}/suspend",
  "POST /api/publications/{id}/reinstate",
  "POST /api/publications/{id}/withdraw",
  "POST /api/publications/{id}/takedown",
  "POST /api/publications/{id}/appeal",
  "POST /api/publications/{id}/appeal/decide",
  "POST /api/publications/{id}/file-delivery",
  "POST /api/publications/{id}/access-check",
  "GET /api/publications/{id}/completeness",
  "GET /api/publications/{id}/versions",
  "GET /api/publications/{id}/versions/{versionNo}/diff",
  "GET /api/publications/{id}/reviews",
  "GET /api/publications/{id}/appeals",
  "GET /api/publications/{id}/audit",
  "GET /api/publications/{id}/screen",
]);

const ID = "([A-Za-z0-9][A-Za-z0-9._-]{0,127})";
const ITEM_PATH = new RegExp(`^/api/publications/${ID}$`);
const ACTION_PATH = new RegExp(
  `^/api/publications/${ID}/(submit|claim-review|review|publish|` +
  `cancel-schedule|typo-correction|suspend|reinstate|withdraw|` +
  `takedown|appeal|file-delivery|access-check|completeness|versions|` +
  `reviews|appeals|audit|screen)$`);
const APPEAL_DECIDE_PATH = new RegExp(`^/api/publications/${ID}/appeal/decide$`);
const DIFF_PATH = new RegExp(`^/api/publications/${ID}/versions/(\\d+)/diff$`);

const pick = (body, fields) => Object.fromEntries(
  fields.filter((f) => body?.[f] !== undefined).map((f) => [f, body[f]]));

// Forwarded so the service can reject them, never store them.
const FAKE = [
  "compareAtMinor", "compareAt", "discountPercent", "discount",
  "salesCount", "buyerCount", "soldCount", "rating", "ratingCount",
  "reviewCount", "bestSeller", "viewCount",
];
const EDIT_FIELDS = ["titleBn", "titleEn", "descriptionBn", "descriptionEn",
  "kind", "category", "bodyText", "fileRef", "priceMinor", "currency",
  "isFree", "creatorShareBps", "licenceTermsBn", "licenceTermsEn",
  "rightsBasis", "rightsStatement", "licenceRef", "audience", ...FAKE];
const CREATE_FIELDS = ["slug", "idempotencyKey", ...EDIT_FIELDS];

export function createPublishingRoutes(service) {
  return async function handle({ method, path, actor, query = {}, body = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const itemMatch = clean.match(ITEM_PATH);
    const actionMatch = clean.match(ACTION_PATH);
    const appealMatch = clean.match(APPEAL_DECIDE_PATH);
    const diffMatch = clean.match(DIFF_PATH);
    const known = clean === "/api/publications" ||
      clean === "/api/publications/search" ||
      clean === "/api/publications/publish-due" ||
      clean === "/api/publications/review-queue/screen" ||
      Boolean(itemMatch || actionMatch || appealMatch || diffMatch);
    try {
      if (method === "POST" && clean === "/api/publications") {
        const data = service.createPublication(actor, pick(body, CREATE_FIELDS));
        return { status: data.duplicate ? 200 : 201, body: { data } };
      }
      if (method === "GET" && clean === "/api/publications") {
        const data = service.listPublications(actor,
          pick(query, ["status", "kind", "category", "mine"]));
        if (query.format === "screen")
          return { status: 200, body: { html: screenForPublications(data, locale) } };
        return { status: 200, body: { data } };
      }
      if (method === "GET" && clean === "/api/publications/search")
        return { status: 200, body: { data: service.searchPublic(actor, query.q ?? "") } };
      if (method === "POST" && clean === "/api/publications/publish-due")
        return { status: 200, body: { data: service.publishDue(actor) } };
      if (method === "GET" && clean === "/api/publications/review-queue/screen") {
        const data = service.listPublications(actor, { reviewQueue: true });
        return { status: 200, body: { html: screenForReviewQueue(data, locale) } };
      }
      // PUT updates by id; GET reads by slug (spec paths).
      if (itemMatch && method === "PUT")
        return { status: 200, body: { data: service.updatePublication(
          actor, itemMatch[1], pick(body, [...EDIT_FIELDS, "expectedVersion"])) } };
      if (itemMatch && method === "GET")
        return { status: 200, body: { data: service.getBySlug(actor, itemMatch[1]) } };
      if (appealMatch && method === "POST")
        return { status: 200, body: { data: service.decideAppeal(
          actor, appealMatch[1], pick(body, ["decision", "reason"])) } };
      if (diffMatch && method === "GET")
        return { status: 200, body: { data: service.versionDiff(
          actor, diffMatch[1], Number(diffMatch[2])) } };
      if (actionMatch) {
        const [, id, action] = actionMatch;
        if (method === "POST" && action === "submit") {
          const data = service.submit(actor, id,
            pick(body, ["scheduledAt", "expectedVersion", "idempotencyKey"]));
          return { status: 200, body: { data } };
        }
        if (method === "POST" && action === "claim-review")
          return { status: 200, body: { data: service.claimReview(actor, id) } };
        if (method === "POST" && action === "review")
          return { status: 200, body: { data: service.review(actor, id,
            pick(body, ["decision", "reasonCode", "reason", "expectedVersion"])) } };
        if (method === "POST" && action === "publish")
          return { status: 200, body: { data: service.publishNow(actor, id) } };
        if (method === "POST" && action === "cancel-schedule")
          return { status: 200, body: { data: service.cancelSchedule(actor, id) } };
        if (method === "POST" && action === "typo-correction")
          return { status: 200, body: { data: service.correctTypo(actor, id,
            pick(body, ["titleBn", "titleEn", "descriptionBn",
              "descriptionEn", "expectedVersion", ...FAKE])) } };
        if (method === "POST" && action === "suspend")
          return { status: 200, body: { data: service.suspend(actor, id,
            pick(body, ["reason"])) } };
        if (method === "POST" && action === "reinstate")
          return { status: 200, body: { data: service.reinstate(actor, id) } };
        if (method === "POST" && action === "withdraw")
          return { status: 200, body: { data: service.withdraw(actor, id,
            pick(body, ["reason"])) } };
        if (method === "POST" && action === "takedown")
          return { status: 200, body: { data: service.takedown(actor, id,
            pick(body, ["reasonCode", "reason"])) } };
        if (method === "POST" && action === "appeal")
          return { status: 201, body: { data: service.appeal(actor, id,
            pick(body, ["statement"])) } };
        if (method === "POST" && action === "file-delivery")
          return { status: 200, body: { data: await service.requestFileDelivery(
            actor, id, pick(body, ["purchasedVersionNo"])) } };
        if (method === "POST" && action === "access-check")
          return { status: 200, body: { data: await service.checkBuyerAccess(
            actor, id, pick(body, ["purchasedVersionNo"])) } };
        if (method === "GET" && action === "completeness")
          return { status: 200, body: { data: service.completeness(actor, id) } };
        if (method === "GET" && action === "versions")
          return { status: 200, body: { data: service.listVersions(actor, id) } };
        if (method === "GET" && action === "reviews")
          return { status: 200, body: { data: service.listReviews(actor, id) } };
        if (method === "GET" && action === "appeals")
          return { status: 200, body: { data: service.listAppeals(actor, id) } };
        if (method === "GET" && action === "audit")
          return { status: 200, body: { data: service.listAudit(actor, id) } };
        if (method === "GET" && action === "screen") {
          const pub = service.getPublication(actor, id);
          let checklist = null;
          try { checklist = service.completeness(actor, id); } catch { /* public */ }
          return { status: 200, body: {
            html: screenForPublication(pub, locale, checklist) } };
        }
      }
      if (known) return { status: 405, body: errorBody("METHOD_NOT_ALLOWED") };
      return { status: 404, body: errorBody("NOT_FOUND") };
    } catch (e) {
      if (e instanceof PublishingError)
        return { status: e.status, body: errorBody(e.code, e.extra) };
      throw e;
    }
  };
}
