/**
 * chat core-route OpenAPI schema overrides (10 operations).
 * Split out of the former single openapi-overrides.js in Wave 28
 * (auto-push per-file limit); provenance/honesty rules are in the
 * aggregator header, ../openapi-overrides.js. Merged there with
 * duplicate-key detection — a key naming a route that no longer
 * exists still fails generation loudly (SPEC_DRIFT).
 */
import {
  bool,
  countMap,
  dateTime,
  err,
  int,
  jsonBody,
  nullableDateTime,
  nullableStr,
  obj,
  ok,
  queryParam,
  str,
} from "./helpers.js";


// ---- chat (Wave 24) -------------------------------------------------------

const chatIdField = (description) => str({
  minLength: 1, maxLength: 200,
  description: description ?? "Non-blank id string, <= 200 chars (requireId).",
});

const chatParticipant = obj(["userId", "role", "joinedAt", "muted"], {
  userId: str(),
  role: { type: "string", enum: ["owner", "admin", "member"] },
  joinedAt: dateTime(), muted: bool(),
});

const chatConversationProps = {
  id: str(), tenantId: str(),
  kind: { type: "string", enum: ["direct", "group"] },
  name: nullableStr({ description: "Group name; null for direct conversations." }),
  sharedGroupId: nullableStr({
    description: "Community group that authorised a direct chat; null for group chats.",
  }),
  createdBy: str(), createdAt: dateTime(), archivedAt: nullableDateTime(),
  lastSeq: int({ minimum: 0 }),
  lastMessageAt: nullableDateTime(),
  participantIds: { type: "array", items: str(), description: "Active participants, sorted." },
  participants: { type: "array", items: chatParticipant },
  unreadCount: int({ minimum: 0, description: "For the caller; blocked authors' messages excluded." }),
  muted: bool({ description: "For the caller." }),
};
const chatConversationRequired = Object.keys(chatConversationProps);
const chatConversation = obj(chatConversationRequired, chatConversationProps);
const chatConversationListItem = obj(
  [...chatConversationRequired, "lastMessage"],
  {
    ...chatConversationProps,
    lastMessage: {
      type: ["object", "null"],
      required: ["id", "authorId", "body", "at"],
      properties: {
        id: str(), authorId: str(), body: str(), at: dateTime(),
      },
      additionalProperties: false,
      description:
        "Latest visible message the caller may see (never held, " +
        "deleted or blocked-author content); null when none.",
    },
  },
);

const chatMessage = obj(
  ["id", "conversationId", "tenantId", "seq", "authorId", "status", "body",
   "replyToId", "clientMessageId", "createdAt", "visibleAt", "editedAt",
   "editCount", "deletedAt", "deletedBy", "reactions", "myReactions", "readBy"],
  {
    id: str(), conversationId: str(), tenantId: str(),
    seq: int({ minimum: 1, description: "Per-conversation sequence, from 1." }),
    authorId: str(),
    status: { type: "string", enum: ["visible", "held", "rejected", "deleted"] },
    body: nullableStr({
      description:
        "Null tombstone for deleted/rejected messages (moderators " +
        "still see the retained body in moderation views).",
    }),
    replyToId: nullableStr(), clientMessageId: nullableStr(),
    createdAt: dateTime(), visibleAt: nullableDateTime(),
    editedAt: nullableDateTime(), editCount: int({ minimum: 0 }),
    deletedAt: nullableDateTime(), deletedBy: nullableStr(),
    reactions: countMap("Emoji to count; only emoji present appear."),
    myReactions: { type: "array", items: str(), description: "Emoji the caller reacted with." },
    readBy: {
      type: "array",
      items: obj(["userId", "readAt"], { userId: str(), readAt: dateTime() }),
      description: "Only participants who actually marked read past this message.",
    },
    holdReason: str({
      description:
        "Present only while status is \"held\": \"under_review\" for " +
        "the author, the real trigger for moderators.",
    }),
    editHistory: {
      type: "array",
      items: obj(["body", "at"], { body: str(), at: dateTime() }),
      description: "Present only in moderator views, never for participants.",
    },
  },
);

