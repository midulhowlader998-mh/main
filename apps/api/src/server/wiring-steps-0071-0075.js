/**
 * Steps 71-75 — notifications shared-wiring follow-up.
 *
 * The notifications module passed QA/Security at module level
 * (docs/qa/steps-0071-0075-qa.md,
 * docs/security/steps-0071-0075-security.md; design:
 * docs/architecture/steps-0071-0075-notifications-design.md,
 * "Coordinator-এর অনুসরণীয়" item 1). What remained was the shared
 * wiring: comms-wiring.js already mounts inbox/preferences/read,
 * but its inbox clamps limit silently and has no cursor page,
 * no mark-all and no open/target-exists path, so the module's
 * listOwnInboxPage / markAllOwnRead / openOwnNotification were
 * unreachable over HTTP. This module is that wiring, as a drop-in
 * route table plus small helpers; it does not edit comms-wiring.js
 * itself — the coordinator mounts it there.
 *
 * Routes (all under /api/v1/notifications, all "authenticated"):
 *  - GET  /inbox                          REPLACEMENT (see below)
 *  - POST /inbox/read-all                 NEW
 *  - POST /inbox/:notificationId/open     NEW
 *
 * OLD ROUTES THE COORDINATOR MUST CHANGE in comms-wiring.js:
 *  1. REPLACE the existing `GET /api/v1/notifications/inbox`
 *     entry with this table's GET /inbox — do not append beside
 *     it (the registry rejects duplicate method+path atomically).
 *     Behaviour change to record in OpenAPI
 *     (openapi-overrides/notifications.js, same key): limit is no
 *     longer floored/clamped with a silent 50 fallback; it must be
 *     an integer 1-100 or the answer is 400 INVALID_REQUEST, and
 *     ?cursor= (opaque, from a previous page's nextCursor) plus
 *     ?locale=bn|en are now read. The 200 body keeps items +
 *     unreadCount and adds total, nextCursor, screen (the
 *     presentation.js labels/badge/empty-state) and push (below).
 *  2. ADD "POST /api/v1/notifications/inbox/read-all" and
 *     "POST /api/v1/notifications/inbox/:notificationId/open" to
 *     NOTIFICATION_ROUTE_PERMISSIONS ("authenticated") and to
 *     OpenAPI. read-all cannot collide with the existing
 *     /inbox/:notificationId/read (different segment count).
 *  3. In the existing POST /api/v1/notifications enqueue handler,
 *     add "action" to the pick() allowlist — without it no HTTP
 *     enqueue can ever set an action and /open always answers
 *     action:null. The service validates it (internal path only:
 *     no scheme, no //host, no backslash/space), so forwarding the
 *     raw value is safe; category/channel/destination stay
 *     unpicked exactly as today. OpenAPI enqueue body gains the
 *     optional action {type, id?, path} in the same edit.
 *  4. Nothing else moves: preferences GET/PUT, inbox read,
 *     stats, process-queue, GET /:id and cancel stay as they are.
 *     (Design-doc open decision, not done here: whether the
 *     process-queue summary gains a `suppressed` count — today it
 *     is visible only via stats().byStatus.suppressed.)
 *  Mounting: build with the SAME service instance comms-wiring
 *  already created and the tenant service already in scope there:
 *    const inbox = createNotificationInboxWiring({
 *      notifications, tenant, targetExists });
 *  then splice inbox.routes into the notifications registerModule
 *  call per 1-2 above. targetExists(action, ctx) is the host's
 *  existence check for a notification's subject (sync or async);
 *  without it, actions are returned as stored and targetMissing
 *  is honestly false-with-no-check (targetChecked:false), never
 *  a guessed deletion.
 *
 * Identity and tenant come only from the verified session
 * (ctx.accountId / ctx.tenantId); body/query fields naming a
 * user, tenant, sender, category or channel are never read. The
 * bound tenant is honoured only while the caller is a current
 * member (tenant.membershipRole / deps.membershipRole /
 * deps.isMember, re-read per request, exactly like comms-wiring's
 * boundTenantId); with no tenant context, a stale context, or no
 * membership source injected at all, the inbox is invite-only
 * (the caller's own tenant_invite items) — fail closed, never
 * another tenant's items. Another user's or another tenant's
 * notification id answers 404 NOT_FOUND, indistinguishable from
 * missing, on open (and read-all only ever touches the caller's
 * own visible items).
 *
 * Push honesty: no FCM/APNs provider is configured today, so the
 * inbox body carries push:{status:"no_provider", configured:false,
 * message:{bn,en}} — the presentation.js wording, never "sent".
 * The status is read from the live service
 * (service.providers.push.configured) unless the coordinator
 * passes pushConfigured/pushProvider (e.g. when a write-through
 * wrapper hides .providers); unknown means no_provider, the safe
 * direction — this wiring never claims a push was sent.
 */
