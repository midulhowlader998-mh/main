/**
 * Shared schema builders/fields for the per-module OpenAPI
 * overrides in this directory (Wave 28 split of the former single
 * openapi-overrides.js, which outgrew the auto-push per-file
 * limit). Module files import only what they use; the aggregator
 * ../openapi-overrides.js merges every module and fails loud on a
 * duplicate operation key.
 */


export const jsonBody = (schema, description) => ({
  required: true,
  ...(description ? { description } : {}),
  content: { "application/json": { schema } },
});

/** Exact success response: the proven envelope with a typed `data`. */
export const ok = (description, dataSchema, extra = {}) => ({
  description,
  ...extra,
  content: {
    "application/json": {
      schema: {
        type: "object",
        required: ["data", "requestId"],
        properties: {
          data: dataSchema,
          requestId: { type: "string", format: "uuid" },
        },
        additionalProperties: false,
      },
    },
  },
});

/** Error response in the proven envelope, naming the real codes. */
export const err = (description) => ({
  description,
  content: {
    "application/json": { schema: { $ref: "#/components/schemas/ErrorEnvelope" } },
  },
});

export const str = (extra = {}) => ({ type: "string", ...extra });
export const obj = (required, properties) => ({
  type: "object",
  required,
  properties,
  additionalProperties: false,
});

// ---- shared money fields (Wave 23) ---------------------------------------
// Bounds from packages/money predicates via each module's money.*
// adapter: currency ^[A-Z]{3}$, amounts positive safe integers,
// idempotency keys 8-200 chars with >= 8 non-whitespace (wallet/
// billing/payments; fees/institution/exam keys differ — see their
// own fields), ids non-blank <= 128 (payments <= 200).

export const MAX_SAFE = 9007199254740991;
export const int = (extra = {}) => ({ type: "integer", ...extra });
export const nullableStr = (extra = {}) => ({ type: ["string", "null"], ...extra });
export const dateTime = (extra = {}) => str({ format: "date-time", ...extra });
export const nullableDateTime = () => ({ type: ["string", "null"], format: "date-time" });

export const currencyField = str({
  pattern: "^[A-Z]{3}$",
  description: "Uppercase ISO-4217 alphabetic code (shape only; e.g. \"BDT\"). Lowercase is refused, never uppercased.",
});
export const amountMinorField = (description) => int({
  minimum: 1, maximum: MAX_SAFE,
  description: description ??
    "Positive safe integer in minor units (poisha/cents). Zero, negatives, fractions and non-numbers are refused, never rounded.",
});
export const id128Field = (description) => str({
  maxLength: 128,
  description: description ?? "Non-blank id string, <= 128 chars.",
});
export const idemKeyField = str({
  minLength: 8, maxLength: 200,
  description:
    "Idempotency key: 8-200 chars, at least 8 non-whitespace. Send it " +
    "in the Idempotency-Key header or this body field (header wins); " +
    "one of the two is required. Same key + same payload replays the " +
    "original record; same key + different payload is 409 IDEMPOTENCY_CONFLICT.",
});
export const idemHeaderParam = {
  name: "Idempotency-Key", in: "header", required: false,
  description:
    "Alternative to the body's idempotencyKey (header wins when both " +
    "are strings). One of the two is required on this money write.",
  schema: { type: "string", minLength: 8, maxLength: 200 },
};
export const queryParam = (name, schema, description, required = false) =>
  ({ name, in: "query", required, description, schema });

// ---- community (Wave 24) --------------------------------------------------
// Timestamps in this module are epoch-millisecond integers (types.ts),
// never ISO strings — the schemas say integer, not date-time.

