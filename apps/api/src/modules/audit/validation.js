import { fail } from "./errors.js";
import { looksLikePiiId, looksLikeSecretId } from "./redaction.js";

export const ACTOR_TYPES = Object.freeze(["user", "admin", "system", "service", "api_key"]);
export const OUTCOMES = Object.freeze(["success", "failure", "denied"]);

const TENANT_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
export const ACTION_RE = /^[a-z][a-z0-9_]{0,31}(\.[a-z][a-z0-9_]{0,31}){1,4}$/;
export const RESOURCE_RE = /^[a-z][a-z0-9_-]{0,63}$/;
const ID_RE = /^[^\s]{1,128}$/;
const REQUEST_ID_RE = /^[^\s]{1,128}$/;

export const APPEND_FIELDS = Object.freeze([
  "tenantId", "actorId", "actorType", "action", "resourceType", "resourceId",
  "outcome", "occurredAt", "metadata", "changes", "context", "idempotencyKey",
]);
const CONTEXT_FIELDS = Object.freeze(["requestId", "correlationId", "ip"]);

export function assertTenantId(tenantId) {
  if (typeof tenantId !== "string" || !TENANT_RE.test(tenantId))
    fail("VALIDATION", "tenantId is required and must be 1-64 chars [a-zA-Z0-9_-]");
  return tenantId;
}

function assertPseudonymousId(value, field, { required = true } = {}) {
  if (value === undefined || value === null) {
    if (required) fail("VALIDATION", `${field} is required`);
    return null;
  }
  if (typeof value !== "string" || !ID_RE.test(value))
    fail("VALIDATION", `${field} must be a string of 1-128 chars with no whitespace`);
  if (looksLikePiiId(value))
    fail("PII_ID", `${field} must be a pseudonymous id, not an email or phone number`);
  if (looksLikeSecretId(value))
    fail("SECRET_ID", `${field} must be a pseudonymous id, not a credential`);
  return value;
}

/** JSON-only, bounded: depth, total keys, string length, serialized size. */
// Control (tab/newline excepted) and BiDi-override characters have no
// place in an accountability record: they spoof how a reader sees it.
export const UNSAFE_TEXT_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u202A-\u202E\u2066-\u2069\uFEFF]/;
export function assertSafeText(value, field) {
  if (typeof value === "string" && UNSAFE_TEXT_RE.test(value))
    fail("VALIDATION", `${field} must not contain control or BiDi-override characters`);
  return value;
}
/** Meaningful reason: trimmed 4-1000 chars, safe text (steps 66-70). */
export function assertReason(reason, field = "reason") {
  if (reason === undefined || reason === null || reason === "")
    fail("REASON_REQUIRED", `${field} is required`);
  if (typeof reason !== "string" || reason.trim().length < 4 || reason.trim().length > 1000)
    fail("VALIDATION", `${field} must be 4-1000 characters`);
  assertSafeText(reason, field);
  return reason.trim();
}
/** Pseudonymous actor for hold/retention/kill-switch changes. */
export function assertActorId(value, field = "by") {
  if (!value) fail("ACTOR_REQUIRED", `${field} is required (actor)`);
  return assertPseudonymousId(value, field);
}

export function assertJsonValue(value, field, { maxDepth = 6, maxKeys = 128, maxString = 1024, maxBytes = 16384 } = {}) {
  let keys = 0;
  const walk = (v, depth) => {
    if (v === null || typeof v === "boolean") return;
    if (typeof v === "number") { if (!Number.isFinite(v)) fail("VALIDATION", `${field} numbers must be finite`); return; }
    if (typeof v === "string") { if (v.length > maxString) fail("VALIDATION", `${field} strings must be at most ${maxString} chars`); assertSafeText(v, field); return; }
    if (Array.isArray(v)) {
      if (depth > maxDepth) fail("VALIDATION", `${field} nested deeper than ${maxDepth}`);
      if (v.length > 256) fail("VALIDATION", `${field} arrays must have at most 256 items`);
      v.forEach((x) => walk(x, depth + 1)); return;
    }
    if (typeof v === "object") {
      if (depth > maxDepth) fail("VALIDATION", `${field} nested deeper than ${maxDepth}`);
      for (const [k, x] of Object.entries(v)) {
        if (++keys > maxKeys) fail("VALIDATION", `${field} must have at most ${maxKeys} keys`);
        if (k.length > 128) fail("VALIDATION", `${field} keys must be at most 128 chars`);
        assertSafeText(k, field);
        walk(x, depth + 1);
      }
      return;
    }
    fail("VALIDATION", `${field} must contain JSON values only`);
  };
  walk(value, 1);
  if (JSON.stringify(value).length > maxBytes)
    fail("VALIDATION", `${field} serialized size must be at most ${maxBytes} bytes`);
  return value;
}

/**
 * Validate + normalise an append request (redaction happens in the service,
 * after this). `nowMs` is the service clock; occurredAt may be backfilled
 * within `maxBackfillDays` (null = unlimited) and at most 5 minutes ahead.
 */
