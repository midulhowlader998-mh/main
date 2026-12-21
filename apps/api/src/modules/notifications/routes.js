import { NotificationError } from "./errors.js";
import { presentInbox, labelsFor } from "./presentation.js";

/**
 * Notification-owned HTTP route table (steps 71-75). NOT yet
 * mounted by shared wiring — the coordinator either mounts this
 * table or ports the new routes (inbox page cursor, mark-all,
 * open) into comms-wiring + OpenAPI (see design doc). Nothing
 * here claims to be live.
 *
 * Identity comes only from the verified session (ctx.accountId /
 * ctx.tenantId); body fields naming a user, tenant, sender,
 * category, channel or destination are never read. Enqueue is
 * in_app-only here (external destinations are never body-supplied)
 * and tenant_invite stays system-only. `can(accountId, code)`
 * gates enqueue, default deny; `isMember(tenantId, accountId)`
 * bounds the tenant context, default deny (invite-only inbox).
 * `targetExists(action)` resolves a possibly-deleted subject.
 */
const STATUS_BY_CODE = {
  INVALID_REQUEST: 400, INVALID_PREFERENCES: 400, INVALID_CURSOR: 400,
  INVALID_DESTINATION: 400, INVALID_TEMPLATE: 400, INVALID_LOCALE: 400,
  MISSING_TEMPLATE_VAR: 400, TEMPLATE_NOT_FOUND: 400,
  TEMPLATE_NOT_ENQUEUEABLE: 400,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  IDEMPOTENCY_CONFLICT: 409, NOT_CANCELLABLE: 409,
};
const BN_BY_STATUS = {
  400: "তথ্য ঠিকভাবে দেওয়া হয়নি",
  401: "প্রথমে লগইন করতে হবে",
  403: "এই কাজের অনুমতি আপনার নেই",
  404: "খুঁজে পাওয়া যায়নি",
  409: "একই তথ্য আগেই আছে বা অবস্থা বদলে গেছে",
};

export function notificationHttpError(err) {
  if (err instanceof NotificationError) {
    const status = STATUS_BY_CODE[err.code] ?? 400;
    const out = new Error(err.message);
    out.status = status;
    out.code = err.code;
    out.messageBn = BN_BY_STATUS[status] ?? BN_BY_STATUS[400];
    return out;
  }
  return err;
}

const pick = (obj, keys) => {
  const out = {};
  for (const k of keys) if (obj && obj[k] !== undefined) out[k] = obj[k];
  return out;
};

export function createNotificationRoutes(service, {
  can = () => false,
  isMember = () => false,
  targetExists = null,
} = {}) {
  const route = (method, path, permission, handler) => ({
    method, path, permission,
    handler: async (ctx) => {
      try {
        if (!ctx?.accountId) {
          const err = new Error("login required");
          err.status = 401; err.code = "UNAUTHORIZED";
          err.messageBn = BN_BY_STATUS[401];
          throw err;
        }
        return await handler(ctx);
      } catch (err) {
        throw notificationHttpError(err);
      }
    },
  });
  const boundTenant = async (ctx) => {
    if (!ctx.tenantId) return null;
    return (await isMember(ctx.tenantId, ctx.accountId)) ? ctx.tenantId : null;
  };
  const requireMember = async (ctx) => {
    const tenantId = await boundTenant(ctx);
    if (!tenantId) {
      const err = new Error("tenant membership required");
      err.status = 403; err.code = "FORBIDDEN";
      err.messageBn = BN_BY_STATUS[403];
      throw err;
    }
    return tenantId;
  };

  return [
    route("GET", "/api/v1/notifications/inbox", "authenticated",
      async (ctx) => {
        const tenantId = await boundTenant(ctx);
        const page = service.listOwnInboxPage(ctx.accountId, {
          tenantId,
          unreadOnly: ctx.query?.unreadOnly === "true",
          limit: ctx.query?.limit === undefined
            ? 50 : Number(ctx.query.limit),
          cursor: ctx.query?.cursor ?? null,
        });
        const locale = tenantId
          ? service.getPreferences(tenantId, ctx.accountId).locale : "bn";
        return { status: 200, body: {
          ...page, screen: presentInbox(page, locale, {
            targetExists: targetExists
              ? (item) => targetExists(item.action) : null,
          }),
        } };
      }),
    route("POST", "/api/v1/notifications/inbox/read-all", "authenticated",
      async (ctx) => {
        const tenantId = await boundTenant(ctx);
        return { status: 200,
          body: service.markAllOwnRead(ctx.accountId, { tenantId }) };
      }),
    route("POST", "/api/v1/notifications/inbox/:notificationId/read",
      "authenticated", async (ctx) => {
        const tenantId = await boundTenant(ctx);
        const delivery = service.markOwnRead(
          ctx.accountId, ctx.params.notificationId, { tenantId });
        return { status: 200, body: { delivery,
          unreadCount: service.unreadOwnCount(ctx.accountId, { tenantId }) } };
      }),
    route("POST", "/api/v1/notifications/inbox/:notificationId/open",
      "authenticated", async (ctx) => {
        const tenantId = await boundTenant(ctx);
        const opened = service.openOwnNotification(
          ctx.accountId, ctx.params.notificationId,
          { tenantId, targetExists });
        const locale = tenantId
          ? service.getPreferences(tenantId, ctx.accountId).locale : "bn";
        return { status: 200, body: { ...opened,
          targetMissingMessage: opened.targetMissing
            ? labelsFor(locale).targetMissing : null } };
      }),
    route("GET", "/api/v1/notifications/preferences", "authenticated",
      async (ctx) => {
        const tenantId = await requireMember(ctx);
        return { status: 200, body: {
          preferences: service.getPreferences(tenantId, ctx.accountId) } };
      }),
    route("PUT", "/api/v1/notifications/preferences", "authenticated",
      async (ctx) => {
        const tenantId = await requireMember(ctx);
        return { status: 200, body: { preferences: service.setPreferences(
          tenantId, ctx.accountId,
          pick(ctx.body, ["locale", "channels", "categories", "quietHours"])) } };
      }),
    route("POST", "/api/v1/notifications", "tenant.content.moderate",
      async (ctx) => {
        const tenantId = await requireMember(ctx);
        if (!(await can(ctx.accountId, "tenant.content.moderate"))) {
          const err = new Error("permission denied");
          err.status = 403; err.code = "FORBIDDEN";
          err.messageBn = BN_BY_STATUS[403];
          throw err;
        }
        const input = pick(ctx.body, ["userId", "templateId", "vars",
          "locale", "idempotencyKey", "dedupeKey", "priority",
          "scheduledFor", "action"]);
        if (input.templateId === "tenant_invite")
          throw new NotificationError("TEMPLATE_NOT_ENQUEUEABLE",
            "the tenant_invite template is sent by the system");
        if (typeof input.userId !== "string"
            || !(await isMember(tenantId, input.userId))) {
          const err = new Error("target is not a tenant member");
          err.status = 422; err.code = "TARGET_NOT_TENANT_MEMBER";
          err.messageBn = "শুধু এই প্রতিষ্ঠানের সদস্যকেই বিজ্ঞপ্তি পাঠানো যাবে";
          throw err;
        }
        const enqueued = service.enqueue({
          ...input, tenantId, senderId: ctx.accountId,
          channels: ["in_app"], destinations: {},
        });
        await service.processQueue({ limit: 100 });
        const view = service.getNotification(enqueued.notification.id);
        return { status: enqueued.duplicate || enqueued.deduped ? 200 : 201,
          body: { ...view, duplicate: enqueued.duplicate,
            deduped: enqueued.deduped } };
      }),
  ];
}
