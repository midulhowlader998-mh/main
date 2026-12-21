/**
 * Steps 181-185 — migration shared wiring (coordinator merge).
 * Spec path translates to /api/v1: GET
 * /api/v1/admin/migrations/status, read-only. There is deliberately
 * NO apply/write route: applying is a host release-process action
 * (services.migrations181.apply), so an untested migration cannot
 * be pushed to production by calling the API with any role.
 *
 * Collision resolved here: steps 186-190 declare the same status
 * path for rollback plans/runs. One route serves both, role-scoped:
 * platform_admin (platform.system.configure) receives the migration
 * status plus the rollback section; qa_engineer (platform_ops) and
 * security_auditor (platform_auditor), who may read rollback state
 * per the rollback design, receive only the rollback section — the
 * migration section is absent, not emptied-and-claimed. The gate is
 * platform.audit.read (staff readers); members are refused at the
 * gate and the modules re-check the exact role.
 *
 * Ports: backupPort is bound by wiring.js to the real backup
 * service (steps 151-155) so the status backup state is measured,
 * not asserted; audit/alert land in the observability dashboard.
 * runnerPort is host-injected only (migrationDeps.runnerPort): the
 * packages/db runner is not bound by default because this service's
 * applied-state mirror is not yet seeded from schema_migrations
 * and the runner reports no rowsAffected for backfill
 * reconciliation — binding it now would double-plan or fail honest
 * backfills. Without it, host apply stops at
 * MIGRATION_RUNNER_NOT_CONFIGURED, never fake-applied. Live
 * PostgreSQL application/RLS proof is still blocked.
 */
import { HttpError } from "./errors.js";
import {
  createMigrationService, createMigrationRoutes,
} from "../modules/platform/migrations/index.js";
import { createRollbackRoutes }
  from "../modules/platform/migrations/rollback/index.js";

export const MIGRATION_ROUTE_PERMISSIONS = Object.freeze({
  "GET /api/v1/admin/migrations/status": "platform.audit.read",
});

const BN_BY_STATUS = {
  400: "তথ্য ঠিকভাবে দেওয়া হয়নি", 401: "প্রথমে লগইন করতে হবে",
  403: "এই কাজের অনুমতি আপনার নেই", 404: "খুঁজে পাওয়া যায়নি",
  409: "বর্তমান অবস্থায় এই কাজ করা যাবে না",
  429: "অনেক বেশি অনুরোধ হয়েছে; কিছুক্ষণ পরে আবার চেষ্টা করুন",
  503: "মাইগ্রেশনের প্রয়োজনীয় অংশ এখনো চালু হয়নি",
};

export function migrationHttpError(res) {
  const e = res.body?.error ?? {};
  const messages = e.messages ?? e.message ?? {};
  const retry = e.details?.retryAfterSeconds;
  const err = new HttpError(res.status, e.code ?? "INTERNAL",
    messages.en ?? "internal server error",
    messages.bn ?? BN_BY_STATUS[res.status] ?? BN_BY_STATUS[400],
    e.details);
  if (Number.isInteger(retry))
    err.headers = { "retry-after": String(retry) };
  return err;
}

export function createMigrationWiring(deps = {}) {
  let service = deps.service ?? null;
  if (!service) {
    const { service: _s, resolveRole, rollbackService, ...opts } = deps;
    service = createMigrationService(opts);
  }
  const handle = createMigrationRoutes(service);
  const rollbackHandle = deps.rollbackService
    ? createRollbackRoutes(deps.rollbackService) : null;
  const actorFor = (ctx) => {
    if (!ctx?.accountId)
      throw new HttpError(401, "UNAUTHENTICATED",
        "authentication required", BN_BY_STATUS[401]);
    const role = typeof deps.resolveRole === "function"
      ? deps.resolveRole(ctx) : "member";
    return { accountId: ctx.accountId, tenantId: null, role };
  };
  const routes = [
    { method: "GET", path: "/api/v1/admin/migrations/status",
      permission: MIGRATION_ROUTE_PERMISSIONS[
        "GET /api/v1/admin/migrations/status"],
      handler: async (ctx) => {
        const actor = actorFor(ctx);
        const locale = ctx.query?.locale === "en" ? "en" : "bn";
        const body = {};
        if (actor.role === "platform_admin") {
          const res = await handle({ method: "GET",
            path: "/api/admin/migrations/status", actor,
            query: { locale } });
          if (res.status >= 400) throw migrationHttpError(res);
          body.migrations = res.body.data;
          body.screen = res.body.screen;
        }
        if (rollbackHandle) {
          const limit = ctx.query?.limit === undefined
            ? undefined : Number(ctx.query.limit);
          const res = await rollbackHandle({ method: "GET",
            path: "/api/admin/migrations/status", actor,
            query: { locale,
              ...(limit === undefined ? {} : { limit }) } });
          if (res.status >= 400) throw migrationHttpError(res);
          const { screen: rollbackScreen, ...rollback } = res.body;
          body.rollback = rollback;
          body.rollbackScreen = rollbackScreen;
        }
        if (!body.migrations && !body.rollback)
          throw new HttpError(403, "FORBIDDEN",
            "You do not have permission for this.",
            "এই কাজের অনুমতি আপনার নেই");
        body.portsBound = {
          backup: Boolean(deps.backupPort?.latestVerified),
          runner: Boolean(deps.runnerPort?.apply),
          rollback: Boolean(rollbackHandle),
        };
        return { status: 200, body };
      } },
  ];
  return { routes, service,
    portsBound: Object.freeze({
      backup: Boolean(deps.backupPort?.latestVerified),
      runner: Boolean(deps.runnerPort?.apply),
    }) };
}
