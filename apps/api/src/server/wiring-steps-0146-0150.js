/**
 * Steps 146-150 — observability shared wiring (coordinator merge).
 * Spec paths translate to /api/v1: GET /api/v1/admin/observability/
 * health, GET .../errors (platform.audit.read gate; actor role
 * derived from RBAC grants by the coordinator — platform_admin for
 * platform.system.configure holders, operations for platform_ops,
 * member for everyone else, so a platform_auditor passes the gate
 * and is then refused by the module exactly as its design says) and
 * POST .../alerts (platform.system.configure, platform_admin only).
 *
 * Real probes/metrics are bound by wiring.js (api, database, mail,
 * backup, rate-limit probes run fresh on each health read; request/
 * error/latency aggregates and 5xx error events feed in from the
 * app.js pipeline hook). notifyPort/auditPort stay unbound unless the
 * host injects them: there is no alert destination and no designated
 * platform audit chain yet, so delivery/audit answer not_configured
 * honestly instead of claiming sent. State is per-process reference
 * state; the migration is not applied to a live PostgreSQL here.
 */
import { HttpError } from "./errors.js";
import {
  createObservabilityService, createObservabilityRoutes, errorMessages,
} from "../modules/observability/index.js";

export const OBSERVABILITY_ROUTE_PERMISSIONS = Object.freeze({
  "GET /api/v1/admin/observability/health": "platform.audit.read",
  "GET /api/v1/admin/observability/errors": "platform.audit.read",
  "POST /api/v1/admin/observability/alerts": "platform.system.configure",
});

const BN_BY_STATUS = {
  400: "তথ্য ঠিকভাবে দেওয়া হয়নি", 401: "প্রথমে লগইন করতে হবে",
  403: "এই কাজের অনুমতি আপনার নেই", 404: "খুঁজে পাওয়া যায়নি",
  429: "অনেক বেশি অনুরোধ হয়েছে; কিছুক্ষণ পরে আবার চেষ্টা করুন",
};

export function createObservabilityWiring(deps = {}) {
  let service = deps.service ?? null;
  if (!service) {
    const { service: _s, resolveRole, beforeHealth, ...opts } = deps;
    service = createObservabilityService(opts);
  }
  const handle = createObservabilityRoutes(service);
  const actorFor = (ctx) => {
    if (!ctx?.accountId)
      throw new HttpError(401, "UNAUTHENTICATED",
        "authentication required", BN_BY_STATUS[401]);
    const role = typeof deps.resolveRole === "function"
      ? deps.resolveRole(ctx) : "member";
    return { accountId: ctx.accountId,
      // Platform scope: a bound tenant context must not silently
      // narrow (or widen) the platform dashboard. Tenant-scoped
      // observability needs a tenant role mapping that does not
      // exist yet, so the actor is platform-scoped here.
      tenantId: null, role };
  };
  const delegate = async (ctx, method, path, { body, query } = {}) => {
    const actor = actorFor(ctx);
    if (method === "GET" && path.endsWith("/health") &&
        ["platform_admin", "operations"].includes(actor.role) &&
        typeof deps.beforeHealth === "function") {
      // Fresh measurement on read: probes run now, aggregates are
      // snapshotted now. A probe failure is recorded by the service
      // as unknown, never thrown into the read.
      await deps.beforeHealth();
    }
    const res = await handle({ method, path, actor,
      body: body ?? {}, query: query ?? {} });
    if (res.status >= 400) {
      const e = res.body?.error ?? {};
      const code = e.code ?? "INTERNAL";
      const messages = e.messages ?? errorMessages(code);
      const retry = e.details?.retryAfterSeconds;
      const httpErr = new HttpError(res.status, code, messages.en ?? code,
        messages.bn ?? BN_BY_STATUS[res.status] ?? BN_BY_STATUS[400],
        Number.isInteger(retry) ? { retryAfterSeconds: retry } : undefined);
      if (Number.isInteger(retry))
        httpErr.headers = { "retry-after": String(retry) };
      throw httpErr;
    }
    return { status: res.status, body: { ...res.body,
      notifyBound: Boolean(deps.notifyPort),
      auditBound: Boolean(deps.auditPort) } };
  };
  const locale = (ctx) => (ctx.query?.locale === "en" ? "en" : "bn");
  const routes = [
    { method: "GET", path: "/api/v1/admin/observability/health",
      permission:
        OBSERVABILITY_ROUTE_PERMISSIONS["GET /api/v1/admin/observability/health"],
      handler: (ctx) => delegate(ctx, "GET",
        "/api/admin/observability/health",
        { query: { locale: locale(ctx) } }) },
    { method: "GET", path: "/api/v1/admin/observability/errors",
      permission:
        OBSERVABILITY_ROUTE_PERMISSIONS["GET /api/v1/admin/observability/errors"],
      handler: (ctx) => delegate(ctx, "GET",
        "/api/admin/observability/errors",
        { query: { locale: locale(ctx), module: ctx.query?.module,
          page: ctx.query?.page, pageSize: ctx.query?.pageSize } }) },
    { method: "POST", path: "/api/v1/admin/observability/alerts",
      permission:
        OBSERVABILITY_ROUTE_PERMISSIONS["POST /api/v1/admin/observability/alerts"],
      handler: (ctx) => delegate(ctx, "POST",
        "/api/admin/observability/alerts",
        { query: { locale: locale(ctx) },
          // Allowlist: tenantId/role in the body never reach the
          // service; scope is the session actor's.
          body: Object.fromEntries(
            ["metric", "comparator", "threshold", "module", "severity",
              "cooldownMs"]
              .filter((k) => ctx.body?.[k] !== undefined)
              .map((k) => [k, ctx.body[k]])) }) },
  ];
  return {
    routes, service,
    notifyBound: Boolean(deps.notifyPort),
    auditBound: Boolean(deps.auditPort),
  };
}
