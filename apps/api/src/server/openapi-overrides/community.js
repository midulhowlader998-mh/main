/**
 * community core-route OpenAPI schema overrides (12 operations).
 * Split out of the former single openapi-overrides.js in Wave 28
 * (auto-push per-file limit); provenance/honesty rules are in the
 * aggregator header, ../openapi-overrides.js. Merged there with
 * duplicate-key detection — a key naming a route that no longer
 * exists still fails generation loudly (SPEC_DRIFT).
 */
import {
  bool,
  countMap,
  epochMs,
  err,
  int,
  jsonBody,
  nullableEpochMs,
  nullableStr,
  obj,
  ok,
  pageOf,
  pageParams,
  queryParam,
  str,
} from "./helpers.js";


const communityGroup = obj(
  ["id", "slug", "name", "description", "kind", "visibility", "joinPolicy",
   "commentsEnabled", "ownerId", "memberCount", "createdAt", "updatedAt", "archivedAt"],
  {
    id: str(), slug: str(), name: str(), description: str(),
    kind: { type: "string", enum: ["group", "channel"] },
    visibility: { type: "string", enum: ["public", "private"] },
    joinPolicy: { type: "string", enum: ["open", "approval", "invite_only"] },
    commentsEnabled: {
      description:
        "Boolean in normal use. Create stores the sent value " +
        "uncoerced, so a non-boolean sent at creation is echoed " +
        "here until a PATCH coerces it to boolean.",
    },
    ownerId: str(),
    memberCount: int({ minimum: 0, description: "Active members only." }),
    createdAt: epochMs(), updatedAt: epochMs(), archivedAt: nullableEpochMs(),
  },
);

const communityMembership = obj(
  ["groupId", "userId", "role", "status", "joinedAt", "decidedBy", "banReason"],
  {
    groupId: str(), userId: str(),
    role: { type: "string", enum: ["owner", "admin", "member"] },
    status: { type: "string", enum: ["active", "pending", "banned"] },
    joinedAt: epochMs(), decidedBy: nullableStr(), banReason: str(),
  },
);

const communityPost = obj(
  ["id", "groupId", "authorId", "body", "pinned", "editCount", "commentCount",
   "reactionCounts", "createdAt", "updatedAt", "removedAt", "removedBy", "removalReason"],
  {
    id: str(), groupId: str(), authorId: str(),
    body: str({ description: "Blanked to \"\" on removal; the tombstone row remains." }),
    pinned: bool(), editCount: int({ minimum: 0 }), commentCount: int({ minimum: 0 }),
    reactionCounts: countMap("Reaction type to count; only types present appear."),
    createdAt: epochMs(), updatedAt: epochMs(),
    removedAt: nullableEpochMs(), removedBy: nullableStr(), removalReason: str(),
  },
);

const communityComment = obj(
  ["id", "postId", "groupId", "authorId", "parentCommentId", "body", "editCount",
   "reactionCounts", "createdAt", "updatedAt", "removedAt", "removedBy", "removalReason"],
  {
    id: str(), postId: str(), groupId: str(), authorId: str(),
    parentCommentId: nullableStr({ description: "One reply level only." }),
    body: str({ description: "Blanked to \"\" on removal." }),
    editCount: int({ minimum: 0 }),
    reactionCounts: countMap("Reaction type to count; only types present appear."),
    createdAt: epochMs(), updatedAt: epochMs(),
    removedAt: nullableEpochMs(), removedBy: nullableStr(), removalReason: str(),
  },
);

const communityReaction = obj(
  ["targetType", "targetId", "userId", "type", "createdAt"],
  {
    targetType: { type: "string", enum: ["post", "comment"] },
    targetId: str(), userId: str(),
    type: { type: "string", enum: ["like", "love", "insightful", "celebrate", "support"] },
    createdAt: epochMs(),
  },
);

const communityQuestion = obj(
  ["id", "groupId", "authorId", "title", "body", "tags", "acceptedAnswerId",
   "answerCount", "score", "createdAt", "updatedAt", "removedAt", "removedBy"],
  {
    id: str(), groupId: str(), authorId: str(), title: str(), body: str(),
    tags: { type: "array", items: str(), maxItems: 5 },
    acceptedAnswerId: nullableStr(),
    answerCount: int({ minimum: 0 }),
    score: int({ description: "Upvotes minus downvotes; may be negative." }),
    createdAt: epochMs(), updatedAt: epochMs(),
    removedAt: nullableEpochMs(), removedBy: nullableStr(),
  },
);

