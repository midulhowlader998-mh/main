/**
 * Steps 211-215 — class shared wiring (coordinator merge). Spec
 * paths translate to /api/v1 under /academic: POST/GET classes,
 * GET/PATCH classes/:id, POST classes/reorder,
 * POST classes/:id/deactivate|reactivate,
 * POST/GET classes/:id/members,
 * POST classes/:id/members/:membershipId/end,
 * GET classes/:id/audit, POST/GET class-levels. Routes register
 * under the new academic module name (real discovered directory;
 * web/mobile catalog gains it, screen UI-not-built honest).
 * There is no DELETE route: classes deactivate, never hard-delete.
 *
 * Gates (existing catalog codes, gate necessary not sufficient):
 * reads tenant.institution.read, writes tenant.institution.manage
 * (owner/admin only in the catalog). Actor role derives from the
 * session-bound tenant membership record, re-read per request:
 * owner->owner, admin->admin, manager->staff (education staff;
 * read-all, never write), member->student, viewer->guardian
 * (the education-wiring mapping). A non-member is refused even
 * with a stale grant; another tenant's class is NOT_FOUND in the
 * module. Platform ops read-all (module isOps) is not bound over
 * HTTP — no tenant.* code admits a non-member, and inventing one
 * would widen ops power; ops read through membership or host.
 * Body/query role/tenant/status never reach the service (the
 * module handler whitelists its fields itself).
 *
 * auditSink is bound by wiring.js to the real per-tenant audit
 * chain (synchronous append; a failure rolls the mutation back
 * inside the module, AUDIT_UNAVAILABLE). Institution onboarding
 * classes (institution_classes) are NOT merged into this store:
 * the two class records stay separate until a provisioning step
 * joins them, stated honestly rather than double-counted.
 * Guardian-student linkage truth is class membership itself;
 * parent-link verification remains its own system.
 */
import { HttpError } from "./errors.js";
import {
  ClassService, createClassRoutes,
} from "../modules/academic/classes/index.js";
import { migrationHttpError } from "./wiring-steps-0181-0185.js";

export const CLASS_ROUTE_PERMISSIONS = Object.freeze({
  "POST /api/v1/academic/classes": "tenant.institution.manage",
  "GET /api/v1/academic/classes": "tenant.institution.read",
  "GET /api/v1/academic/classes/:id": "tenant.institution.read",
  "PATCH /api/v1/academic/classes/:id": "tenant.institution.manage",
  "POST /api/v1/academic/classes/reorder":
    "tenant.institution.manage",
  "POST /api/v1/academic/classes/:id/deactivate":
    "tenant.institution.manage",
  "POST /api/v1/academic/classes/:id/reactivate":
    "tenant.institution.manage",
  "POST /api/v1/academic/classes/:id/members":
    "tenant.institution.manage",
  "GET /api/v1/academic/classes/:id/members":
    "tenant.institution.read",
  "POST /api/v1/academic/classes/:id/members/:membershipId/end":
    "tenant.institution.manage",
  "GET /api/v1/academic/classes/:id/audit":
    "tenant.institution.read",
  "POST /api/v1/academic/class-levels": "tenant.institution.manage",
  "GET /api/v1/academic/class-levels": "tenant.institution.read",
});

