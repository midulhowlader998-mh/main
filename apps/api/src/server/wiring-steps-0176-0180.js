/**
 * Steps 176-180 — data-model shared wiring (coordinator merge).
 * Spec paths translate to /api/v1: GET /api/v1/admin/data-model and
 * GET /api/v1/admin/data-model/tables/:table, platform_admin only
 * (platform.system.configure gate + module role check), read-only.
 * There is no write route: definitions enter host-side with
 * validation (services.dataModel176.register), so a second
 * definition of an entity cannot be planted through the API.
 *
 * The module's summary honestly reports migrationStatus
 * unknown/not_wired; the coordinator binds the real source here —
 * when deps.migrationStatus is supplied (wiring.js passes the
 * steps 181-185 service status), the answer carries its live state
 * and counts with source "platform/migrations", and the migration
 * screen model is rebuilt from it. If that read fails the status
 * stays unknown, never invented. Only the core 10 table definitions
 * are registered; other modules' definitions are still pending.
 */
import { HttpError } from "./errors.js";
import {
  createDataModelService, createDataModelRoutes,
  screenForMigrationStatus,
} from "../modules/platform/data-model/index.js";

export const DATA_MODEL_ROUTE_PERMISSIONS = Object.freeze({
  "GET /api/v1/admin/data-model": "platform.system.configure",
  "GET /api/v1/admin/data-model/tables/:table":
    "platform.system.configure",
});

export function createDataModelWiring(deps = {}) {
  let service = deps.service ?? null;
  if (!service) {
    const { service: _s, isPlatformAdmin, migrationStatus, ...opts } =
      deps;
    service = createDataModelService(opts);
  }
  const handle = createDataModelRoutes(service);
  const actorFor = (ctx) => {
    if (!ctx?.accountId)
      throw new HttpError(401, "UNAUTHENTICATED",
        "authentication required", "প্রথমে লগইন করতে হবে");
    const admin = typeof deps.isPlatformAdmin === "function"
      ? deps.isPlatformAdmin(ctx) === true : false;
    return { accountId: ctx.accountId, tenantId: null,
      role: admin ? "platform_admin" : "member" };
  };
  const delegate = async (ctx, path) => {
    const locale = ctx.query?.locale === "en" ? "en" : "bn";
    const res = await handle({ method: "GET", path,
      actor: actorFor(ctx), query: { locale } });
    if (res.status >= 400) {
      const e = res.body?.error ?? {};
      throw new HttpError(res.status, e.code ?? "INTERNAL",
        e.message?.en ?? "internal server error",
        e.message?.bn ?? "সার্ভারে অভ্যন্তরীণ ত্রুটি ঘটেছে");
    }
    const body = res.body;
    if (body?.data?.migrationStatus &&
        typeof deps.migrationStatus === "function") {
      try {
        const live = await deps.migrationStatus(actorFor(ctx));
        if (live && typeof live.state === "string") {
          body.data.migrationStatus = {
            state: live.state, source: "platform/migrations",
            applied: live.counts?.applied ?? null,
            scopes: live.counts?.scopes ?? null,
            runs: live.counts?.runs ?? null,
            haltedScopes: live.counts?.haltedScopes ?? null,
          };
          body.migrationScreen = screenForMigrationStatus(
            { state: live.state,
              applied: live.counts?.applied ?? null }, locale);
        }
      } catch { /* stays unknown/not_wired — never invented */ }
    }
    return { status: res.status, body };
  };
  const routes = [
    { method: "GET", path: "/api/v1/admin/data-model",
      permission:
        DATA_MODEL_ROUTE_PERMISSIONS["GET /api/v1/admin/data-model"],
      handler: (ctx) => delegate(ctx, "/api/admin/data-model") },
    { method: "GET", path: "/api/v1/admin/data-model/tables/:table",
      permission: DATA_MODEL_ROUTE_PERMISSIONS[
        "GET /api/v1/admin/data-model/tables/:table"],
      handler: (ctx) => delegate(ctx,
        "/api/admin/data-model/tables/" +
          encodeURIComponent(ctx.params?.table ?? "")) },
  ];
  return { routes, service };
}
