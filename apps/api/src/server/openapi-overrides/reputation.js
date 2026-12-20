/**
 * reputation core-route OpenAPI schema overrides (14 operations).
 * Split out of the former single openapi-overrides.js in Wave 28
 * (auto-push per-file limit); provenance/honesty rules are in the
 * aggregator header, ../openapi-overrides.js. Merged there with
 * duplicate-key detection — a key naming a route that no longer
 * exists still fails generation loudly (SPEC_DRIFT).
 */
import {
  arr,
  bool,
  dateTime,
  enumOf,
  err,
  int,
  jsonBody,
  nullableDateTime,
  num,
  obj,
  ok,
  queryParam,
  reasonField,
  str,
} from "./helpers.js";


// ---- reputation views ---------------------------------------------------------

const repContexts = [
  "commerce", "learning", "community", "creator", "developer",
  "general",
];
const repEventTypes = [
  "review", "endorsement", "transaction_completed",
  "transaction_disputed", "content_approved", "content_removed",
  "verification_completed", "sanction", "sanction_lifted",
  "event_cleared", "event_rejected", "event_reversed",
  "dispute_opened", "dispute_resolved",
];
const repBadgeIds = [
  "verified_identity", "first_transaction", "reliable_commerce",
  "trusted_member", "exemplary_member", "community_mentor",
  "clean_record",
];
const repTier = enumOf(
  ["new", "at_risk", "exemplary", "trusted", "established", "emerging"]);
const repByContext = {
  type: "object",
  additionalProperties: obj(["events", "raw"], {
    events: int({ minimum: 0 }), raw: num(),
  }),
  description:
    "Per-context effective event count and decayed raw weight, " +
    "keyed by context name.",
};
const repProfileView = obj(
  ["subjectId", "score", "tier", "confidence", "events",
   "distinctActors", "byContext", "badges"],
  {
    subjectId: str(),
    score: int({ minimum: 0, maximum: 1000 }),
    tier: repTier,
    confidence: num({ minimum: 0, maximum: 1 }),
    events: int({ minimum: 0 }),
    distinctActors: int({ minimum: 0 }),
    byContext: {
      ...repByContext,
      description:
        "Only the subject's visibleContexts appear here.",
    },
    badges: arr(enumOf(repBadgeIds), {
      description: "Badge ids, or [] when showBadges is off.",
    }),
  },
);
const repEntryView = obj(
  ["id", "seq", "prevHash", "subjectId", "actorId", "type", "context",
   "idempotencyKey", "createdAt", "disposition", "flags", "hash"],
  {
    id: str({ format: "uuid" }),
    seq: int({ minimum: 1 }),
    prevHash: str({ pattern: "^[0-9a-f]{64}$" }),
    subjectId: str(), actorId: str(),
    type: enumOf(repEventTypes),
    context: enumOf(repContexts),
    rating: int({ minimum: 1, maximum: 5 }),
    referenceId: str(),
    targetEventId: str(),
    idempotencyKey: str({ minLength: 8, maxLength: 200 }),
    createdAt: dateTime(),
    metadata: { type: "object" },
    disposition: enumOf(["accepted", "flagged"]),
    flags: arr(str(), {
      description:
        "Anti-gaming flags (positive_burst, reciprocal_positive, " +
        "positive_cycle_3); a flagged entry is excluded from the " +
        "score until a moderator clears it.",
    }),
    hash: str({ pattern: "^[0-9a-f]{64}$" }),
  },
);
const repPrivacyView = obj(
  ["visibility", "showBadges", "visibleContexts",
   "sharePortableCredential"],
  {
    visibility: enumOf(["public", "members", "private"]),
    showBadges: bool(),
    visibleContexts: arr(enumOf(repContexts), { uniqueItems: true }),
    sharePortableCredential: bool(),
  },
);
const repDisputeView = obj(
  ["id", "eventId", "subjectId", "actorId", "openedBy", "reason",
   "state", "appealedOnce", "history"],
  {
    id: str({ format: "uuid" }), eventId: str(), subjectId: str(),
    actorId: str(), openedBy: str(),
    reason: { description: "As sent when the dispute was opened." },
    state: enumOf(["open", "under_review", "upheld", "rejected",
      "withdrawn", "appealed", "final_upheld", "final_rejected"]),
    appealedOnce: bool(),
    history: arr(obj(["state", "by", "reason", "at"], {
      state: enumOf(["open", "under_review", "upheld", "rejected",
        "withdrawn", "appealed", "final_upheld", "final_rejected"]),
      by: str(),
      reason: { description: "As sent; null when a transition sent none." },
      at: dateTime(),
    })),
  },
);

