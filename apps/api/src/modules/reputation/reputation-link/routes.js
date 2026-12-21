// Reputation-link API surface (step 453). Pure handler factory;
// shared wiring/OpenAPI are the Coordinator's — not claimed live
// until wired. Actor, tenant and role come from the host session
// argument, never body/query. Fake score/identity/outcome fields
// are forwarded on purpose so the service rejects them loudly
// instead of silently ignoring them. There is deliberately no
// route that sets a score.
import { errorBody, ReputationLinkError } from "./errors.js";
import { screenForSummary, screenForComparison,
  screenForMyDetail } from "./screen.js";

export const REPUTATION_LINK_ROUTES = Object.freeze([
  "POST /api/reputation/events",
  "GET /api/creators/{slug}/reputation",
  "GET /api/creators/{slug}/reputation/screen",
  "GET /api/reputation/me",
  "GET /api/reputation/me/screen",
  "GET /api/reputation/compare",
  "GET /api/reputation/compare/screen",
  "GET /api/reputation/flagged",
  "GET /api/reputation/appeals",
  "POST /api/reputation/events/{id}/appeal",
  "POST /api/reputation/events/{id}/moderate-flag",
  "POST /api/reputation/events/{id}/correct",
  "POST /api/reputation/appeals/{id}/decide",
  "POST /api/reputation/appeals/{id}/final-appeal",
  "PUT /api/reputation/formula",
  "GET /api/reputation/audit",
  "GET /api/reputation/chain",
]);

const ID = "([A-Za-z0-9][A-Za-z0-9._-]{0,127})";
const SLUG = "([a-z0-9][a-z0-9-]{0,127})";
const CREATOR_PATH = new RegExp(
  `^/api/creators/${SLUG}/reputation(/screen)?$`);
const EVENT_ACTION = new RegExp(
  `^/api/reputation/events/${ID}/(appeal|moderate-flag|correct)$`);
const APPEAL_ACTION = new RegExp(
  `^/api/reputation/appeals/${ID}/(decide|final-appeal)$`);

const pick = (body, fields) => Object.fromEntries(
  fields.filter((f) => body?.[f] !== undefined)
    .map((f) => [f, body[f]]));

// Forwarded so the service can reject them, never store them.
const FAKE = [
  "score", "weight", "tier", "confidence", "rankSignal", "verified",
  "subjectId", "counterpartId", "actorId", "tenantId", "status",
  "outcome", "rating", "occurredAt", "sourceId", "formulaVersion",
  "eventCount", "completedWorkCount", "averageRating",
];
const INGEST_FIELDS = ["sourceType", "sourceRef", "idempotencyKey",
  ...FAKE];

export function createReputationLinkRoutes(service) {
  return async function handle(
    { method, path, actor, query = {}, body = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const creator = clean.match(CREATOR_PATH);
    const eventAction = clean.match(EVENT_ACTION);
    const appealAction = clean.match(APPEAL_ACTION);
    const fixed = [
      "/api/reputation/events", "/api/reputation/me",
      "/api/reputation/me/screen", "/api/reputation/compare",
      "/api/reputation/compare/screen", "/api/reputation/flagged",
      "/api/reputation/appeals", "/api/reputation/formula",
      "/api/reputation/audit", "/api/reputation/chain",
    ];
    const known = fixed.includes(clean)
      || Boolean(creator || eventAction || appealAction);
    try {
      if (method === "POST" && clean === "/api/reputation/events") {
        const data = await service.ingestEvent(
          actor, pick(body, INGEST_FIELDS));
        return { status: data.duplicate ? 200 : 201, body: { data } };
      }
      if (creator && method === "GET") {
        const data = await service.getPublicSummary(actor, creator[1]);
        if (creator[2] || query.format === "screen")
          return { status: 200,
            body: { html: screenForSummary(data, locale) } };
        return { status: 200, body: { data } };
      }
      if (method === "GET" && (clean === "/api/reputation/me"
          || clean === "/api/reputation/me/screen")) {
        const data = service.getMyDetail(actor,
          pick(query, ["formulaVersion"]));
        if (clean.endsWith("/screen") || query.format === "screen")
          return { status: 200,
            body: { html: screenForMyDetail(data, locale) } };
        return { status: 200, body: { data } };
      }
      if (method === "GET" && (clean === "/api/reputation/compare"
          || clean === "/api/reputation/compare/screen")) {
        const ids = String(query.subjects ?? "")
          .split(",").map((s) => s.trim()).filter(Boolean);
        const data = service.compareSubjects(actor, ids);
        if (clean.endsWith("/screen") || query.format === "screen")
          return { status: 200,
            body: { html: screenForComparison(data, locale) } };
        return { status: 200, body: { data } };
      }
      if (method === "GET" && clean === "/api/reputation/flagged")
        return { status: 200, body: { data: service.listFlagged(actor) } };
      if (method === "GET" && clean === "/api/reputation/appeals")
        return { status: 200, body: { data: service.listAppeals(actor) } };
      if (method === "GET" && clean === "/api/reputation/audit")
        return { status: 200, body: { data: service.listAudit(actor) } };
      if (method === "GET" && clean === "/api/reputation/chain")
        return { status: 200, body: { data: service.verifyChain(actor) } };
      if (method === "PUT" && clean === "/api/reputation/formula")
        return { status: 200, body: { data: service.setFormulaVersion(
          actor, pick(body, ["formulaVersion", "reason"])) } };
      if (eventAction && method === "POST") {
        const [, id, action] = eventAction;
        if (action === "appeal")
          return { status: 201, body: { data: service.appealEvent(
            actor, id, pick(body, ["reason", ...FAKE])) } };
        if (action === "moderate-flag")
          return { status: 200, body: { data: service.moderateFlag(
            actor, id, pick(body, ["decision", "reason", ...FAKE])) } };
        return { status: 200, body: { data: service.correctEvent(
          actor, id,
          pick(body, ["reason", "correctionRef", ...FAKE])) } };
      }
      if (appealAction && method === "POST") {
        const [, id, action] = appealAction;
        if (action === "decide")
          return { status: 200, body: { data: service.decideAppeal(
            actor, id, pick(body, ["decision", "reason", ...FAKE])) } };
        return { status: 200, body: { data: service.finalAppeal(
          actor, id, pick(body, ["reason", ...FAKE])) } };
      }
      if (known)
        return { status: 405, body: errorBody("METHOD_NOT_ALLOWED") };
      return { status: 404, body: errorBody("NOT_FOUND") };
    } catch (e) {
      if (e instanceof ReputationLinkError)
        return { status: e.status, body: errorBody(e.code, e.extra) };
      throw e;
    }
  };
}
