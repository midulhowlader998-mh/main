/**
 * Steps 186-190 — rollback shared wiring (coordinator merge).
 * Spec paths translate to /api/v1 under /admin/migrations/rollback:
 * gate (POST), plans (POST), plans/:id (GET), plans/:id/drill
 * (POST), plans/:id/execute (POST). The shared status path is
 * mounted once by wiring-steps-0181-0185 (role-scoped sections).
 *
 * Roles (no new RBAC code, gate necessary not sufficient):
 * platform_admin = platform.system.configure (gate/plan/execute/
 * drill/read); qa_engineer = platform_ops staff (drill/read, the
 * restore-drill mapping); security_auditor = platform_auditor
 * (read only; passes the audit.read gate for drill and is refused
 * by the module). The module's developer/architect roles are not
 * bound to self-registered accounts — they wait for a staff grant,
 * so gate/plan are admin-only live. Actor comes from the session;
 * body role/tenant/status/sql never reach the service (allowlist
 * below, and the module drops unknown descriptor fields itself).
 *
 * Ports are honest blocked by default: backupPort is bound by
 * wiring.js to the real backup service, whose manifest carries no
 * migration version yet, so a data-loss/irreversible plan stops at
 * BACKUP_VERSION_MISMATCH instead of inventing one. drillPort,
 * executorPort, approvalPort and auditPort are host-injected only
 * (rollbackDeps): drill answers 503 DRILL_NOT_CONFIGURED, execute
 * cannot pass the drill/approval/audit gates — a rollback is never
 * claimed without a tested drill, a different approver and an
 * audit record. Live PostgreSQL down-application is not proven.
 */
import { HttpError } from "./errors.js";
import {
  createRollbackService, createRollbackRoutes,
} from "../modules/platform/migrations/rollback/index.js";
import { migrationHttpError } from "./wiring-steps-0181-0185.js";

export const ROLLBACK_ROUTE_PERMISSIONS = Object.freeze({
  "POST /api/v1/admin/migrations/rollback/gate":
    "platform.system.configure",
  "POST /api/v1/admin/migrations/rollback/plans":
    "platform.system.configure",
  "GET /api/v1/admin/migrations/rollback/plans/:id":
    "platform.audit.read",
  "POST /api/v1/admin/migrations/rollback/plans/:id/drill":
    "platform.audit.read",
  "POST /api/v1/admin/migrations/rollback/plans/:id/execute":
    "platform.system.configure",
});

export function createRollbackWiring(deps = {}) {
  let service = deps.service ?? null;
  if (!service) {
    const { service: _s, resolveRole, ...opts } = deps;
    service = createRollbackService(opts);
  }
  const handle = createRollbackRoutes(service);
  const actorFor = (ctx) => {
    if (!ctx?.accountId)
      throw new HttpError(401, "UNAUTHENTICATED",
        "authentication required", "প্রথমে লগইন করতে হবে");
    const role = typeof deps.resolveRole === "function"
      ? deps.resolveRole(ctx) : "member";
    return { accountId: ctx.accountId, tenantId: null, role };
  };
  const portsBound = Object.freeze({
    backup: Boolean(deps.backupPort?.getArtifact),
    drill: Boolean(deps.drillPort?.run),
    executor: Boolean(deps.executorPort?.applyDown &&
      deps.executorPort?.restoreFromBackup &&
      deps.executorPort?.verify),
    approval: Boolean(deps.approvalPort?.verify),
    audit: Boolean(deps.auditPort?.record),
  });
  const delegate = async (ctx, method, path, { body } = {}) => {
    const res = await handle({ method, path, actor: actorFor(ctx),
      body: body ?? {},
      query: { locale: ctx.query?.locale === "en" ? "en" : "bn" } });
    if (res.status >= 400) throw migrationHttpError(res);
    return { status: res.status,
      body: { ...res.body, portsBound } };
  };
  const pick = (body, keys) => Object.fromEntries(
    keys.filter((k) => body?.[k] !== undefined)
      .map((k) => [k, body[k]]));
  const planPath = (ctx, suffix = "") =>
    "/api/admin/migrations/rollback/plans/" +
    encodeURIComponent(ctx.params?.id ?? "") + suffix;
  const routes = [
    { method: "POST", path: "/api/v1/admin/migrations/rollback/gate",
      permission: ROLLBACK_ROUTE_PERMISSIONS[
        "POST /api/v1/admin/migrations/rollback/gate"],
      handler: (ctx) => delegate(ctx, "POST",
        "/api/admin/migrations/rollback/gate",
        { body: pick(ctx.body, ["migration"]) }) },
    { method: "POST", path: "/api/v1/admin/migrations/rollback/plans",
      permission: ROLLBACK_ROUTE_PERMISSIONS[
        "POST /api/v1/admin/migrations/rollback/plans"],
      handler: (ctx) => delegate(ctx, "POST",
        "/api/admin/migrations/rollback/plans",
        { body: pick(ctx.body, ["applied", "targetVersion",
          "backupArtifactId", "requestedVersions"]) }) },
    { method: "GET",
      path: "/api/v1/admin/migrations/rollback/plans/:id",
      permission: ROLLBACK_ROUTE_PERMISSIONS[
        "GET /api/v1/admin/migrations/rollback/plans/:id"],
      handler: (ctx) => delegate(ctx, "GET", planPath(ctx)) },
    { method: "POST",
      path: "/api/v1/admin/migrations/rollback/plans/:id/drill",
      permission: ROLLBACK_ROUTE_PERMISSIONS[
        "POST /api/v1/admin/migrations/rollback/plans/:id/drill"],
      handler: (ctx) => delegate(ctx, "POST", planPath(ctx, "/drill"),
        { body: pick(ctx.body, ["environmentId"]) }) },
    { method: "POST",
      path: "/api/v1/admin/migrations/rollback/plans/:id/execute",
      permission: ROLLBACK_ROUTE_PERMISSIONS[
        "POST /api/v1/admin/migrations/rollback/plans/:id/execute"],
      handler: (ctx) => delegate(ctx, "POST",
        planPath(ctx, "/execute"),
        { body: pick(ctx.body, ["approvalId", "idempotencyKey",
          "acknowledgeDataLoss"]) }) },
  ];
  return { routes, service, portsBound };
}
