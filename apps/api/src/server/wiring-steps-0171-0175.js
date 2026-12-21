/**
 * Steps 171-175 — API-contract shared wiring (coordinator merge).
 * Spec paths translate to /api/v1 under /developer/api-contract:
 * versions (GET/POST), versions/:version/publish (POST),
 * test-results (GET/POST) and openapi.json (GET, published contract
 * only). The spec's GET /api/openapi.json collides with the live
 * ops-gated route-table document (GET /api/v1/openapi.json,
 * SEC-19): the coordinator resolution keeps that route untouched
 * and mounts the contract document beside the contract registry, so
 * the two documents can never be confused and a draft contract is
 * never advertised. Nothing is registered by default: versions is
 * honestly empty and openapi.json 404 until a version is registered,
 * QA-passed and published.
 *
 * Roles (no new RBAC code, gate necessary not sufficient):
 * platform_admin = platform.system.configure holder (register /
 * publish / test / read); qa = platform_ops staff
 * (platform.audit.read + platform.reserved_names.manage, the same
 * mapping as the restore-drill qa_engineer) who alone besides admin
 * records test results, so the writer cannot write their own pass;
 * platform_auditor passes the audit.read gate and is refused by the
 * module. The module's "developer" writer role is deliberately NOT
 * bound to self-registered developer accounts (registration is open
 * to any signed-in user; granting contract publish to it would be a
 * privilege escalation) — it waits for a staff grant. Actor id/role/
 * tenant come from the session; body/query role and tenant are
 * never read (the module also refuses a foreign tenantId).
 */
import { HttpError } from "./errors.js";
import {
  createApiContractService, createApiContractRoutes,
} from "../modules/platform/api-contract/index.js";

export const API_CONTRACT_ROUTE_PERMISSIONS = Object.freeze({
  "GET /api/v1/developer/api-contract/versions": "platform.audit.read",
  "POST /api/v1/developer/api-contract/versions":
    "platform.system.configure",
  "POST /api/v1/developer/api-contract/versions/:version/publish":
    "platform.system.configure",
  "GET /api/v1/developer/api-contract/test-results":
    "platform.audit.read",
  "POST /api/v1/developer/api-contract/test-results":
    "platform.audit.read",
  "GET /api/v1/developer/api-contract/openapi.json":
    "platform.audit.read",
});

export function createApiContractWiring(deps = {}) {
  let service = deps.service ?? null;
  if (!service) {
    const { service: _s, resolveRole, ...opts } = deps;
    service = createApiContractService(opts);
  }
  const handle = createApiContractRoutes(service);
  const actorFor = (ctx) => {
    if (!ctx?.accountId)
      throw new HttpError(401, "UNAUTHENTICATED",
        "authentication required", "প্রথমে লগইন করতে হবে");
    const role = typeof deps.resolveRole === "function"
      ? deps.resolveRole(ctx) : "member";
    // Tenant binds test results server-side; platform staff act
    // tenant-less unless their session carries a tenant context.
    return { id: ctx.accountId, role,
      tenantId: role === "platform_admin" ? null : (ctx.tenantId ?? null) };
  };
  const delegate = async (ctx, method, path, { body, query } = {}) => {
    const res = await handle({ method, path, actor: actorFor(ctx),
      body: body ?? {}, query: query ?? {} });
    if (res.status >= 400) {
      const e = res.body?.error ?? {};
      throw new HttpError(res.status, e.code ?? "INTERNAL",
        e.message?.en ?? "internal server error",
        e.message?.bn ?? "সার্ভারে অভ্যন্তরীণ ত্রুটি ঘটেছে",
        e.details);
    }
    // Module answers { data, requestId }; the wired app wraps once
    // in { data, requestId }, so unwrap instead of nesting.
    return { status: res.status, body: res.body.data };
  };
  const locale = (ctx) => (ctx.query?.locale === "en" ? "en" : "bn");
  const pick = (body, keys) => Object.fromEntries(
    keys.filter((k) => body?.[k] !== undefined)
      .map((k) => [k, body[k]]));
  const routes = [
    { method: "GET", path: "/api/v1/developer/api-contract/versions",
      permission: API_CONTRACT_ROUTE_PERMISSIONS[
        "GET /api/v1/developer/api-contract/versions"],
      handler: (ctx) => delegate(ctx, "GET",
        "/api/developer/api-contract/versions",
        { query: { locale: locale(ctx) } }) },
    { method: "POST", path: "/api/v1/developer/api-contract/versions",
      permission: API_CONTRACT_ROUTE_PERMISSIONS[
        "POST /api/v1/developer/api-contract/versions"],
      handler: (ctx) => delegate(ctx, "POST",
        "/api/developer/api-contract/versions",
        { body: pick(ctx.body, ["contract"]) }) },
    { method: "POST",
      path: "/api/v1/developer/api-contract/versions/:version/publish",
      permission: API_CONTRACT_ROUTE_PERMISSIONS[
        "POST /api/v1/developer/api-contract/versions/:version/publish"],
      handler: (ctx) => delegate(ctx, "POST",
        "/api/developer/api-contract/versions/" +
          `${encodeURIComponent(ctx.params?.version ?? "")}/publish`) },
    { method: "GET",
      path: "/api/v1/developer/api-contract/test-results",
      permission: API_CONTRACT_ROUTE_PERMISSIONS[
        "GET /api/v1/developer/api-contract/test-results"],
      handler: (ctx) => delegate(ctx, "GET",
        "/api/developer/api-contract/test-results",
        { query: { locale: locale(ctx),
          ...(typeof ctx.query?.version === "string"
            ? { version: ctx.query.version } : {}) } }) },
    { method: "POST",
      path: "/api/v1/developer/api-contract/test-results",
      permission: API_CONTRACT_ROUTE_PERMISSIONS[
        "POST /api/v1/developer/api-contract/test-results"],
      // Allowlist: role/tenantId/status in the body never reach the
      // service except tenantId, which the module itself refuses
      // when it differs from the actor's bound tenant.
      handler: (ctx) => delegate(ctx, "POST",
        "/api/developer/api-contract/test-results",
        { body: pick(ctx.body, ["version", "contractHash", "suite",
          "passed", "failed", "failures", "tenantId"]) }) },
    { method: "GET",
      path: "/api/v1/developer/api-contract/openapi.json",
      permission: API_CONTRACT_ROUTE_PERMISSIONS[
        "GET /api/v1/developer/api-contract/openapi.json"],
      handler: (ctx) => delegate(ctx, "GET", "/api/openapi.json") },
  ];
  return { routes, service };
}
