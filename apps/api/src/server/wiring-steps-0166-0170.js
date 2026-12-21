/**
 * Steps 166-170 — accessibility shared wiring (coordinator merge).
 * Spec path translates to /api/v1: GET
 * /api/v1/admin/accessibility/report, read-only. There is no write
 * route: screens register and checks run host-only
 * (services.accessibility166.registerScreen/runChecks), so a fake
 * passing report cannot be planted through the API.
 *
 * Gate: "authenticated" plus the module's own role check, because
 * the two legitimate readers sit in different RBAC scopes and no
 * single existing catalog code admits both — platform_admin
 * (platform.system.configure, all tenants, optional tenantId filter)
 * and tenant_admin (owner/admin membership of the session-bound
 * tenant, own tenant only; a query tenantId for another tenant is
 * refused by the module). Everyone else reaches the module as
 * "member" and is refused 403 there. Actor/tenant come from the
 * verified session + membership record, never query/body role.
 * No screen is registered by default, so the report honestly says
 * no_data — never a fabricated "all passing". Binding real screens
 * and assistive-technology verification remain open.
 */
import { HttpError } from "./errors.js";
import {
  createAccessibilityService, createAccessibilityRoutes,
} from "../modules/design/accessibility/index.js";

export const ACCESSIBILITY_ROUTE_PERMISSIONS = Object.freeze({
  "GET /api/v1/admin/accessibility/report": "authenticated",
});

export function createAccessibilityWiring(deps = {}) {
  let service = deps.service ?? null;
  if (!service) {
    const { service: _s, resolveActor, ...opts } = deps;
    service = createAccessibilityService(opts);
  }
  const handle = createAccessibilityRoutes(service);
  const routes = [
    { method: "GET", path: "/api/v1/admin/accessibility/report",
      permission:
        ACCESSIBILITY_ROUTE_PERMISSIONS[
          "GET /api/v1/admin/accessibility/report"],
      handler: async (ctx) => {
        if (!ctx?.accountId)
          throw new HttpError(401, "UNAUTHENTICATED",
            "authentication required", "প্রথমে লগইন করতে হবে");
        const actor = typeof deps.resolveActor === "function"
          ? await deps.resolveActor(ctx)
          : { accountId: ctx.accountId, tenantId: null, role: "member" };
        const res = await handle({ method: "GET",
          path: "/api/admin/accessibility/report", actor,
          query: { locale: ctx.query?.locale === "en" ? "en" : "bn",
            ...(typeof ctx.query?.tenantId === "string"
              ? { tenantId: ctx.query.tenantId } : {}) } });
        if (res.status >= 400) {
          const e = res.body?.error ?? {};
          throw new HttpError(res.status, e.code ?? "INTERNAL",
            e.message?.en ?? "internal server error",
            e.message?.bn ?? "সার্ভারে অভ্যন্তরীণ ত্রুটি ঘটেছে");
        }
        return { status: res.status, body: res.body };
      } },
  ];
  return { routes, service };
}
