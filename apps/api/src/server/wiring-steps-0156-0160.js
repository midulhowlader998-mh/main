/**
 * Steps 156-160 — restore-drill shared wiring (coordinator merge).
 * Spec paths translate to /api/v1: POST /api/v1/admin/restore-drills
 * (platform.system.configure; only platform_admin runs a drill) and
 * GET /api/v1/admin/restore-drills[/:id] (platform.audit.read gate;
 * actor role derived from RBAC grants by the coordinator —
 * platform_admin, security_auditor for platform_auditor holders,
 * qa_engineer for platform_ops holders, member otherwise).
 *
 * Ports are honest blocked by default: no isolated restore
 * environment is configured, so POST answers 503
 * RESTORE_NOT_CONFIGURED and records no drill — a passed report is
 * never fabricated. backupPort is bound by wiring.js to the real
 * backup service (steps 151-155): it reports the run's real
 * verification state, checksum and file count, but the backup
 * manifest carries no table counts or migration version yet, so a
 * verified backup still stops at 409 BACKUP_MANIFEST_INCOMPLETE
 * until the source snapshot records them — said plainly, not filled
 * in. The host binds restorePort { provision, restore, smoke?,
 * teardown } via restoreDrillDeps to run a live drill. Teardown
 * failure is recorded into the observability dashboard by wiring.js
 * (external alert destination still unbound). The backup_artifacts
 * FK and live PostgreSQL/RLS proof wait on migration ordering.
 */
import { HttpError } from "./errors.js";
import {
  createRestoreDrillService, createRestoreDrillRoutes, errorMessages,
} from "../modules/platform/restore-drill/index.js";

export const RESTORE_DRILL_ROUTE_PERMISSIONS = Object.freeze({
  "POST /api/v1/admin/restore-drills": "platform.system.configure",
  "GET /api/v1/admin/restore-drills": "platform.audit.read",
  "GET /api/v1/admin/restore-drills/:id": "platform.audit.read",
});

const BN_BY_STATUS = {
  400: "তথ্য ঠিকভাবে দেওয়া হয়নি", 401: "প্রথমে লগইন করতে হবে",
  403: "এই কাজের অনুমতি আপনার নেই", 404: "খুঁজে পাওয়া যায়নি",
  409: "বর্তমান অবস্থায় এই মহড়া চালানো যাবে না",
  429: "অনেক বেশি অনুরোধ হয়েছে; কিছুক্ষণ পরে আবার চেষ্টা করুন",
  503: "পুনরুদ্ধারের আলাদা পরিবেশ এখনো চালু হয়নি",
};

export function createRestoreDrillWiring(deps = {}) {
  let service = deps.service ?? null;
  if (!service) {
    const { service: _s, resolveRole, ...opts } = deps;
    service = createRestoreDrillService(opts);
  }
  const handle = createRestoreDrillRoutes(service);
  const actorFor = (ctx) => {
    if (!ctx?.accountId)
      throw new HttpError(401, "UNAUTHENTICATED",
        "authentication required", BN_BY_STATUS[401]);
    const role = typeof deps.resolveRole === "function"
      ? deps.resolveRole(ctx) : "member";
    return { accountId: ctx.accountId, tenantId: null, role };
  };
  const delegate = async (ctx, method, path, { body, query } = {}) => {
    const res = await handle({ method, path, actor: actorFor(ctx),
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
      portsBound: {
        backup: Boolean(deps.backupPort?.getArtifact),
        restore: Boolean(deps.restorePort?.provision &&
          deps.restorePort?.restore && deps.restorePort?.teardown),
        smoke: Boolean(deps.restorePort?.smoke),
      } } };
  };
  const locale = (ctx) => (ctx.query?.locale === "en" ? "en" : "bn");
  const routes = [
    { method: "POST", path: "/api/v1/admin/restore-drills",
      permission:
        RESTORE_DRILL_ROUTE_PERMISSIONS["POST /api/v1/admin/restore-drills"],
      handler: (ctx) => delegate(ctx, "POST", "/api/admin/restore-drills",
        { query: { locale: locale(ctx) },
          // Allowlist: status/tableCounts/role/tenantId in the body
          // never reach the service; the report is derived from the
          // backup manifest and the checks that actually ran.
          body: Object.fromEntries(
            ["backupArtifactId", "environmentId", "idempotencyKey"]
              .filter((k) => ctx.body?.[k] !== undefined)
              .map((k) => [k, ctx.body[k]])) }) },
    { method: "GET", path: "/api/v1/admin/restore-drills",
      permission:
        RESTORE_DRILL_ROUTE_PERMISSIONS["GET /api/v1/admin/restore-drills"],
      handler: (ctx) => delegate(ctx, "GET", "/api/admin/restore-drills",
        { query: { locale: locale(ctx), limit: ctx.query?.limit } }) },
    { method: "GET", path: "/api/v1/admin/restore-drills/:id",
      permission:
        RESTORE_DRILL_ROUTE_PERMISSIONS["GET /api/v1/admin/restore-drills/:id"],
      handler: (ctx) => delegate(ctx, "GET",
        `/api/admin/restore-drills/${encodeURIComponent(ctx.params?.id ?? "")}`,
        { query: { locale: locale(ctx) } }) },
  ];
  return {
    routes, service,
    portsBound: Object.freeze({
      backup: Boolean(deps.backupPort?.getArtifact),
      restore: Boolean(deps.restorePort?.provision &&
        deps.restorePort?.restore && deps.restorePort?.teardown),
      smoke: Boolean(deps.restorePort?.smoke),
    }),
  };
}