const chatBodyField = str({
  minLength: 1, maxLength: 4000,
  description:
    "Trimmed, 1-4000 chars after trimming (default maxBodyLength). " +
    "A non-string value is 400 INVALID_BODY, never coerced.",
});

export const CHAT_OVERRIDES = Object.freeze({
  // ---- chat core (Wave 24) ------------------------------------------------
  // Every chat route needs a session-bound tenant the caller currently
  // belongs to: no tenant context is 403 TENANT_CONTEXT_REQUIRED, a
  // non-member is 403 PERMISSION_DENIED, before the domain runs.
  "GET /api/v1/chat/conversations": {
    summary: "List the caller's conversations in the bound tenant",
    responses: {
      "200": ok(
        "Conversations the caller actively participates in, most " +
        "recent activity first, each with a lastMessage preview. " +
        "No realtime transport exists; clients poll.",
        obj(["conversations"], {
          conversations: { type: "array", items: chatConversationListItem },
        })),
      "403": err("403 TENANT_CONTEXT_REQUIRED / PERMISSION_DENIED (tenant gate), or NOT_TENANT_MEMBER."),
    },
  },

  "POST /api/v1/chat/conversations/direct": {
    summary: "Open (or return) the 1:1 conversation with a tenant member",
    requestBody: jsonBody({
      type: "object",
      required: ["otherUserId"],
      properties: {
        otherUserId: chatIdField(
          "The other participant. Both users must belong to the bound " +
          "tenant and share a community group (no stranger contact)."),
      },
    }, "Only otherUserId is read; tenant/actor come from the session."),
    responses: {
      "201": ok("New direct conversation.", obj(["conversation", "created"], {
        conversation: chatConversation, created: { const: true },
      })),
      "200": ok("The existing direct conversation with this user (created: false); never duplicated.", obj(["conversation", "created"], {
        conversation: chatConversation, created: { const: false },
      })),
      "400": err("400 INVALID_ID (otherUserId missing/blank/over 200 chars) or INVALID_PEER (direct chat with yourself)."),
      "403": err("403 TENANT_CONTEXT_REQUIRED / PERMISSION_DENIED (tenant gate), NOT_TENANT_MEMBER (either user), BLOCKED (a block exists either way), or NO_SHARED_GROUP (no shared community group)."),
      "429": err("429 RATE_LIMITED — global limit or the create-conversation bucket (default 20/hour); returning an existing conversation is not charged."),
      "503": err("503 MODULE_DISABLED — chat directMessages/module kill-switch is off."),
    },
  },

  "POST /api/v1/chat/conversations/group": {
    summary: "Create a group conversation from tenant members",
    requestBody: jsonBody({
      type: "object",
      required: ["name"],
      properties: {
        name: str({ minLength: 1, maxLength: 120, description: "Trimmed, 1-120 chars; a non-string value is 400 INVALID_NAME." }),
        memberIds: {
          type: "array", items: chatIdField(),
          description:
            "Optional initial members (default none). Duplicates are " +
            "deduplicated and the caller is filtered out; every other " +
            "id must be a current tenant member. Caller plus members " +
            "must fit the group cap (default 500). Null is 400 " +
            "INVALID_MEMBERS, not a default.",
        },
      },
    }, "Only name/memberIds are read."),
    responses: {
      "201": ok("Created group conversation; the caller is its owner.", obj(["conversation", "created"], {
        conversation: chatConversation, created: { const: true },
      })),
      "400": err("400 INVALID_NAME, INVALID_MEMBERS (memberIds not an array), INVALID_ID (a member id), or GROUP_TOO_LARGE (over the member cap)."),
      "403": err("403 TENANT_CONTEXT_REQUIRED / PERMISSION_DENIED (tenant gate) or NOT_TENANT_MEMBER (caller or a named member)."),
      "429": err("429 RATE_LIMITED — global limit or the create-conversation bucket (default 20/hour)."),
      "503": err("503 MODULE_DISABLED — chat groups/module kill-switch is off."),
    },
  },

  "GET /api/v1/chat/conversations/:id": {
    summary: "Get one conversation (participant, or tenant moderator)",
    responses: {
      "200": ok("The conversation view with active participants and the caller's unreadCount/muted.", chatConversation),
      "403": err("403 TENANT_CONTEXT_REQUIRED / PERMISSION_DENIED — tenant gate."),
      "404": err("404 CONVERSATION_NOT_FOUND — unknown id, another tenant's, or the caller is not a participant/moderator (indistinguishable)."),
    },
  },

  "GET /api/v1/chat/conversations/:id/messages": {
    summary: "List messages (newest page, ascending seq; poll for updates)",
    parameters: [
      queryParam("beforeSeq", { type: "string" },
        "Cursor: only messages with seq below this, read with Number(). Absent means the latest page; a non-numeric value becomes NaN and matches nothing (empty page), never an error."),
      queryParam("limit", { type: "string" },
        "Page size, read with Number(): default 50, floored and clamped to 1-100; a non-numeric value falls back to 50."),
    ],
    responses: {
      "200": ok(
        "The latest page visible to the caller: held/rejected " +
        "messages appear only to their author and moderators, " +
        "blocked authors' group messages are hidden, and history " +
        "from before the caller joined is excluded.",
        obj(["messages", "hasMore", "nextBeforeSeq"], {
          messages: { type: "array", items: chatMessage },
          hasMore: bool(),
          nextBeforeSeq: {
            type: ["integer", "null"], minimum: 1,
            description: "Pass as beforeSeq for the previous page; null on an empty page.",
          },
        })),
      "403": err("403 TENANT_CONTEXT_REQUIRED / PERMISSION_DENIED — tenant gate."),
      "404": err("404 CONVERSATION_NOT_FOUND — unknown, other-tenant, or not a participant/moderator."),
    },
  },

  "POST /api/v1/chat/conversations/:id/messages": {
    summary: "Send a message (idempotent on clientMessageId)",
    requestBody: jsonBody({
      type: "object",
      required: ["body"],
      properties: {
        body: chatBodyField,
        clientMessageId: {
          type: ["string", "null"], minLength: 1, maxLength: 200,
          description:
            "Optional retry key, scoped to caller + conversation. " +
            "Absent/null means no idempotency. Same key + same body " +
            "replays the original message with 200; same key + " +
            "different body is 409 IDEMPOTENCY_CONFLICT.",
        },
        replyToId: {
          type: ["string", "null"],
          description:
            "Optional visible message in this conversation to reply " +
            "to; absent/null means no reply. Anything else is " +
            "400 INVALID_REPLY_TARGET.",
        },
      },
    }, "Only body/clientMessageId/replyToId are read. A screened " +
       "message is stored as status \"held\" (author + moderators " +
       "only) and the response says so; nothing claims delivery."),
    responses: {
      "201": ok("Stored message (visible, or held for review).", obj(["message", "created"], {
        message: chatMessage, created: { const: true },
      })),
      "200": ok("Idempotent replay of the original message (created: false).", obj(["message", "created"], {
        message: chatMessage, created: { const: false },
      })),
      "400": err("400 INVALID_BODY (non-string/blank), BODY_TOO_LONG (over 4000 chars), INVALID_ID (clientMessageId shape), or INVALID_REPLY_TARGET."),
      "403": err("403 TENANT_CONTEXT_REQUIRED / PERMISSION_DENIED (tenant gate) or BLOCKED (direct chat blocked either way)."),
      "404": err("404 CONVERSATION_NOT_FOUND — unknown, other-tenant, or the caller is not an active participant."),
      "409": err("409 CONVERSATION_ARCHIVED (read-only) or IDEMPOTENCY_CONFLICT (clientMessageId reused with a different body)."),
      "429": err("429 RATE_LIMITED — global limit or the send bucket (default 30/minute); an idempotent replay is not charged."),
      "503": err("503 MODULE_DISABLED — chat sending/module kill-switch is off."),
    },
  },

  "POST /api/v1/chat/conversations/:id/read": {
    summary: "Mark messages read up to a seq (monotonic)",
    requestBody: jsonBody({
      type: "object",
      properties: {
        upToSeq: {
          type: "number",
          description:
            "Optional; absent marks everything read. Read with " +
            "Number(): floored, clamped to 0..lastSeq, and a " +
            "non-numeric value becomes 0 (marks nothing). Marking " +
            "an older seq never un-reads.",
        },
      },
    }, "Only upToSeq is read. Receipts are recorded per message " +
       "actually crossed; nothing is inferred."),
    responses: {
      "200": ok("The caller's read position after the mark.", obj(
        ["conversationId", "lastReadSeq", "unreadCount"], {
          conversationId: str(),
          lastReadSeq: int({ minimum: 0 }),
          unreadCount: int({ minimum: 0 }),
        })),
      "403": err("403 TENANT_CONTEXT_REQUIRED / PERMISSION_DENIED — tenant gate."),
      "404": err("404 CONVERSATION_NOT_FOUND — unknown, other-tenant, or not an active participant."),
      "503": err("503 MODULE_DISABLED — chat module kill-switch is off."),
    },
  },

  "PATCH /api/v1/chat/messages/:id": {
    summary: "Edit the caller's message (default 15-minute window)",
    requestBody: jsonBody({
      type: "object",
      required: ["body"],
      properties: { body: chatBodyField },
    }, "Only body is read. An edit that trips screening moves a " +
       "visible message to \"held\"; the response status says so."),
    responses: {
      "200": ok("Updated message view.", chatMessage),
      "400": err("400 INVALID_BODY or BODY_TOO_LONG."),
      "403": err("403 TENANT_CONTEXT_REQUIRED / PERMISSION_DENIED (tenant gate) or NOT_AUTHOR (only the author edits)."),
      "404": err("404 MESSAGE_NOT_FOUND (unknown id) or CONVERSATION_NOT_FOUND (caller no longer participates)."),
      "409": err("409 MESSAGE_NOT_EDITABLE (deleted/rejected), CONVERSATION_ARCHIVED, or EDIT_WINDOW_CLOSED (past the edit window)."),
      "429": err("429 RATE_LIMITED — global limit or the edit bucket (default 30/minute)."),
      "503": err("503 MODULE_DISABLED — chat sending/module kill-switch is off."),
    },
  },

  "DELETE /api/v1/chat/messages/:id": {
    summary: "Delete a message (author, or tenant moderator; tombstone stays)",
    requestBody: jsonBody({ type: "object", properties: {} },
      "No body fields are read."),
    responses: {
      "200": ok(
        "The tombstoned message (body null for participants). " +
        "Deleting an already-deleted message returns it again.",
        chatMessage),
      "403": err("403 TENANT_CONTEXT_REQUIRED / PERMISSION_DENIED — tenant gate."),
      "404": err("404 MESSAGE_NOT_FOUND — unknown id, or the caller is neither author nor moderator (indistinguishable)."),
      "503": err("503 MODULE_DISABLED — chat sending/module kill-switch is off."),
    },
  },

  "POST /api/v1/chat/messages/:id/reactions": {
    summary: "Toggle the caller's emoji reaction on a visible message",
    requestBody: jsonBody({
      type: "object",
      required: ["emoji"],
      properties: {
        emoji: {
          type: "string",
          enum: ["👍", "❤️", "😂", "😮", "😢", "🙏"],
          description: "Default allowed set; a host may configure a different list.",
        },
      },
    }, "Only emoji is read. The same emoji again removes it; " +
       "different emoji stack."),
    responses: {
      "200": ok("Updated message view with reaction counts and myReactions.", chatMessage),
      "400": err("400 REACTION_NOT_ALLOWED — emoji outside the allowed set."),
      "403": err("403 TENANT_CONTEXT_REQUIRED / PERMISSION_DENIED — tenant gate."),
      "404": err("404 MESSAGE_NOT_FOUND (unknown id) or CONVERSATION_NOT_FOUND (caller does not participate)."),
      "409": err("409 MESSAGE_NOT_VISIBLE (held/rejected/deleted) or CONVERSATION_ARCHIVED."),
      "429": err("429 RATE_LIMITED — global limit or the reaction bucket (default 60/minute)."),
      "503": err("503 MODULE_DISABLED — chat reactions/module kill-switch is off."),
    },
  },

});
