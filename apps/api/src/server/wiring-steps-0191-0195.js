/**
 * Steps 191-195 — kill-switch shared wiring (coordinator merge).
 * Spec paths translate to /api/v1: GET /api/v1/admin/flags,
 * PATCH /api/v1/admin/flags/:key, GET /api/v1/flags/effective.
 * Flag registration is host/code-level seed only
 * (services.killSwitch191.registerFlag / killSwitchDeps.flags):
 * no API route can invent a switch, and a security-named key can
 * never be registered at all (module invariant). No flag is seeded
 * by default, so the lists are honestly empty until the host
 * declares real features; binding assertEnabled into each feature's
 * code remains per-feature work, not claimed here.
 *
 * Roles (no new RBAC code, gate necessary not sufficient): change
 * is platform.kill_switch.toggle (platform_super_admin only in the
 * catalog) and the module re-checks platform_admin; the admin list
 * gate is platform.audit.read (super admin / platform_ops /
 * platform_auditor) mapped to platform_admin / qa_engineer /
 * security_auditor in the module. The architect reader role is not
 * bound to self-registered accounts (no staff grant exists), the
 * same decision as steps 166-190. Effective state is any signed-in
 * user, own session tenant only; body/query role and tenant never
 * reach the service (body tenantId is honoured by the module ONLY
 * as a platform-admin tenant-exception target on PATCH).
 *
 * auditPort is host-injected only (killSwitchDeps.auditPort): the
 * audit module's chain is strictly per-tenant and a global switch
 * change has no tenant chain — inventing one would fake the audit
 * record the invariant requires, and the observability error sink
 * swallows failures, so it is not an audit port either. Without a
 * host audit port a change answers honest 503
 * AUDIT_NOT_CONFIGURED and state does not move.
 */
import { HttpError } from "./errors.js";
import {
  createKillSwitchService, createKillSwitchRoutes,
} from "../modules/platform/kill-switch/index.js";
import { migrationHttpError } from "./wiring-steps-0181-0185.js";

export const KILL_SWITCH_ROUTE_PERMISSIONS = Object.freeze({
  "GET /api/v1/admin/flags": "platform.audit.read",
  "PATCH /api/v1/admin/flags/:key": "platform.kill_switch.toggle",
  "GET /api/v1/flags/effective": "authenticated",
});

export function createKillSwitchWiring(deps = {}) {
  let service = deps.service ?? null;
  if (!service) {
    const { service: _s, resolveActor, ...opts } = deps;
    service = createKillSwitchService(opts);
  }
  const handle = createKillSwitchRoutes(service);
  const portsBound = Object.freeze({
    audit: Boolean(deps.auditPort?.record),
  });
  const actorFor = async (ctx) => {
    if (!ctx?.accountId)
      throw new HttpError(401, "UNAUTHENTICATED",
        "authentication required", "প্রথমে লগইন করতে হবে");
    return typeof deps.resolveActor === "function"
      ? deps.resolveActor(ctx)
      : { accountId: ctx.accountId, tenantId: ctx.tenantId ?? null,
          role: "member" };
  };
  const delegate = async (ctx, method, path, { body, query } = {}) => {
    const res = await handle({ method, path,
      actor: await actorFor(ctx), body: body ?? {},
      query: { locale: ctx.query?.locale === "en" ? "en" : "bn",
        ...(query ?? {}) } });
    if (res.status >= 400) throw migrationHttpError(res);
    return { status: res.status, body: { ...res.body, portsBound } };
  };
  const pick = (body, keys) => Object.fromEntries(
    keys.filter((k) => body?.[k] !== undefined)
      .map((k) => [k, body[k]]));
  const routes = [
    { method: "GET", path: "/api/v1/admin/flags",
      permission: KILL_SWITCH_ROUTE_PERMISSIONS[
        "GET /api/v1/admin/flags"],
      handler: (ctx) => delegate(ctx, "GET", "/api/admin/flags",
        { query: pick(ctx.query, ["limit"]) }) },
    { method: "PATCH", path: "/api/v1/admin/flags/:key",
      permission: KILL_SWITCH_ROUTE_PERMISSIONS[
        "PATCH /api/v1/admin/flags/:key"],
      handler: (ctx) => delegate(ctx, "PATCH",
        "/api/admin/flags/" +
          encodeURIComponent(ctx.params?.key ?? ""),
        { body: pick(ctx.body, ["enabled", "reason",
            "expectedVersion", "scope", "tenantId",
            "idempotencyKey"]) }) },
    { method: "GET", path: "/api/v1/flags/effective",
      permission: KILL_SWITCH_ROUTE_PERMISSIONS[
        "GET /api/v1/flags/effective"],
      handler: (ctx) => delegate(ctx, "GET", "/api/flags/effective") },
  ];
  return { routes, service, portsBound };
}