export function createClassWiring(deps = {}) {
  let service = deps.service ?? null;
  if (!service) {
    const { service: _s, resolveActor, ...opts } = deps;
    service = new ClassService(opts);
  }
  const handle = createClassRoutes(service);
  const portsBound = Object.freeze({
    audit: typeof deps.auditSink === "function",
  });
  const actorFor = async (ctx) => {
    if (!ctx?.accountId)
      throw new HttpError(401, "UNAUTHENTICATED",
        "authentication required", "প্রথমে লগইন করতে হবে");
    const actor = typeof deps.resolveActor === "function"
      ? await deps.resolveActor(ctx)
      : { accountId: ctx.accountId, tenantId: ctx.tenantId ?? null,
          role: "student" };
    if (!actor?.tenantId)
      throw new HttpError(403, "TENANT_REQUIRED",
        "bind a tenant context before using classes",
        "ক্লাস ব্যবহারের আগে প্রতিষ্ঠানের প্রসঙ্গ বেছে নিন",
        { reason: "tenant_required" });
    return actor;
  };
  const delegate = async (ctx, method, path, { body, query } = {}) => {
    const actor = await actorFor(ctx);
    const res = await handle({ method, path, actor,
      tenantId: actor.tenantId, body: body ?? {},
      query: { locale: ctx.query?.locale === "en" ? "en" : "bn",
        ...(query ?? {}) } });
    if (res.status >= 400) throw migrationHttpError(res);
    return { status: res.status, body: { ...res.body, portsBound } };
  };
  const pick = (body, keys) => Object.fromEntries(
    keys.filter((k) => body?.[k] !== undefined)
      .map((k) => [k, body[k]]));
  const id = (ctx) => encodeURIComponent(ctx.params?.id ?? "");
  const base = "/api/academic/classes";
  const route = (method, path, handler) => ({
    method, path,
    permission: CLASS_ROUTE_PERMISSIONS[`${method} ${path}`],
    handler,
  });
  const routes = [
    route("POST", "/api/v1/academic/classes", (ctx) =>
      delegate(ctx, "POST", base, { body: ctx.body ?? {} })),
    route("GET", "/api/v1/academic/classes", (ctx) =>
      delegate(ctx, "GET", base, { query: pick(ctx.query,
        ["institutionId", "academicYear", "status", "kind", "q",
          "limit", "offset"]) })),
    // reorder before :id actions in registration order is not
    // required (distinct segment), but keep it beside the list.
    route("POST", "/api/v1/academic/classes/reorder", (ctx) =>
      delegate(ctx, "POST", `${base}/reorder`,
        { body: ctx.body ?? {} })),
    route("GET", "/api/v1/academic/classes/:id", (ctx) =>
      delegate(ctx, "GET", `${base}/${id(ctx)}`)),
    route("PATCH", "/api/v1/academic/classes/:id", (ctx) =>
      delegate(ctx, "PATCH", `${base}/${id(ctx)}`,
        { body: ctx.body ?? {} })),
    route("POST", "/api/v1/academic/classes/:id/deactivate",
      (ctx) => delegate(ctx, "POST", `${base}/${id(ctx)}/deactivate`,
        { body: ctx.body ?? {} })),
    route("POST", "/api/v1/academic/classes/:id/reactivate",
      (ctx) => delegate(ctx, "POST", `${base}/${id(ctx)}/reactivate`)),
    route("POST", "/api/v1/academic/classes/:id/members",
      (ctx) => delegate(ctx, "POST", `${base}/${id(ctx)}/members`,
        { body: ctx.body ?? {} })),
    route("GET", "/api/v1/academic/classes/:id/members",
      (ctx) => delegate(ctx, "GET", `${base}/${id(ctx)}/members`,
        { query: pick(ctx.query, ["includeEnded"]) })),
    route("POST",
      "/api/v1/academic/classes/:id/members/:membershipId/end",
      (ctx) => delegate(ctx, "POST",
        `${base}/${id(ctx)}/members/` +
          `${encodeURIComponent(ctx.params?.membershipId ?? "")}/end`,
        { body: ctx.body ?? {} })),
    route("GET", "/api/v1/academic/classes/:id/audit",
      (ctx) => delegate(ctx, "GET", `${base}/${id(ctx)}/audit`)),
    route("POST", "/api/v1/academic/class-levels", (ctx) =>
      delegate(ctx, "POST", "/api/academic/class-levels",
        { body: ctx.body ?? {} })),
    route("GET", "/api/v1/academic/class-levels", (ctx) =>
      delegate(ctx, "GET", "/api/academic/class-levels",
        { query: pick(ctx.query, ["institutionId"]) })),
  ];
  return { routes, service, portsBound };
}
