/**
 * ads core-route OpenAPI schema overrides (37 operations, Wave 28).
 * Read from server/growth-wiring.js (owner/ops 404 model, body
 * picks, viewer identity forced from the session) and modules/ads
 * service.js / validation.js / targeting.js / reporting.js /
 * fraud.js / kill-switch.js. Honest limits: a budget cap is a cap,
 * not collected money (no advertiser funding is wired); serving is
 * deterministic creation order with no auction; anonymous event
 * ingestion is not offered (the viewer is the session account).
 * Provenance/honesty rules are in the aggregator header,
 * ../openapi-overrides.js.
 */
import {
  arr, bool, countMap, dateTime, enumOf, err, int, jsonBody,
  killSwitchBody, killSwitchRecord, killSwitchSnapshot, noBody,
  nullableDateTime, nullableStr, num, obj, ok, queryParam, str,
} from "./helpers.js";

const ADS_FLAGS = ["module", "campaignCreation", "serving", "eventIngestion", "review"];
const CATEGORIES = [
  "education", "software", "online-course", "ebook", "digital-service",
  "saas", "online-event", "podcast", "newsletter", "app", "game",
  "finance-education", "career", "language-learning", "design",
  "music-streaming",
];
const AGE_BANDS = ["18-24", "25-34", "35-44", "45-54", "55-60"];

