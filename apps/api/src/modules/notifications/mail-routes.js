import { NotificationError } from "./errors.js";
import {
  MAIL_STATUSES, presentMailDelivery, presentProviderState,
  summarizeMailOutbox, emptyOutboxMessage, recoverStuckSending,
} from "./mail-status.js";

/**
 * Mail-owned HTTP route table (steps 76-80). NOT mounted by shared
 * wiring yet — the coordinator mounts this table (and OpenAPI);
 * nothing here claims to be live.
 *
 * Authorization is re-derived per request from the verified session
 * (ctx.accountId / ctx.tenantId) via the injected can(accountId,
 * code), default deny:
 *  - platform.system.configure -> all tenants (optional ?tenantId
 *    filter), plus requeue/recover actions.
 *  - tenant.content.moderate + bound tenant -> that tenant only.
 *  - anyone else -> 403; no session -> 401.
 * Another tenant's delivery is 404, indistinguishable from missing.
 * Body/query can never widen scope: ?tenantId is a filter inside
 * platform scope and is ignored in tenant scope.
 *
 * Responses are the redacted read model from mail-status.js: no
 * subject/body/vars, masked recipient and provider message id, no
 * raw provider error text, no config secrets.
 */

const STATUS_BY_CODE = {
  INVALID_REQUEST: 400, INVALID_LOCALE: 400, INVALID_DESTINATION: 400,
  FORBIDDEN: 403, NOT_FOUND: 404, NOT_CANCELLABLE: 422,
  NO_PROVIDER: 503, MAIL_CONFIG_INVALID: 503,
};
const BN_BY_STATUS = {
  400: "তথ্য ঠিকভাবে দেওয়া হয়নি",
  401: "প্রথমে লগইন করতে হবে",
  403: "এই কাজের অনুমতি আপনার নেই",
  404: "খুঁজে পাওয়া যায়নি",
  422: "বর্তমান অবস্থায় এই কাজ করা যাবে না",
  503: "মেইল সরবরাহকারী যুক্ত নেই; মেইল পাঠানো হয়নি",
};

export function mailHttpError(err) {
  if (err instanceof NotificationError) {
    const status = err.status ?? STATUS_BY_CODE[err.code] ?? 400;
    const out = new Error(err.message);
    out.status = status;
    out.code = err.code;
    out.messageBn = err.messageBn ?? BN_BY_STATUS[status] ?? BN_BY_STATUS[400];
    return out;
  }
  return err;
}

const PLATFORM = "platform.system.configure";
const TENANT_ADMIN = "tenant.content.moderate";

