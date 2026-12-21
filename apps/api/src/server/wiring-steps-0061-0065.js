/**
 * Steps 61-65 — reputation ledger shared-wiring follow-up.
 *
 * The reputation module passed QA/Security at module level
 * (docs/qa/steps-0061-0065-qa.md,
 * docs/security/steps-0061-0065-security.md). What remained was the
 * shared wiring: no explanation route, moderate / dispute-transition
 * / kill-switch calls that never passed actorRole (so the service
 * role check stayed optional), and sanction / content_removed events
 * whose reason never reached the ledger (so the subject's
 * explanation could only report reasonMissing). This module is that
 * wiring, as a drop-in route table plus small helpers; it does not
 * edit platform-wiring.js itself — the coordinator mounts it there
 * (exact lines in the hand-off report).
 *
 * Routes (all under /api/v1/reputation):
 *  - GET  /me/explanation                 authenticated (subject=self)
 *  - GET  /subjects/:subjectId/explanation platform.content.moderate
 *  - POST /events                         authenticated (replacement:
 *        sanction/content_removed reason is required and forwarded
 *        into metadata.reason, where the explanation reads it)
 *  - POST /events/:id/moderate            platform.content.moderate
 *        (replacement: actorRole forwarded)
 *  - POST /disputes/:id/transition        authenticated (replacement:
 *        actorRole forwarded; decisions stay moderator-only)
 *  - POST /kill-switch                    platform.kill_switch.toggle
 *        (replacement: actorRole "ops" forwarded — the service
 *        accepts only system/ops there, never moderator)
 * The four replacement routes must REPLACE the same method+path
 * entries in platform-wiring.js, not be appended beside them
 * (the registry rejects duplicate method+path atomically).
 *
 * Actor identity and role come only from the verified session and
 * the injected permission checker (can(accountId, code) or
 * rbac.can(accountId, code, { tenantId: null }), plus optional
 * isModerator(ctx)/isOps(ctx) overrides matching platform-wiring's
 * helpers). Body/query fields naming an actor, viewer, subject (on
 * /me), role or createdAt are never read. Handlers re-check the
 * moderator/ops power themselves, so a route mounted without the
 * framework permission gate still fails closed; with no permission
 * source injected at all, actorRole degrades to "member" and the
 * service rejects moderation/decisions/kill-switch rather than
 * faking a pass — the coordinator must pass rbac (already in scope
 * in platform-wiring) or can/isModerator/isOps.
 *
 * Explanation privacy: only the subject (own route) or an
 * ops/moderator (subject route) can read it, and the returned body
 * is sanitized — actorId, referenceId and metadata are stripped at
 * every depth, for every viewer, so the subject sees only the
 * pseudonymous actorRef and the system action's stated reason.
 * (The module design lets ops see actorId/referenceId for
 * adjudication; this wiring keeps the stricter no-leak default.
 * exposeActorToOps: true opts back into actorId/referenceId on the
 * moderator route only; metadata is never exposed either way.)
 */
import { HttpError } from "./errors.js";
import {
  EVENT_TYPES, CONTEXTS, cleanReason, presentExplanation,
} from "../modules/reputation/index.js";

export const REPUTATION_MODERATE_PERMISSION = "platform.content.moderate";
export const REPUTATION_KILL_PERMISSION = "platform.kill_switch.toggle";
const RE = "/api/v1/reputation";
const AUTH = "authenticated";
// Harmful system actions owe the subject a stated reason
// (due-process notice in the explanation); see explanation.js.
const REASON_REQUIRED_TYPES = new Set(["sanction", "content_removed"]);
const DECISION_STATES = new Set(["under_review", "upheld", "rejected",
  "final_upheld", "final_rejected"]);

const STATUS_BY_CODE = {
  NOT_FOUND: 404, ACCOUNT_NOT_FOUND: 404,
  FORBIDDEN: 403, SELF_REVIEW: 403, SELF_ADJUDICATION: 403,
  CONSENT_REQUIRED: 403,
  DUPLICATE_EVENT: 409, DUPLICATE_DISPUTE: 409, IDEMPOTENCY_CONFLICT: 409,
  VELOCITY_LIMIT: 429,
  INVALID_TRANSITION: 422, INVALID_STATE: 422,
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
  429: "অনেক বেশি অনুরোধ হয়েছে; কিছুক্ষণ পরে আবার চেষ্টা করুন",
  503: "এই সেবা সাময়িকভাবে বন্ধ আছে",
};

/** Translate a reputation module error (code only) into HttpError. */
export function reputationWiringHttpError(err) {
  if (err instanceof HttpError) return err;
  if (err && typeof err.code === "string" && err.code) {
    const status = err.status ?? STATUS_BY_CODE[err.code] ?? 400;
    return new HttpError(status, err.code,
      String(err.message ?? err.code),
      err.messageBn ?? BN_BY_STATUS[status] ?? BN_BY_STATUS[400],
      err.details);
  }
  return err;
}