import { HttpError } from "./errors.js";
import {
  presentInbox, labelsFor,
} from "../modules/notifications/presentation.js";

const NB = "/api/v1/notifications";
const AUTH = "authenticated";

const STATUS_BY_CODE = {
  INVALID_REQUEST: 400, INVALID_PREFERENCES: 400, INVALID_CURSOR: 400,
  INVALID_DESTINATION: 400, INVALID_TEMPLATE: 400, INVALID_LOCALE: 400,
  MISSING_TEMPLATE_VAR: 400, TEMPLATE_NOT_ENQUEUEABLE: 400,
  FORBIDDEN: 403,
  NOT_FOUND: 404, TEMPLATE_NOT_FOUND: 404,
  CONFLICT: 409, IDEMPOTENCY_CONFLICT: 409, NOT_CANCELLABLE: 409,
  NO_PROVIDER: 503,
};
const BN_BY_STATUS = {
  400: "তথ্য ঠিকভাবে দেওয়া হয়নি",
  401: "প্রথমে লগইন করতে হবে",
  403: "এই কাজের অনুমতি আপনার নেই",
  404: "খুঁজে পাওয়া যায়নি",
  409: "একই তথ্য আগেই আছে বা অবস্থা বদলে গেছে",
  503: "এই সেবা সাময়িকভাবে বন্ধ আছে",
};

