/**
 * Steps 121-125 — refund shared wiring (coordinator merge).
 * Spec paths translate to /api/v1: POST /api/v1/billing/invoices/:id/refunds
 * (tenant.billing.write), GET /api/v1/billing/refunds (tenant.billing.read;
 * the legacy POST /api/v1/billing/refunds gateway-refund route is a
 * different method on the same path and stays untouched — this module is
 * the request/approval layer, it never dispatches without a host-registered
 * merchant adapter), POST /api/v1/admin/refunds/:id/{approve,reject}
 * (platform.billing.refund). Actor role is session+membership derived:
 * owner -> tenant_owner, other members -> buyer, platform.billing.refund
 * holders -> platform_admin (admin routes only; a refund requester who is
 * also admin still needs a second different admin, module-enforced).
 * invoicePort is bound by the coordinator to the legacy billing invoices
 * (paid amount/currency/payer from the server record). Ledger/entitlement
 * settlement ports stay unbound: no provider (merchant 0) parks approved
 * refunds at approved_awaiting_provider, never completed.
 */
import { HttpError } from "./errors.js";
import {
  RefundService, createRefundRoutes, errorMessages,
} from "../modules/payments/refunds/index.js";
import { findForbiddenField } from "../modules/payments/adapter/forbidden-fields.js";

export const REFUND_ROUTE_PERMISSIONS = Object.freeze({
  "POST /api/v1/billing/invoices/:id/refunds": "tenant.billing.write",
  "GET /api/v1/billing/refunds": "tenant.billing.read",
  "POST /api/v1/admin/refunds/:id/approve": "platform.billing.refund",
  "POST /api/v1/admin/refunds/:id/reject": "platform.billing.refund",
});

const BN_BY_STATUS = {
  400: "তথ্য ঠিকভাবে দেওয়া হয়নি", 401: "প্রথমে লগইন করতে হবে",
  403: "এই কাজের অনুমতি আপনার নেই", 404: "খুঁজে পাওয়া যায়নি",
  409: "বর্তমান অবস্থায় এই কাজ করা যাবে না",
  422: "তথ্য ঠিকভাবে দেওয়া হয়নি",
  429: "অনেক বেশি অনুরোধ হয়েছে; কিছুক্ষণ পরে আবার চেষ্টা করুন",
  503: "সরবরাহকারী এখনো চালু হয়নি",
};

function toHttpError(res) {
  const e = res.body?.error ?? {};
  const code = e.code ?? "INTERNAL";
  const messages = e.messages ?? errorMessages(code);
  const details = {};
  if (e.details && typeof e.details === "object") {
    for (const k of ["field", "status", "providerId"])
      if (typeof e.details[k] === "string") details[k] = e.details[k];
  }
  return new HttpError(res.status, code, messages.en ?? code,
    messages.bn ?? BN_BY_STATUS[res.status] ?? BN_BY_STATUS[400],
    Object.keys(details).length ? details : undefined);
}

export function createRefundWiring(deps = {}) {
  let service = deps.service ?? null;
  if (!service) {
    if (typeof deps.invoicePort?.getPaidInvoice !== "function")
      throw new TypeError(
        "createRefundWiring needs deps.invoicePort.getPaidInvoice (paid amount truth is the server invoice)");
    const { service: _s, providers, membershipRole, isPlatformAdmin,
      ...opts } = deps;
    service = new RefundService(opts);
  }
  if (deps.providers !== undefined) {
    if (!Array.isArray(deps.providers))
      throw new TypeError("createRefundWiring providers must be an array");
    for (const p of deps.providers) service.registerProvider(p);
  }
  const handle = createRefundRoutes(service);
  const actorFor = async (ctx, { adminRoute = false } = {}) => {
    if (!ctx?.accountId || !ctx?.tenantId)
      throw new HttpError(403, "TENANT_CONTEXT_REQUIRED",
        "switch to a tenant context first (POST /api/v1/tenants/context)",
        "আগে প্রতিষ্ঠানের প্রসঙ্গ বেছে নিতে হবে");
    if (adminRoute && typeof deps.isPlatformAdmin === "function" &&
        deps.isPlatformAdmin(ctx) === true)
      return { tenantId: ctx.tenantId, accountId: ctx.accountId,
        role: "platform_admin" };
    const role = typeof deps.membershipRole === "function"
      ? await deps.membershipRole(ctx.tenantId, ctx.accountId) : null;
    return { tenantId: ctx.tenantId, accountId: ctx.accountId,
      role: role === "owner" ? "tenant_owner"
        : role ? "buyer" : undefined };
  };
  const delegate = async (ctx, method, path, body, opts) => {
    const actor = await actorFor(ctx, opts);
    const res = await handle({ method, path, actor, body,
      query: { locale: ctx.query?.locale === "en" ? "en" : "bn",
        invoiceId: ctx.query?.invoiceId, status: ctx.query?.status,
        limit: ctx.query?.limit } });
    if (res.status >= 400) throw toHttpError(res);
    return { status: res.status, body: res.body };
  };
  const route = (method, path, fn) => {
    const permission = REFUND_ROUTE_PERMISSIONS[`${method} ${path}`];
    if (!permission) throw new TypeError(`no gate for ${method} ${path}`);
    return { method, path, permission, handler: fn };
  };
  const routes = [
    route("POST", "/api/v1/billing/invoices/:id/refunds", (ctx) => {
      const b = ctx.body ?? {};
      const forbidden = findForbiddenField(b);
      if (forbidden)
        throw new HttpError(400,
          forbidden.kind === "card" ? "CARD_DATA_FORBIDDEN" : "SECRET_DATA_FORBIDDEN",
          "card/secret fields must never be sent here",
          "কার্ড বা গোপন তথ্য এখানে পাঠানো যাবে না",
          { field: forbidden.field });
      const headerKey = ctx.headers?.["idempotency-key"];
      // Allowlist: paid amount/currency/actor/tenant from the body are
      // never forwarded (module reads them from the invoice); card and
      // secret fields are rejected by the module route scan on the
      // forwarded fields plus reason/lines.
      return delegate(ctx, "POST",
        `/api/billing/invoices/${encodeURIComponent(ctx.params?.id ?? "")}/refunds`,
        { amountMinor: b.amountMinor, reason: b.reason, lines: b.lines,
          providerId: b.providerId,
          idempotencyKey: typeof headerKey === "string"
            ? headerKey : b.idempotencyKey });
    }),
    route("GET", "/api/v1/billing/refunds", (ctx) =>
      delegate(ctx, "GET", "/api/billing/refunds", {})),
    route("POST", "/api/v1/admin/refunds/:id/approve", (ctx) =>
      delegate(ctx, "POST",
        `/api/admin/refunds/${encodeURIComponent(ctx.params?.id ?? "")}/approve`,
        {}, { adminRoute: true })),
    route("POST", "/api/v1/admin/refunds/:id/reject", (ctx) =>
      delegate(ctx, "POST",
        `/api/admin/refunds/${encodeURIComponent(ctx.params?.id ?? "")}/reject`,
        { reason: ctx.body?.reason }, { adminRoute: true })),
  ];
  return {
    routes, service,
    get providerConfigured() { return service.listProviders().length > 0; },
    registerProvider: (p) => service.registerProvider(p),
  };
}