const targeting = obj(["categories", "languages", "ageBands"], {
  categories: arr(enumOf(CATEGORIES), { maxItems: 20 }),
  languages: arr(str({ pattern: "^[a-z]{2,3}(-[a-z]{2})?$" }), { maxItems: 20 }),
  ageBands: arr(enumOf(AGE_BANDS), { maxItems: 5 }),
});
const targetingInput = {
  type: "object",
  description:
    "Narrow by design: only categories/languages/ageBands; any " +
    "other key is 400 INVALID_TARGETING and a sensitive attribute " +
    "(gender, religion, health, precise location, ...) is 403 " +
    "SENSITIVE_TARGETING_FORBIDDEN. Entries are trimmed/lowercased/" +
    "de-duplicated; an empty list means no restriction on that axis.",
  properties: {
    categories: arr(enumOf(CATEGORIES), { maxItems: 20 }),
    languages: arr(str({ pattern: "^[a-z]{2,3}(-[a-z]{2})?$" }), { maxItems: 20 }),
    ageBands: arr(enumOf(AGE_BANDS), { maxItems: 5 }),
  },
};
const contextInput = {
  type: "object",
  description:
    "Serving/event context: only category/language/ageBand; unknown " +
    "keys 400 INVALID_CONTEXT, sensitive keys 403 " +
    "SENSITIVE_TARGETING_FORBIDDEN. A restricted axis matches only " +
    "when the context supplies a value inside the restriction.",
  properties: {
    category: enumOf(CATEGORIES),
    language: str({ pattern: "^[a-z]{2,3}(-[a-z]{2})?$" }),
    ageBand: enumOf(AGE_BANDS),
  },
};
const contextView = obj(["category", "language", "ageBand"], {
  category: { type: ["string", "null"], enum: [...CATEGORIES, null] },
  language: nullableStr(),
  ageBand: { type: ["string", "null"], enum: [...AGE_BANDS, null] },
});
const minorField = (description) => int({
  minimum: 1, maximum: 9007199254740991,
  description: description ??
    "Integer minor units (poisha/cents); floats are refused, never rounded (400 VALIDATION).",
});
const advertiserView = obj(
  ["id", "ownerId", "name", "contactEmail", "status",
    "suspendedReason", "createdAt", "updatedAt"],
  {
    id: str(),
    ownerId: str({ description: "The owning session account." }),
    name: str({ minLength: 2, maxLength: 100 }),
    contactEmail: nullableStr({ maxLength: 254 }),
    status: enumOf(["active", "suspended"]),
    suspendedReason: nullableStr({ maxLength: 500 }),
    createdAt: dateTime(), updatedAt: dateTime(),
  },
);
const campaignView = obj(
  ["id", "advertiserId", "name", "pricingModel", "bidMinor",
    "totalBudgetMinor", "dailyBudgetMinor", "startsAt", "endsAt",
    "targeting", "frequencyCapPerDay", "currency", "status",
    "submittedAt", "reviewedBy", "reviewedAt", "reviewReason",
    "suspendedFrom", "completedReason", "createdAt", "updatedAt",
    "spendMinor", "remainingMinor"],
  {
    id: str(), advertiserId: str(),
    name: str({ minLength: 2, maxLength: 120 }),
    pricingModel: enumOf(["cpc", "cpi"], {
      description: "cpc pays per valid click, cpi per valid impression; the bid is the exact price (no auction, no CPM).",
    }),
    bidMinor: minorField(),
    totalBudgetMinor: minorField(),
    dailyBudgetMinor: { type: ["integer", "null"], minimum: 1 },
    startsAt: nullableDateTime(),
    endsAt: nullableDateTime(),
    targeting,
    frequencyCapPerDay: { type: ["integer", "null"], minimum: 1, maximum: 1000 },
    currency: str({ pattern: "^[A-Z]{3}$" }),
    status: enumOf(["draft", "pending_review", "approved", "rejected",
      "active", "paused", "suspended", "completed", "archived"]),
    submittedAt: nullableDateTime(),
    reviewedBy: nullableStr(),
    reviewedAt: nullableDateTime(),
    reviewReason: nullableStr({ maxLength: 500 }),
    suspendedFrom: {
      type: ["string", "null"],
      description: "Status to restore on reinstate; null when not suspended.",
    },
    completedReason: {
      type: ["string", "null"],
      description: "\"manual\" or \"budget_exhausted\" once completed.",
    },
    createdAt: dateTime(), updatedAt: dateTime(),
    spendMinor: int({ minimum: 0, description: "Counted from billable recorded events only." }),
    remainingMinor: int({ description: "totalBudgetMinor - spendMinor." }),
  },
);
const adView = obj(
  ["id", "campaignId", "advertiserId", "headline", "body",
    "destinationUrl", "status", "submittedAt", "reviewedBy",
    "reviewedAt", "reviewReason", "createdAt", "updatedAt"],
  {
    id: str(), campaignId: str(), advertiserId: str(),
    headline: str({ minLength: 2, maxLength: 90 }),
    body: nullableStr({ maxLength: 280 }),
    destinationUrl: str({ format: "uri", maxLength: 2048 }),
    status: enumOf(["draft", "pending_review", "approved", "rejected",
      "paused", "suspended", "archived"]),
    submittedAt: nullableDateTime(),
    reviewedBy: nullableStr(),
    reviewedAt: nullableDateTime(),
    reviewReason: nullableStr({ maxLength: 500 }),
    createdAt: dateTime(), updatedAt: dateTime(),
  },
);
const campaignFields = {
  name: str({ minLength: 2, maxLength: 120, description: "Trimmed; 2-120 chars." }),
  pricingModel: enumOf(["cpc", "cpi"]),
  bidMinor: minorField("Price per billable event; must not exceed totalBudgetMinor."),
  totalBudgetMinor: minorField("Budget cap in minor units (a cap, not collected money)."),
  dailyBudgetMinor: {
    type: ["integer", "null"], minimum: 1,
    description: "Null/absent means no daily cap; must not exceed totalBudgetMinor.",
  },
  currency: str({
    minLength: 3, maxLength: 3,
    description: "ISO 4217 code, uppercased server-side; immutable after creation (a different value on PATCH is 400 VALIDATION).",
  }),
  startsAt: {
    type: ["string", "null"], format: "date-time",
    description: "Parsed and normalised to ISO; invalid date 400 VALIDATION. Must be before endsAt.",
  },
  endsAt: { type: ["string", "null"], format: "date-time" },
  targeting: targetingInput,
  frequencyCapPerDay: {
    type: ["integer", "null"], minimum: 1, maximum: 1000,
    description: "Max valid impressions per viewer per day; null means uncapped.",
  },
};
const adFields = {
  headline: str({ minLength: 2, maxLength: 90 }),
  body: {
    type: ["string", "null"], maxLength: 280,
    description: "Optional; absent/null stores null, blank is 400 VALIDATION.",
  },
  destinationUrl: str({
    maxLength: 2048, format: "uri",
    description: "Must be https without embedded credentials (400 VALIDATION); stored normalised.",
  }),
};
const summaryView = obj(
  ["recordedEvents", "validImpressions", "validClicks",
    "invalidImpressions", "invalidClicks", "duplicateImpressions",
    "duplicateClicks", "invalidByReason", "billableEvents",
    "spendMinor", "uniqueViewers", "ctr", "source"],
  {
    recordedEvents: int({ minimum: 0 }),
    validImpressions: int({ minimum: 0 }),
    validClicks: int({ minimum: 0 }),
    invalidImpressions: int({ minimum: 0 }),
    invalidClicks: int({ minimum: 0 }),
    duplicateImpressions: int({ minimum: 0 }),
    duplicateClicks: int({ minimum: 0 }),
    invalidByReason: countMap(),
    billableEvents: int({ minimum: 0 }),
    spendMinor: {
      type: ["integer", "null"],
      description:
        "Null in an advertiser report spanning multiple currencies " +
        "(spend is never summed across currencies); integer otherwise.",
    },
    uniqueViewers: int({ minimum: 0, description: "Distinct viewer hashes among valid impressions." }),
    ctr: {
      type: ["number", "null"],
      description: "validClicks/validImpressions; null when no valid impressions (not 0%).",
    },
    source: { type: "string", enum: ["recorded_events_only"] },
  },
);
const reportView = (extraProps, extraRequired) => obj(
  [...extraRequired, "period", "summary", "byDay", "byAd"],
  {
    ...extraProps,
    period: obj(["from", "to"], {
      from: nullableDateTime(), to: nullableDateTime(),
    }),
    summary: summaryView,
    byDay: arr(obj(["day"], {
      day: str({ format: "date", description: "UTC day of the server-recorded timestamp." }),
      ...summaryView.properties,
    })),
    byAd: arr(obj(["adId"], {
      adId: str(), ...summaryView.properties,
    })),
  },
);
const eventView = obj(
  ["id", "clientEventId", "type", "adId", "campaignId",
    "advertiserId", "status", "invalidReason", "billable",
    "costMinor", "currency", "context", "impressionEventId", "at"],
  {
    id: str(),
    clientEventId: str({ description: "The caller-supplied eventId." }),
    type: enumOf(["impression", "click"]),
    adId: str(), campaignId: str(), advertiserId: str(),
    status: enumOf(["valid", "invalid", "duplicate"]),
    invalidReason: {
      type: ["string", "null"],
      description:
        "bot | self_traffic | duplicate_window | advertiser_suspended " +
        "| campaign_not_active | ad_not_approved | outside_schedule | " +
        "targeting_mismatch | no_valid_impression | frequency_cap | " +
        "velocity_exceeded | budget_exhausted | daily_budget_exhausted; " +
        "null when valid. Invalid/duplicate events are recorded, never billable.",
    },
    billable: bool(),
    costMinor: int({ minimum: 0, description: "Bid charged when billable, else 0." }),
    currency: str({ pattern: "^[A-Z]{3}$" }),
    context: { oneOf: [{ type: "null" }, contextView] },
    impressionEventId: nullableStr(),
    at: dateTime({ description: "Server time; client timestamps are never trusted." }),
  },
);
const reasonBody = (what) => jsonBody({
  type: "object",
  required: ["reason"],
  properties: {
    reason: str({ minLength: 1, maxLength: 500, description: `Required; trimmed, 1-500 chars (400 VALIDATION). ${what}` }),
  },
});
const reviewBody = jsonBody({
  type: "object",
  required: ["decision"],
  properties: {
    decision: enumOf(["approve", "reject"]),
    reason: {
      type: ["string", "null"], maxLength: 500,
      description: "Required when rejecting; optional note when approving.",
    },
  },
}, "Reviewers cannot review their own submissions (403 FORBIDDEN).");
const notFound = (what) => err(
  `404 NOT_FOUND — missing, or not yours and not ops (moderate/audit): ` +
  `a non-owner probing another ${what} sees the same 404.`);