export const bool = (extra = {}) => ({ type: "boolean", ...extra });
export const epochMs = (extra = {}) => int({ minimum: 0, description: "Epoch milliseconds.", ...extra });
export const nullableEpochMs = () => ({ type: ["integer", "null"], minimum: 0, description: "Epoch milliseconds or null." });
export const countMap = (description) => ({
  type: "object", additionalProperties: { type: "integer", minimum: 0 },
  ...(description ? { description } : {}),
});
export const pageOf = (item) => obj(["items", "total", "page", "pageSize"], {
  items: { type: "array", items: item },
  total: int({ minimum: 0 }),
  page: int({ minimum: 1 }),
  pageSize: int({ minimum: 1, maximum: 100 }),
});
export const pageParams = [
  queryParam("page", { type: "string" },
    "Page number, read with Number(); a non-integer or <1 value is coerced to page 1, never an error."),
  queryParam("pageSize", { type: "string" },
    "Page size, read with Number(); default 20, integers are clamped to 1-100, non-integers fall back to 20."),
];



// ---- freelance / creator / portfolio / jobs / booking core (Wave 26) ------
// Read from modules/{freelance,creator,portfolio,jobs,booking} routes +
// service + validation + catalog + kill-switch and
// server/marketplace-wiring.js. The wiring injects NO escrow verifier,
// NO creator entitlement lookup, NO portfolio institution resolver and
// NO booking paymentVerifier/refundProcessor, so paid/escrow states
// below say exactly that: milestone funding 503s, paid/members bodies
// stay locked, institution_confirmed fails, paid bookings stay
// pending_payment. Handlers allowlist body fields (actor-naming fields
// are ignored) except physical/secret/provenance fields, which are
// forwarded precisely so the service rejects them.

export const noBody = (description) => jsonBody({ type: "object", properties: {} },
  description ??
  "No body fields are read; an empty JSON object (or empty body) is " +
  "the whole request and unknown fields are ignored.");
export const rejectedProps = (names, description) => Object.fromEntries(
  names.map((name) => [name, { description }]));
export const digitalOnlyProps = (names) => rejectedProps(names,
  "Digital-only: a value that is neither null nor false is forwarded " +
  "precisely so the service rejects it with 400 DIGITAL_ONLY; absent, " +
  "null or false is ignored.");
export const deliveryModeField = {
  description:
    "Absent or null is ignored; \"digital\"/\"remote-digital\" " +
    "(String()-coerced, case-insensitive) is accepted and stored as " +
    "\"digital\"; anything else is 400 DIGITAL_ONLY.",
};
export const slugListField = (max, description) => ({
  type: ["array", "null"], maxItems: max,
  items: str({ pattern: "^[a-z0-9][a-z0-9+#.-]{0,39}$" }),
  description,
});
export const languageListField = {
  type: ["array", "null"], maxItems: 10,
  items: str({ pattern: "^[a-z]{2,3}(-[a-z]{2})?$" }),
  description:
    "Absent or null means []; entries are trimmed, lowercased, " +
    "de-duplicated language codes (en, bn, pt-br); an invalid entry " +
    "is 400 VALIDATION.",
};
export const upperCurrencyField = (description) => str({
  minLength: 3, maxLength: 3, pattern: "^[A-Za-z]{3}$", description,
});
export const isoCoercedField = (description) => ({
  description,
});
export const minorField = (description) => int({
  minimum: 1, maximum: MAX_SAFE, description,
});

// ---- site-builder / miniapps / developer / search / reputation core
// ---- + Wave 26 tenant invites / terms versions (Wave 27) --------------
// Read from server/platform-wiring.js route picks + error status map
// and modules/{site-builder,miniapps,developer,search,reputation}
// store/registry/installs/service/validation/manifest/catalog code,
// modules/tenant routes+service (my-invites, invite-by-identifier)
// and modules/identity routes+service + server/terms-registry.js
// (terms versions admin). Honest defaults of the wired app: no DNS
// checker (domain verify 503, domain stays pending_dns), no
// reputation credential secret (credential export/verify 503),
// developer API keys are issued/verified but are NOT an auth path
// for any route, search reputation is derived server-side, and a
// public reputation profile for an unknown subject is the neutral
// aggregate (that route does no account lookup).

