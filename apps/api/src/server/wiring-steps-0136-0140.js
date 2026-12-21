/**
 * Steps 136-140 — search structure shared wiring (coordinator merge).
 * Spec paths translate to /api/v1: GET /api/v1/search?q=&type=
 * (authenticated; the legacy POST /api/v1/search public search and its
 * document indexing stay untouched — this contract layer has its own
 * index, fed host-side via services.searchCore.enqueueIndex/
 * enqueueRemove, which content modules do not call yet, so results are
 * honestly empty until they do) and POST /api/v1/admin/search/reindex
 * (platform.system.configure; actor platform_admin). No sourcePort is
 * bound: reindex answers honest 503 REINDEX_SOURCE_NOT_CONFIGURED and
 * leaves the index untouched. Viewer tenant/role come from the session
 * + membership re-read; query/body identity fields are never forwarded
 * (reindex tenantId is the admin's explicit scope choice, module-checked).
 */
import { HttpError } from "./errors.js";
import {
  SearchCoreService, createSearchCoreRoutes, errorMessages,
} from "../modules/search/core/index.js";

export const SEARCH_CORE_ROUTE_PERMISSIONS = Object.freeze({
  "GET /api/v1/search": "authenticated",
  "POST /api/v1/admin/search/reindex": "platform.system.configure",
});

const BN_BY_STATUS = {
  400: "তথ্য ঠিকভাবে দেওয়া হয়নি", 401: "প্রথমে লগইন করতে হবে",
  403: "এই কাজের অনুমতি আপনার নেই", 404: "খুঁজে পাওয়া যায়নি",
  429: "অনেক বেশি অনুরোধ হয়েছে; কিছুক্ষণ পরে আবার চেষ্টা করুন",
  503: "অনুসন্ধান সূচির উৎস এখনো যুক্ত হয়নি",
};

export function createSearchCoreWiring(deps = {}) {
  let service = deps.service ?? null;
  if (!service) {
    const { service: _s, membershipRole, isPlatformAdmin, ...opts } = deps;
    service = new SearchCoreService(opts);
  }
  const handle = createSearchCoreRoutes(service);
  const actorFor = async (ctx, { adminRoute = false } = {}) => {
    if (!ctx?.accountId)
      throw new HttpError(401, "UNAUTHENTICATED",
        "authentication required", BN_BY_STATUS[401]);
    if (adminRoute) {
      const admin = typeof deps.isPlatformAdmin === "function" &&
        deps.isPlatformAdmin(ctx) === true;
      return { accountId: ctx.accountId, tenantId: ctx.tenantId ?? null,
        role: admin ? "platform_admin" : "member" };
    }
    const role = ctx.tenantId && typeof deps.membershipRole === "function"
      ? await deps.membershipRole(ctx.tenantId, ctx.accountId) : null;
    return { accountId: ctx.accountId, tenantId: ctx.tenantId ?? null,
      role: role === "owner" ? "tenant_owner" : role ? "member" : "member" };
  };
  const delegate = async (ctx, method, path, body, opts) => {
    const actor = await actorFor(ctx, opts);
    const res = await handle({ method, path, actor, body,
      query: { q: ctx.query?.q, type: ctx.query?.type,
        page: ctx.query?.page, pageSize: ctx.query?.pageSize,
        locale: ctx.query?.locale === "en" ? "en" : "bn" } });
    if (res.status >= 400) {
      const e = res.body?.error ?? {};
      const code = e.code ?? "INTERNAL";
      const messages = e.messages ?? errorMessages(code);
      throw new HttpError(res.status, code, messages.en ?? code,
        messages.bn ?? BN_BY_STATUS[res.status] ?? BN_BY_STATUS[400],
        e.details && typeof e.details === "object" &&
          Number.isInteger(e.details.retryAfterSec)
          ? { retryAfterSec: e.details.retryAfterSec } : undefined);
    }
    return { status: res.status, body: res.body };
  };
  const routes = [
    { method: "GET", path: "/api/v1/search",
      permission: SEARCH_CORE_ROUTE_PERMISSIONS["GET /api/v1/search"],
      handler: (ctx) => delegate(ctx, "GET", "/api/search", {}) },
    { method: "POST", path: "/api/v1/admin/search/reindex",
      permission:
        SEARCH_CORE_ROUTE_PERMISSIONS["POST /api/v1/admin/search/reindex"],
      handler: (ctx) => delegate(ctx, "POST", "/api/admin/search/reindex",
        { tenantId: typeof ctx.body?.tenantId === "string"
            ? ctx.body.tenantId : null }, { adminRoute: true }) },
  ];
  return {
    routes, service,
    sourceBound: Boolean(deps.sourcePort?.listDocuments),
  };
}