export function createMailRoutes(service, {
  can = () => false,
  describeProvider = null,   // () -> describeMailConfig() output (redacted)
  providerProof = null,      // () -> { at, evidence } | null, real evidence only
  clock = () => new Date(),
} = {}) {
  const wrap = (status, fn) => async (ctx) => {
    try { return { status, body: await fn(ctx) }; }
    catch (err) { throw mailHttpError(err); }
  };
  const fail = (code, message, status) => {
    const err = new NotificationError(code, message);
    if (status) err.status = status;
    throw err;
  };

  /** -> { scope: "platform"|"tenant", tenantId: string|null } */
  function scopeOf(ctx) {
    if (!ctx?.accountId) fail("FORBIDDEN", "login required", 401);
    if (can(ctx.accountId, PLATFORM) === true)
      return { scope: "platform", tenantId: null };
    if (ctx.tenantId && can(ctx.accountId, TENANT_ADMIN) === true)
      return { scope: "tenant", tenantId: ctx.tenantId };
    fail("FORBIDDEN", "mail outbox access denied");
  }

  const emailDeliveries = () =>
    [...service.store.deliveries.values()].filter((d) => d.channel === "email");

  function scopedDeliveries(ctx) {
    const { scope, tenantId } = scopeOf(ctx);
    let rows = emailDeliveries();
    if (scope === "tenant") rows = rows.filter((d) => d.tenantId === tenantId);
    else if (typeof ctx.query?.tenantId === "string" && ctx.query.tenantId)
      rows = rows.filter((d) => d.tenantId === ctx.query.tenantId);
    return { scope, rows };
  }

  function providerState(locale) {
    return presentProviderState({
      describe: describeProvider ? describeProvider() : null,
      providerConfigured: service.providers?.email?.configured === true,
      killSwitch: typeof service.isKilled === "function"
        ? service.isKilled("email") : false,
      proof: providerProof ? providerProof() : null,
    }, { locale });
  }

  const localeOf = (ctx) => {
    const locale = ctx.query?.locale ?? "bn";
    if (!["bn", "en"].includes(locale))
      fail("INVALID_LOCALE", "locale must be bn or en");
    return locale;
  };

  function pageOf(ctx) {
    const rawLimit = ctx.query?.limit;
    const rawOffset = ctx.query?.offset;
    const limit = rawLimit === undefined ? 50 : Number(rawLimit);
    const offset = rawOffset === undefined ? 0 : Number(rawOffset);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100)
      fail("INVALID_REQUEST", "limit must be an integer 1-100");
    if (!Number.isInteger(offset) || offset < 0)
      fail("INVALID_REQUEST", "offset must be an integer >= 0");
    return { limit, offset };
  }

  const present = (d, locale) => presentMailDelivery(
    d, service.store.notifications.get(d.notificationId) ?? null, { locale });

  return [
    { method: "GET", path: "/api/v1/mail/status", permission: PLATFORM,
      handler: wrap(200, (ctx) => {
        const locale = localeOf(ctx);
        const { scope, rows } = scopedDeliveries(ctx);
        return {
          scope, locale,
          provider: providerState(locale),
          summary: summarizeMailOutbox(rows, { now: clock() }),
        };
      }) },

    { method: "GET", path: "/api/v1/mail/outbox", permission: PLATFORM,
      handler: wrap(200, (ctx) => {
        const locale = localeOf(ctx);
        const { limit, offset } = pageOf(ctx);
        const status = ctx.query?.status;
        if (status !== undefined && !MAIL_STATUSES.includes(status))
          fail("INVALID_REQUEST", `unknown mail status: ${status}`);
        const templateId = ctx.query?.templateId;
        const { scope, rows } = scopedDeliveries(ctx);
        const summary = summarizeMailOutbox(rows, { now: clock() });
        const filtered = rows
          .filter((d) => !status || d.status === status)
          .filter((d) => !templateId
            || service.store.notifications.get(d.notificationId)?.templateId === templateId)
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt)
            || b.id.localeCompare(a.id));
        const items = filtered.slice(offset, offset + limit)
          .map((d) => present(d, locale));
        return {
          scope, locale, provider: providerState(locale), summary,
          total: filtered.length, limit, offset, items,
          emptyMessage: filtered.length === 0 ? emptyOutboxMessage(locale) : null,
        };
      }) },

    { method: "GET", path: "/api/v1/mail/outbox/:deliveryId", permission: PLATFORM,
      handler: wrap(200, (ctx) => {
        const locale = localeOf(ctx);
        const { rows } = scopedDeliveries(ctx);
        const delivery = rows.find((d) => d.id === ctx.params?.deliveryId);
        if (!delivery) fail("NOT_FOUND", "mail delivery not found");
        return { locale, mail: present(delivery, locale) };
      }) },

    { method: "POST", path: "/api/v1/mail/requeue-no-provider", permission: PLATFORM,
      handler: wrap(200, async (ctx) => {
        if (!ctx?.accountId) fail("FORBIDDEN", "login required", 401);
        if (can(ctx.accountId, PLATFORM) !== true)
          fail("FORBIDDEN", "platform permission required");
        if (service.providers?.email?.configured !== true)
          fail("NO_PROVIDER",
            "no mail provider is configured; mail was NOT sent and stays in no_provider");
        const requeued = await service.requeueNoProvider({ channel: "email" });
        // Count only: requeueing is not sending.
        return { requeued, sent: 0,
          note: "requeued mail is queued, not sent" };
      }) },

    { method: "POST", path: "/api/v1/mail/recover-stuck", permission: PLATFORM,
      handler: wrap(200, (ctx) => {
        if (!ctx?.accountId) fail("FORBIDDEN", "login required", 401);
        if (can(ctx.accountId, PLATFORM) !== true)
          fail("FORBIDDEN", "platform permission required");
        const olderThanMs = ctx.body?.olderThanMs ?? 15 * 60 * 1000;
        const recovered = recoverStuckSending(emailDeliveries(),
          { olderThanMs, now: clock() });
        return { recovered, sent: 0,
          note: "recovered mail is queued again, not sent" };
      }) },
  ];
}
