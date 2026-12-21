import { fail } from "./errors.js";

// Portable across every surface of the ecosystem: one subject, many contexts.
export const CONTEXTS = Object.freeze(["commerce", "learning", "community", "creator", "developer", "general"]);

// Weights are fixed by type, never caller-supplied: a caller who could set
// the weight could mint reputation. Reviews derive weight from the rating.
export const EVENT_TYPES = Object.freeze({
  review:               { peer: true,  needsReference: true },
  endorsement:          { peer: true,  needsReference: true, weight: 3 },
  transaction_completed:{ peer: true,  needsReference: true, weight: 4 },
  transaction_disputed: { peer: true,  needsReference: true, weight: -6 },
  content_approved:     { system: true, weight: 2 },
  content_removed:      { system: true, weight: -8 },
  verification_completed:{ system: true, weight: 15 },
  sanction:             { system: true, weight: -50 },
  sanction_lifted:      { system: true, weight: 0, targets: true },
  // Ledger-only bookkeeping (weight 0): these change how earlier entries
  // count without ever editing them. That is what keeps the ledger append-only.
  event_cleared:        { system: true, weight: 0, targets: true },
  event_rejected:       { system: true, weight: 0, targets: true },
  event_reversed:       { system: true, weight: 0, targets: true },
  dispute_opened:       { system: true, weight: 0, targets: true },
  dispute_resolved:     { system: true, weight: 0, targets: true },
});
const RATING_WEIGHT = { 1: -10, 2: -6, 3: 1, 4: 6, 5: 10 };
export const weightOf = (e) =>
  e.type === "review" ? (RATING_WEIGHT[e.rating] ?? 0) : (EVENT_TYPES[e.type]?.weight ?? 0);

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
// Substring match: phoneNumber / contactEmail / user_nid are PII too.
const PII_KEYS = /(email|phone|mobile|name|address|nid|passport|password|secret|token|ipaddress|birth)/i;
const META_KEY = /^[a-z][a-zA-Z0-9_]{0,31}$/;
const UNSAFE_TEXT = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/;

/**
 * A reason that will be read by the subject and a moderator must say
 * something: trimmed, 10-1000 chars, no control/BiDi spoofing chars.
 * Returns the cleaned reason or throws with `code`.
 */
export function cleanReason(reason, { code = "INVALID_STATE", field = "reason" } = {}) {
  if (typeof reason !== "string" || UNSAFE_TEXT.test(reason) ||
      reason.trim().length < 10 || reason.trim().length > 1000)
    fail(code, `${field} reason must be 10-1000 characters of plain text`);
  return reason.trim();
}
export const isUnsafeText = (v) => typeof v === "string" && UNSAFE_TEXT.test(v);

export function validateEventInput(input, { now = Date.now() } = {}) {
  if (!input || typeof input !== "object") fail("INVALID_EVENT", "event must be an object");
  const { subjectId, actorId, type, context = "general", rating, referenceId,
    targetEventId, idempotencyKey, createdAt, metadata } = input;
  for (const [k, v] of [["subjectId", subjectId], ["actorId", actorId]])
    if (typeof v !== "string" || !ID.test(v)) fail("INVALID_EVENT", `${k} must be a valid id`);
  const def = EVENT_TYPES[type];
  if (!def) fail("INVALID_EVENT", `unknown event type: ${type}`);
  if (!CONTEXTS.includes(context)) fail("INVALID_EVENT", `unknown context: ${context}`);
  if (type === "review" && (!Number.isInteger(rating) || rating < 1 || rating > 5))
    fail("INVALID_EVENT", "review rating must be an integer 1-5");
  if (type !== "review" && rating !== undefined)
    fail("INVALID_EVENT", "rating is only allowed on reviews");
  // Peer events must point at a real interaction (order, course, post...).
  // Without a reference there is nothing to audit and nothing to dedupe on.
  if (def.needsReference && (typeof referenceId !== "string" || !ID.test(referenceId)))
    fail("INVALID_EVENT", `${type} requires a referenceId (the underlying interaction)`);
  if (def.targets && (typeof targetEventId !== "string" || !ID.test(targetEventId)))
    fail("INVALID_EVENT", `${type} requires targetEventId`);
  if (typeof idempotencyKey !== "string" ||
      !/^[A-Za-z0-9][A-Za-z0-9._:-]{7,199}$/.test(idempotencyKey))
    fail("INVALID_EVENT", "idempotencyKey (8-200 chars) is required");
  const ts = createdAt === undefined ? now : Date.parse(createdAt);
  if (!Number.isFinite(ts)) fail("INVALID_EVENT", "createdAt must be an ISO timestamp");
  if (ts > now + 5 * 60_000) fail("INVALID_EVENT", "createdAt is in the future");
  if (metadata !== undefined) {
    // Flat scalars only, few keys, short text: the ledger is permanent
    // and append-only, so it must not become a store for defamatory
    // free text or nested PII that can never be edited out.
    if (!metadata || typeof metadata !== "object" || Array.isArray(metadata))
      fail("INVALID_EVENT", "metadata must be a plain object");
    const keys = Object.keys(metadata);
    if (keys.length > 8) fail("INVALID_EVENT", "metadata allows at most 8 keys");
    for (const k of keys) {
      if (!META_KEY.test(k)) fail("INVALID_EVENT", `bad metadata key: ${k}`);
      if (PII_KEYS.test(k)) fail("INVALID_EVENT", `metadata must not contain PII key: ${k}`);
      const v = metadata[k];
      if (typeof v === "string") {
        if (v.length > 200 || UNSAFE_TEXT.test(v))
          fail("INVALID_EVENT", `metadata.${k} must be plain text up to 200 chars`);
      } else if (typeof v !== "number" && typeof v !== "boolean")
        fail("INVALID_EVENT", `metadata.${k} must be a string, number or boolean`);
    }
    if (JSON.stringify(metadata).length > 1024) fail("INVALID_EVENT", "metadata too large (max 1KB)");
  }
  return Object.freeze({ subjectId, actorId, type, context,
    ...(rating !== undefined ? { rating } : {}),
    ...(referenceId ? { referenceId } : {}),
    ...(targetEventId ? { targetEventId } : {}),
    idempotencyKey, createdAt: new Date(ts).toISOString(),
    ...(metadata ? { metadata: Object.freeze({ ...metadata }) } : {}) });
}