export const num = (extra = {}) => ({ type: "number", ...extra });
export const arr = (items, extra = {}) => ({ type: "array", items, ...extra });
export const enumOf = (values, extra = {}) => ({ type: "string", enum: values, ...extra });
export const semverField = (description) => str({
  pattern: "^(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)(?:-[0-9A-Za-z.-]+)?$",
  ...(description ? { description } : {}),
});
export const reasonField = (description) => ({
  description: description ??
    "Required truthy value (any JSON type passes the truthiness " +
    "check and is stored as sent); absent/null/empty is refused.",
});
export const miniSlugField = (description) => str({
  minLength: 3, maxLength: 40, pattern: "^[a-z][a-z0-9-]{2,39}$",
  description,
});

// ---- growth modules kill-switch (Wave 28: sso/ads/automation/analytics) --
// Read from server/growth-wiring.js killRoutes + each module's
// kill-switch.js: GET snapshot { flags, history }, POST
// { flag, enabled, reason } -> the history record. Disabling
// without a truthy reason is 400 REASON_REQUIRED in every module;
// an unknown flag is 400 UNKNOWN_FLAG; a non-boolean enabled is
// 400 INVALID_FIELD at the wiring layer.
export const killSwitchSnapshot = (flags) => obj(["flags", "history"], {
  flags: obj(flags, Object.fromEntries(flags.map((f) => [f, bool()]))),
  history: arr(obj(["flag", "value", "by", "reason", "at"], {
    flag: enumOf(flags),
    value: bool(),
    by: str({ description: "Session account that made the change." }),
    reason: {
      description:
        "Reason as sent (any truthy JSON value is stored verbatim); " +
        "null when enabling without one.",
    },
    at: dateTime(),
  })),
});
export const killSwitchBody = (flags) => jsonBody({
  type: "object",
  required: ["flag", "enabled"],
  properties: {
    flag: enumOf(flags),
    enabled: bool({
      description: "Must be a JSON boolean; anything else is 400 INVALID_FIELD.",
    }),
    reason: {
      description:
        "Required (truthy) when disabling — absent/null/empty is " +
        "400 REASON_REQUIRED; stored as sent.",
    },
  },
});
export const killSwitchRecord = (flags) => obj(
  ["flag", "value", "by", "reason", "at"], {
    flag: enumOf(flags),
    value: bool(),
    by: str({ description: "The session account; never body-supplied." }),
    reason: { description: "Reason as sent; null when absent." },
    at: dateTime(),
  });

// ---- infra + ai/earning kill-switch bodies (Wave 29) ---------------------
// infra-wiring.js killSwitchRoutes reads { flag, value, reason } —
// NOT the growth modules' { flag, enabled, reason } above. A
// non-boolean value is 400 INVALID_FIELD at the wiring layer;
// disabling without a truthy reason is 400 REASON_REQUIRED and an
// unknown flag 400 UNKNOWN_FLAG in files/audit/domains/language.
export const infraKillSwitchBody = (flags) => jsonBody({
  type: "object",
  required: ["flag", "value"],
  properties: {
    flag: enumOf(flags),
    value: bool({
      description: "Must be a JSON boolean; anything else is 400 INVALID_FIELD. (This wiring reads `value`, not `enabled`.)",
    }),
    reason: {
      description:
        "Required (truthy) when disabling — absent/null/empty is " +
        "400 REASON_REQUIRED; stored as sent.",
    },
  },
});
// ai/earning wiring reads { flag, enabled, reason } but coerces a
// non-string reason to null before the module sees it, so a truthy
// non-string reason does NOT satisfy the disable-reason rule.
export const enabledKillSwitchBody = (flags) => jsonBody({
  type: "object",
  required: ["flag", "enabled"],
  properties: {
    flag: enumOf(flags),
    enabled: bool({
      description: "Must be a JSON boolean; anything else is 400 VALIDATION.",
    }),
    reason: str({
      description:
        "Required (non-empty string) when disabling; a non-string " +
        "reason is coerced to null by the wiring and then refused " +
        "as missing.",
    }),
  },
});