const invalidState = (what) => err(
  `422 INVALID_STATE — ${what} is not in a status that allows this transition.`);
const disabled = (flag) => err(
  `503 MODULE_DISABLED — ${flag} kill-switch off (reads/reporting stay available).`);
const rangeParams = [
  queryParam("from", { type: "string" },
    "Period start (ISO date/time, inclusive); invalid or from>=to is 400 VALIDATION."),
  queryParam("to", { type: "string" }, "Period end (ISO date/time, exclusive)."),
];
const ownerAction = (summary, data, desc) => ({
  summary, requestBody: noBody(),
  responses: {
    "200": ok(desc, data),
    "404": notFound("advertiser/campaign/ad"),
    "422": invalidState("the entity"),
    "503": disabled("module"),
  },
});

export const ADS_OVERRIDES = Object.freeze({
  "POST /api/v1/ads/advertisers": {
    summary: "Create an advertiser account (owned by the session account)",
    requestBody: jsonBody({
      type: "object",
      required: ["name"],
      properties: {
        name: str({ minLength: 2, maxLength: 100 }),
        contactEmail: {
          type: ["string", "null"], maxLength: 254, format: "email",
          description: "Optional; shape-checked when present (400 VALIDATION).",
        },
      },
    }, "Body ownerId is never read."),
    responses: {
      "201": ok("The advertiser.", advertiserView),
      "400": err("400 VALIDATION — name/contactEmail shape."),
      "503": disabled("campaignCreation"),
    },
  },
  "GET /api/v1/ads/advertisers": {
    summary: "List own advertiser accounts",
    responses: {
      "200": ok("Advertisers created over HTTP by (or seeded for) the session account.",
        obj(["advertisers"], { advertisers: arr(advertiserView) })),
    },
  },
  "GET /api/v1/ads/advertisers/:id": {
    summary: "Get an advertiser (owner or ops)",
    responses: {
      "200": ok("The advertiser.", advertiserView),
      "404": notFound("advertiser"),
    },
  },
  "POST /api/v1/ads/advertisers/:id/suspend": {
    summary: "Suspend an advertiser (moderator takedown)",
    requestBody: reasonBody("Stored as suspendedReason."),
    responses: {
      "200": ok("The suspended advertiser.", advertiserView),
      "400": err("400 VALIDATION — reason missing/blank/over 500 chars."),
      "404": err("404 NOT_FOUND — no such advertiser."),
      "422": invalidState("the advertiser (already suspended)"),
      "503": disabled("module"),
    },
  },
  "POST /api/v1/ads/advertisers/:id/reinstate": {
    summary: "Reinstate a suspended advertiser (moderator)",
    requestBody: noBody(),
    responses: {
      "200": ok("The reinstated advertiser; suspendedReason cleared.", advertiserView),
      "404": err("404 NOT_FOUND — no such advertiser."),
      "422": invalidState("the advertiser (not suspended)"),
      "503": disabled("module"),
    },
  },
  "GET /api/v1/ads/advertisers/:id/campaigns": {
    summary: "List an advertiser's campaigns (owner or ops)",
    responses: {
      "200": ok("Campaigns in creation order, with counted spend.",
        obj(["campaigns"], { campaigns: arr(campaignView) })),
      "404": notFound("advertiser"),
    },
  },
  "POST /api/v1/ads/advertisers/:id/campaigns": {
    summary: "Create a draft campaign (owner only)",
    requestBody: jsonBody({
      type: "object",
      required: ["name", "pricingModel", "bidMinor", "totalBudgetMinor", "currency"],
      properties: campaignFields,
    }),
    responses: {
      "201": ok("The draft campaign.", campaignView),
      "400": err("400 VALIDATION / INVALID_TARGETING / LIMIT_EXCEEDED — field shape, bid/daily over total, startsAt>=endsAt, unknown targeting key, per-advertiser campaign cap."),
      "403": err("403 SENSITIVE_TARGETING_FORBIDDEN — sensitive targeting attribute."),
      "404": notFound("advertiser (owner-only: ops cannot create for others)"),
      "422": err("422 INVALID_STATE — suspended advertiser cannot create campaigns."),
      "503": disabled("campaignCreation"),
    },
  },
  "GET /api/v1/ads/advertisers/:id/report": {
    summary: "Advertiser report from recorded events only (owner or ops)",
    parameters: rangeParams,
    responses: {
      "200": ok("Per-campaign spend plus period summary/byDay/byAd; multi-currency spendMinor is null, never summed.",
        obj(["advertiserId", "status", "campaigns", "period",
          "summary", "byDay", "byAd", "currencies"], {
          advertiserId: str(),
          status: enumOf(["active", "suspended"]),
          campaigns: arr(obj(
            ["campaignId", "status", "currency", "totalBudgetMinor",
              "allTimeSpendMinor", "remainingMinor"],
            {
              campaignId: str(),
              status: campaignView.properties.status,
              currency: str({ pattern: "^[A-Z]{3}$" }),
              totalBudgetMinor: minorField(),
              allTimeSpendMinor: int({ minimum: 0 }),
              remainingMinor: int(),
            },
          )),
          period: obj(["from", "to"], { from: nullableDateTime(), to: nullableDateTime() }),
          summary: summaryView,
          byDay: arr({ type: "object", additionalProperties: true }),
          byAd: arr({ type: "object", additionalProperties: true }),
          currencies: arr(str({ pattern: "^[A-Z]{3}$" })),
        })),
      "400": err("400 VALIDATION — from/to shape or from>=to."),
      "404": notFound("advertiser"),
    },
  },
  "GET /api/v1/ads/campaigns/:id": {
    summary: "Get a campaign (owner or ops)",
    responses: {
      "200": ok("The campaign with counted spend.", campaignView),
      "404": notFound("campaign"),
    },
  },
  "PATCH /api/v1/ads/campaigns/:id": {
    summary: "Edit a campaign (material edits to approved campaigns re-enter review)",
    requestBody: jsonBody({ type: "object", properties: campaignFields },
      "Only fields present change; budget-cap-only edits keep an approved/active/paused campaign serving, any other edit sends it back to pending_review."),
    responses: {
      "200": ok("The updated campaign.", campaignView),
      "400": err("400 VALIDATION / INVALID_TARGETING — field shape, currency change attempt, total below amount already spent."),
      "403": err("403 SENSITIVE_TARGETING_FORBIDDEN — sensitive targeting attribute."),
      "404": notFound("campaign (owner-only)"),
      "422": err("422 INVALID_STATE — archived/completed/suspended/pending_review campaigns cannot be edited."),
      "503": disabled("module"),
    },
  },
  "POST /api/v1/ads/campaigns/:id/submit": {
    summary: "Submit a campaign and its draft/rejected ads for review",
    requestBody: noBody(),
    responses: {
      "200": ok("Campaign in pending_review plus the ad ids submitted with it.",
        obj(["campaign", "submittedAdIds"], {
          campaign: campaignView, submittedAdIds: arr(str()),
        })),
      "400": err("400 VALIDATION — campaign needs at least one (non-archived) ad before review."),
      "404": notFound("campaign (owner-only)"),
      "422": err("422 INVALID_STATE — only draft/rejected campaigns submit; suspended advertiser cannot submit."),
      "503": disabled("module"),
    },
  },
  "POST /api/v1/ads/campaigns/:id/activate": ownerAction(
    "Activate an approved/paused campaign", campaignView,
    "The active campaign. Needs an approved ad, unexhausted budget and an unpassed end date (else 422)."),
  "POST /api/v1/ads/campaigns/:id/pause": ownerAction(
    "Pause an active campaign", campaignView, "The paused campaign."),
  "POST /api/v1/ads/campaigns/:id/complete": ownerAction(
    "Complete an approved/active/paused campaign", campaignView,
    "The completed campaign (completedReason manual)."),
  "POST /api/v1/ads/campaigns/:id/archive": ownerAction(
    "Archive a draft/rejected/paused/completed campaign", campaignView,
    "The archived campaign."),
  "POST /api/v1/ads/campaigns/:id/suspend": {
    summary: "Suspend a campaign (moderator takedown)",
    requestBody: reasonBody("Recorded in the audit detail; suspendedFrom remembers the prior status."),
    responses: {
      "200": ok("The suspended campaign.", campaignView),
      "400": err("400 VALIDATION — reason missing/blank/over 500 chars."),
      "404": err("404 NOT_FOUND — no such campaign."),
      "422": err("422 INVALID_STATE — archived/completed/already-suspended campaigns cannot be suspended."),
      "503": disabled("module"),
    },
  },
  "POST /api/v1/ads/campaigns/:id/reinstate": {
    summary: "Reinstate a suspended campaign (never auto-resumes serving)",
    requestBody: noBody(),
    responses: {
      "200": ok("Campaign back to paused (or its pre-approval status) for the owner to re-activate.", campaignView),
      "404": err("404 NOT_FOUND — no such campaign."),
      "422": invalidState("the campaign (not suspended)"),
      "503": disabled("module"),
    },
  },
  "POST /api/v1/ads/campaigns/:id/review": {
    summary: "Approve or reject a pending campaign (moderator)",
    requestBody: reviewBody,
    responses: {
      "200": ok("The reviewed campaign.", campaignView),
      "400": err("400 VALIDATION — decision not approve/reject, or reject without a reason."),
      "403": err("403 FORBIDDEN — the advertiser owner cannot review their own submission."),
      "404": err("404 NOT_FOUND — no such campaign."),
      "422": err("422 INVALID_STATE — campaign is not pending review."),
      "503": disabled("review"),
    },
  },
  "GET /api/v1/ads/campaigns/:id/ads": {
    summary: "List a campaign's ads (owner or ops)",
    responses: {
      "200": ok("Ads in creation order.", obj(["ads"], { ads: arr(adView) })),
      "404": notFound("campaign"),
    },
  },
  "POST /api/v1/ads/campaigns/:id/ads": {
    summary: "Create a draft ad (owner only)",
    requestBody: jsonBody({
      type: "object",
      required: ["headline", "destinationUrl"],
      properties: adFields,
    }),
    responses: {
      "201": ok("The draft ad.", adView),
      "400": err("400 VALIDATION — headline/body/destinationUrl shape; 400 LIMIT_EXCEEDED at the per-campaign ad cap."),
      "404": notFound("campaign (owner-only)"),
      "422": err("422 INVALID_STATE — cannot add ads to an archived/completed/suspended campaign."),
      "503": disabled("campaignCreation"),
    },
  },
  "GET /api/v1/ads/campaigns/:id/events": {
    summary: "List a campaign's recorded events, newest last (owner or ops)",
    parameters: [
      queryParam("status", enumOf(["valid", "invalid", "duplicate"]),
        "Filter by event status; an unknown value simply matches nothing."),
      queryParam("limit", { type: "string" },
        "Max events returned (the latest ones); default 100, integer 1-1000 — non-integer is 400 INVALID_QUERY, out of range 400 VALIDATION."),
    ],
    responses: {
      "200": ok("Recorded events without viewer/ip hashes.",
        obj(["events"], { events: arr(eventView) })),
      "400": err("400 INVALID_QUERY / VALIDATION — limit shape/range."),
      "404": notFound("campaign"),
    },
  },
  "GET /api/v1/ads/campaigns/:id/report": {
    summary: "Campaign report from recorded events only (owner or ops)",
    parameters: rangeParams,
    responses: {
      "200": ok("Budget/spend facts plus period summary/byDay/byAd.",
        reportView({
          campaignId: str(), advertiserId: str(),
          status: campaignView.properties.status,
          currency: str({ pattern: "^[A-Z]{3}$" }),
          pricingModel: enumOf(["cpc", "cpi"]),
          bidMinor: minorField(),
          totalBudgetMinor: minorField(),
          dailyBudgetMinor: { type: ["integer", "null"], minimum: 1 },
          allTimeSpendMinor: int({ minimum: 0 }),
          remainingMinor: int(),
        }, ["campaignId", "advertiserId", "status", "currency",
          "pricingModel", "bidMinor", "totalBudgetMinor",
          "dailyBudgetMinor", "allTimeSpendMinor", "remainingMinor"])),
      "400": err("400 VALIDATION — from/to shape or from>=to."),
      "404": notFound("campaign"),
    },
  },
  "GET /api/v1/ads/ads/:id": {
    summary: "Get an ad (owner or ops)",
    responses: {
      "200": ok("The ad.", adView),
      "404": notFound("ad"),
    },
  },
  "PATCH /api/v1/ads/ads/:id": {
    summary: "Edit an ad (editing approved creative re-enters review)",
    requestBody: jsonBody({ type: "object", properties: adFields }),
    responses: {
      "200": ok("The updated ad.", adView),
      "400": err("400 VALIDATION — headline/body/destinationUrl shape."),
      "404": notFound("ad (owner-only)"),
      "422": err("422 INVALID_STATE — archived/suspended/pending_review ads cannot be edited."),
      "503": disabled("module"),
    },
  },
  "POST /api/v1/ads/ads/:id/submit": ownerAction(
    "Submit a draft/rejected ad for review", adView,
    "The ad in pending_review."),
  "POST /api/v1/ads/ads/:id/pause": ownerAction(
    "Pause an approved ad", adView, "The paused ad."),
  "POST /api/v1/ads/ads/:id/resume": ownerAction(
    "Resume a paused ad back to approved", adView, "The approved ad."),
  "POST /api/v1/ads/ads/:id/archive": ownerAction(
    "Archive a draft/rejected/paused/approved ad", adView,
    "The archived ad."),
  "POST /api/v1/ads/ads/:id/suspend": {
    summary: "Suspend an ad (moderator takedown)",
    requestBody: reasonBody("Recorded in the audit detail."),
    responses: {
      "200": ok("The suspended ad.", adView),
      "400": err("400 VALIDATION — reason missing/blank/over 500 chars."),
      "404": err("404 NOT_FOUND — no such ad."),
      "422": err("422 INVALID_STATE — archived/already-suspended ads cannot be suspended."),
      "503": disabled("module"),
    },
  },
  "POST /api/v1/ads/ads/:id/review": {
    summary: "Approve or reject a pending ad (moderator)",
    requestBody: reviewBody,
    responses: {
      "200": ok("The reviewed ad.", adView),
      "400": err("400 VALIDATION — decision not approve/reject, or reject without a reason."),
      "403": err("403 FORBIDDEN — the advertiser owner cannot review their own submission."),
      "404": err("404 NOT_FOUND — no such ad."),
      "422": err("422 INVALID_STATE — ad is not pending review."),
      "503": disabled("review"),
    },
  },
  "GET /api/v1/ads/review-queue": {
    summary: "Pending campaigns and ads awaiting review (moderator)",
    responses: {
      "200": ok("Queue in submission order.",
        obj(["queue"], {
          queue: arr({
            oneOf: [
              obj(["kind", "id", "campaignId", "advertiserId",
                "submittedAt", "name", "targeting"], {
                kind: { type: "string", enum: ["campaign"] },
                id: str(), campaignId: str(), advertiserId: str(),
                submittedAt: nullableDateTime(),
                name: str(), targeting,
              }),
              obj(["kind", "id", "campaignId", "advertiserId",
                "submittedAt", "headline", "destinationUrl"], {
                kind: { type: "string", enum: ["ad"] },
                id: str(), campaignId: str(), advertiserId: str(),
                submittedAt: nullableDateTime(),
                headline: str(), destinationUrl: str({ format: "uri" }),
              }),
            ],
          }),
        })),
    },
  },
  "GET /api/v1/ads/eligible": {
    summary: "Eligible ads for a context (public serving)",
    parameters: [
      queryParam("category", enumOf(CATEGORIES),
        "Context category; unknown value 400 INVALID_CONTEXT."),
      queryParam("language", { type: "string" }, "Context language code."),
      queryParam("ageBand", enumOf(AGE_BANDS), "Context age band."),
      queryParam("limit", { type: "string" },
        "Max ads; default 10, integer 1-50 — non-integer 400 INVALID_QUERY, out of range 400 VALIDATION. Any other query key is a context key and is validated as one (unknown 400, sensitive 403)."),
    ],
    responses: {
      "200": ok("Approved ads of active campaigns/advertisers matching schedule, budget and targeting, in creation order. Serving off answers servingEnabled:false with an empty list — never house/fake ads.",
        obj(["servingEnabled", "ads"], {
          servingEnabled: bool(),
          ads: arr(obj(
            ["adId", "campaignId", "advertiserId", "headline",
              "body", "destinationUrl"],
            {
              adId: str(), campaignId: str(), advertiserId: str(),
              headline: str(), body: nullableStr({ maxLength: 280 }),
              destinationUrl: str({ format: "uri" }),
            },
          )),
        })),
      "400": err("400 INVALID_CONTEXT / INVALID_QUERY / VALIDATION — context or limit shape."),
      "403": err("403 SENSITIVE_TARGETING_FORBIDDEN — sensitive context attribute."),
    },
  },
  "POST /api/v1/ads/events/impression": {
    summary: "Record an ad impression (viewer is the session account)",
    requestBody: jsonBody({
      type: "object",
      required: ["eventId", "adId", "context"],
      properties: {
        eventId: str({
          minLength: 8, maxLength: 128,
          description: "Client idempotency id: same id+payload replays the original record (200, duplicateDelivery:true); same id, different payload is 409 EVENT_ID_CONFLICT.",
        }),
        adId: str({ description: "Unknown ad is 404 NOT_FOUND." }),
        impressionEventId: {
          type: ["string", "null"],
          description: "Ignored for impressions except in the idempotency fingerprint.",
        },
        context: contextInput,
      },
    }, "Body viewerKey/viewerUserId/ipKey/isBot are never read: viewer is the session account (own traffic is invalid self_traffic), ip is the resolved client IP, isBot only from a host-injected detector."),
    responses: {
      "201": ok("Recorded event (valid/invalid/duplicate as judged; invalid is recorded, never billable).",
        obj([...eventView.required, "duplicateDelivery"], {
          ...eventView.properties,
          duplicateDelivery: { type: "boolean", enum: [false] },
        })),
      "200": ok("Idempotent redelivery of the same eventId+payload; nothing new recorded.",
        obj([...eventView.required, "duplicateDelivery"], {
          ...eventView.properties,
          duplicateDelivery: { type: "boolean", enum: [true] },
        })),
      "400": err("400 VALIDATION / INVALID_CONTEXT — eventId shape, missing context."),
      "403": err("403 SENSITIVE_TARGETING_FORBIDDEN — sensitive context attribute."),
      "404": err("404 NOT_FOUND — unknown adId."),
      "409": err("409 EVENT_ID_CONFLICT — eventId already used with a different payload."),
      "503": disabled("eventIngestion"),
    },
  },
  "POST /api/v1/ads/events/click": {
    summary: "Record an ad click (needs a prior valid impression)",
    requestBody: jsonBody({
      type: "object",
      required: ["eventId", "adId"],
      properties: {
        eventId: str({
          minLength: 8, maxLength: 128,
          description: "Client idempotency id (replay 200 duplicateDelivery:true; different payload 409 EVENT_ID_CONFLICT).",
        }),
        adId: str({ description: "Unknown ad is 404 NOT_FOUND." }),
        impressionEventId: {
          type: ["string", "null"],
          description: "The impression's client eventId (or server id); without a matching valid impression inside the window the click is recorded invalid no_valid_impression.",
        },
        context: contextInput,
      },
    }, "Viewer/ip/bot facts are server-derived exactly as for impressions; body copies are never read."),
    responses: {
      "201": ok("Recorded event (valid/invalid/duplicate as judged).",
        obj([...eventView.required, "duplicateDelivery"], {
          ...eventView.properties,
          duplicateDelivery: { type: "boolean", enum: [false] },
        })),
      "200": ok("Idempotent redelivery; nothing new recorded.",
        obj([...eventView.required, "duplicateDelivery"], {
          ...eventView.properties,
          duplicateDelivery: { type: "boolean", enum: [true] },
        })),
      "400": err("400 VALIDATION / INVALID_CONTEXT — eventId shape, context shape."),
      "403": err("403 SENSITIVE_TARGETING_FORBIDDEN — sensitive context attribute."),
      "404": err("404 NOT_FOUND — unknown adId."),
      "409": err("409 EVENT_ID_CONFLICT — eventId already used with a different payload."),
      "503": disabled("eventIngestion"),
    },
  },
  "GET /api/v1/ads/audit": {
    summary: "Ads audit trail (audit read)",
    parameters: [
      queryParam("entityId", { type: "string" },
        "Only entries for this advertiser/campaign/ad id."),
    ],
    responses: {
      "200": ok("Audit entries in recording order.",
        obj(["audit"], {
          audit: arr(obj(
            ["id", "actorId", "action", "entityKind", "entityId",
              "detail", "at"],
            {
              id: str(), actorId: str(), action: str(),
              entityKind: enumOf(["advertiser", "campaign", "ad"]),
              entityId: str(),
              detail: { type: "object", additionalProperties: true },
              at: dateTime(),
            },
          )),
        })),
    },
  },
  "GET /api/v1/ads/kill-switch": {
    summary: "Ads kill-switch flags and history (audit read)",
    responses: {
      "200": ok("Flag snapshot.", killSwitchSnapshot(ADS_FLAGS)),
    },
  },
  "POST /api/v1/ads/kill-switch": {
    summary: "Toggle an ads kill-switch flag (reason required to disable)",
    requestBody: killSwitchBody(ADS_FLAGS),
    responses: {
      "200": ok("The recorded change.", killSwitchRecord(ADS_FLAGS)),
      "400": err("400 INVALID_FIELD (enabled not boolean) / UNKNOWN_FLAG / REASON_REQUIRED (disabling without a reason)."),
    },
  },
});