export function validateAppend(input, { nowMs, maxBackfillDays = 90 } = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input))
    fail("VALIDATION", "append input must be an object");
  for (const k of Object.keys(input))
    if (!APPEND_FIELDS.includes(k)) fail("VALIDATION", `unknown audit field: ${k}`);

  const tenantId = assertTenantId(input.tenantId);
  const actorId = assertPseudonymousId(input.actorId, "actorId");
  const actorType = input.actorType ?? "user";
  if (!ACTOR_TYPES.includes(actorType)) fail("VALIDATION", `actorType must be one of ${ACTOR_TYPES.join("|")}`);
  if (typeof input.action !== "string" || !ACTION_RE.test(input.action))
    fail("VALIDATION", "action must be dot-namespaced lowercase, e.g. user.role_changed");
  if (typeof input.resourceType !== "string" || !RESOURCE_RE.test(input.resourceType))
    fail("VALIDATION", "resourceType must be lowercase [a-z0-9_-], 1-64 chars");
  const resourceId = assertPseudonymousId(input.resourceId, "resourceId", { required: false });
  const outcome = input.outcome ?? "success";
  if (!OUTCOMES.includes(outcome)) fail("VALIDATION", `outcome must be one of ${OUTCOMES.join("|")}`);

  let occurredAtMs = nowMs;
  if (input.occurredAt !== undefined) {
    occurredAtMs = Date.parse(input.occurredAt);
    if (!Number.isFinite(occurredAtMs)) fail("VALIDATION", "occurredAt must be an ISO timestamp");
    if (occurredAtMs > nowMs + 5 * 60_000) fail("VALIDATION", "occurredAt is too far in the future");
    if (maxBackfillDays !== null && occurredAtMs < nowMs - maxBackfillDays * 86_400_000)
      fail("VALIDATION", `occurredAt backfill exceeds ${maxBackfillDays} days`);
  }

  const metadata = input.metadata === undefined ? {} : assertJsonValue(input.metadata, "metadata");
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata))
    fail("VALIDATION", "metadata must be an object");
  const changes = input.changes === undefined ? null : assertJsonValue(input.changes, "changes");
  if (changes !== null && (typeof changes !== "object" || Array.isArray(changes)))
    fail("VALIDATION", "changes must be an object of field -> {before, after}");
  if (changes !== null) {
    // Steps 66-70: changes is a before/after record, not free text.
    for (const [fieldName, delta] of Object.entries(changes)) {
      if (!delta || typeof delta !== "object" || Array.isArray(delta) ||
          Object.keys(delta).some((k) => !["before", "after"].includes(k)) ||
          !("before" in delta) && !("after" in delta))
        fail("VALIDATION", `changes.${fieldName} must be {before?, after?} only`);
    }
  }

  const contextIn = input.context ?? {};
  if (typeof contextIn !== "object" || Array.isArray(contextIn)) fail("VALIDATION", "context must be an object");
  for (const k of Object.keys(contextIn))
    if (!CONTEXT_FIELDS.includes(k)) fail("VALIDATION", `context field not allowed: ${k} (allowlist: ${CONTEXT_FIELDS.join("|")})`);
  const context = { requestId: null, correlationId: null, ip: null };
  for (const f of ["requestId", "correlationId"]) {
    if (contextIn[f] !== undefined) {
      if (typeof contextIn[f] !== "string" || !REQUEST_ID_RE.test(contextIn[f]))
        fail("VALIDATION", `context.${f} must be 1-128 chars with no whitespace`);
      if (looksLikePiiId(contextIn[f]) || looksLikeSecretId(contextIn[f]))
        fail("PII_ID", `context.${f} must be an opaque id, not PII or a credential`);
      context[f] = contextIn[f];
    }
  }
  if (contextIn.ip !== undefined) {
    if (typeof contextIn.ip !== "string" || contextIn.ip.length > 45 || /\s/.test(contextIn.ip))
      fail("VALIDATION", "context.ip must be an IP address string");
    context.ip = contextIn.ip; // fingerprinted by the service, never stored raw
  }

  let idempotencyKey = null;
  if (input.idempotencyKey !== undefined) {
    if (typeof input.idempotencyKey !== "string" || !/^[^\s]{8,128}$/.test(input.idempotencyKey))
      fail("VALIDATION", "idempotencyKey must be 8-128 chars with no whitespace");
    if (looksLikeSecretId(input.idempotencyKey))
      fail("SECRET_ID", "idempotencyKey must not be a credential");
    idempotencyKey = input.idempotencyKey;
  }

  return {
    tenantId, actorId, actorType, action: input.action,
    resourceType: input.resourceType, resourceId, outcome,
    occurredAt: new Date(occurredAtMs).toISOString(),
    occurredAtProvided: input.occurredAt !== undefined,
    metadata, changes, context, idempotencyKey,
  };
}
