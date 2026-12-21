/**
 * audit core-route OpenAPI schema overrides (11 operations,
 * Wave 29). Read from server/infra-wiring.js (filter picks,
 * intQuery coercions, error status map) and modules/audit
 * service.js / validation.js / store.js / verify.js / export.js /
 * kill-switch.js / hash.js.
 *
 * There is deliberately NO append route: audit evidence is written
 * in-process by the server, never forged over HTTP. Reads
 * (entries/head/verify) and setting a legal hold are never
 * kill-switch gated; export, hold release and retention purge
 * are. The wired chain is keyed (version 2, ephemeral per-process
 * key unless the host injects a durable one). Provenance/honesty
 * rules are in the aggregator header, ../openapi-overrides.js.
 */
import {
  arr, bool, dateTime, enumOf, err, infraKillSwitchBody, int,
  jsonBody, killSwitchRecord, killSwitchSnapshot, nullableStr,
  obj, ok, queryParam, str,
} from "./helpers.js";

const AUDIT_FLAGS = ["module", "append", "export"];
const hashField = (description) => str({
  pattern: "^[0-9a-f]{64}$", ...(description ? { description } : {}),
});

const anchor = {
  oneOf: [
    { type: "null" },
    obj(["throughSeq", "throughHash", "purgedCount", "purgedAt",
      "purgedBy", "reason", "retentionDays"], {
      throughSeq: int({ minimum: 1 }),
      throughHash: hashField(),
      purgedCount: int({ minimum: 1 }),
      purgedAt: dateTime(),
      purgedBy: str(),
      reason: { description: "Reason as sent (any truthy JSON value)." },
      retentionDays: { type: "number", minimum: 30 },
    }),
  ],
  description: "Retention anchor left by a prefix purge; null when nothing was ever purged.",
};
const legalHold = {
  oneOf: [
    { type: "null" },
    obj(["by", "reason", "at"], {
      by: str({ description: "Session account that set the hold." }),
      reason: { description: "Reason as sent (any truthy JSON value)." },
      at: dateTime(),
    }),
  ],
};
const entry = obj(
  ["version", "tenantId", "actorId", "actorType", "action",
    "resourceType", "resourceId", "outcome", "occurredAt",
    "metadata", "changes", "context", "redactedPaths",
    "idempotencyKey", "id", "seq", "recordedAt", "prevHash", "hash"],
  {
    version: int({ enum: [1, 2], description: "2 = HMAC-keyed chain (the wired default); 1 = legacy unkeyed." }),
    tenantId: str(),
    actorId: str({ description: "Pseudonymous id, never an email/phone." }),
    actorType: enumOf(["user", "admin", "system", "service", "api_key"]),
    action: str({ description: "Dot-namespaced lowercase, e.g. language.enrollment.create." }),
    resourceType: str(),
    resourceId: nullableStr(),
    outcome: enumOf(["success", "failure", "denied"]),
    occurredAt: dateTime(),
    metadata: {
      type: "object", additionalProperties: true,
      description: "PII/secret-redacted before hashing; redactedPaths names what was scrubbed.",
    },
    changes: {
      oneOf: [{ type: "null" }, { type: "object", additionalProperties: true }],
      description: "Field -> {before, after}, redacted like metadata; null when none.",
    },
    context: obj(["requestId", "correlationId", "ipHash"], {
      requestId: nullableStr(),
      correlationId: nullableStr(),
      ipHash: nullableStr({ description: "Pseudonymous IP fingerprint; the raw IP is never stored." }),
    }),
    redactedPaths: arr(str()),
    idempotencyKey: nullableStr(),
    id: str({ description: "<tenantId>/<seq>." }),
    seq: int({ minimum: 1 }),
    recordedAt: dateTime({ description: "Monotonic per tenant, even if the clock moves back." }),
    prevHash: hashField(),
    hash: hashField(),
  },
);
const filterParams = [
  queryParam("actorId", { type: "string" }, "Exact actor id."),
  queryParam("actorType", { type: "string" },
    "user|admin|system|service|api_key; anything else is 400 VALIDATION."),
  queryParam("action", { type: "string" }, "Exact action."),
  queryParam("actionPrefix", { type: "string" }, "Action prefix, e.g. language."),
  queryParam("resourceType", { type: "string" }, "Exact resource type."),
  queryParam("resourceId", { type: "string" }, "Exact resource id."),
  queryParam("outcome", { type: "string" },
    "success|failure|denied; anything else is 400 VALIDATION."),
  queryParam("from", { type: "string" },
    "occurredAt >= from (ISO); unparseable is 400 VALIDATION, and from must be before to."),
  queryParam("to", { type: "string" }, "occurredAt < to (ISO, exclusive)."),
];
const filterProps = {
  actorId: str(), actorType: enumOf(["user", "admin", "system", "service", "api_key"]),
  action: str(), actionPrefix: str(), resourceType: str(),
  resourceId: str(), outcome: enumOf(["success", "failure", "denied"]),
  from: str({ description: "occurredAt >= from (ISO timestamp)." }),
  to: str({ description: "occurredAt < to (ISO, exclusive); from must be before to." }),
};
const reasonBody = (extra = {}) => jsonBody({
  type: "object",
  required: ["reason"],
  properties: {
    reason: {
      description: "Required truthy value (any JSON type; stored as sent). Absent/null/empty is 400 REASON_REQUIRED. The actor is the session account, never body-supplied.",
    },
    ...extra,
  },
});

