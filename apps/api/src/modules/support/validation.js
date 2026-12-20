import { fail } from "./errors.js";
import {
  ACTOR_ROLES, CATEGORIES, CHANNELS, MESSAGE_VISIBILITIES, PRIORITIES, TICKET_STATES,
} from "./states.js";

export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
export const MAX_ATTACHMENTS = 10;

export function assertId(name, value) {
  if (typeof value !== "string" || value.length < 1 || value.length > 128 ||
      /[\s\u0000-\u001f\u007f]/.test(value)) {
    fail("INVALID_ID", `${name} must be a non-empty id string (<=128 chars, no whitespace/control)`);
  }
  return value;
}

/** Tenant ids are stricter: they appear in URLs, keys and RLS settings. */
export function assertTenantId(value) {
  if (typeof value !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(value)) {
    fail("INVALID_TENANT", "tenantId must match ^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$");
  }
  return value;
}

/**
 * The host authenticates and passes a trusted actor {id, role}. This module
 * never authenticates anyone and routes never take the actor from a body.
 */
export function assertActor(actor) {
  if (!actor || typeof actor !== "object") {
    fail("UNAUTHENTICATED", "actor {id, role} is required", { status: 401 });
  }
  assertId("actor.id", actor.id);
  if (!ACTOR_ROLES.includes(actor.role)) {
    fail("INVALID_ACTOR_ROLE", `actor.role must be one of: ${ACTOR_ROLES.join(", ")}`);
  }
  return { id: actor.id, role: actor.role };
}

export const isStaff = (actor) => actor.role === "agent" || actor.role === "admin";

function assertText(name, value, { min, max }) {
  if (typeof value !== "string" || value.trim().length < min || value.trim().length > max) {
    fail("VALIDATION", `${name} must be ${min}-${max} characters`);
  }
  return value.trim();
}

export const assertSubject = (v) => assertText("subject", v, { min: 3, max: 200 });
export const assertBody = (v) => assertText("body", v, { min: 1, max: 10000 });
export const assertMacroName = (v) => assertText("macro name", v, { min: 2, max: 80 });
export const assertMacroBody = (v) => assertText("macro body", v, { min: 1, max: 10000 });

export function assertReason(reason, { required = false } = {}) {
  if (reason == null) {
    if (required) fail("REASON_REQUIRED", "a reason is required for this change");
    return null;
  }
  return assertText("reason", reason, { min: 3, max: 500 });
}

function assertEnum(name, value, allowed, code) {
  if (!allowed.includes(value)) {
    fail(code, `${name} must be one of: ${allowed.join(", ")}`);
  }
  return value;
}
export const assertPriority = (v) => assertEnum("priority", v, PRIORITIES, "INVALID_PRIORITY");
export const assertCategory = (v) => assertEnum("category", v, CATEGORIES, "INVALID_CATEGORY");
export const assertChannel = (v) => assertEnum("channel", v, CHANNELS, "INVALID_CHANNEL");
export const assertState = (v) => assertEnum("status", v, TICKET_STATES, "INVALID_STATUS");
export const assertVisibility = (v) =>
  assertEnum("visibility", v, MESSAGE_VISIBILITIES, "INVALID_VISIBILITY");

export function assertTags(tags) {
  if (tags == null) return [];
  if (!Array.isArray(tags) || tags.length > 20) {
    fail("VALIDATION", "tags must be an array of at most 20 tags");
  }
  const out = [];
  for (const t of tags) {
    if (typeof t !== "string" || !/^[a-z0-9][a-z0-9_-]{0,39}$/.test(t)) {
      fail("VALIDATION", `invalid tag: ${JSON.stringify(t)} (lowercase slug, <=40 chars)`);
    }
    if (!out.includes(t)) out.push(t);
  }
  return out;
}

/**
 * Attachment REFERENCES only: {name, sizeBytes, contentType, storageKey?}.
 * This module does not upload, store, scan or serve files — claiming an
 * attachment exists is the host's storage layer's job to make true. The
 * reference is validated for shape/size so nonsense cannot be recorded.
 */
export function assertAttachments(attachments) {
  if (attachments == null) return [];
  if (!Array.isArray(attachments) || attachments.length > MAX_ATTACHMENTS) {
    fail("VALIDATION", `attachments must be an array of at most ${MAX_ATTACHMENTS} references`);
  }
  return attachments.map((a) => {
    if (!a || typeof a !== "object") fail("VALIDATION", "attachment must be an object");
    const name = assertText("attachment.name", a.name, { min: 1, max: 255 });
    if (!Number.isInteger(a.sizeBytes) || a.sizeBytes < 0 || a.sizeBytes > MAX_ATTACHMENT_BYTES) {
      fail("VALIDATION", `attachment.sizeBytes must be an integer 0..${MAX_ATTACHMENT_BYTES}`);
    }
    const contentType = assertText("attachment.contentType", a.contentType, { min: 3, max: 127 });
    if (!/^[\w.+-]+\/[\w.+-]+$/.test(contentType)) {
      fail("VALIDATION", `invalid attachment.contentType: ${contentType}`);
    }
    const out = { name, sizeBytes: a.sizeBytes, contentType };
    if (a.storageKey != null) out.storageKey = assertId("attachment.storageKey", a.storageKey);
    return out;
  });
}

export function assertIdempotencyKey(key) {
  if (key == null) return null;
  if (typeof key !== "string" || key.length < 8 || key.length > 128 || /[\s\u0000-\u001f]/.test(key)) {
    fail("VALIDATION", "idempotencyKey must be 8-128 chars, no whitespace/control");
  }
  return key;
}

export function assertCsatRating(rating) {
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    fail("INVALID_RATING", "CSAT rating must be an integer 1-5");
  }
  return rating;
}

export function assertPagination({ limit = 50, offset = 0 } = {}) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
    fail("VALIDATION", "limit must be an integer 1-200");
  }
  if (!Number.isInteger(offset) || offset < 0) {
    fail("VALIDATION", "offset must be a non-negative integer");
  }
  return { limit, offset };
}
