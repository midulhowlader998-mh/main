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
const PII_KEYS = /^(email|phone|name|address|nid|passport|password|token|ip)$/i;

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
  if (def.needsReference && (typeof referenceId !== "string" || !referenceId))
    fail("INVALID_EVENT", `${type} requires a referenceId (the underlying interaction)`);
  if (def.targets && (typeof targetEventId !== "string" || !targetEventId))
    fail("INVALID_EVENT", `${type} requires targetEventId`);
  if (typeof idempotencyKey !== "string" || idempotencyKey.length < 8 || idempotencyKey.length > 200)
    fail("INVALID_EVENT", "idempotencyKey (8-200 chars) is required");
  const ts = createdAt === undefined ? now : Date.parse(createdAt);
  if (!Number.isFinite(ts)) fail("INVALID_EVENT", "createdAt must be an ISO timestamp");
  if (ts > now + 5 * 60_000) fail("INVALID_EVENT", "createdAt is in the future");
  if (metadata !== undefined) {
    if (!metadata || typeof metadata !== "object" || Array.isArray(metadata))
      fail("INVALID_EVENT", "metadata must be a plain object");
    for (const k of Object.keys(metadata))
      if (PII_KEYS.test(k)) fail("INVALID_EVENT", `metadata must not contain PII key: ${k}`);
    if (JSON.stringify(metadata).length > 1024) fail("INVALID_EVENT", "metadata too large (max 1KB)");
  }
  return Object.freeze({ subjectId, actorId, type, context,
    ...(rating !== undefined ? { rating } : {}),
    ...(referenceId ? { referenceId } : {}),
    ...(targetEventId ? { targetEventId } : {}),
    idempotencyKey, createdAt: new Date(ts).toISOString(),
    ...(metadata ? { metadata: Object.freeze({ ...metadata }) } : {}) });
}
