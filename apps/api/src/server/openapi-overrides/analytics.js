/**
 * analytics core-route OpenAPI schema overrides (16 operations,
 * Wave 28). Read from server/growth-wiring.js (tenant forced from
 * the session on every call; body/query tenantId never read) and
 * modules/analytics service.js / validation.js / privacy.js /
 * aggregate.js / export.js / store.js / kill-switch.js. Events are
 * pseudonymous by construction: PII-looking keys/values are
 * rejected at ingestion (422 PII_REJECTED), never stripped, and
 * aggregation is counted from stored events only (zero-denominator
 * rates are null). Privacy operations are never kill-switch gated.
 * Provenance/honesty rules are in the aggregator header,
 * ../openapi-overrides.js.
 */
import {
  arr, bool, dateTime, enumOf, err, int, jsonBody, killSwitchBody,
  killSwitchRecord, killSwitchSnapshot, num, obj, ok, queryParam, str,
} from "./helpers.js";

const AN_FLAGS = ["module", "ingestion", "aggregation", "export"];
const scalar = {
  description: "Flat scalar only; nested values are refused.",
  oneOf: [
    { type: "string", maxLength: 256 },
    { type: "number" },
    { type: "boolean" },
    { type: "null" },
  ],
};
const propertiesField = {
  type: "object",
  maxProperties: 32,
  additionalProperties: scalar,
  description:
    "Flat scalar properties, at most 32 keys matching " +
    "^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$. PII-looking keys (email, " +
    "phone, token, contactEmail, ...) and PII-shaped values " +
    "(email/card/phone/NID/JWT/API-key shapes) are 422 " +
    "PII_REJECTED — rejected, never silently stripped.",
};
const contextField = {
  type: "object",
  description:
    "Coarse dimensions only (allowlist); any other key is 400 " +
    "INVALID_EVENT, PII keys 422 PII_REJECTED. Values are strings " +
    "of 1-64 chars.",
  properties: {
    platform: enumOf(["web", "ios", "android", "api", "desktop"]),
    appVersion: str({ minLength: 1, maxLength: 64 }),
    locale: str({ pattern: "^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$", description: "BCP-47-like tag, e.g. bn-BD." }),
    country: str({ pattern: "^[A-Z]{2}$", description: "ISO alpha-2 only; no precise location." }),
    channel: str({ minLength: 1, maxLength: 64 }),
    surface: str({ minLength: 1, maxLength: 64 }),
  },
  additionalProperties: false,
};
const pseudonymousId = (field) => str({
  minLength: 1, maxLength: 128, pattern: "^\\S+$",
  description:
    `${field}: opaque pseudonym, no whitespace; email- or ` +
    "phone-shaped values are 422 PII_REJECTED.",
});
const eventInput = {
  type: "object",
  required: ["name"],
  description:
    "Unknown top-level fields are rejected (400 INVALID_EVENT) so " +
    "extra data cannot be smuggled in; tenantId is forced from " +
    "the session and never read from the body.",
  properties: {
    name: str({
      pattern: "^[a-z][a-z0-9_.-]{1,63}$",
      description: "Event name, e.g. course_completed.",
    }),
    subjectId: pseudonymousId("subjectId"),
    anonymousId: pseudonymousId("anonymousId"),
    sessionId: pseudonymousId("sessionId"),
    occurredAt: {
      description:
        "ISO timestamp string or epoch-ms number; absent means " +
        "now. Over 5 min in the future or older than the 90-day " +
        "backfill window is 400 INVALID_EVENT.",
      oneOf: [{ type: "string" }, { type: "number" }],
    },
    properties: propertiesField,
    context: contextField,
    idempotencyKey: str({
      minLength: 8, maxLength: 128, pattern: "^\\S+$",
      description:
        "Scoped to tenant+identity: same key+payload is a " +
        "duplicate, same key+different payload 409 IDEMPOTENCY_CONFLICT.",
    }),
  },
};
const storedEvent = obj(
  ["id", "seq", "tenantId", "name", "subjectId", "anonymousId",
    "identity", "sessionId", "occurredAt", "occurredAtMs",
    "receivedAt", "properties", "context", "idempotencyKey"],
  {
    id: str(),
    seq: int({ minimum: 1, description: "Ingestion sequence." }),
    tenantId: str(),
    name: str(),
    subjectId: { type: ["string", "null"] },
    anonymousId: { type: ["string", "null"] },
    identity: str({ description: "subjectId ?? anonymousId." }),
    sessionId: { type: ["string", "null"] },
    occurredAt: dateTime(),
    occurredAtMs: int({ minimum: 0 }),
    receivedAt: dateTime(),
    properties: { type: "object", additionalProperties: scalar },
    context: contextField,
    idempotencyKey: { type: ["string", "null"] },
  },
);
const ingestResult = (statuses) => obj(["status", "event"], {
  status: enumOf(statuses),
  event: {
    oneOf: [{ type: "null" }, storedEvent],
    description: "Null only when dropped_opt_out (never stored, never reported as stored).",
  },
});
const rangeParams = [
  queryParam("from", { type: "string" },
    "Range start (ISO or epoch ms, inclusive); to<=from, over 366 days, or to over a day in the future is 400 INVALID_QUERY."),
  queryParam("to", { type: "string" }, "Range end (exclusive)."),
  queryParam("name", { type: "string" },
    "Only this event name; a malformed name is 400 INVALID_EVENT."),
];
const invalidEvent = err(
  "400 INVALID_EVENT — event shape, unknown field, bad name/id/" +
  "timestamp, or properties/context shape.");
