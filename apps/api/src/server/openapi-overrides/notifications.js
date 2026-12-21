/**
 * notifications core-route OpenAPI schema overrides (11 operations, steps 71-75 cursor/read-all/open).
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


// ---- notifications (Wave 24) ----------------------------------------------

const notificationCategories = ["security", "transactional", "learning", "social", "marketing"];
const notificationChannels = ["in_app", "email", "sms", "push"];

const notificationPreferences = obj(
  ["locale", "channels", "categories", "quietHours"],
  {
    locale: { type: "string", enum: ["bn", "en"] },
    channels: obj(notificationChannels, {
      in_app: bool(), email: bool(), sms: bool(), push: bool(),
    }),
    categories: obj(notificationCategories, {
      security: bool(), transactional: bool(), learning: bool(),
      social: bool(), marketing: bool(),
    }),
    quietHours: obj(["enabled", "start", "end", "utcOffsetMinutes"], {
      enabled: bool(),
      start: str({ pattern: "^([01]\\d|2[0-3]):[0-5]\\d$", description: "HH:MM 24h local." }),
      end: str({ pattern: "^([01]\\d|2[0-3]):[0-5]\\d$", description: "HH:MM 24h local; must differ from start." }),
      utcOffsetMinutes: int({ minimum: -720, maximum: 840 }),
    }),
  },
);

const notificationAction = {
  type: ["object", "null"],
  properties: {
    type: str(), id: { type: ["string", "null"] }, path: str({
      description: "Internal absolute path only; external or protocol-relative URLs are refused at enqueue (400 ACTION_INVALID).",
    }),
  },
  required: ["type", "id", "path"],
  additionalProperties: false,
};

const notificationInboxItem = obj(
  ["deliveryId", "notificationId", "templateId", "category", "subject",
   "body", "action", "priority", "createdAt", "deliveredAt", "readAt"],
  {
    deliveryId: str(), notificationId: str(), templateId: str(),
    category: { type: "string", enum: notificationCategories },
    subject: str(), body: str(),
    action: notificationAction,
    priority: int(),
    createdAt: dateTime(), deliveredAt: dateTime(),
    readAt: nullableDateTime(),
  },
);

const notificationDelivery = obj(
  ["id", "notificationId", "tenantId", "userId", "channel", "status",
   "reason", "destination", "attempts", "nextAttemptAt", "provider",
   "providerMessageId", "sentAt", "deliveredAt", "readAt", "lastError",
   "createdAt", "updatedAt"],
  {
    id: str(), notificationId: str(), tenantId: str(), userId: str(),
    channel: { type: "string", enum: notificationChannels },
    status: {
      type: "string",
      enum: ["queued", "sending", "sent", "delivered", "bounced",
        "suppressed", "no_provider", "failed", "cancelled"],
      description:
        "External \"delivered\" is set only by a matching provider " +
        "receipt; provider acceptance is \"sent\", nothing more. " +
        "in_app \"delivered\" means the inbox write happened.",
    },
    reason: nullableStr({
      description:
        "e.g. channel_opt_out, category_opt_out, quiet_hours, " +
        "missing_destination, no_provider_configured, " +
        "retry_scheduled, cancelled_by_caller.",
    }),
    destination: nullableStr({
      description: "Recipient userId for in_app; the external address for host enqueues.",
    }),
    attempts: int({ minimum: 0 }),
    nextAttemptAt: dateTime(),
    provider: nullableStr(), providerMessageId: nullableStr(),
    sentAt: nullableDateTime(), deliveredAt: nullableDateTime(),
    readAt: nullableDateTime(), lastError: nullableStr(),
    createdAt: dateTime(), updatedAt: dateTime(),
  },
);

const notificationRecord = obj(
  ["id", "tenantId", "userId", "senderId", "templateId", "category",
   "locale", "vars", "rendered", "idempotencyKey", "dedupeKey",
   "priority", "action", "createdAt"],
  {
    id: str(), tenantId: str(), userId: str(),
    senderId: nullableStr({ description: "Session account, forced server-side on HTTP enqueue." }),
    templateId: str(),
    category: { type: "string", enum: notificationCategories },
    locale: { type: "string", enum: ["bn", "en"] },
    vars: {
      type: "object",
      additionalProperties: { type: ["string", "number", "boolean"] },
    },
    rendered: obj(
      ["templateId", "category", "locale", "subject", "body", "bodyHtml",
       "sms", "pushTitle", "pushBody"],
      {
        templateId: str(),
        category: { type: "string", enum: notificationCategories },
        locale: { type: "string", enum: ["bn", "en"] },
        subject: str(), body: str(), bodyHtml: str(),
        sms: str(), pushTitle: str(), pushBody: str(),
      },
    ),
    idempotencyKey: nullableStr(),
    dedupeKey: nullableStr(),
    priority: int({ description: "Higher is processed first." }),
    action: notificationAction,
    createdAt: dateTime(),
  },
);

const notificationView = obj(["notification", "deliveries"], {
  notification: notificationRecord,
  deliveries: { type: "array", items: notificationDelivery },
});

export const NOTIFICATIONS_OVERRIDES = Object.freeze({
  // ---- notifications core (Wave 24) ---------------------------------------
  // Self-service routes are tenant-bound to the session user; enqueue
  // is in_app only over HTTP (external destinations never come from a
  // request body) and category is never body-supplied.
  "GET /api/v1/notifications/inbox": {
    summary: "The caller's delivered in-app inbox in the bound tenant (cursor paginated)",
    parameters: [
      queryParam("unreadOnly", { type: "string", enum: ["true", "false"] },
        "Only the literal \"true\" filters to unread; every other value is off."),
      queryParam("limit", { type: "string" },
        "Strict integer 1-100, default 50. Anything else is 400 INVALID_REQUEST (steps 71-75: no silent clamp)."),
      queryParam("cursor", { type: "string" },
        "Opaque cursor from a previous nextCursor; malformed or foreign cursors are 400 CURSOR_INVALID."),
      queryParam("locale", { type: "string", enum: ["bn", "en"] },
        "Screen-string locale; default bn."),
    ],
    responses: {
      "200": ok("Newest first page with totals, next cursor, bn/en screen strings and the honest push state (no_provider until a push provider is configured and proven).", obj(
        ["items", "total", "unreadCount", "nextCursor", "screen", "push"], {
          items: { type: "array", items: notificationInboxItem },
          total: int({ minimum: 0 }),
          unreadCount: int({ minimum: 0 }),
          nextCursor: { type: ["string", "null"] },
          screen: { type: "object" },
          push: obj(["status", "label"], {
            status: { type: "string", enum: ["no_provider", "configured"] },
            label: str(),
          }),
        })),
      "400": err("400 INVALID_REQUEST / INVALID_CURSOR — strict pagination inputs."),
      "403": err("403 TENANT_CONTEXT_REQUIRED / PERMISSION_DENIED — tenant gate."),
    },
  },

  "POST /api/v1/notifications/inbox/read-all": {
    summary: "Mark all of the caller's unread inbox notifications read",
    requestBody: jsonBody({ type: "object", properties: {} },
      "No body fields are read; tenant and user come from the session. Idempotent: a second call marks 0."),
    responses: {
      "200": ok("How many were marked and the remaining unread count.", obj(
        ["marked", "unreadCount"], {
          marked: int({ minimum: 0 }),
          unreadCount: int({ minimum: 0 }),
        })),
      "403": err("403 TENANT_CONTEXT_REQUIRED / PERMISSION_DENIED — tenant gate."),
    },
  },

  "POST /api/v1/notifications/inbox/:notificationId/open": {
    summary: "Open one inbox notification: marks read, returns its internal action",
    requestBody: jsonBody({ type: "object", properties: {} },
      "No body fields are read. When the host target check finds the target deleted, action is null and targetMissing is true — the client shows an honest missing state, never a dead link."),
    responses: {
      "200": ok("The opened item, target state and new unread count.", obj(
        ["item", "targetMissing", "targetChecked", "unreadCount"], {
          item: notificationInboxItem,
          targetMissing: bool(),
          targetChecked: bool({
            description: "False when no host target-existence checker is wired; the action is then returned unchecked, never claimed verified.",
          }),
          unreadCount: int({ minimum: 0 }),
        })),
      "403": err("403 TENANT_CONTEXT_REQUIRED / PERMISSION_DENIED — tenant gate."),
      "404": err("404 NOT_FOUND — no delivered in-app notification with this id for the caller."),
    },
  },

  "POST /api/v1/notifications/inbox/:notificationId/read": {
    summary: "Mark one of the caller's inbox notifications read",
    requestBody: jsonBody({ type: "object", properties: {} },
      "No body fields are read; tenant and user come from the session."),
    responses: {
      "200": ok("The delivery with readAt set (re-marking keeps the first readAt), plus the new unread count.", obj(
        ["delivery", "unreadCount"], {
          delivery: notificationDelivery,
          unreadCount: int({ minimum: 0 }),
        })),
      "403": err("403 TENANT_CONTEXT_REQUIRED / PERMISSION_DENIED — tenant gate."),
      "404": err("404 NOT_FOUND — no delivered in-app notification with this id for the caller (unknown, other tenant/user, or not delivered)."),
    },
  },

  "GET /api/v1/notifications/preferences": {
    summary: "The caller's notification preferences (defaults if never set)",
    responses: {
      "200": ok("Effective preferences in the bound tenant.", obj(["preferences"], {
        preferences: notificationPreferences,
      })),
      "403": err("403 TENANT_CONTEXT_REQUIRED / PERMISSION_DENIED — tenant gate."),
    },
  },

  "PUT /api/v1/notifications/preferences": {
    summary: "Merge-update the caller's notification preferences",
    requestBody: jsonBody({
      type: "object",
      properties: {
        locale: { type: "string", enum: ["bn", "en"] },
        channels: {
          type: "object",
          properties: {
            in_app: bool(), email: bool(), sms: bool(), push: bool(),
          },
          additionalProperties: false,
          description: "Partial: only the named channels change. Unknown keys or non-boolean values are 400 INVALID_PREFERENCES.",
        },
        categories: {
          type: "object",
          properties: {
            security: bool(), transactional: bool(), learning: bool(),
            social: bool(), marketing: bool(),
          },
          additionalProperties: false,
          description:
            "Partial: only the named categories change. Unknown keys " +
            "or non-boolean values are 400. Note: \"security\" is " +
            "critical and bypasses opt-out/quiet hours at send time " +
            "regardless of this flag.",
        },
        quietHours: {
          type: "object",
          properties: {
            enabled: bool(),
            start: str({ pattern: "^([01]\\d|2[0-3]):[0-5]\\d$" }),
            end: str({ pattern: "^([01]\\d|2[0-3]):[0-5]\\d$" }),
            utcOffsetMinutes: int({ minimum: -720, maximum: 840 }),
          },
          description:
            "Partial merge over the current quiet hours; the merged " +
            "start/end must differ (use enabled: false for none). " +
            "Send an object with only the fields shown: unknown " +
            "keys are merged and stored as sent, not rejected.",
        },
      },
    }, "Only locale/channels/categories/quietHours are read; absent " +
       "fields keep their current values, so an empty object is a no-op."),
    responses: {
      "200": ok("The full effective preferences after the merge.", obj(["preferences"], {
        preferences: notificationPreferences,
      })),
      "400": err("400 INVALID_PREFERENCES — locale outside bn/en, unknown channel/category key, non-boolean flag, quiet-hours time not HH:MM, start equal to end, or utcOffsetMinutes outside [-720, 840]."),
      "403": err("403 TENANT_CONTEXT_REQUIRED / PERMISSION_DENIED — tenant gate."),
    },
  },

  "POST /api/v1/notifications": {
    summary: "Enqueue an in-app notification to a tenant member (moderator+)",
    requestBody: jsonBody({
      type: "object",
      required: ["userId", "templateId"],
      properties: {
        userId: str({
          description:
            "Recipient; must be a current member of the bound tenant " +
            "or 422 TARGET_NOT_TENANT_MEMBER. A non-string value " +
            "answers the same 422.",
        }),
        templateId: str({
          description:
            "Registered template id (defaults include welcome, " +
            "otp_code, password_reset, payment_receipt, " +
            "learning_reminder). Unknown is 404 TEMPLATE_NOT_FOUND; " +
            "missing/empty is 400 INVALID_REQUEST.",
        }),
        vars: {
          type: "object",
          additionalProperties: { type: ["string", "number", "boolean"] },
          description:
            "Template variables; every placeholder the template " +
            "needs must be present or 400 MISSING_TEMPLATE_VAR. " +
            "Absent means {}. A non-object, array, or non-scalar " +
            "value is 400 INVALID_REQUEST.",
        },
        locale: {
          type: ["string", "null"], enum: ["bn", "en", null],
          description:
            "Absent or null uses the recipient's preference locale; " +
            "any other value outside bn/en is 400 INVALID_LOCALE.",
        },
        idempotencyKey: {
          type: ["string", "null"],
          description:
            "Optional; absent, null or \"\" means none. Scoped to " +
            "tenant + sender: same key + same payload replays the " +
            "original with 200, same key + different payload is " +
            "409 IDEMPOTENCY_CONFLICT.",
        },
        dedupeKey: {
          type: ["string", "null"],
          description:
            "Optional; absent, null or \"\" means none. Same key " +
            "from the same sender inside the dedupe window " +
            "(default 10 minutes) returns the original with 200 " +
            "instead of sending again.",
        },
        priority: int({
          description:
            "Optional queue priority, higher first; default 0 when " +
            "absent. A non-integer (including null) is 400 INVALID_REQUEST.",
        }),
        action: {
          type: ["object", "null"],
          properties: {
            type: str(), id: { type: ["string", "null"] },
            path: str({
              description: "Internal absolute path only (starts with /, no //, no backslash, no scheme); anything else is 400 ACTION_INVALID.",
            }),
          },
          required: ["type", "path"],
          additionalProperties: false,
          description: "Optional deep-link action stored with the notification and returned by inbox/open.",
        },
        scheduledFor: {
          type: ["string", "null"], format: "date-time",
          description:
            "Optional earliest delivery time; absent/null means now. " +
            "Parsed with Date(): an unparseable value is 400 " +
            "INVALID_REQUEST. Quiet hours may defer further.",
        },
      },
    }, "Only the fields shown are read. Channel is forced to in_app " +
       "and category comes from the template — body channels/" +
       "destinations/category/tenant/sender claims are ignored. One " +
       "queue-processing step runs before answering, so the delivery " +
       "state returned is real: delivered only after the inbox " +
       "write, otherwise queued/suppressed with its reason."),
    responses: {
      "201": ok("Enqueued (and processed once) notification with its delivery.", obj(
        ["notification", "deliveries", "duplicate", "deduped"], {
          notification: notificationRecord,
          deliveries: { type: "array", items: notificationDelivery },
          duplicate: { const: false }, deduped: { const: false },
        })),
      "200": ok(
        "Replay: duplicate: true (idempotency) or deduped: true " +
        "(dedupe window) — only the flag that fired is present. " +
        "The original notification/deliveries are returned; nothing " +
        "new was sent.",
        obj(["notification", "deliveries"], {
          notification: notificationRecord,
          deliveries: { type: "array", items: notificationDelivery },
          duplicate: bool(), deduped: bool(),
        })),
      "400": err("400 INVALID_REQUEST (missing templateId, vars shape, non-integer priority, unparseable scheduledFor), INVALID_LOCALE, MISSING_TEMPLATE_VAR, or ACTION_INVALID (non-internal action path)."),
      "403": err("403 TENANT_CONTEXT_REQUIRED / PERMISSION_DENIED — tenant gate (the tenant.content.moderate grant is checked by the router)."),
      "404": err("404 TEMPLATE_NOT_FOUND — unknown templateId."),
      "409": err("409 IDEMPOTENCY_CONFLICT — idempotencyKey already used with a different payload."),
      "422": err("422 TARGET_NOT_TENANT_MEMBER — userId is not a current member of the bound tenant."),
    },
  },

  "GET /api/v1/notifications/stats": {
    summary: "Platform-wide notification/delivery counts (ops)",
    responses: {
      "200": ok("Store totals; byStatus counts deliveries per status (only statuses present appear).", obj(["stats"], {
        stats: obj(["notifications", "deliveries", "attempts", "byStatus"], {
          notifications: int({ minimum: 0 }),
          deliveries: int({ minimum: 0 }),
          attempts: int({ minimum: 0 }),
          byStatus: countMap(),
        }),
      })),
    },
  },

  "POST /api/v1/notifications/process-queue": {
    summary: "Process due queued deliveries once (ops)",
    requestBody: jsonBody({
      type: "object",
      properties: {
        limit: {
          type: "number",
          description:
            "Optional batch cap, read with Number(), floored, " +
            "default 100, clamped to 1-1000; a non-numeric value " +
            "falls back to 100. Never an error.",
        },
      },
    }, "Only limit is read. Kill-switched channels are skipped and " +
       "counted, quiet-hours deliveries deferred and counted; " +
       "nothing is fake-sent."),
    responses: {
      "200": ok("What this run actually did.", obj(["summary"], {
        summary: obj(
          ["considered", "sent", "delivered", "failed", "retried",
           "noProvider", "skippedKillSwitch", "deferredQuietHours", "suppressed"],
          {
            considered: int({ minimum: 0 }),
            sent: int({ minimum: 0, description: "Accepted by an external provider; not delivered." }),
            delivered: int({ minimum: 0, description: "In-app inbox writes completed." }),
            failed: int({ minimum: 0 }),
            retried: int({ minimum: 0 }),
            noProvider: int({ minimum: 0, description: "External channel with no provider configured; NOT sent." }),
            skippedKillSwitch: int({ minimum: 0 }),
            deferredQuietHours: int({ minimum: 0 }),
            suppressed: int({ minimum: 0, description: "Opted out between enqueue and dispatch; not sent." }),
          }),
      })),
    },
  },

  "GET /api/v1/notifications/:id": {
    summary: "Get one notification with its deliveries (moderator+, own tenant)",
    responses: {
      "200": ok("The notification record and every delivery row.", notificationView),
      "403": err("403 TENANT_CONTEXT_REQUIRED / PERMISSION_DENIED — tenant gate."),
      "404": err("404 NOT_FOUND — unknown id, or a notification from another tenant (indistinguishable)."),
    },
  },

  "POST /api/v1/notifications/:id/cancel": {
    summary: "Cancel queued deliveries of a notification (moderator+, own tenant)",
    requestBody: jsonBody({ type: "object", properties: {} },
      "No body fields are read."),
    responses: {
      "200": ok("The view after cancelling, with how many deliveries were cancelled.", obj(
        ["notification", "deliveries", "cancelled"], {
          notification: notificationRecord,
          deliveries: { type: "array", items: notificationDelivery },
          cancelled: int({ minimum: 1 }),
        })),
      "403": err("403 TENANT_CONTEXT_REQUIRED / PERMISSION_DENIED — tenant gate."),
      "404": err("404 NOT_FOUND — unknown id, or another tenant's notification."),
      "409": err("409 NOT_CANCELLABLE — no queued/no_provider delivery remains (already delivered/suppressed/failed/cancelled)."),
    },
  },

});
