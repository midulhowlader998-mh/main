/**
 * Steps 131-135 — tax shared wiring (coordinator merge).
 * Spec paths translate to /api/v1: GET/POST /api/v1/admin/tax/rules
 * (platform.billing.plan.manage — the sensitive, super-admin-only
 * billing-catalog power; actor role platform_admin derived from it),
 * POST /api/v1/billing/tax/preview (tenant.billing.read gate, module
 * allows tenant_owner only). No real tax rule is seeded and the
 * tenant-profile port is unbound (tenant records carry no country/
 * region yet): preview answers honest 503 DEPENDENCY_UNAVAILABLE and
 * rateBps() throws rather than inventing a rate, so the invoice
 * module's tax port stays unbound too until a profile source exists.
 * Hosts may inject tenantProfile { resolve({tenantId}) } via deps.
 */
import { HttpError } from "./errors.js";
import {
  TaxService, createTaxRoutes,
} from "../modules/billing/tax/index.js";

export const TAX_ROUTE_PERMISSIONS = Object.freeze({
  "GET /api/v1/admin/tax/rules": "platform.billing.plan.manage",
  "POST /api/v1/admin/tax/rules": "platform.billing.plan.manage",
  "POST /api/v1/billing/tax/preview": "tenant.billing.read",
});

const BN_BY_STATUS = {
  400: "তথ্য ঠিকভাবে দেওয়া হয়নি", 401: "প্রথমে লগইন করতে হবে",
  403: "এই কাজের অনুমতি আপনার নেই", 404: "খুঁজে পাওয়া যায়নি",
  409: "বর্তমান অবস্থায় এই কাজ করা যাবে না",
  422: "তথ্য ঠিকভাবে দেওয়া হয়নি",
  429: "অনেক বেশি অনুরোধ হয়েছে; কিছুক্ষণ পরে আবার চেষ্টা করুন",
  503: "কর হিসাবের জন্য প্রয়োজনীয় তথ্য এখনো যুক্ত হয়নি",
};

export function createTaxWiring(deps = {}) {
  let service = deps.service ?? null;
  if (!service) {
    const { service: _s, membershipRole, isPlatformAdmin, ...opts } = deps;
    service = new TaxService(opts);
  }
  const handle = createTaxRoutes(service);
  const actorFor = async (ctx, { adminRoute = false } = {}) => {
    if (!ctx?.accountId)
      throw new HttpError(401, "UNAUTHENTICATED",
        "authentication required", BN_BY_STATUS[401]);
    if (adminRoute) {
      const admin = typeof deps.isPlatformAdmin === "function" &&
        deps.isPlatformAdmin(ctx) === true;
      return { accountId: ctx.accountId, tenantId: ctx.tenantId ?? "platform",
        role: admin ? "platform_admin" : "member" };
    }
    if (!ctx.tenantId)
      throw new HttpError(403, "TENANT_CONTEXT_REQUIRED",
        "switch to a tenant context first (POST /api/v1/tenants/context)",
        "আগে প্রতিষ্ঠানের প্রসঙ্গ বেছে নিতে হবে");
    const role = typeof deps.membershipRole === "function"
      ? await deps.membershipRole(ctx.tenantId, ctx.accountId) : null;
    return { accountId: ctx.accountId, tenantId: ctx.tenantId,
      role: role === "owner" ? "tenant_owner" : role ? "member" : undefined };
  };
  const delegate = async (ctx, method, path, body, opts) => {
    const actor = await actorFor(ctx, opts);
    const res = await handle({ method, path, actor, body,
      query: ctx.query ?? {}, headers: ctx.headers ?? {} });
    if (res.status >= 400) {
      const e = res.body?.error ?? {};
      throw new HttpError(res.status, e.code ?? "INTERNAL",
        e.message?.en ?? e.code ?? "tax error",
        e.message?.bn ?? BN_BY_STATUS[res.status] ?? BN_BY_STATUS[400],
        e.details && typeof e.details === "object"
          ? Object.fromEntries(Object.entries(e.details)
              .filter(([k, v]) => ["field", "dependency", "op"]
                .includes(k) && typeof v === "string"))
          : undefined);
    }
    return { status: res.status, body: res.body };
  };
  const route = (method, path, fn) => {
    const permission = TAX_ROUTE_PERMISSIONS[`${method} ${path}`];
    if (!permission) throw new TypeError(`no gate for ${method} ${path}`);
    return { method, path, permission, handler: fn };
  };
  const routes = [
    route("GET", "/api/v1/admin/tax/rules", (ctx) =>
      delegate(ctx, "GET", "/api/admin/tax/rules", {},
        { adminRoute: true })),
    route("POST", "/api/v1/admin/tax/rules", (ctx) => {
      const b = ctx.body ?? {};
      return delegate(ctx, "POST", "/api/admin/tax/rules", {
        serviceType: b.serviceType, country: b.country, region: b.region,
        rateBps: b.rateBps, taxInclusive: b.taxInclusive,
        currency: b.currency, sourceRef: b.sourceRef,
        effectiveFrom: b.effectiveFrom, effectiveTo: b.effectiveTo,
        retired: b.retired, idempotencyKey: b.idempotencyKey,
      }, { adminRoute: true });
    }),
    route("POST", "/api/v1/billing/tax/preview", (ctx) => {
      const b = ctx.body ?? {};
      // Forward the whole body: client tax-amount/rate fields must be
      // REJECTED by the module (CLIENT_TAX_REJECTED), not dropped.
      return delegate(ctx, "POST", "/api/billing/tax/preview", b);
    }),
  ];
  return {
    routes, service,
    tenantProfileBound: Boolean(deps.tenantProfile?.resolve),
  };
}
