import { fail } from "./errors.js";
import { assertNoPii, assertPseudonymousId, isPiiKey, piiValueReason } from "./privacy.js";

export const EVENT_NAME_RE = /^[a-z][a-z0-9_.-]{1,63}$/;
export const PROPERTY_KEY_RE = /^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$/;
export const TENANT_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;

// Context is an allowlist, not a free-form bag: coarse dimensions only.
export const CONTEXT_KEYS = Object.freeze([
  "platform", "appVersion", "locale", "country", "channel", "surface",
]);
export const PLATFORMS = Object.freeze(["web", "ios", "android", "api", "desktop"]);

export const LIMITS = Object.freeze({
  maxProperties: 32,
  maxPropertyString: 256,
  maxBatch: 500,
  maxRangeMs: 366 * 86_400_000,
});

export function validateTenantId(tenantId) {
  if (typeof tenantId !== "string" || !TENANT_ID_RE.test(tenantId))
    fail("INVALID_TENANT", "tenantId is required and must match [a-zA-Z0-9_-]{1,64}");
  return tenantId;
}

export function validateEventName(name) {
  if (typeof name !== "string" || !EVENT_NAME_RE.test(name))
    fail("INVALID_EVENT", "event name must match ^[a-z][a-z0-9_.-]{1,63}$ (e.g. course_completed)");
  return name;
}

function validateProperties(properties) {
  if (properties === undefined || properties === null) return {};
  if (typeof properties !== "object" || Array.isArray(properties))
    fail("INVALID_EVENT", "properties must be a flat object of scalar values");
  const entries = Object.entries(properties);
  if (entries.length > LIMITS.maxProperties)
    fail("INVALID_EVENT", `properties: at most ${LIMITS.maxProperties} keys`);
  const out = {};
  for (const [k, v] of entries) {
    if (!PROPERTY_KEY_RE.test(k)) fail("INVALID_EVENT", `bad property key: ${k}`);
    if (isPiiKey(k)) fail("PII_REJECTED", `PII is not allowed in analytics: properties.${k}`);
    if (v !== null && !["string", "number", "boolean"].includes(typeof v))
      fail("INVALID_EVENT", `properties.${k} must be a scalar (string|number|boolean|null); nested values are not accepted`);
    if (typeof v === "number" && !Number.isFinite(v))
      fail("INVALID_EVENT", `properties.${k} must be a finite number`);
    if (typeof v === "string") {
      if (v.length > LIMITS.maxPropertyString)
        fail("INVALID_EVENT", `properties.${k} exceeds ${LIMITS.maxPropertyString} chars`);
      const reason = piiValueReason(v);
      if (reason) fail("PII_REJECTED", `properties.${k}: ${reason}`);
    }
    out[k] = v;
  }
  return out;
}

function validateContext(context) {
  if (context === undefined || context === null) return {};
  if (typeof context !== "object" || Array.isArray(context))
    fail("INVALID_EVENT", "context must be an object");
  assertNoPii(context, "context");
  const out = {};
  for (const [k, v] of Object.entries(context)) {
    if (!CONTEXT_KEYS.includes(k))
      fail("INVALID_EVENT", `context.${k} is not allowed (allowlist: ${CONTEXT_KEYS.join(", ")})`);
    if (typeof v !== "string" || v.length < 1 || v.length > 64)
      fail("INVALID_EVENT", `context.${k} must be a string of 1-64 chars`);
    if (k === "platform" && !PLATFORMS.includes(v))
      fail("INVALID_EVENT", `context.platform must be one of ${PLATFORMS.join("|")}`);
    if (k === "country" && !/^[A-Z]{2}$/.test(v))
      fail("INVALID_EVENT", "context.country must be an ISO 3166-1 alpha-2 code (coarse country only, no precise location)");
    if (k === "locale" && !/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(v))
      fail("INVALID_EVENT", "context.locale must look like a BCP-47 tag (e.g. bn-BD)");
    out[k] = v;
  }
  return out;
}

function parseTime(value, field) {
  const ms = typeof value === "number" ? value
    : typeof value === "string" ? Date.parse(value) : NaN;
  if (!Number.isFinite(ms)) fail("INVALID_EVENT", `${field} must be an ISO timestamp or epoch ms`);
  return ms;
}

/**
 * Validate + normalize one inbound event. Returns a draft without server
 * fields (id/receivedAt/seq are assigned by the store).
 * Unknown top-level fields are rejected so callers cannot smuggle extra data.
 */
export function validateEvent(input, { nowMs, maxAgeMs = 90 * 86_400_000, futureSkewMs = 5 * 60_000 } = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input))
    fail("INVALID_EVENT", "event must be an object");
  const ALLOWED = new Set(["tenantId", "name", "subjectId", "anonymousId", "sessionId",
    "occurredAt", "properties", "context", "idempotencyKey"]);
  for (const k of Object.keys(input))
    if (!ALLOWED.has(k)) fail("INVALID_EVENT", `unknown event field: ${k}`);

  const tenantId = validateTenantId(input.tenantId);
  const name = validateEventName(input.name);
  if (input.subjectId === undefined && input.anonymousId === undefined)
    fail("INVALID_EVENT", "event needs subjectId and/or anonymousId (pseudonymous)");
  const subjectId = input.subjectId === undefined ? null : assertPseudonymousId(input.subjectId, "subjectId");
  const anonymousId = input.anonymousId === undefined ? null : assertPseudonymousId(input.anonymousId, "anonymousId");
  const sessionId = input.sessionId === undefined ? null : assertPseudonymousId(input.sessionId, "sessionId");

  if (input.idempotencyKey !== undefined &&
      (typeof input.idempotencyKey !== "string" || input.idempotencyKey.length < 8 || input.idempotencyKey.length > 128 || /\s/.test(input.idempotencyKey)))
    fail("INVALID_EVENT", "idempotencyKey must be 8-128 chars without whitespace");

  const occurredAtMs = input.occurredAt === undefined ? nowMs : parseTime(input.occurredAt, "occurredAt");
  if (occurredAtMs > nowMs + futureSkewMs)
    fail("INVALID_EVENT", "occurredAt is in the future beyond the allowed clock skew");
  if (occurredAtMs < nowMs - maxAgeMs)
    fail("INVALID_EVENT", "occurredAt is older than the accepted backfill window");

  return {
    tenantId, name, subjectId, anonymousId, sessionId,
    identity: subjectId ?? anonymousId,
    occurredAtMs,
    properties: validateProperties(input.properties),
    context: validateContext(input.context),
    idempotencyKey: input.idempotencyKey ?? null,
  };
}

/** Validate a [from, to) query range. Either bound may be omitted (open). */
export function validateRange({ from, to } = {}, { nowMs } = {}) {
  const fromMs = from === undefined || from === null ? null : parseTime(from, "from");
  const toMs = to === undefined || to === null ? null : parseTime(to, "to");
  if (fromMs !== null && toMs !== null) {
    if (toMs <= fromMs) fail("INVALID_QUERY", "range: to must be after from");
    if (toMs - fromMs > LIMITS.maxRangeMs) fail("INVALID_QUERY", "range exceeds 366 days");
  }
  if (toMs !== null && nowMs !== undefined && toMs > nowMs + 86_400_000)
    fail("INVALID_QUERY", "range: to is more than a day in the future");
  return { fromMs, toMs };
}