const bad = (code, en) => new HttpError(400, code, en, BN_BY_STATUS[400]);
const pick = (obj, keys) => {
  const out = {};
  for (const k of keys) if (obj && obj[k] !== undefined) out[k] = obj[k];
  return out;
};

/**
 * Strip actor identity from an explanation-shaped value at every
 * depth. actorRef (pseudonymous) and systemReason (the subject's
 * due-process notice) survive; actorId / referenceId survive only
 * with exposeActor (ops adjudication opt-in); metadata never does.
 */
export function sanitizeExplanation(value, { exposeActor = false } = {}) {
  if (Array.isArray(value))
    return value.map((v) => sanitizeExplanation(v, { exposeActor }));
  if (!value || typeof value !== "object") return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (k === "metadata") continue;
    if (!exposeActor && (k === "actorId" || k === "referenceId")) continue;
    out[k] = sanitizeExplanation(v, { exposeActor });
  }
  return out;
}

/**
 * Forward a sanction/content_removed reason into metadata.reason,
 * requiring a meaningful one (trimmed 10-200 chars: cleanReason's
 * 10-1000 intersected with the ledger's 200-char metadata cap, so
 * what is accepted here is exactly what the explanation can show).
 * Other event types are returned untouched — a peer event's body
 * reason is not written into the permanent ledger.
 * Throws a coded error (INVALID_EVENT) on a missing/short/long reason.
 */
export function withSystemReason(event, body) {
  if (!REASON_REQUIRED_TYPES.has(event?.type)) return event;
  const raw = body?.reason ?? event.metadata?.reason;
  const reason = cleanReason(raw, { code: "INVALID_EVENT", field: event.type });
  if (reason.length > 200) {
    const err = new Error(
      `${event.type} reason must be at most 200 characters so it fits the ledger notice`);
    err.code = "INVALID_EVENT";
    throw err;
  }
  return { ...event, metadata: { ...(event.metadata ?? {}), reason } };
}

/**
 * Build the steps 61-65 reputation wiring over the EXISTING service
 * instance from platform-wiring (deps.reputation or deps.service).
 * deps: { reputation|service, rbac?, can?, isModerator?, isOps?,
 *         requireAccount?, exposeActorToOps? }
 * Returns { routes, actorRoleFor, isModerator, isOps,
 *           sanitizeExplanation, withSystemReason } — routes is the
 * drop-in table; the helpers let the coordinator instead patch the
 * four existing call sites in place with the same derivations.
 */
