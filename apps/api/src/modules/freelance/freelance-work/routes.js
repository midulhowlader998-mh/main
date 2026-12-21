// Freelance-work API surface (step 433). Pure handler factory;
// shared wiring/OpenAPI are the Coordinator's — not claimed live
// until wired. Actor, tenant, role and adult verification come from
// the host session argument, never body/query: role/tenantId/
// clientId/status in the payload are dropped by the whitelists.
// Physical, fake-demand and payment-secret fields are forwarded on
// purpose so the service rejects them loudly.
import { errorBody, FreelanceWorkError } from "./errors.js";
import {
  screenForJob, screenForJobs, screenForJobForm, screenForModerationQueue,
} from "./screen.js";

export const FREELANCE_WORK_ROUTES = Object.freeze([
  "POST /api/jobs",
  "GET /api/jobs",
  "GET /api/jobs/search",
  "GET /api/jobs/mine",
  "GET /api/jobs/screen",
  "GET /api/jobs/moderation-queue",
  "GET /api/jobs/moderation-queue/screen",
  "POST /api/jobs/expire-sweep",
  "GET /api/jobs/{id}",
  "PUT /api/jobs/{id}",
  "POST /api/jobs/{id}/publish",
  "POST /api/jobs/{id}/close",
  "POST /api/jobs/{id}/reopen",
  "POST /api/jobs/{id}/cancel",
  "POST /api/jobs/{id}/hold",
  "POST /api/jobs/{id}/release-hold",
  "POST /api/jobs/{id}/mark-in-progress",
  "POST /api/jobs/{id}/complete",
  "GET /api/jobs/{id}/completeness",
  "GET /api/jobs/{id}/versions",
  "GET /api/jobs/{id}/audit",
  "GET /api/jobs/{id}/outbox",
  "GET /api/jobs/{id}/screen",
  "GET /api/jobs/{id}/form-screen",
]);

const ID = "([A-Za-z0-9][A-Za-z0-9._-]{0,127})";
const ITEM_PATH = new RegExp(`^/api/jobs/${ID}$`);
const ACTION_PATH = new RegExp(
  `^/api/jobs/${ID}/(publish|close|reopen|cancel|hold|release-hold|` +
  `mark-in-progress|complete|completeness|versions|audit|outbox|screen|form-screen)$`);

const pick = (body, fields) => Object.fromEntries(
  fields.filter((f) => body?.[f] !== undefined).map((f) => [f, body[f]]));

// Forwarded so the service can reject them, never store them.
const FORBIDDEN = [
  "shippingAddress", "deliveryAddress", "postalAddress", "address",
  "location", "onSite", "inPerson", "physicalDelivery", "shipping",
  "meetInPerson", "siteVisit", "travelRequired", "deliveryMode",
  "proposalCount", "applicantCount", "rating", "ratingCount",
  "reviewCount", "viewCount", "hiredCount", "escrowFunded",
  "paymentVerified", "cardNumber", "card", "bankAccount",
  "accountNumber", "password", "otp",
];
const EDIT_FIELDS = [
  "titleBn", "titleEn", "descriptionBn", "descriptionEn",
  "deliveryCriteriaBn", "deliveryCriteriaEn", "category", "skills",
  "languages", "budgetType", "budgetMinor", "hourlyRateMinor",
  "maxHours", "currency", "milestones", "proposalDeadline",
  "deliveryDeadline", "expectedVersion", ...FORBIDDEN,
];
const LIST_QUERY = [
  "category", "skill", "language", "budgetType", "minBudgetMinor",
  "maxBudgetMinor", "acceptingOnly", "limit", "offset", "q", "status",
];

export function createFreelanceWorkRoutes(service) {
  return async function handle({ method, path, actor, query = {}, body = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const itemMatch = clean.match(ITEM_PATH);
    const actionMatch = clean.match(ACTION_PATH);
    const known = clean === "/api/jobs" || clean === "/api/jobs/search" ||
      clean === "/api/jobs/mine" || clean === "/api/jobs/moderation-queue" ||
      clean === "/api/jobs/moderation-queue/screen" ||
      clean === "/api/jobs/expire-sweep" || Boolean(itemMatch || actionMatch);
    const ok = (data, status = 200) => ({ status, body: data });
    try {
      if (!known) {
        const e = errorBody("NOT_FOUND");
        return { status: 404, body: e };
      }
      if (clean === "/api/jobs") {
        if (method === "POST")
          return ok(await service.createJob(actor,
            pick(body, ["idempotencyKey", ...EDIT_FIELDS])), 201);
        if (method === "GET")
          return ok(service.listJobs(actor, pick(query, LIST_QUERY)));
      }
      if (clean === "/api/jobs/search" && method === "GET")
        return ok(service.searchJobs(actor, pick(query, LIST_QUERY)));
      if (clean === "/api/jobs/screen" && method === "GET")
        return ok({ html: screenForJobs(service.listJobs(actor, pick(query, LIST_QUERY)), locale) });
      if (clean === "/api/jobs/mine" && method === "GET")
        return ok(service.myJobs(actor, pick(query, LIST_QUERY)));
      if (clean === "/api/jobs/moderation-queue" && method === "GET")
        return ok(service.moderationQueue(actor));
      if (clean === "/api/jobs/moderation-queue/screen" && method === "GET")
        return ok({ html: screenForModerationQueue(service.moderationQueue(actor), locale) });
      if (clean === "/api/jobs/expire-sweep" && method === "POST")
        return ok(await service.expireSweep(actor));
      if (itemMatch && !["search", "mine", "moderation-queue", "expire-sweep"]
          .includes(itemMatch[1])) {
        const id = itemMatch[1];
        if (method === "GET") return ok(service.getJob(actor, id));
        if (method === "PUT")
          return ok(await service.updateJob(actor, id, pick(body, EDIT_FIELDS)));
      }
      if (actionMatch) {
        const [, id, action] = actionMatch;
        if (method === "POST") {
          const input = pick(body, [
            "idempotencyKey", "expectedVersion",
            "acknowledgeMilestoneWarning", "reasonCode", "reason", "hireRef",
          ]);
          if (action === "publish") return ok(await service.publishJob(actor, id, input));
          if (action === "close") return ok(await service.closeJob(actor, id, input));
          if (action === "reopen") return ok(await service.reopenJob(actor, id, input));
          if (action === "cancel") return ok(await service.cancelJob(actor, id, input));
          if (action === "hold") return ok(service.holdJob(actor, id, input));
          if (action === "release-hold") return ok(service.releaseHold(actor, id, input));
          if (action === "mark-in-progress")
            return ok(await service.markInProgress(actor, id, input));
          if (action === "complete") return ok(await service.completeJob(actor, id, input));
        }
        if (method === "GET") {
          if (action === "completeness") return ok(service.completeness(actor, id));
          if (action === "versions") return ok(service.listVersions(actor, id));
          if (action === "audit") return ok(service.listAudit(actor, id));
          if (action === "outbox") return ok(service.listOutbox(actor, id));
          if (action === "screen")
            return ok({ html: screenForJob(service.getJob(actor, id), locale) });
          if (action === "form-screen")
            return ok({ html: screenForJobForm(service.getJob(actor, id), locale) });
        }
      }
      return { status: 405, body: errorBody("METHOD_NOT_ALLOWED") };
    } catch (e) {
      if (e instanceof FreelanceWorkError)
        return { status: e.status, body: errorBody(e.code, e.extra) };
      throw e;
    }
  };
}