export const AUDIT_OVERRIDES = Object.freeze({
  "GET /api/v1/audit/entries": {
    summary: "Query the bound tenant's audit chain (cursor by seq)",
    parameters: [
      ...filterParams,
      queryParam("limit", { type: "string" },
        "Integer 1-500, default 100; non-integer is 400 INVALID_QUERY, out of range 400 VALIDATION."),
      queryParam("cursor", { type: "string" },
        "Seq from a previous page's nextCursor; must parse to an integer >= 0 or 400 VALIDATION."),
      queryParam("order", { type: "string" },
        "\"desc\" (newest first, default since steps 66-70) or \"asc\" (chain order); anything else is 400 VALIDATION."),
      queryParam("locale", { type: "string", enum: ["bn", "en"] },
        "Presentation locale; default bn."),
    ],
    responses: {
      "200": ok("Matching entries with bn/en presentation strings; never kill-switch gated. Viewer role is derived from the session and checked in the service (defense in depth).", obj(
        ["entries", "totalMatching", "order", "nextCursor", "hasMore",
         "presentation"],
        {
          entries: arr(entry),
          totalMatching: int({ minimum: 0 }),
          order: enumOf(["asc", "desc"]),
          nextCursor: nullableStr({ description: "Seq as a string, or null on the last page." }),
          hasMore: bool(),
          presentation: { type: "object",
            description: "bn/en screen strings for the page (title, empty state, labels)." },
        })),
      "400": err("400 VALIDATION / INVALID_QUERY — bad filter value, limit, cursor or order."),
    },
  },
  "GET /api/v1/audit/entries/:seq": {
    summary: "Read one audit entry by sequence number",
    parameters: [
      queryParam("locale", { type: "string", enum: ["bn", "en"] },
        "Presentation locale; default bn."),
    ],
    responses: {
      "200": ok("The entry with bn/en presentation strings.", obj(
        ["entry", "presentation"], {
          entry,
          presentation: { type: "object" },
        })),
      "400": err("400 INVALID_QUERY — seq is not an integer."),
      "404": err("404 NOT_FOUND — no retained entry with that seq in this tenant (purged entries are gone)."),
    },
  },
  "GET /api/v1/audit/head": {
    summary: "Chain head checkpoint for external anchoring",
    responses: {
      "200": ok("Head seq/hash/count plus anchor and legal-hold state.", obj(
        ["tenantId", "seq", "hash", "count", "anchor", "legalHold"],
        {
          tenantId: str(),
          seq: int({ minimum: 0, description: "0 (genesis hash) for an empty chain." }),
          hash: hashField(),
          count: int({ minimum: 0, description: "Retained entries (purged prefix excluded)." }),
          anchor,
          legalHold,
        })),
    },
  },
  "GET /api/v1/audit/verify": {
    summary: "Recompute and verify the retained chain",
    parameters: [
      queryParam("expectedHeadHash", { type: "string" },
        "Externally anchored head hash; without it (and expectedCount) tail truncation is undetectable and truncationChecked says so."),
      queryParam("expectedCount", { type: "string" },
        "Externally anchored retained-entry count; non-integer is 400 INVALID_QUERY."),
    ],
    responses: {
      "200": ok("Verification result — an invalid chain is still 200 with valid: false and named errors, never hidden.", obj(
        ["valid", "tenantId", "checked", "headSeq", "headHash",
          "anchor", "truncationChecked", "keyed", "errors"],
        {
          valid: bool(),
          tenantId: str(),
          checked: int({ minimum: 0 }),
          headSeq: int({ minimum: 0 }),
          headHash: hashField(),
          anchor,
          truncationChecked: bool(),
          keyed: bool({ description: "True when any checked entry is version 2 (keyed); unkeyed-only proves consistency, not origin." }),
          errors: arr(obj(["seq", "code", "message"], {
            seq: { type: ["integer", "null"] },
            code: str({ description: "MALFORMED / TENANT_MISMATCH / DUPLICATE_SEQ / SEQ_GAP / PREV_HASH_MISMATCH / MALFORMED_HASH / CHAIN_KEY_REQUIRED / HASH_MISMATCH / COUNT_MISMATCH / HEAD_MISMATCH." }),
            message: str(),
          })),
        })),
      "400": err("400 INVALID_QUERY — expectedCount is not an integer."),
    },
  },
  "GET /api/v1/audit/coverage": {
    summary: "Mandatory-event coverage of the bound tenant's ledger",
    parameters: [
      queryParam("locale", { type: "string", enum: ["bn", "en"] },
        "Presentation locale; default bn."),
    ],
    responses: {
      "200": ok("Presence counts for the 26 mandatory events; missing events are listed, never hidden. Presence in the retained ledger is not proof every module emits.", obj(
        ["coverage", "presentation"], {
          coverage: obj(
            ["tenantId", "retainedEntries", "anchor", "totalMandatory",
             "presentCount", "missing", "rows", "note"],
            {
              tenantId: str(),
              retainedEntries: int({ minimum: 0 }),
              anchor,
              totalMandatory: int({ minimum: 0 }),
              presentCount: int({ minimum: 0 }),
              missing: arr(str()),
              rows: arr(obj(
                ["action", "category", "label", "count", "present"], {
                  action: str(), category: str(),
                  label: obj(["bn", "en"], { bn: str(), en: str() }),
                  count: int({ minimum: 0 }),
                  present: bool(),
                })),
              note: obj(["bn", "en"], { bn: str(), en: str() }),
            }),
          presentation: { type: "object" },
        })),
    },
  },
  "POST /api/v1/audit/export": {
    summary: "Export matching entries with a verification envelope",
    requestBody: jsonBody({
      type: "object",
      properties: {
        ...filterProps,
        format: enumOf(["json", "jsonl", "csv"], {
          description: "Default \"json\"; an explicit null or other value is 400 VALIDATION.",
        }),
        limit: {
          type: ["integer", "null"], minimum: 1, maximum: 10000,
          description: "Default/null = 10000 cap; outside 1-10000 is 400 VALIDATION. Truncation is reported, never silent.",
        },
      },
    }, "Filters are the same fields as GET /audit/entries. Any filter present makes chainVerifiable false."),
    responses: {
      "200": ok("Envelope plus serialised content (JSON content embeds the envelope and entries).", obj(
        ["tenantId", "format", "exportedAt", "count", "totalMatching",
          "truncated", "anchor", "headSeq", "headHash",
          "chainVerifiable", "content"],
        {
          tenantId: str(),
          format: enumOf(["json", "jsonl", "csv"]),
          exportedAt: dateTime(),
          count: int({ minimum: 0 }),
          totalMatching: int({ minimum: 0 }),
          truncated: bool(),
          anchor,
          headSeq: int({ minimum: 0 }),
          headHash: hashField(),
          chainVerifiable: bool({
            description: "True only for an unfiltered, untruncated export; a filtered/partial export is not a verifiable chain segment.",
          }),
          content: str({ description: "Serialised entries in the requested format (CSV cells are formula-injection neutralised)." }),
        })),
      "400": err("400 VALIDATION — bad format, limit or filter value."),
      "503": err("503 MODULE_DISABLED — export (or module) kill-switch off. Reads stay available."),
    },
  },
  "POST /api/v1/audit/legal-hold": {
    summary: "Place the tenant chain under legal hold (blocks purge)",
    requestBody: reasonBody(),
    responses: {
      "200": ok("Hold set. Protective action: never kill-switch gated.", obj(
        ["tenantId", "legalHold"],
        { tenantId: str(), legalHold })),
      "400": err("400 REASON_REQUIRED."),
    },
  },
  "POST /api/v1/audit/legal-hold/release": {
    summary: "Release the tenant chain's legal hold",
    requestBody: reasonBody(),
    responses: {
      "200": ok("Hold released; released is the prior hold or null.", obj(
        ["tenantId", "released"],
        { tenantId: str(), released: legalHold })),
      "400": err("400 REASON_REQUIRED."),
      "503": err("503 MODULE_DISABLED — module kill-switch off (release is destructive-adjacent, unlike setting a hold)."),
    },
  },
  "POST /api/v1/audit/retention": {
    summary: "Purge the oldest prefix past the retention horizon (or dry-run)",
    requestBody: reasonBody({
      retentionDays: {
        type: "number", minimum: 30,
        description: "Default 730; below the 30-day floor (or non-finite) is 400 VALIDATION. Fractional values are accepted as sent.",
      },
      dryRun: {
        description: "Truthy = report eligible count without deleting; echoed as sent. Absent = real purge.",
      },
    }),
    responses: {
      "200": ok("Purge result; the remaining chain anchors at the last purged hash and still verifies.", obj(
        ["tenantId", "cutoff", "retentionDays", "eligible", "dryRun",
          "purged", "anchor"],
        {
          tenantId: str(),
          cutoff: dateTime({ description: "Entries recorded before this are eligible (contiguous prefix only — never a hole)." }),
          retentionDays: { type: "number", minimum: 30 },
          eligible: int({ minimum: 0 }),
          dryRun: { description: "As sent (false when absent)." },
          purged: int({ minimum: 0, description: "0 on dry-run or when nothing is eligible." }),
          anchor,
        })),
      "400": err("400 REASON_REQUIRED / VALIDATION (retentionDays below floor)."),
      "409": err("409 LEGAL_HOLD — purge blocked absolutely while a hold is set."),
      "503": err("503 MODULE_DISABLED — module kill-switch off."),
    },
  },
  "GET /api/v1/audit/kill-switch": {
    summary: "Audit kill-switch snapshot (ops)",
    responses: {
      "200": ok("Flags and history. Reads and legal-hold setting stay available while off.", killSwitchSnapshot(AUDIT_FLAGS)),
    },
  },
  "POST /api/v1/audit/kill-switch": {
    summary: "Toggle an audit kill-switch flag (ops)",
    requestBody: infraKillSwitchBody(AUDIT_FLAGS),
    responses: {
      "200": ok("The recorded change.", killSwitchRecord(AUDIT_FLAGS)),
      "400": err("400 INVALID_FIELD (value not boolean) / UNKNOWN_FLAG / REASON_REQUIRED (disabling without a reason)."),
    },
  },
});