const communityAnswer = obj(
  ["id", "questionId", "groupId", "authorId", "body", "score",
   "createdAt", "updatedAt", "removedAt", "removedBy"],
  {
    id: str(), questionId: str(), groupId: str(), authorId: str(), body: str(),
    score: int({ description: "Upvotes minus downvotes; may be negative." }),
    createdAt: epochMs(), updatedAt: epochMs(),
    removedAt: nullableEpochMs(), removedBy: nullableStr(),
  },
);

// Body text the handler coerces with String(body ?? "") before the
// service trims and bounds it: a JSON number/object is stringified,
// only missing/null/blank/over-long is a validation error.
const coercedBodyField = (maxLength) => str({
  minLength: 1, maxLength,
  description:
    `Trimmed, 1-${maxLength} chars after trimming. The handler ` +
    "coerces with String(value ?? \"\"), so a non-string JSON value " +
    "is stringified rather than rejected for its type.",
});

export const COMMUNITY_OVERRIDES = Object.freeze({
  // ---- community core (Wave 24) -------------------------------------------
  "GET /api/v1/community/groups": {
    summary: "List public, non-archived groups/channels (anonymous discovery)",
    parameters: [
      queryParam("kind", { type: "string" },
        "Exact-match filter. Any value other than \"group\"/\"channel\" simply matches nothing; it is not validated."),
      queryParam("search", { type: "string" },
        "Case-insensitive substring match on name or description."),
      ...pageParams,
    ],
    responses: {
      "200": ok("Page of groups, most members first.", pageOf(communityGroup)),
    },
  },

  "GET /api/v1/community/groups/by-slug/:slug": {
    summary: "Get one group by slug (private groups hide from non-members)",
    responses: {
      "200": ok("The group. A signed-in active member may read their private group; anonymous callers only public ones.", communityGroup),
      "404": err("404 NOT_FOUND — unknown slug, or a private group the caller is not an active member of (indistinguishable)."),
    },
  },

  "POST /api/v1/community/groups": {
    summary: "Create a group or channel (caller becomes owner)",
    requestBody: jsonBody({
      type: "object",
      required: ["name"],
      properties: {
        name: str({ minLength: 1, maxLength: 100, description: "Trimmed, 1-100 chars; the slug is derived from it (deduplicated with -2, -3, ...)." }),
        description: {
          type: ["string", "null"], maxLength: 2000,
          description: "Optional, trimmed, <= 2000 chars; absent/null becomes \"\". A non-string value is 400 VALIDATION.",
        },
        kind: {
          type: ["string", "null"], enum: ["group", "channel", null],
          description: "Default \"group\" when absent or null; any other value is 400 VALIDATION. Channels: only owner/admins post, no Q&A.",
        },
        visibility: {
          type: ["string", "null"], enum: ["public", "private", null],
          description: "Default \"public\" when absent or null; any other value is 400 VALIDATION.",
        },
        joinPolicy: {
          type: ["string", "null"], enum: ["open", "approval", "invite_only", null],
          description: "Default \"open\" for public, \"approval\" for private (absent or null); any other value is 400 VALIDATION.",
        },
        commentsEnabled: {
          description:
            "Default true when absent or null. The value is stored " +
            "as sent (not coerced to boolean); only a falsy value " +
            "turns comments off. Send a boolean.",
        },
      },
    }, "Only name/description/kind/visibility/joinPolicy/commentsEnabled " +
       "are read (handler allowlist); actor/role/tenant claims in the " +
       "body are stripped and ignored."),
    responses: {
      "201": ok("Created group with memberCount 1 (the owner).", communityGroup),
      "400": err("400 VALIDATION — name/description bounds or kind/visibility/joinPolicy outside their enums."),
      "403": err("403 SUSPENDED — the caller's community access is suspended."),
      "503": err("503 MODULE_DISABLED — community groupCreation/module kill-switch is off."),
    },
  },

  "PATCH /api/v1/community/groups/:id": {
    summary: "Update group settings (owner/admin only)",
    requestBody: jsonBody({
      type: "object",
      properties: {
        name: str({ minLength: 1, maxLength: 100, description: "Trimmed, 1-100 chars when present; the slug does not change." }),
        description: {
          type: ["string", "null"], maxLength: 2000,
          description: "Trimmed, <= 2000 chars when present; null becomes \"\".",
        },
        joinPolicy: { type: "string", enum: ["open", "approval", "invite_only"] },
        commentsEnabled: bool({
          description: "Coerced: only literal true enables; any other present value disables.",
        }),
      },
    }, "Partial update: only name/description/joinPolicy/commentsEnabled " +
       "are read; kind and visibility cannot be changed here and are " +
       "ignored if sent. An empty object changes nothing but updatedAt."),
    responses: {
      "200": ok("Updated group.", communityGroup),
      "400": err("400 VALIDATION — name/description bounds or joinPolicy outside its enum."),
      "403": err("403 NOT_MEMBER (caller is not an active member), BANNED, or FORBIDDEN (member but not owner/admin)."),
      "404": err("404 NOT_FOUND — unknown group id."),
      "503": err("503 MODULE_DISABLED — community module kill-switch is off."),
    },
  },

  "POST /api/v1/community/groups/:id/join": {
    summary: "Join a group (open, approval-pending, or by invite code)",
    requestBody: jsonBody({
      type: "object",
      properties: {
        inviteCode: str({
          description:
            "Optional. Absent or \"\" joins by the group's policy " +
            "(open: active, approval: pending, invite_only: refused). " +
            "A non-empty code is hash-checked against live invites " +
            "and consumed on success. Send a string; the value is " +
            "not type-validated before hashing.",
        }),
      },
    }, "No other body fields are read."),
    responses: {
      "201": ok(
        "The caller's membership: status \"active\" (open/invite) or " +
        "\"pending\" (approval). Re-joining while pending returns the " +
        "same pending membership, still 201.",
        communityMembership),
      "403": err("403 BANNED (banned from this group) or SUSPENDED (community access suspended)."),
      "404": err("404 NOT_FOUND — unknown group id."),
      "409": err("409 ALREADY_MEMBER — already an active member; INVALID_STATE — group is archived (read-only)."),
      "422": err("422 INVITE_INVALID — invite-only group without a code, or the code is invalid/expired/fully used/revoked."),
      "429": err("429 RATE_LIMITED — global limit, or the per-account invite-guessing bucket (default 20/hour) when a code is sent."),
      "503": err("503 MODULE_DISABLED — community module kill-switch is off."),
    },
  },

  "POST /api/v1/community/groups/:id/leave": {
    summary: "Leave a group (owner must transfer ownership first)",
    requestBody: jsonBody({ type: "object", properties: {} },
      "No body fields are read."),
    responses: {
      "200": ok("Left; the membership row is deleted.", obj(["left"], { left: { const: true } })),
      "403": err("403 NOT_MEMBER — not a member, or banned (a ban is not a membership to leave)."),
      "404": err("404 NOT_FOUND — unknown group id."),
      "409": err("409 INVALID_STATE — the owner must transfer ownership before leaving."),
      "503": err("503 MODULE_DISABLED — community module kill-switch is off."),
    },
  },

  "GET /api/v1/community/groups/:id/posts": {
    summary: "List a group's posts (pinned first, then newest)",
    parameters: pageParams,
    responses: {
      "200": ok(
        "Page of posts, including removed tombstones (body \"\"). " +
        "Private groups are readable only by signed-in active members.",
        pageOf(communityPost)),
      "404": err("404 NOT_FOUND — unknown group, or a private group the caller is not an active member of."),
    },
  },

  "POST /api/v1/community/groups/:id/posts": {
    summary: "Create a post in a group (channel: owner/admins only)",
    requestBody: jsonBody({
      type: "object",
      required: ["body"],
      properties: { body: coercedBodyField(10000) },
    }, "Only body is read; author/group come from the session and path."),
    responses: {
      "201": ok("Created post.", communityPost),
      "400": err("400 VALIDATION — body missing, blank or over 10000 chars after trimming."),
      "403": err("403 NOT_MEMBER, BANNED, SUSPENDED, or FORBIDDEN (plain member posting in a channel)."),
      "404": err("404 NOT_FOUND — unknown group id."),
      "409": err("409 INVALID_STATE — group is archived (read-only)."),
      "429": err("429 RATE_LIMITED — global limit or the per-account post bucket (default 10/minute)."),
      "503": err("503 MODULE_DISABLED — community posting/module kill-switch is off."),
    },
  },

  "POST /api/v1/community/posts/:id/comments": {
    summary: "Comment on a post (one reply level)",
    requestBody: jsonBody({
      type: "object",
      required: ["body"],
      properties: {
        body: coercedBodyField(5000),
        parentCommentId: {
          type: ["string", "null"],
          description:
            "Optional parent comment on the same post; absent, null " +
            "or \"\" means a top-level comment. A reply to a reply " +
            "is 400 VALIDATION.",
        },
      },
    }, "Only body/parentCommentId are read."),
    responses: {
      "201": ok("Created comment; the post's commentCount rises.", communityComment),
      "400": err("400 VALIDATION — body bounds, or parentCommentId names a reply (nesting is one level)."),
      "403": err("403 NOT_MEMBER, BANNED, SUSPENDED, or BLOCKED (the post/parent author blocked the caller)."),
      "404": err("404 NOT_FOUND — unknown post, or parent comment not on this post."),
      "409": err("409 INVALID_STATE — archived group, comments turned off, or the post/parent comment is removed."),
      "429": err("429 RATE_LIMITED — global limit or the per-account comment bucket (default 30/minute)."),
      "503": err("503 MODULE_DISABLED — community posting/module kill-switch is off."),
    },
  },

  "POST /api/v1/community/reactions": {
    summary: "Toggle/replace the caller's reaction on a post or comment",
    requestBody: jsonBody({
      type: "object",
      required: ["targetType", "targetId", "type"],
      properties: {
        targetType: {
          type: "string", enum: ["post", "comment"],
          description:
            "Any value other than \"post\" is treated as \"comment\" " +
            "by the service (not validated) — send exactly one of the two.",
        },
        targetId: str({
          description: "Coerced with String(value ?? \"\"); an unknown id is 404 NOT_FOUND.",
        }),
        type: {
          type: "string",
          enum: ["like", "love", "insightful", "celebrate", "support"],
          description: "Coerced with String(value ?? \"\") before the enum check.",
        },
      },
    }, "One reaction per user per target: the same type again toggles " +
       "it off, a different type replaces it."),
    responses: {
      "200": ok(
        "The caller's current reaction (null after toggling off) and " +
        "the target's full reaction counts.",
        obj(["reaction", "counts"], {
          reaction: {
            ...communityReaction, type: ["object", "null"],
            description: "Null when the reaction was toggled off.",
          },
          counts: countMap(),
        })),
      "400": err("400 VALIDATION — type outside the five reaction types."),
      "403": err("403 NOT_MEMBER, BANNED, SUSPENDED, or BLOCKED (the author blocked the caller)."),
      "404": err("404 NOT_FOUND — unknown post/comment id (or its group is gone)."),
      "409": err("409 INVALID_STATE — the target is removed."),
      "503": err("503 MODULE_DISABLED — community posting/module kill-switch is off."),
    },
  },

  "POST /api/v1/community/groups/:id/questions": {
    summary: "Ask a Q&A question in a group (not in channels)",
    requestBody: jsonBody({
      type: "object",
      required: ["title"],
      properties: {
        title: str({ minLength: 1, maxLength: 200, description: "Trimmed, 1-200 chars. A non-string value is 400 VALIDATION (not coerced)." }),
        body: {
          type: ["string", "null"], maxLength: 10000,
          description: "Optional detail, trimmed, <= 10000 chars; absent/null becomes \"\". A non-string value is 400 VALIDATION.",
        },
        tags: {
          type: ["array", "null"], maxItems: 5, uniqueItems: true,
          items: str({ minLength: 1, maxLength: 40 }),
          description:
            "At most 5 tags, each trimmed, <= 40 chars, lowercased " +
            "server-side; duplicates after lowercasing are 400. " +
            "Absent or null means no tags; send an array.",
        },
      },
    }, "Only title/body/tags are read (handler allowlist)."),
    responses: {
      "201": ok("Created question with score 0 and no accepted answer.", communityQuestion),
      "400": err("400 VALIDATION — title/body/tag bounds, over 5 tags, or duplicate tags."),
      "403": err("403 NOT_MEMBER, BANNED, or SUSPENDED."),
      "404": err("404 NOT_FOUND — unknown group id."),
      "409": err("409 INVALID_STATE — archived group, or Q&A attempted in a channel."),
      "429": err("429 RATE_LIMITED — global limit or the per-account question bucket (default 5/minute)."),
      "503": err("503 MODULE_DISABLED — community qa/module kill-switch is off."),
    },
  },

  "POST /api/v1/community/questions/:id/answers": {
    summary: "Answer a question",
    requestBody: jsonBody({
      type: "object",
      required: ["body"],
      properties: { body: coercedBodyField(10000) },
    }, "Only body is read."),
    responses: {
      "201": ok("Created answer; the question's answerCount rises.", communityAnswer),
      "400": err("400 VALIDATION — body missing, blank or over 10000 chars after trimming."),
      "403": err("403 NOT_MEMBER, BANNED, SUSPENDED, or BLOCKED (the asker blocked the caller)."),
      "404": err("404 NOT_FOUND — unknown question id (or its group is gone)."),
      "409": err("409 INVALID_STATE — archived group, or the question is removed."),
      "429": err("429 RATE_LIMITED — global limit or the per-account answer bucket (default 20/minute)."),
      "503": err("503 MODULE_DISABLED — community qa/module kill-switch is off."),
    },
  },

});
