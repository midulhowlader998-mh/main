/**
 * support core-route OpenAPI schema overrides (10 operations).
 * Split out of the former single openapi-overrides.js in Wave 28
 * (auto-push per-file limit); provenance/honesty rules are in the
 * aggregator header, ../openapi-overrides.js. Merged there with
 * duplicate-key detection — a key naming a route that no longer
 * exists still fails generation loudly (SPEC_DRIFT).
 */
import {
  bool,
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


// ---- support (Wave 24) ----------------------------------------------------

const supportIdField = (description) => str({
  minLength: 1, maxLength: 128, pattern: "^\\S+$",
  description: description ??
    "Id string, 1-128 chars, no whitespace/control characters.",
});
const supportPriorities = ["low", "normal", "high", "urgent"];
const supportStates = ["new", "open", "pending_customer", "on_hold", "resolved", "closed"];
const supportTagsField = {
  type: "array", maxItems: 20,
  items: str({ pattern: "^[a-z0-9][a-z0-9_-]{0,39}$" }),
  description:
    "At most 20 lowercase slug tags (<= 40 chars each); duplicates " +
    "are deduplicated. Absent or null means no tags.",
};
const supportAttachment = {
  type: "object",
  required: ["name", "sizeBytes", "contentType"],
  properties: {
    name: str({ minLength: 1, maxLength: 255, description: "Trimmed, 1-255 chars." }),
    sizeBytes: int({ minimum: 0, maximum: 26214400, description: "0 to 25 MiB." }),
    contentType: str({
      minLength: 3, maxLength: 127, pattern: "^[\\w.+-]+/[\\w.+-]+$",
      description: "MIME shape type/subtype.",
    }),
    storageKey: supportIdField("Optional host storage reference."),
  },
  description:
    "Attachment reference only: this module does not upload, store, " +
    "scan or serve files. Unknown fields inside an attachment are ignored.",
};
const supportAttachmentsField = {
  type: ["array", "null"], maxItems: 10, items: supportAttachment,
  description: "At most 10 references; absent or null means none.",
};
const supportExpectedVersion = {
  type: ["integer", "null"],
  description:
    "Optimistic-concurrency guard: absent or null skips the check; " +
    "a value different from the ticket's current version is " +
    "409 VERSION_CONFLICT.",
};
const supportReasonField = (description) => ({
  type: ["string", "null"], minLength: 3, maxLength: 500,
  description: description ?? "Trimmed, 3-500 chars when given; null/absent means none.",
});

const supportMessage = obj(
  ["id", "authorId", "authorRole", "visibility", "body", "attachments",
   "viaMacroId", "createdAt"],
  {
    id: str(), authorId: str(),
    authorRole: { type: "string", enum: ["requester", "agent", "admin"] },
    visibility: { type: "string", enum: ["public", "internal"] },
    body: str(),
    attachments: { type: "array", items: supportAttachment },
    viaMacroId: nullableStr(),
    createdAt: dateTime(),
  },
);

const supportCsat = {
  type: ["object", "null"],
  required: ["rating", "comment", "submittedBy", "resolutionCycle", "submittedAt"],
  properties: {
    rating: int({ minimum: 1, maximum: 5 }),
    comment: nullableStr({ maxLength: 1000 }),
    submittedBy: str(),
    resolutionCycle: int({ minimum: 1 }),
    submittedAt: dateTime(),
  },
  additionalProperties: false,
};

const supportSlaLeg = obj(
  ["targetMinutes", "state", "dueAt", "remainingMs", "elapsedMs"],
  {
    targetMinutes: int({ minimum: 1 }),
    state: {
      type: "string",
      enum: ["met", "breached", "pending", "paused", "not_applicable"],
    },
    dueAt: nullableDateTime(),
    remainingMs: {
      type: ["integer", "null"],
      description: "Negative once breached; null when not_applicable.",
    },
    elapsedMs: { type: ["integer", "null"], description: "Excludes paused time." },
  },
);

const supportSlaPolicyEntry = obj(["firstResponseMinutes", "resolutionMinutes"], {
  firstResponseMinutes: int({ minimum: 1 }),
  resolutionMinutes: int({ minimum: 1 }),
});

// Requester view hides internal notes, events, csatHistory and the SLA
// policy snapshot; staff view adds the last three (optional below).
const supportTicket = obj(
  ["id", "tenantId", "requesterId", "subject", "category", "channel",
   "priority", "status", "assigneeId", "team", "tags", "createdAt",
   "updatedAt", "firstResponseAt", "resolvedAt", "closedAt", "reopenCount",
   "resolutionCycle", "escalationLevel", "version", "csat", "sla", "messages"],
  {
    id: str(), tenantId: str(), requesterId: str(), subject: str(),
    category: {
      type: "string",
      enum: ["general", "technical", "billing", "account", "abuse_report", "other"],
    },
    channel: { type: "string", enum: ["web", "email", "chat", "api", "phone"] },
    priority: { type: "string", enum: supportPriorities },
    status: { type: "string", enum: supportStates },
    assigneeId: nullableStr(), team: nullableStr(),
    tags: { type: "array", items: str() },
    createdAt: dateTime(), updatedAt: dateTime(),
    firstResponseAt: nullableDateTime(),
    resolvedAt: nullableDateTime(), closedAt: nullableDateTime(),
    reopenCount: int({ minimum: 0 }),
    resolutionCycle: int({ minimum: 1 }),
    escalationLevel: int({ minimum: 0 }),
    version: int({ minimum: 1 }),
    csat: supportCsat,
    sla: obj(["priority", "clockPaused", "pausedMs", "breached", "firstResponse", "resolution"], {
      priority: { type: "string", enum: supportPriorities },
      clockPaused: bool({ description: "True in pending_customer / on_hold." }),
      pausedMs: int({ minimum: 0 }),
      breached: bool(),
      firstResponse: supportSlaLeg,
      resolution: supportSlaLeg,
    }),
    messages: {
      type: "array", items: supportMessage,
      description: "Internal notes are present only in the staff view.",
    },
    csatHistory: {
      type: "array", items: supportCsat,
      description: "Staff view only: ratings archived by reopens.",
    },
    events: {
      type: "array",
      items: obj(["type", "at", "actorId", "details"], {
        type: str(), at: dateTime(), actorId: str(),
        details: { type: "object", additionalProperties: true },
      }),
      description: "Staff view only.",
    },
    slaPolicySnapshot: obj(supportPriorities, {
      low: supportSlaPolicyEntry, normal: supportSlaPolicyEntry,
      high: supportSlaPolicyEntry, urgent: supportSlaPolicyEntry,
    }),
  },
);

const supportCsatStats = obj(
  ["tenantId", "ratedCount", "eligibleCount", "average", "responseRate", "distribution"],
  {
    tenantId: str(),
    ratedCount: int({ minimum: 0 }),
    eligibleCount: int({ minimum: 0, description: "Tickets currently resolved/closed." }),
    average: {
      type: ["number", "null"],
      description: "Null (not 0) when nothing is rated yet.",
    },
    responseRate: {
      type: ["number", "null"],
      description: "rated/eligible, 0-1; null when none are eligible.",
    },
    distribution: obj(["1", "2", "3", "4", "5"], {
      "1": int({ minimum: 0 }), "2": int({ minimum: 0 }),
      "3": int({ minimum: 0 }), "4": int({ minimum: 0 }),
      "5": int({ minimum: 0 }),
    }),
  },
);

export const SUPPORT_OVERRIDES = Object.freeze({
  // ---- support core (Wave 24) ---------------------------------------------
  // Tenant-bound: no tenant context is 403 TENANT_CONTEXT_REQUIRED, a
  // non-member 403 PERMISSION_DENIED. Tenant owner/admin derive
  // support "admin", manager (or platform.support.reply) "agent",
  // everyone else "requester"; staff-only rules below use that role.
  "POST /api/v1/support/tickets": {
    summary: "Open a support ticket (idempotent on idempotencyKey)",
    requestBody: jsonBody({
      type: "object",
      required: ["subject", "body"],
      properties: {
        subject: str({ minLength: 3, maxLength: 200, description: "Trimmed, 3-200 chars." }),
        body: str({ minLength: 1, maxLength: 10000, description: "Trimmed, 1-10000 chars; stored as the first public message." }),
        category: {
          type: ["string", "null"],
          enum: ["general", "technical", "billing", "account", "abuse_report", "other", null],
          description: "Default \"general\" when absent or null; any other value is 400 INVALID_CATEGORY.",
        },
        channel: {
          type: ["string", "null"], enum: ["web", "email", "chat", "api", "phone", null],
          description: "Default \"web\" when absent or null; any other value is 400 INVALID_CHANNEL.",
        },
        priority: {
          type: ["string", "null"], enum: [...supportPriorities, null],
          description: "Default \"normal\" when absent or null; any other value is 400 INVALID_PRIORITY.",
        },
        tags: supportTagsField,
        attachments: supportAttachmentsField,
        idempotencyKey: {
          type: ["string", "null"], minLength: 8, maxLength: 128,
          pattern: "^\\S+$",
          description:
            "Optional, 8-128 chars, no whitespace/control. Scoped to " +
            "requester: a replay returns the original ticket with " +
            "200 and deduplicated: true (even while creation is " +
            "kill-switched off).",
        },
        requesterId: {
          ...supportIdField(
          "Optional; defaults to the caller. Staff may open a ticket " +
          "for someone else; a requester naming anyone else is 403. " +
          "Null means the caller."),
          type: ["string", "null"],
        },
        assigneeId: {
          ...supportIdField(
          "Optional initial assignee; staff only (a requester sending " +
          "it is 403). Null/absent means unassigned."),
          type: ["string", "null"],
        },
        team: {
          ...supportIdField("Optional team id; null/absent means none."),
          type: ["string", "null"],
        },
      },
    }, "Only the fields shown are read; tenant/actor/role in the body " +
       "are ignored — they come from the session."),
    responses: {
      "201": ok("Created ticket in status \"new\" with its SLA snapshot.", obj(
        ["ticket", "deduplicated"], {
          ticket: supportTicket, deduplicated: { const: false },
        })),
      "200": ok("Idempotent replay of the original ticket (deduplicated: true).", obj(
        ["ticket", "deduplicated"], {
          ticket: supportTicket, deduplicated: { const: true },
        })),
      "400": err("400 VALIDATION (subject/body/tags/attachments/idempotencyKey bounds), INVALID_CATEGORY, INVALID_CHANNEL, INVALID_PRIORITY, or INVALID_ID (requesterId/assigneeId/team shape)."),
      "403": err("403 TENANT_CONTEXT_REQUIRED / PERMISSION_DENIED (tenant gate or requester creating/assigning for someone else)."),
      "503": err("503 MODULE_DISABLED — support ticketCreate/module kill-switch is off (an idempotent replay still answers 200)."),
    },
  },

  "GET /api/v1/support/tickets": {
    summary: "List tickets (staff: the tenant's; requester: only their own)",
    parameters: [
      queryParam("status", { type: "string", enum: supportStates },
        "Exact-match filter; any other value is 400 INVALID_STATUS."),
      queryParam("priority", { type: "string", enum: supportPriorities },
        "Exact-match filter; any other value is 400 INVALID_PRIORITY."),
      queryParam("assigneeId", { type: "string" },
        "Exact-match filter; the literal \"unassigned\" matches tickets with no assignee. Other values must be id-shaped (400 INVALID_ID)."),
      queryParam("requesterId", { type: "string" },
        "Staff-only filter; ignored for requesters, who always see only their own. Id-shaped or 400 INVALID_ID."),
      queryParam("team", { type: "string" }, "Exact-match filter, not validated."),
      queryParam("tag", { type: "string" }, "Exact-match tag filter, not validated."),
      queryParam("q", { type: "string", maxLength: 200 },
        "Case-insensitive substring match on subject; over 200 chars is 400 VALIDATION."),
      queryParam("breachedOnly", { type: "string", enum: ["true", "false"] },
        "Only the literal \"true\" filters to active tickets breaching SLA; every other value is off."),
      queryParam("limit", { type: "string" },
        "Read with Number(): integer 1-200, default 50. A non-numeric or out-of-range value is 400 VALIDATION, never clamped."),
      queryParam("offset", { type: "string" },
        "Read with Number(): non-negative integer, default 0; otherwise 400 VALIDATION."),
    ],
    responses: {
      "200": ok("Newest first, with the unpaginated total.", obj(
        ["total", "limit", "offset", "tickets"], {
          total: int({ minimum: 0 }),
          limit: int({ minimum: 1, maximum: 200 }),
          offset: int({ minimum: 0 }),
          tickets: { type: "array", items: supportTicket },
        })),
      "400": err("400 INVALID_STATUS, INVALID_PRIORITY, INVALID_ID, or VALIDATION (q/limit/offset bounds)."),
      "403": err("403 TENANT_CONTEXT_REQUIRED / PERMISSION_DENIED — tenant gate."),
    },
  },

  "GET /api/v1/support/tickets/:id": {
    summary: "Get one ticket (requester view hides internal notes)",
    responses: {
      "200": ok("The ticket; staff also get csatHistory, events and slaPolicySnapshot.", supportTicket),
      "400": err("400 INVALID_ID — ticket id is not id-shaped (1-128 chars, no whitespace)."),
      "403": err("403 TENANT_CONTEXT_REQUIRED / PERMISSION_DENIED — tenant gate."),
      "404": err("404 NOT_FOUND — unknown, other-tenant, or another requester's ticket (indistinguishable)."),
    },
  },

  "POST /api/v1/support/tickets/:id/replies": {
    summary: "Public reply (may reopen / start the ticket; see description)",
    requestBody: jsonBody({
      type: "object",
      required: ["body"],
      properties: {
        body: str({ minLength: 1, maxLength: 10000, description: "Trimmed, 1-10000 chars." }),
        attachments: supportAttachmentsField,
        expectedVersion: supportExpectedVersion,
      },
    }, "Side effects are explicit: the first public staff reply " +
       "stamps firstResponseAt and moves new to open; a requester " +
       "reply in pending_customer moves back to open; replying to a " +
       "resolved ticket reopens it; a requester reply to a closed " +
       "ticket reopens within 14 days (staff must reopen first)."),
    responses: {
      "200": ok("Updated ticket view.", supportTicket),
      "400": err("400 VALIDATION (body/attachments bounds) or INVALID_ID."),
      "403": err("403 TENANT_CONTEXT_REQUIRED / PERMISSION_DENIED — tenant gate."),
      "404": err("404 NOT_FOUND — unknown, other-tenant, or another requester's ticket."),
      "409": err("409 VERSION_CONFLICT, TICKET_CLOSED (staff replying to a closed ticket), or REOPEN_WINDOW_EXPIRED (closed over 14 days ago)."),
      "503": err("503 MODULE_DISABLED — support module kill-switch is off."),
    },
  },

  "POST /api/v1/support/tickets/:id/notes": {
    summary: "Internal note (staff only; never shown to the requester)",
    requestBody: jsonBody({
      type: "object",
      required: ["body"],
      properties: {
        body: str({ minLength: 1, maxLength: 10000, description: "Trimmed, 1-10000 chars." }),
        attachments: supportAttachmentsField,
      },
    }, "A note is not an SLA first response and changes no status."),
    responses: {
      "200": ok("Updated ticket view (staff view, note included).", supportTicket),
      "400": err("400 VALIDATION (body/attachments bounds) or INVALID_ID."),
      "403": err("403 TENANT_CONTEXT_REQUIRED / PERMISSION_DENIED — tenant gate, or the caller is not staff."),
      "404": err("404 NOT_FOUND — unknown or other-tenant ticket."),
      "503": err("503 MODULE_DISABLED — support module kill-switch is off."),
    },
  },

  "POST /api/v1/support/tickets/:id/status": {
    summary: "Move a ticket through its state machine",
    requestBody: jsonBody({
      type: "object",
      required: ["status"],
      properties: {
        status: {
          type: "string", enum: supportStates,
          description:
            "Target state. No self-transitions and no skipping the " +
            "machine (new/open/pending_customer/on_hold/resolved/" +
            "closed transitions are enforced). Requesters may only " +
            "close (confirm/withdraw) or reopen to open.",
        },
        reason: supportReasonField(
          "Trimmed, 3-500 chars when given. Required when closing a " +
          "ticket that was never resolved (400 REASON_REQUIRED)."),
        expectedVersion: supportExpectedVersion,
      },
    }, "Reopening archives any CSAT rating and starts a new " +
       "resolution cycle; the SLA clock resumes, it does not reset."),
    responses: {
      "200": ok("Updated ticket view.", supportTicket),
      "400": err("400 INVALID_STATUS (status outside the enum), VALIDATION (reason bounds), REASON_REQUIRED, or INVALID_ID."),
      "403": err("403 TENANT_CONTEXT_REQUIRED / PERMISSION_DENIED — tenant gate, or a requester attempting a staff-only transition."),
      "404": err("404 NOT_FOUND — unknown, other-tenant, or another requester's ticket."),
      "409": err("409 INVALID_TRANSITION (same state or not allowed from here), REOPEN_WINDOW_EXPIRED (closed over 14 days), or VERSION_CONFLICT."),
      "503": err("503 MODULE_DISABLED — support module kill-switch is off."),
    },
  },

  "POST /api/v1/support/tickets/:id/assign": {
    summary: "Assign/unassign a ticket (staff only)",
    requestBody: jsonBody({
      type: "object",
      properties: {
        assigneeId: {
          type: ["string", "null"], minLength: 1, maxLength: 128,
          pattern: "^\\S+$",
          description: "Absent leaves the assignee unchanged; null unassigns; a string assigns (id-shaped).",
        },
        team: {
          type: ["string", "null"], minLength: 1, maxLength: 128,
          pattern: "^\\S+$",
          description: "Absent leaves the team unchanged; null clears it; a string sets it (id-shaped).",
        },
        expectedVersion: supportExpectedVersion,
      },
    }, "At least one of assigneeId/team must be present (null counts); " +
       "sending neither is 400 VALIDATION. Assigning a \"new\" ticket " +
       "moves it to \"open\"."),
    responses: {
      "200": ok("Updated ticket view.", supportTicket),
      "400": err("400 VALIDATION (neither assigneeId nor team sent) or INVALID_ID."),
      "403": err("403 TENANT_CONTEXT_REQUIRED / PERMISSION_DENIED — tenant gate, or the caller is not staff."),
      "404": err("404 NOT_FOUND — unknown or other-tenant ticket."),
      "409": err("409 TICKET_CLOSED (cannot assign a closed ticket) or VERSION_CONFLICT."),
      "503": err("503 MODULE_DISABLED — support module kill-switch is off."),
    },
  },

  "POST /api/v1/support/tickets/:id/priority": {
    summary: "Change ticket priority (staff only; lowering needs a reason)",
    requestBody: jsonBody({
      type: "object",
      required: ["priority"],
      properties: {
        priority: { type: "string", enum: supportPriorities },
        reason: supportReasonField(
          "Trimmed, 3-500 chars when given. Required when lowering " +
          "priority, because that loosens the SLA " +
          "(400 REASON_REQUIRED)."),
        expectedVersion: supportExpectedVersion,
      },
    }, "The SLA re-targets from the creation snapshot at the new " +
       "priority, so raising priority can breach immediately — the " +
       "response sla says so."),
    responses: {
      "200": ok("Updated ticket view.", supportTicket),
      "400": err("400 INVALID_PRIORITY, VALIDATION (reason bounds), REASON_REQUIRED, or INVALID_ID."),
      "403": err("403 TENANT_CONTEXT_REQUIRED / PERMISSION_DENIED — tenant gate, or the caller is not staff."),
      "404": err("404 NOT_FOUND — unknown or other-tenant ticket."),
      "409": err("409 VALIDATION (already at this priority), TICKET_CLOSED, or VERSION_CONFLICT."),
      "503": err("503 MODULE_DISABLED — support module kill-switch is off."),
    },
  },

  "POST /api/v1/support/tickets/:id/csat": {
    summary: "Rate the resolution 1-5 (the ticket's requester, once per cycle)",
    requestBody: jsonBody({
      type: "object",
      required: ["rating"],
      properties: {
        rating: int({ minimum: 1, maximum: 5, description: "Integer 1-5; anything else is 400 INVALID_RATING." }),
        comment: {
          type: ["string", "null"], maxLength: 1000,
          description:
            "Optional, trimmed, <= 1000 chars; absent, null or blank " +
            "becomes null. A non-string value is 400 VALIDATION.",
        },
      },
    }, "Only while resolved/closed, only by the requester, and " +
       "immutable within the resolution cycle."),
    responses: {
      "200": ok("Updated ticket view with csat set.", supportTicket),
      "400": err("400 INVALID_RATING, VALIDATION (comment), or INVALID_ID."),
      "403": err("403 TENANT_CONTEXT_REQUIRED / PERMISSION_DENIED — tenant gate, or staff/someone other than the requester rating."),
      "404": err("404 NOT_FOUND — unknown, other-tenant, or another requester's ticket."),
      "409": err("409 CSAT_NOT_AVAILABLE (ticket not resolved/closed yet) or CSAT_ALREADY_SUBMITTED (this cycle already rated)."),
      "503": err("503 MODULE_DISABLED — support csat/module kill-switch is off."),
    },
  },

  "GET /api/v1/support/stats": {
    summary: "Support statistics for the bound tenant (staff only)",
    responses: {
      "200": ok(
        "Counts by status/priority, breach and unassigned totals, " +
        "average first-response/resolution minutes (null when no " +
        "data, never a fabricated 0), and the CSAT aggregate.",
        obj(["tenantId", "total", "byStatus", "byPriorityActive",
          "unassignedActive", "breachedActive", "avgFirstResponseMinutes",
          "avgResolutionMinutes", "csat"], {
          tenantId: str(),
          total: int({ minimum: 0 }),
          byStatus: obj(supportStates, {
            new: int({ minimum: 0 }), open: int({ minimum: 0 }),
            pending_customer: int({ minimum: 0 }), on_hold: int({ minimum: 0 }),
            resolved: int({ minimum: 0 }), closed: int({ minimum: 0 }),
          }),
          byPriorityActive: obj(supportPriorities, {
            low: int({ minimum: 0 }), normal: int({ minimum: 0 }),
            high: int({ minimum: 0 }), urgent: int({ minimum: 0 }),
          }),
          unassignedActive: int({ minimum: 0 }),
          breachedActive: int({ minimum: 0 }),
          avgFirstResponseMinutes: { type: ["number", "null"] },
          avgResolutionMinutes: { type: ["number", "null"] },
          csat: supportCsatStats,
        })),
      "403": err("403 TENANT_CONTEXT_REQUIRED / PERMISSION_DENIED — tenant gate, or the caller is not staff."),
    },
  },

});
