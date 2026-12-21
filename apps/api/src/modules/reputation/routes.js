import { ReputationError } from "./errors.js";
import { EVENT_TYPES, CONTEXTS } from "./events.js";
import { presentExplanation } from "./presentation.js";

/**
 * Reputation-owned HTTP route table (steps 61-65). NOT yet mounted
 * by shared wiring — the coordinator either mounts this table or
 * ports the explanation route + actorRole passing into the existing
 * wiring (see design doc). Nothing here claims to be live.
 *
 * Actor identity comes only from the verified session
 * (ctx.accountId); body fields naming an actor/viewer/role or a
 * createdAt are never read. Moderator power is re-derived per
 * request via the injected can(accountId, code), default deny, and
 * is passed to the service as actorRole so the service enforces it
 * again (defense in depth).
 */

const STATUS_BY_CODE = {
  INVALID_EVENT: 400, INVALID_PRIVACY: 400, INVALID_CREDENTIAL: 400,
  FORBIDDEN: 403, SELF_REVIEW: 403, SELF_ADJUDICATION: 403,
  CONSENT_REQUIRED: 403,
  NOT_FOUND: 404,
  DUPLICATE_EVENT: 409, DUPLICATE_DISPUTE: 409, IDEMPOTENCY_CONFLICT: 409,
  VELOCITY_LIMIT: 429,
  INVALID_STATE: 422, INVALID_TRANSITION: 422,
  DISPUTE_WINDOW_CLOSED: 422, APPEAL_WINDOW_CLOSED: 422,
  MODULE_DISABLED: 503,
};
const BN_BY_STATUS = {
  400: "তথ্য ঠিকভাবে দেওয়া হয়নি",
  401: "প্রথমে লগইন করতে হবে",
  403: "এই কাজের অনুমতি আপনার নেই",
  404: "খুঁজে পাওয়া যায়নি",
  409: "একই তথ্য আগেই আছে বা অবস্থা বদলে গেছে",
  422: "বর্তমান অবস্থায় এই কাজ করা যাবে না",
  429: "অল্প সময়ে অনেক চেষ্টা হয়েছে, পরে আবার চেষ্টা করুন",
  503: "এই সেবা সাময়িকভাবে বন্ধ আছে",
};

export function reputationHttpError(err) {
  if (err instanceof ReputationError) {
    const status = err.status ?? STATUS_BY_CODE[err.code] ?? 400;
    const out = new Error(err.message);
    out.status = status;
    out.code = err.code;
    out.messageBn = err.messageBn ?? BN_BY_STATUS[status] ?? BN_BY_STATUS[400];
    return out;
  }
  return err;
}

const pick = (obj, keys) => {
  const out = {};
  for (const k of keys) if (obj && obj[k] !== undefined) out[k] = obj[k];
  return out;
};
const MODERATE = "platform.content.moderate";

export function createReputationRoutes(service, { can = () => false } = {}) {
  const wrap = (status, fn) => async (ctx) => {
    try { return { status, body: await fn(ctx) }; }
    catch (err) { throw reputationHttpError(err); }
  };
  const isModerator = (ctx) => Boolean(ctx.accountId) &&
    can(ctx.accountId, MODERATE) === true;
  const roleOf = (ctx) => (isModerator(ctx) ? "moderator" : "member");
  const requireAuth = (ctx) => {
    if (!ctx.accountId) {
      const err = new ReputationError("FORBIDDEN", "login required");
      err.status = 401; err.messageBn = BN_BY_STATUS[401];
      throw err;
    }
  };

  return [
    { method: "GET", path: "/api/v1/reputation/profiles/:subjectId",
      permission: "public",
      handler: wrap(200, (ctx) =>
        service.getPublicProfile(ctx.params.subjectId, { viewerId: null })) },
    { method: "GET", path: "/api/v1/reputation/me/score",
      permission: "authenticated",
      handler: wrap(200, (ctx) => {
        requireAuth(ctx);
        const context = ctx.query?.context;
        if (context !== undefined && !CONTEXTS.includes(context))
          throw new ReputationError("INVALID_EVENT",
            `context must be one of: ${CONTEXTS.join(", ")}`);
        return service.getScore(ctx.accountId, { context });
      }) },
    // The subject's own reasons, in the language they read. Another
    // account's explanation is not reachable from here at all: the
    // subject is the session, never a parameter.
    { method: "GET", path: "/api/v1/reputation/me/explanation",
      permission: "authenticated",
      handler: wrap(200, (ctx) => {
        requireAuth(ctx);
        const locale = ctx.query?.locale ?? "bn";
        const context = ctx.query?.context;
        if (context !== undefined && !CONTEXTS.includes(context))
          throw new ReputationError("INVALID_EVENT",
            `context must be one of: ${CONTEXTS.join(", ")}`);
        const explanation = service.getExplanation(ctx.accountId,
          { viewerId: ctx.accountId, context });
        return { explanation,
          presentation: presentExplanation(explanation, { locale }) };
      }) },
    { method: "POST", path: "/api/v1/reputation/events",
      permission: "authenticated",
      handler: wrap(201, (ctx) => {
        requireAuth(ctx);
        const event = pick(ctx.body, ["subjectId", "type", "context",
          "rating", "referenceId", "targetEventId", "idempotencyKey",
          "metadata"]);
        if (EVENT_TYPES[event.type]?.system && !isModerator(ctx))
          throw new ReputationError("FORBIDDEN",
            `${event.type} can only be recorded by a platform moderator`);
        return service.recordEvent(
          { ...event, actorId: ctx.accountId },
          { actorRole: roleOf(ctx) });
      }) },
    { method: "POST", path: "/api/v1/reputation/events/:id/moderate",
      permission: MODERATE,
      handler: wrap(200, (ctx) => {
        requireAuth(ctx);
        return service.moderateEvent(ctx.params.id, {
          by: ctx.accountId, decision: ctx.body?.decision,
          reason: ctx.body?.reason, actorRole: roleOf(ctx),
        });
      }) },
    { method: "POST", path: "/api/v1/reputation/events/:id/disputes",
      permission: "authenticated",
      handler: wrap(201, (ctx) => {
        requireAuth(ctx);
        return service.openDispute(ctx.params.id, {
          openedBy: ctx.accountId, reason: ctx.body?.reason,
        });
      }) },
    { method: "POST", path: "/api/v1/reputation/disputes/:id/transition",
      permission: "authenticated",
      handler: wrap(200, (ctx) => {
        requireAuth(ctx);
        const dispute = service.getDispute(ctx.params.id);
        if (!dispute || (!isModerator(ctx) &&
            ![dispute.subjectId, dispute.actorId, dispute.openedBy]
              .includes(ctx.accountId)))
          throw new ReputationError("NOT_FOUND", "dispute not found");
        return service.transitionDispute(ctx.params.id, ctx.body?.to, {
          by: ctx.accountId, reason: ctx.body?.reason,
          actorRole: roleOf(ctx),
        });
      }) },
  ];
}