export const REPUTATION_OVERRIDES = Object.freeze({
  // ---- reputation core (Wave 27) ----
  "GET /api/v1/reputation/profiles/:subjectId": {
    summary: "Public reputation profile (aggregate only)",
    responses: {
      "200": ok("Score/tier/badges for a public-visibility " +
        "subject. No account lookup happens on this route: an " +
        "unknown subjectId answers the neutral new-account " +
        "aggregate once its (default members) privacy allows — " +
        "which by default it does not, see 403.",
        repProfileView),
      "403": err("403 FORBIDDEN — profile visibility is members/private (the default is members)."),
    },
  },

  "GET /api/v1/reputation/member-profiles/:subjectId": {
    summary: "Reputation profile as a member (moderator sees as ops)",
    responses: {
      "200": ok("Aggregate profile honoring the subject's " +
        "privacy; raw events and actor ids are never included.",
        repProfileView),
      "403": err("403 FORBIDDEN — private profile and caller is neither subject nor moderator."),
      "404": err("404 ACCOUNT_NOT_FOUND — no account with that subjectId (identity-wired check this public route does not do)."),
    },
  },

  "POST /api/v1/reputation/events": {
    summary: "Record a reputation event (actor from session)",
    requestBody: jsonBody({
      type: "object",
      required: ["subjectId", "type", "idempotencyKey"],
      properties: {
        subjectId: str({
          maxLength: 128, pattern: "^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$",
          description:
            "Account the event is about; an unknown account is " +
            "404 ACCOUNT_NOT_FOUND when identity is wired.",
        }),
        type: enumOf(repEventTypes, {
          description:
            "Peer types (review, endorsement, " +
            "transaction_completed, transaction_disputed) any " +
            "member may record; every other type is system-only " +
            "and needs a platform moderator (403 otherwise). " +
            "Weights are fixed by type, never caller-supplied.",
        }),
        context: enumOf(repContexts, {
          description: "Absent defaults to \"general\"; null is refused.",
        }),
        rating: int({
          minimum: 1, maximum: 5,
          description:
            "Required for review; present on any other type is " +
            "refused.",
        }),
        referenceId: str({
          minLength: 1,
          description:
            "Required for peer types: the underlying interaction " +
            "(order, course, post) the event points at.",
        }),
        targetEventId: str({
          minLength: 1,
          description:
            "Required for target types (sanction_lifted, " +
            "event_cleared/rejected/reversed, dispute_opened/" +
            "resolved); must exist in the ledger.",
        }),
        idempotencyKey: str({
          minLength: 8, maxLength: 200,
          description:
            "Same key + same payload replays the original entry " +
            "with duplicate:true; same key + different payload " +
            "is 400 IDEMPOTENCY_CONFLICT.",
        }),
        metadata: {
          type: "object",
          description:
            "Optional plain object, <= 1024 chars serialized, " +
            "no PII keys (email/phone/name/address/nid/passport/" +
            "password/token/ip).",
        },
      },
    }, "Actor and timestamp are forced server-side (no " +
       "backdating past the decay curve); actor/weight/" +
       "createdAt body fields are ignored."),
    responses: {
      "201": ok("The appended ledger entry. flagged:true means " +
        "anti-gaming held it out of the score pending moderation.",
        obj(["entry", "duplicate", "flagged"], {
          entry: repEntryView, duplicate: bool(), flagged: bool(),
        })),
      "400": err("400 INVALID_EVENT (shape/type/context/rating/reference/target/key/metadata) or IDEMPOTENCY_CONFLICT."),
      "403": err("403 FORBIDDEN (system type without moderator) or SELF_REVIEW (peer event about oneself)."),
      "404": err("404 ACCOUNT_NOT_FOUND (subject) or NOT_FOUND (targetEventId)."),
      "409": err("409 DUPLICATE_EVENT — same actor/type/reference already recorded."),
      "429": err("429 VELOCITY_LIMIT — per-actor daily event limits."),
      "503": err("503 MODULE_DISABLED — reputation kill switch is off."),
    },
  },

  "POST /api/v1/reputation/events/:id/moderate": {
    summary: "Clear or reject a flagged event (moderator)",
    requestBody: jsonBody({
      type: "object",
      required: ["decision"],
      properties: {
        decision: enumOf(["clear", "reject"]),
        reason: reasonField(
          "Required truthy for reject; stored as " +
          "String(reason) truncated to 200 chars in the " +
          "moderation entry's metadata."),
      },
    }, "Recorded as a new ledger entry (event_cleared / " +
       "event_rejected), never an edit. Repeating the same " +
       "decision replays the original moderation entry."),
    responses: {
      "200": ok("The moderation ledger entry.", repEntryView),
      "403": err("403 SELF_ADJUDICATION — a party to the event cannot moderate it."),
      "404": err("404 NOT_FOUND — unknown event id."),
      "422": err("422 INVALID_STATE — decision not clear/reject, or reject without a reason."),
      "503": err("503 MODULE_DISABLED — reputation kill switch is off."),
    },
  },

  "GET /api/v1/reputation/me/score": {
    summary: "Own reputation score breakdown",
    parameters: [
      queryParam("context", { type: "string" },
        "Restrict the computation to one context " +
        "(commerce/learning/community/creator/developer/general); " +
        "any other value is 400 INVALID_QUERY."),
    ],
    responses: {
      "200": ok("Score 0-1000 (neutral 500) with decay, " +
        "confidence and per-context detail. Reads keep working " +
        "while the kill switch is off.",
        obj(["subjectId", "score", "tier", "confidence", "raw",
          "positive", "negative", "events", "distinctActors",
          "counts", "byContext", "sanctionActive", "halfLifeDays",
          "computedAt"],
          {
            subjectId: str(),
            score: int({ minimum: 0, maximum: 1000 }),
            tier: repTier,
            confidence: num({ minimum: 0, maximum: 1 }),
            raw: num(), positive: num({ minimum: 0 }),
            negative: num({ minimum: 0 }),
            events: int({ minimum: 0 }),
            distinctActors: int({ minimum: 0 }),
            counts: {
              type: "object",
              additionalProperties: int({ minimum: 1 }),
              description: "Effective events per type.",
            },
            byContext: repByContext,
            sanctionActive: bool(),
            halfLifeDays: num({ exclusiveMinimum: 0 }),
            computedAt: dateTime(),
          })),
      "400": err("400 INVALID_QUERY — unknown context."),
    },
  },

  "GET /api/v1/reputation/me/badges": {
    summary: "Own badges",
    parameters: [
      queryParam("includeRevoked", { type: "string" },
        "Only the exact value \"true\" includes revoked badges; anything else means held badges only."),
    ],
    responses: {
      "200": ok("Badges are derived from the ledger, never " +
        "granted by hand; non-permanent ones revoke when their " +
        "criteria stop holding.",
        obj(["badges"], {
          badges: arr(obj(["badgeId", "awardedAt", "revokedAt"], {
            badgeId: enumOf(repBadgeIds),
            awardedAt: dateTime(),
            revokedAt: nullableDateTime(),
          })),
        })),
    },
  },

  "GET /api/v1/reputation/me/privacy": {
    summary: "Own reputation privacy settings",
    responses: {
      "200": ok("Current settings; the untouched default is " +
        "members visibility, badges shown, all contexts " +
        "visible, portable credential sharing off.",
        repPrivacyView),
    },
  },

  "PATCH /api/v1/reputation/me/privacy": {
    summary: "Update own reputation privacy settings",
    requestBody: jsonBody({
      type: "object",
      properties: {
        visibility: enumOf(["public", "members", "private"]),
        showBadges: bool(),
        visibleContexts: {
          type: "array", items: enumOf(repContexts),
          description:
            "Known contexts only; duplicates are de-duplicated " +
            "and an empty list hides every context breakdown.",
        },
        sharePortableCredential: bool({
          description:
            "Explicit opt-in required before a portable " +
            "credential can be exported.",
        }),
      },
    }, "Partial merge; only the named fields are read."),
    responses: {
      "200": ok("The merged settings.", repPrivacyView),
      "400": err("400 INVALID_PRIVACY — bad visibility, non-boolean flag, or unknown context."),
      "503": err("503 MODULE_DISABLED — reputation kill switch is off."),
    },
  },

  "POST /api/v1/reputation/me/credential": {
    summary: "Export a signed portable reputation credential",
    requestBody: jsonBody({
      type: "object",
      properties: {
        ttlMs: int({
          minimum: 1, maximum: 7776000000,
          description:
            "Lifetime in ms, at most 90 days; absent defaults " +
            "to 30 days. Non-integer/out-of-range is 400 " +
            "INVALID_FIELD.",
        }),
      },
    }, "Requires sharePortableCredential opt-in. The wired " +
       "app injects no credential secret, so today this answers " +
       "503 — a credential is never minted unsigned."),
    responses: {
      "201": ok("The signed credential token (aggregates only: " +
        "score/tier/confidence/badges, no events or actors).",
        obj(["credential"], { credential: str() })),
      "400": err("400 INVALID_FIELD — ttlMs shape/range."),
      "422": err("422 CONSENT_REQUIRED — sharePortableCredential is off."),
      "503": err("503 CREDENTIAL_NOT_CONFIGURED (no secret wired — the current default) or MODULE_DISABLED."),
    },
  },

  "POST /api/v1/reputation/credentials/verify": {
    summary: "Verify a portable reputation credential (public)",
    requestBody: jsonBody({
      type: "object",
      properties: {
        token: {
          description:
            "The credential token. Any malformed value answers " +
            "200 ok:false with a reason, never an error status.",
        },
        expectedSubject: {
          description:
            "Optional subject the credential must name; a " +
            "non-string value is ignored (treated as absent).",
        },
      },
    }, "With no credential secret wired (the current default) " +
       "this answers 503 before looking at the token."),
    responses: {
      "200": ok("ok:true with the verified payload, or " +
        "ok:false with the refusal reason.",
        obj(["ok"], {
          ok: bool(),
          reason: enumOf(["malformed", "bad_signature",
            "missing_iss", "missing_aud", "missing_sub",
            "missing_iat", "missing_exp", "ttl_exceeded",
            "expired", "subject_mismatch", "issuer_mismatch",
            "audience_mismatch"]),
          payload: obj(
            ["v", "iss", "aud", "sub", "score", "tier",
             "confidence", "badges", "iat", "exp"],
            {
              v: { const: 1 },
              iss: { const: "main-reputation" },
              aud: { const: "main-portable-credential" },
              sub: str(),
              score: int({ minimum: 0, maximum: 1000 }),
              tier: repTier,
              confidence: num({ minimum: 0, maximum: 1 }),
              badges: arr(enumOf(repBadgeIds)),
              iat: num({ description: "Issued-at, epoch ms." }),
              exp: num({ description: "Expiry, epoch ms (<= 90 days after iat)." }),
            }),
        })),
      "503": err("503 CREDENTIAL_NOT_CONFIGURED — no secret wired (the current default)."),
    },
  },

  "POST /api/v1/reputation/events/:id/disputes": {
    summary: "Dispute an event about oneself",
    requestBody: jsonBody({
      type: "object",
      required: ["reason"],
      properties: {
        reason: reasonField(
          "Required truthy; stored as sent. While the dispute " +
          "is live the event is suspended from the score."),
      },
    }),
    responses: {
      "201": ok("The open dispute.", repDisputeView),
      "403": err("403 FORBIDDEN — only the event's subject can dispute it."),
      "404": err("404 NOT_FOUND — unknown event id."),
      "409": err("409 DUPLICATE_DISPUTE — an active dispute already exists for this event."),
      "422": err("422 INVALID_STATE (no reason) or DISPUTE_WINDOW_CLOSED (event older than 90 days)."),
      "503": err("503 MODULE_DISABLED — reputation kill switch is off."),
    },
  },

  "GET /api/v1/reputation/me/disputes": {
    summary: "List disputes about own reputation events",
    responses: {
      "200": ok("Every dispute where the caller is the subject.",
        obj(["disputes"], { disputes: arr(repDisputeView) })),
    },
  },

  "GET /api/v1/reputation/disputes/:id": {
    summary: "Get a dispute (party or moderator)",
    responses: {
      "200": ok("The dispute with its history.", repDisputeView),
      "404": err("404 NOT_FOUND — unknown id, or caller is neither subject, actor, opener nor moderator."),
    },
  },

  "POST /api/v1/reputation/disputes/:id/transition": {
    summary: "Transition a dispute (decisions are moderator work)",
    requestBody: jsonBody({
      type: "object",
      required: ["to"],
      properties: {
        to: enumOf(["under_review", "upheld", "rejected",
          "withdrawn", "appealed", "final_upheld",
          "final_rejected"], {
          description:
            "open -> under_review/withdrawn; under_review -> " +
            "upheld/rejected/withdrawn; upheld/rejected -> " +
            "appealed (once, by the losing party, with a " +
            "reason); appealed -> final_upheld/final_rejected. " +
            "under_review and every decision need a platform " +
            "moderator; withdraw is the opener's alone.",
        }),
        reason: reasonField(
          "Required truthy for decisions and appeals; stored " +
          "as sent in history (null when absent otherwise)."),
      },
    }),
    responses: {
      "200": ok("The dispute in its new state.", repDisputeView),
      "403": err("403 FORBIDDEN (decision without moderator, withdraw by non-opener, appeal by non-loser) or SELF_ADJUDICATION (party deciding)."),
      "404": err("404 NOT_FOUND — unknown id, or caller cannot see this dispute."),
      "422": err("422 INVALID_TRANSITION — move not allowed, decision/appeal without a reason, or second appeal."),
      "503": err("503 MODULE_DISABLED — reputation kill switch is off."),
    },
  },

});