export function createReputationExplanationWiring(deps = {}) {
  const service = deps.reputation ?? deps.service;
  for (const method of ["getExplanation", "recordEvent", "moderateEvent",
    "getDispute", "transitionDispute", "setEnabled"]) {
    if (!service || typeof service[method] !== "function")
      throw new TypeError(
        `createReputationExplanationWiring needs the existing reputation service (missing ${method})`);
  }
  const exposeActorToOps = deps.exposeActorToOps === true;

  const canCode = (ctx, code) => {
    if (!ctx?.accountId) return false;
    if (typeof deps.can === "function")
      return deps.can(ctx.accountId, code, { tenantId: null }) === true;
    if (deps.rbac && typeof deps.rbac.can === "function")
      return deps.rbac.can(ctx.accountId, code, { tenantId: null }) === true;
    return null; // no permission source injected: unknown, fail closed below
  };
  const isOps = (ctx) => {
    if (typeof deps.isOps === "function") return deps.isOps(ctx) === true;
    return canCode(ctx, REPUTATION_KILL_PERMISSION) === true;
  };
  const isModerator = (ctx) => {
    if (isOps(ctx)) return true;
    if (typeof deps.isModerator === "function")
      return deps.isModerator(ctx) === true;
    return canCode(ctx, REPUTATION_MODERATE_PERMISSION) === true;
  };
  // Service role vocabulary: kill-switch takes ops/system only,
  // moderation and dispute decisions take moderator/ops/system.
  const actorRoleFor = (ctx) =>
    isOps(ctx) ? "ops" : isModerator(ctx) ? "moderator" : "member";

  const wrap = (status, fn) => async (ctx) => {
    try { return { status, body: await fn(ctx) }; }
    catch (err) { throw reputationWiringHttpError(err); }
  };
  const route = (method, path, permission, status, fn) =>
    ({ method, path, permission, handler: wrap(status, fn) });
  const requireAuth = (ctx) => {
    if (!ctx?.accountId)
      throw new HttpError(401, "UNAUTHENTICATED",
        "authentication required", BN_BY_STATUS[401]);
    return ctx.accountId;
  };
  const requireModerator = (ctx) => {
    if (!isModerator(ctx))
      throw new HttpError(403, "FORBIDDEN",
        "this requires a platform moderator", BN_BY_STATUS[403]);
  };

  const explanationBody = (subjectId, ctx, { exposeActor }) => {
    const locale = ctx.query?.locale ?? "bn";
    if (!["bn", "en"].includes(locale))
      throw bad("INVALID_QUERY", "locale must be bn or en");
    const context = ctx.query?.context;
    if (context !== undefined && !CONTEXTS.includes(context))
      throw bad("INVALID_QUERY", `context must be one of: ${CONTEXTS.join(", ")}`);
    const explanation = sanitizeExplanation(
      service.getExplanation(subjectId, {
        viewerId: ctx.accountId, viewerRole: actorRoleFor(ctx), context,
      }), { exposeActor });
    return { explanation, presentation: presentExplanation(explanation, { locale }) };
  };

  const disputeView = (d) => ({ ...d, history: [...d.history] });

  const routes = [
    // The subject's own reasons. Subject is the session, never a
    // parameter: ?subjectId= / viewerRole spoofs are not read.
    route("GET", `${RE}/me/explanation`, AUTH, 200, (ctx) => {
      const accountId = requireAuth(ctx);
      return explanationBody(accountId, ctx, { exposeActor: false });
    }),
    // Ops/moderator reading another subject's ledger (adjudication).
    // Route permission gates it in the framework; requireModerator
    // re-checks so direct handler use fails closed too.
    route("GET", `${RE}/subjects/:subjectId/explanation`,
      REPUTATION_MODERATE_PERMISSION, 200, async (ctx) => {
        requireAuth(ctx);
        requireModerator(ctx);
        if (typeof deps.requireAccount === "function")
          await deps.requireAccount(ctx.params.subjectId, "subject account");
        return explanationBody(ctx.params.subjectId, ctx,
          { exposeActor: exposeActorToOps });
      }),
    // Replacement for the existing POST /events: same allowlist and
    // session actor, plus sanction/content_removed reason required
    // and forwarded into metadata.reason for the explanation.
    route("POST", `${RE}/events`, AUTH, 201, async (ctx) => {
      requireAuth(ctx);
      const picked = pick(ctx.body, ["subjectId", "type", "context",
        "rating", "referenceId", "targetEventId", "idempotencyKey",
        "metadata"]);
      if (EVENT_TYPES[picked.type]?.system && !isModerator(ctx))
        throw new HttpError(403, "FORBIDDEN",
          `${picked.type} can only be recorded by a platform moderator`,
          BN_BY_STATUS[403]);
      if (typeof deps.requireAccount === "function")
        await deps.requireAccount(picked.subjectId, "subject account");
      const event = withSystemReason(picked, ctx.body);
      return service.recordEvent(
        { ...event, actorId: ctx.accountId },
        { actorRole: actorRoleFor(ctx) });
    }),
    // Replacement: actorRole forwarded (was omitted).
    route("POST", `${RE}/events/:id/moderate`,
      REPUTATION_MODERATE_PERMISSION, 200, (ctx) => {
        requireAuth(ctx);
        requireModerator(ctx);
        return service.moderateEvent(ctx.params.id, {
          by: ctx.accountId, decision: ctx.body?.decision,
          reason: ctx.body?.reason, actorRole: actorRoleFor(ctx),
        });
      }),
    // Replacement: actorRole forwarded (was omitted). Visibility and
    // decision gating keep the existing wiring's exact rules.
    route("POST", `${RE}/disputes/:id/transition`, AUTH, 200, async (ctx) => {
      requireAuth(ctx);
      const dispute = service.getDispute(ctx.params.id);
      if (!dispute || (!isModerator(ctx) &&
          ![dispute.subjectId, dispute.actorId, dispute.openedBy]
            .includes(ctx.accountId)))
        throw new HttpError(404, "NOT_FOUND", "dispute not found",
          BN_BY_STATUS[404]);
      const to = ctx.body?.to;
      if (DECISION_STATES.has(to) && !isModerator(ctx))
        throw new HttpError(403, "FORBIDDEN",
          "dispute decisions require a platform moderator",
          BN_BY_STATUS[403]);
      return disputeView(await service.transitionDispute(ctx.params.id, to, {
        by: ctx.accountId, reason: ctx.body?.reason,
        actorRole: actorRoleFor(ctx),
      }));
    }),
    // Replacement: actorRole forwarded (was omitted). Only an ops
    // (kill-switch permission) actor passes the service check; a
    // moderator-only actor is rejected by the service, not faked.
    route("POST", `${RE}/kill-switch`, REPUTATION_KILL_PERMISSION, 200,
      (ctx) => {
        requireAuth(ctx);
        if (typeof ctx.body?.enabled !== "boolean")
          throw bad("INVALID_FIELD", "enabled must be a boolean");
        return service.setEnabled(ctx.body.enabled, {
          by: ctx.accountId, reason: ctx.body?.reason,
          actorRole: actorRoleFor(ctx),
        });
      }),
  ];

  return {
    routes,
    actorRoleFor,
    isModerator,
    isOps,
    sanitizeExplanation: (value, opts) => sanitizeExplanation(value, opts),
    withSystemReason,
  };
}