/** Translate a notifications module error (code only) into HttpError. */
export function notificationWiringHttpError(err) {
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

/**
 * Honest push state for a screen. `configured` is true only when
 * a provider adapter with a real transport is known to exist;
 * anything else is no_provider with the BN/EN not-sent wording.
 */
export function pushStatus(configured) {
  if (configured === true)
    return { channel: "push", status: "configured", configured: true,
      message: null };
  return {
    channel: "push", status: "no_provider", configured: false,
    message: {
      bn: labelsFor("bn").pushNoProvider,
      en: labelsFor("en").pushNoProvider,
    },
  };
}

/**
 * Build the steps 71-75 notification inbox wiring over the
 * EXISTING service instance from comms-wiring
 * (deps.notifications or deps.service).
 * deps: { notifications|service, tenant?, membershipRole?,
 *         isMember?, targetExists?, pushConfigured?, pushProvider? }
 * Returns { routes, boundTenantId, pushStatus } — routes is the
 * drop-in table; the helpers let the coordinator instead patch
 * the existing inbox handler in place with the same derivations.
 */
export function createNotificationInboxWiring(deps = {}) {
  const service = deps.notifications ?? deps.service;
  for (const method of ["listOwnInboxPage", "markAllOwnRead",
    "openOwnNotification", "getPreferences"]) {
    if (!service || typeof service[method] !== "function")
      throw new TypeError(
        `createNotificationInboxWiring needs the existing notifications service (missing ${method})`);
  }
  const targetExists = typeof deps.targetExists === "function"
    ? deps.targetExists : null;

  const membershipRole = typeof deps.membershipRole === "function"
    ? deps.membershipRole
    : deps.tenant && typeof deps.tenant.membershipRole === "function"
      ? (tenantId, accountId) => deps.tenant.membershipRole(tenantId, accountId)
      : typeof deps.isMember === "function"
        ? async (tenantId, accountId) =>
            (await deps.isMember(tenantId, accountId)) ? "member" : null
        : null;

  // Session tenant honoured only for a current member; otherwise
  // null = invite-only inbox. No membership source = fail closed.
  const boundTenantId = async (ctx) => {
    if (!ctx?.tenantId || !ctx?.accountId || !membershipRole) return null;
    const role = await membershipRole(ctx.tenantId, ctx.accountId);
    return role ? ctx.tenantId : null;
  };

  const currentPushStatus = () => {
    if (typeof deps.pushConfigured === "boolean")
      return pushStatus(deps.pushConfigured);
    if (deps.pushProvider)
      return pushStatus(deps.pushProvider.configured === true);
    return pushStatus(service.providers?.push?.configured === true);
  };

  const localeFor = (ctx, tenantId) => {
    const asked = ctx.query?.locale;
    if (asked !== undefined) {
      if (!["bn", "en"].includes(asked))
        throw bad("INVALID_QUERY", "locale must be bn or en");
      return asked;
    }
    return tenantId
      ? service.getPreferences(tenantId, ctx.accountId).locale : "bn";
  };

  // Resolve action existence for a page of items. Returns a Map
  // notificationId -> true/false, or null when no checker is
  // injected (unchecked, not "missing"). A checker that throws
  // leaves that item unchecked: the stored internal path is kept
  // and the failure is flagged, never dressed up as a deletion.
  const resolveTargets = async (items, ctx) => {
    if (!targetExists) return { exists: null, failed: new Set() };
    const exists = new Map();
    const failed = new Set();
    await Promise.all(items.filter((i) => i.action).map(async (item) => {
      try {
        exists.set(item.notificationId,
          (await targetExists(item.action, ctx)) !== false);
      } catch {
        failed.add(item.notificationId);
      }
    }));
    return { exists, failed };
  };

  const wrap = (status, fn) => async (ctx) => {
    try {
      if (!ctx?.accountId)
        throw new HttpError(401, "UNAUTHENTICATED",
          "authentication required", BN_BY_STATUS[401]);
      return { status, body: await fn(ctx) };
    } catch (err) { throw notificationWiringHttpError(err); }
  };
  const route = (method, path, permission, status, fn) =>
    ({ method, path, permission, handler: wrap(status, fn) });

  const routes = [
    // REPLACEMENT for the existing GET /inbox: cursor page from
    // the same source as the unread count (they cannot disagree),
    // screen presentation, and the honest push state. Query
    // userId/tenantId spoofs are never read.
    route("GET", `${NB}/inbox`, AUTH, 200, async (ctx) => {
      const tenantId = await boundTenantId(ctx);
      const page = service.listOwnInboxPage(ctx.accountId, {
        tenantId,
        unreadOnly: ctx.query?.unreadOnly === "true",
        limit: ctx.query?.limit === undefined
          ? 50 : Number(ctx.query.limit),
        cursor: ctx.query?.cursor ?? null,
      });
      const locale = localeFor(ctx, tenantId);
      const { exists, failed } = await resolveTargets(page.items, ctx);
      const screen = presentInbox(page, locale, {
        targetExists: exists
          ? (item) => exists.get(item.notificationId) !== false : null,
      });
      for (const item of screen.items)
        if (failed.has(item.notificationId)) item.targetCheckFailed = true;
      const { items, ...screenMeta } = screen;
      return {
        items,
        // total = whole inbox on every page; remaining = after cursor.
        total: page.total,
        remaining: page.remaining,
        unreadCount: page.unreadCount,
        nextCursor: page.nextCursor,
        screen: screenMeta,
        push: currentPushStatus(),
      };
    }),
    // NEW: mark every visible own item read. Idempotent — a
    // second call marks 0 and the count stays 0. Body fields
    // (userId/tenantId/…) are never read.
    route("POST", `${NB}/inbox/read-all`, AUTH, 200, async (ctx) => {
      const tenantId = await boundTenantId(ctx);
      const result = await service.markAllOwnRead(ctx.accountId, { tenantId });
      return { ...result, push: currentPushStatus() };
    }),
    // NEW: open one own notification — marks it read and resolves
    // its action. A deleted subject answers action:null +
    // targetMissing:true with the honest BN/EN message, never a
    // dead link and never an error hiding the notification.
    // Another user's / another tenant's id is 404.
    route("POST", `${NB}/inbox/:notificationId/open`, AUTH, 200,
      async (ctx) => {
        const tenantId = await boundTenantId(ctx);
        // Existence is resolved here (sync or async checker)
        // rather than inside the service, whose targetExists
        // contract is synchronous; the service still owns the
        // ownership/tenant 404 and the read marking.
        const opened = await service.openOwnNotification(
          ctx.accountId, ctx.params.notificationId, { tenantId });
        const locale = localeFor(ctx, tenantId);
        const { exists, failed } =
          await resolveTargets([opened.item], ctx);
        const missing = Boolean(opened.item.action) && exists !== null
          && exists.get(opened.item.notificationId) === false;
        return {
          item: { ...opened.item,
            action: missing ? null : opened.item.action },
          targetMissing: missing,
          targetChecked: exists !== null && Boolean(opened.item.action)
            && !failed.has(opened.item.notificationId),
          ...(failed.has(opened.item.notificationId)
            ? { targetCheckFailed: true } : {}),
          targetMissingMessage: missing
            ? labelsFor(locale).targetMissing : null,
          unreadCount: opened.unreadCount,
          push: currentPushStatus(),
        };
      }),
  ];

  return { routes, boundTenantId, pushStatus: currentPushStatus };
}
