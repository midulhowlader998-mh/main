/**
 * Steps 196-200 — secret-protection shared wiring (coordinator
 * merge). Spec paths translate to /api/v1:
 * GET /api/v1/admin/secrets/status,
 * POST /api/v1/admin/secrets/rotate. There is deliberately no
 * route that returns, accepts or registers a secret value:
 * definitions and vault references are host config
 * (secretsDeps.definitions + services.secrets196.registerReference),
 * values enter only through a real vault, and a request carrying a
 * value-bearing field is rejected by the module handler itself —
 * so the body is forwarded unfiltered for that rejection to fire
 * (the module picks only name/environment/emergency/
 * idempotencyKey after rejecting value fields).
 *
 * Roles (no new RBAC code, gate necessary not sufficient): status
 * gate platform.audit.export admits exactly the module's readers
 * (platform_super_admin + platform_auditor; platform_ops holds
 * audit.read but not export and is refused at the gate, as the
 * module would refuse it); rotate gate
 * platform.system.configure (super admin only), module re-checks
 * platform_admin. The architect scan role has no HTTP route (scan
 * is host-only) and is not bound to self-registered accounts.
 *
 * Ports are honest blocked by default: no vault, consumer or audit
 * provider exists in this environment, so vaultPort/consumerPort/
 * auditPort are host-injected only (secretsDeps) and rotate answers
 * specific *_NOT_CONFIGURED 503s. No secret definition is declared
 * by default, so status is honestly empty (declared 0) until the
 * host declares real keys; status never reads a value.
 */
import { HttpError } from "./errors.js";
import {
  createSecretsService, createSecretsRoutes,
} from "../modules/platform/secrets/index.js";
import { migrationHttpError } from "./wiring-steps-0181-0185.js";

export const SECRETS_ROUTE_PERMISSIONS = Object.freeze({
  "GET /api/v1/admin/secrets/status": "platform.audit.export",
  "POST /api/v1/admin/secrets/rotate": "platform.system.configure",
});

export function createSecretsWiring(deps = {}) {
  let service = deps.service ?? null;
  if (!service) {
    const { service: _s, resolveActor, ...opts } = deps;
    service = createSecretsService(opts);
  }
  const handle = createSecretsRoutes(service);
  const portsBound = Object.freeze({
    vault: Boolean(deps.vaultPort?.describe),
    consumer: Boolean(deps.consumerPort?.reloadModule),
    audit: Boolean(deps.auditPort?.record),
  });
  const actorFor = async (ctx) => {
    if (!ctx?.accountId)
      throw new HttpError(401, "UNAUTHENTICATED",
        "authentication required", "প্রথমে লগইন করতে হবে");
    return typeof deps.resolveActor === "function"
      ? deps.resolveActor(ctx)
      : { accountId: ctx.accountId, tenantId: null, role: "member" };
  };
  const delegate = async (ctx, method, path, { body } = {}) => {
    const res = await handle({ method, path,
      actor: await actorFor(ctx), body: body ?? {},
      query: { locale: ctx.query?.locale === "en" ? "en" : "bn" } });
    if (res.status >= 400) throw migrationHttpError(res);
    return { status: res.status, body: { ...res.body, portsBound } };
  };
  const routes = [
    { method: "GET", path: "/api/v1/admin/secrets/status",
      permission: SECRETS_ROUTE_PERMISSIONS[
        "GET /api/v1/admin/secrets/status"],
      handler: (ctx) => delegate(ctx, "GET",
        "/api/admin/secrets/status") },
    { method: "POST", path: "/api/v1/admin/secrets/rotate",
      permission: SECRETS_ROUTE_PERMISSIONS[
        "POST /api/v1/admin/secrets/rotate"],
      // Unfiltered on purpose: the module rejects value-bearing
      // fields outright instead of silently dropping them.
      handler: (ctx) => delegate(ctx, "POST",
        "/api/admin/secrets/rotate", { body: ctx.body ?? {} }) },
  ];
  return { routes, service, portsBound };
}