const piiRejected = err(
  "422 PII_REJECTED — PII-looking key or value; fix the instrumentation, nothing was stored.");
const aggregationDisabled = err(
  "503 MODULE_DISABLED — aggregation (or module) kill-switch off.");

export const ANALYTICS_OVERRIDES = Object.freeze({
  "POST /api/v1/analytics/events": {
    summary: "Ingest one pseudonymous event into the bound tenant",
    requestBody: jsonBody(eventInput,
      "subjectId and/or anonymousId is required (400 INVALID_EVENT when both absent)."),
    responses: {
      "201": ok("Stored event.", ingestResult(["stored"])),
      "200": ok("Duplicate (idempotency replay) or dropped_opt_out; nothing new stored.",
        ingestResult(["duplicate", "dropped_opt_out"])),
      "400": invalidEvent,
      "409": err("409 IDEMPOTENCY_CONFLICT — key reused for a different event by this identity."),
      "422": piiRejected,
      "429": err("429 TENANT_CAPACITY — tenant event capacity reached; refusing rather than dropping history."),
      "503": err("503 MODULE_DISABLED — ingestion kill-switch off."),
    },
  },
  "POST /api/v1/analytics/events/batch": {
    summary: "Ingest a batch with honest per-item outcomes",
    requestBody: jsonBody({
      type: "object",
      required: ["events"],
      properties: {
        events: arr(eventInput, {
          minItems: 1, maxItems: 500,
          description:
            "1-500 events; each item's tenantId is forced to the " +
            "bound tenant. A non-object item is judged as an empty " +
            "event (rejected per-item), not a whole-batch failure.",
        }),
      },
    }),
    responses: {
      "200": ok("Counts always sum to the batch size; per-item results in order.",
        obj(["accepted", "duplicates", "droppedOptOut", "rejected", "results"], {
          accepted: int({ minimum: 0 }),
          duplicates: int({ minimum: 0 }),
          droppedOptOut: int({ minimum: 0 }),
          rejected: int({ minimum: 0 }),
          results: arr({
            oneOf: [
              obj(["index", "status", "eventId"], {
                index: int({ minimum: 0 }),
                status: enumOf(["stored", "duplicate", "dropped_opt_out"]),
                eventId: { type: ["string", "null"] },
              }),
              obj(["index", "status", "code", "message"], {
                index: int({ minimum: 0 }),
                status: { type: "string", enum: ["rejected"] },
                code: str({ description: "e.g. INVALID_EVENT, PII_REJECTED, IDEMPOTENCY_CONFLICT." }),
                message: str(),
              }),
            ],
          }),
        })),
      "400": err("400 INVALID_EVENT — events is not an array, or batch size outside 1-500 (whole batch refused)."),
      "503": err("503 MODULE_DISABLED — ingestion off; the whole batch is rejected up front, no fabricated per-item results."),
    },
  },
  "GET /api/v1/analytics/summary": {
    summary: "Event/subject/session summary for the bound tenant",
    parameters: rangeParams,
    responses: {
      "200": ok("Counted from stored events; an empty tenant yields zeros and null first/last.",
        obj(["tenantId", "totalEvents", "distinctSubjects",
          "distinctSessions", "firstEventAt", "lastEventAt", "byName"], {
          tenantId: str(),
          totalEvents: int({ minimum: 0 }),
          distinctSubjects: int({ minimum: 0 }),
          distinctSessions: int({ minimum: 0 }),
          firstEventAt: { type: ["string", "null"], format: "date-time" },
          lastEventAt: { type: ["string", "null"], format: "date-time" },
          byName: arr(obj(["name", "events", "distinctSubjects"], {
            name: str(),
            events: int({ minimum: 0 }),
            distinctSubjects: int({ minimum: 0 }),
          })),
        })),
      "400": err("400 INVALID_QUERY / INVALID_EVENT — range or name shape."),
      "503": aggregationDisabled,
    },
  },
  "GET /api/v1/analytics/timeseries": {
    summary: "Zero-filled event timeseries (hour/day/week buckets, UTC)",
    parameters: [
      queryParam("bucket", enumOf(["hour", "day", "week"]),
        "Default day; anything else 400 INVALID_QUERY. Over 1000 buckets is 400 INVALID_QUERY."),
      ...rangeParams,
    ],
    responses: {
      "200": ok("Buckets with no events are real zeros; no data and no explicit range answers empty rows (no invented range).",
        obj(["tenantId", "bucket", "name", "rows"], {
          tenantId: str(),
          bucket: enumOf(["hour", "day", "week"]),
          name: { type: ["string", "null"] },
          rows: arr(obj(["bucketStart", "events", "distinctSubjects"], {
            bucketStart: dateTime(),
            events: int({ minimum: 0 }),
            distinctSubjects: int({ minimum: 0 }),
          })),
        })),
      "400": err("400 INVALID_QUERY / INVALID_EVENT — bucket, range or name shape."),
      "503": aggregationDisabled,
    },
  },
  "POST /api/v1/analytics/funnel": {
    summary: "Ordered funnel conversion over stored events",
    requestBody: jsonBody({
      type: "object",
      required: ["steps"],
      properties: {
        steps: arr(str({ pattern: "^[a-z][a-z0-9_.-]{1,63}$" }), {
          minItems: 2, maxItems: 10,
          description: "2-10 event names in order; a subject reaches step k only by doing steps 1..k in order.",
        }),
        windowMs: {
          type: ["number", "null"], exclusiveMinimum: 0,
          description: "Optional whole-sequence window from a step-1 occurrence; absent/null means unbounded.",
        },
        from: { description: "Range start (ISO string or epoch ms)." },
        to: { description: "Range end (exclusive)." },
      },
    }),
    responses: {
      "200": ok("Per-step subjects and conversions; zero-denominator rates and median are null, never 0%.",
        obj(["tenantId", "windowMs", "steps", "medianCompletionMs"], {
          tenantId: str(),
          windowMs: { type: ["number", "null"] },
          steps: arr(obj(
            ["name", "subjects", "conversionFromFirst",
              "conversionFromPrevious"],
            {
              name: str(),
              subjects: int({ minimum: 0 }),
              conversionFromFirst: { type: ["number", "null"] },
              conversionFromPrevious: {
                type: ["number", "null"],
                description: "Null for the first step.",
              },
            },
          )),
          medianCompletionMs: { type: ["number", "null"] },
        })),
      "400": err("400 INVALID_QUERY / INVALID_EVENT — steps, windowMs or range shape."),
      "503": aggregationDisabled,
    },
  },
  "GET /api/v1/analytics/retention": {
    summary: "Retention cohorts by first-ever event (UTC day/ISO week)",
    parameters: [
      queryParam("period", enumOf(["day", "week"]),
        "Default week; anything else 400 INVALID_QUERY."),
      queryParam("periods", { type: "string" },
        "Cells per cohort; default 8, integer 1-52 (non-integer 400 INVALID_QUERY)."),
      queryParam("cohortEvent", { type: "string" },
        "Cohort by first occurrence of this event instead of first-ever event."),
      queryParam("returnEvent", { type: "string" },
        "Retained means this event in the cell period instead of any event."),
      queryParam("from", { type: "string" }, "Only cohorts starting at/after this instant."),
      queryParam("to", { type: "string" },
        "History horizon (default now); future cells are null, not zero."),
    ],
    responses: {
      "200": ok("Cohorts with per-offset retained counts/rates; incomplete periods are marked complete:false.",
        obj(["tenantId", "period", "cohorts"], {
          tenantId: str(),
          period: enumOf(["day", "week"]),
          cohorts: arr(obj(["cohortStart", "cohortSize", "cells"], {
            cohortStart: dateTime(),
            cohortSize: int({ minimum: 1 }),
            cells: arr(obj(["offset", "retained", "rate", "complete"], {
              offset: int({ minimum: 0 }),
              retained: { type: ["integer", "null"], minimum: 0 },
              rate: { type: ["number", "null"] },
              complete: bool(),
            })),
          })),
        })),
      "400": err("400 INVALID_QUERY / INVALID_EVENT — period, periods, event name or range shape."),
      "503": aggregationDisabled,
    },
  },
  "GET /api/v1/analytics/breakdown": {
    summary: "Breakdown by one property (or context.<key>)",
    parameters: [
      queryParam("property", { type: "string" },
        "Property key, or context.platform etc. for a context dimension; missing is 400 INVALID_QUERY.", true),
      queryParam("limit", { type: "string" },
        "Max rows; default 50, integer 1-200."),
      ...rangeParams,
    ],
    responses: {
      "200": ok("Groups sorted by events desc; missing property counts as the null group; truncation is reported.",
        obj(["tenantId", "name", "property", "totalGroups",
          "truncated", "rows"], {
          tenantId: str(),
          name: { type: ["string", "null"] },
          property: str(),
          totalGroups: int({ minimum: 0 }),
          truncated: bool(),
          rows: arr(obj(["value", "events", "distinctSubjects"], {
            value: scalar,
            events: int({ minimum: 0 }),
            distinctSubjects: int({ minimum: 0 }),
          })),
        })),
      "400": err("400 INVALID_QUERY / INVALID_EVENT — property, limit, range or name shape."),
      "503": aggregationDisabled,
    },
  },
  "GET /api/v1/analytics/export": {
    summary: "Export the bound tenant's stored events (json or csv)",
    parameters: [
      queryParam("format", enumOf(["json", "csv"]),
        "Default json; anything else 400 INVALID_QUERY."),
      queryParam("limit", { type: "string" },
        "Max rows; default 10000, integer 1-10000."),
      ...rangeParams,
    ],
    responses: {
      "200": ok("Export with totalMatching/exported/truncated — a partial export cannot pose as a full one. data is an array for json, a CSV string (formula-injection guarded) for csv.",
        obj(["tenantId", "format", "totalMatching", "exported",
          "truncated", "data"], {
          tenantId: str(),
          format: enumOf(["json", "csv"]),
          totalMatching: int({ minimum: 0 }),
          exported: int({ minimum: 0 }),
          truncated: bool(),
          data: {
            oneOf: [
              arr(obj(
                ["id", "tenantId", "name", "subjectId",
                  "anonymousId", "sessionId", "occurredAt",
                  "receivedAt", "properties", "context"],
                {
                  id: str(), tenantId: str(), name: str(),
                  subjectId: { type: ["string", "null"] },
                  anonymousId: { type: ["string", "null"] },
                  sessionId: { type: ["string", "null"] },
                  occurredAt: dateTime(), receivedAt: dateTime(),
                  properties: { type: "object", additionalProperties: scalar },
                  context: contextField,
                },
              )),
              { type: "string", description: "CSV text with header row." },
            ],
          },
        })),
      "400": err("400 INVALID_QUERY / INVALID_EVENT — format, limit, range or name shape."),
      "503": err("503 MODULE_DISABLED — export kill-switch off."),
    },
  },
  "GET /api/v1/analytics/count": {
    summary: "Stored event count for the bound tenant",
    responses: {
      "200": ok("Count (not kill-switch gated).",
        obj(["tenantId", "count"], {
          tenantId: str(), count: int({ minimum: 0 }),
        })),
    },
  },
  "POST /api/v1/analytics/privacy/opt-out": {
    summary: "Opt a pseudonymous identity out (future events dropped)",
    requestBody: jsonBody({
      type: "object",
      required: ["identity"],
      properties: { identity: pseudonymousId("identity") },
    }, "Never kill-switch gated."),
    responses: {
      "200": ok("Opted out.",
        obj(["tenantId", "identity", "optedOut"], {
          tenantId: str(), identity: str(),
          optedOut: { type: "boolean", enum: [true] },
        })),
      "400": err("400 INVALID_EVENT — identity shape."),
      "422": piiRejected,
    },
  },
  "POST /api/v1/analytics/privacy/opt-in": {
    summary: "Opt a pseudonymous identity back in",
    requestBody: jsonBody({
      type: "object",
      required: ["identity"],
      properties: { identity: pseudonymousId("identity") },
    }, "Never kill-switch gated; previously dropped events are not recovered."),
    responses: {
      "200": ok("Opted back in.",
        obj(["tenantId", "identity", "optedOut"], {
          tenantId: str(), identity: str(),
          optedOut: { type: "boolean", enum: [false] },
        })),
      "400": err("400 INVALID_EVENT — identity shape."),
      "422": piiRejected,
    },
  },
  "GET /api/v1/analytics/privacy/opt-out": {
    summary: "Check whether an identity is opted out",
    parameters: [
      queryParam("identity", { type: "string" },
        "Identity to check; absent answers identity:null, optedOut:false (no validation on this read)."),
    ],
    responses: {
      "200": ok("Opt-out state.",
        obj(["tenantId", "identity", "optedOut"], {
          tenantId: str(),
          identity: { type: ["string", "null"] },
          optedOut: bool(),
        })),
    },
  },
  "POST /api/v1/analytics/privacy/erase": {
    summary: "Erase one identity's events in the bound tenant",
    requestBody: jsonBody({
      type: "object",
      required: ["identity"],
      properties: {
        identity: pseudonymousId("identity"),
        alsoOptOut: bool({
          description: "Only literal true also opts the identity out; anything else means erase only.",
        }),
      },
    }, "Never kill-switch gated."),
    responses: {
      "200": ok("Deleted count and resulting opt-out state.",
        obj(["tenantId", "identity", "deleted", "optedOut"], {
          tenantId: str(), identity: str(),
          deleted: int({ minimum: 0 }), optedOut: bool(),
        })),
      "400": err("400 INVALID_EVENT — identity shape."),
      "422": piiRejected,
    },
  },
  "POST /api/v1/analytics/purge": {
    summary: "Purge events older than the retention horizon",
    requestBody: jsonBody({
      type: "object",
      properties: {
        retentionDays: num({
          exclusiveMinimum: 0,
          description: "Positive number of days (fractions allowed); default 395. Non-positive/non-number is 400 INVALID_QUERY.",
        }),
      },
    }, "Never kill-switch gated."),
    responses: {
      "200": ok("Cutoff and deleted count.",
        obj(["tenantId", "cutoff", "deleted"], {
          tenantId: str(), cutoff: dateTime(),
          deleted: int({ minimum: 0 }),
        })),
      "400": err("400 INVALID_QUERY — retentionDays not positive."),
    },
  },
  "GET /api/v1/analytics/kill-switch": {
    summary: "Analytics kill-switch flags and history (audit read)",
    responses: {
      "200": ok("Flag snapshot.", killSwitchSnapshot(AN_FLAGS)),
    },
  },
  "POST /api/v1/analytics/kill-switch": {
    summary: "Toggle an analytics kill-switch flag (privacy ops stay ungated)",
    requestBody: killSwitchBody(AN_FLAGS),
    responses: {
      "200": ok("The recorded change.", killSwitchRecord(AN_FLAGS)),
      "400": err("400 INVALID_FIELD (enabled not boolean) / UNKNOWN_FLAG / REASON_REQUIRED (disabling without a reason)."),
    },
  },
});
