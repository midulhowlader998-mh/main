/**
 * Steps 151-155 — backup shared wiring (coordinator merge).
 * Spec paths translate to /api/v1: POST /api/v1/admin/backup/run,
 * GET /api/v1/admin/backup/runs, POST /api/v1/admin/backup/:id/verify
 * (all platform.system.configure; actor platform_admin derived from
 * that grant, never the body). There is deliberately no download and
 * no delete route, for anyone.
 *
 * Ports are honest blocked by default: no database-dump source, no
 * backup object storage and no secret-vault key are configured in
 * this deployment, so run answers 503 BACKUP_SOURCE_NOT_CONFIGURED
 * with a recorded failed run + alert, never a fake success and never
 * a local-disk fallback. The host binds real ports via backupDeps
 * { sourcePort, storagePort, keyPort }; the failure alert is bound
 * by wiring.js into the observability dashboard (an external alert
 * destination is still unbound and not claimed). No scheduler runs
 * by default: services.backup151.runScheduled(systemActor) is the
 * host seam, or backupDeps.scheduleIntervalMs opts into an interval
 * in wiring.js. Migration not applied to a live PostgreSQL here.
 */
import { HttpError } from "./errors.js";
import {
  BackupService, createBackupRoutes, errorMessages,
} from "../modules/backup/index.js";

export const BACKUP_ROUTE_PERMISSIONS = Object.freeze({
  "POST /api/v1/admin/backup/run": "platform.system.configure",
  "GET /api/v1/admin/backup/runs": "platform.system.configure",
  "POST /api/v1/admin/backup/:id/verify": "platform.system.configure",
});

const BN_BY_STATUS = {
  400: "তথ্য ঠিকভাবে দেওয়া হয়নি", 401: "প্রথমে লগইন করতে হবে",
  403: "এই কাজের অনুমতি আপনার নেই", 404: "খুঁজে পাওয়া যায়নি",
  409: "বর্তমান অবস্থায় এই কাজ করা যাবে না",
  413: "ব্যাকআপ নির্ধারিত সীমার চেয়ে বড়",
  429: "অনেক বেশি অনুরোধ হয়েছে; কিছুক্ষণ পরে আবার চেষ্টা করুন",
  502: "ব্যাকআপ সম্পন্ন হয়নি; সফল বলে ধরা হয়নি",
  503: "ব্যাকআপ এখনো চালু হয়নি",
  507: "ব্যাকআপ রাখার জায়গা ভরে গেছে",
};

export function createBackupWiring(deps = {}) {
  let service = deps.service ?? null;
  if (!service) {
    const {
      service: _s, isPlatformAdmin, scheduleIntervalMs: _i, ...opts
    } = deps;
    service = new BackupService(opts);
  }
  const handle = createBackupRoutes(service);
  const adminActor = (ctx) => {
    if (!ctx?.accountId)
      throw new HttpError(401, "UNAUTHENTICATED",
        "authentication required", BN_BY_STATUS[401]);
    const admin = typeof deps.isPlatformAdmin === "function"
      ? deps.isPlatformAdmin(ctx) === true : false;
    return { accountId: ctx.accountId, tenantId: null,
      role: admin ? "platform_admin" : "member" };
  };
  const delegate = async (ctx, method, path, query) => {
    // No body is forwarded at all: trigger/role/tenantId in a request
    // body can never turn a manual run into a scheduled one or widen
    // the actor.
    const res = await handle({ method, path, actor: adminActor(ctx),
      query: query ?? {} });
    if (res.status >= 400) {
      const e = res.body?.error ?? {};
      const code = e.code ?? "INTERNAL";
      const messages = e.messages ?? errorMessages(code);
      const details = {};
      for (const k of ["runId", "status", "runningRunId", "retryAfterSeconds"])
        if (e.details?.[k] !== undefined) details[k] = e.details[k];
      const httpErr = new HttpError(res.status, code, messages.en ?? code,
        messages.bn ?? BN_BY_STATUS[res.status] ?? BN_BY_STATUS[400],
        Object.keys(details).length ? details : undefined);
      if (Number.isInteger(details.retryAfterSeconds))
        httpErr.headers = { "retry-after": String(details.retryAfterSeconds) };
      throw httpErr;
    }
    return { status: res.status, body: { ...res.body,
      portsConfigured: {
        source: Boolean(service.sourcePort?.snapshot),
        storage: Boolean(service.storagePort?.put &&
          service.storagePort?.get),
        key: Boolean(service.keyPort?.getKey),
      },
      schedulerBound: Number.isInteger(deps.scheduleIntervalMs) &&
        deps.scheduleIntervalMs > 0 } };
  };
  const locale = (ctx) => (ctx.query?.locale === "en" ? "en" : "bn");
  const routes = [
    { method: "POST", path: "/api/v1/admin/backup/run",
      permission: BACKUP_ROUTE_PERMISSIONS["POST /api/v1/admin/backup/run"],
      handler: (ctx) => delegate(ctx, "POST", "/api/admin/backup/run",
        { locale: locale(ctx) }) },
    { method: "GET", path: "/api/v1/admin/backup/runs",
      permission: BACKUP_ROUTE_PERMISSIONS["GET /api/v1/admin/backup/runs"],
      handler: (ctx) => delegate(ctx, "GET", "/api/admin/backup/runs",
        { locale: locale(ctx), limit: ctx.query?.limit }) },
    { method: "POST", path: "/api/v1/admin/backup/:id/verify",
      permission:
        BACKUP_ROUTE_PERMISSIONS["POST /api/v1/admin/backup/:id/verify"],
      handler: (ctx) => delegate(ctx, "POST",
        `/api/admin/backup/${encodeURIComponent(ctx.params?.id ?? "")}/verify`,
        { locale: locale(ctx) }) },
  ];
  return {
    routes, service,
    portsConfigured: Object.freeze({
      source: Boolean(service.sourcePort?.snapshot),
      storage: Boolean(service.storagePort?.put && service.storagePort?.get),
      key: Boolean(service.keyPort?.getKey),
    }),
    schedulerBound: Number.isInteger(deps.scheduleIntervalMs) &&
      deps.scheduleIntervalMs > 0,
  };
}
