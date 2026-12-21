/**
 * Wave 12 Dev2 — institution + exam + attendance + fees + admission
 * HTTP wiring.
 *
 * Permission model (catalog expanded in modules/rbac/catalog.js,
 * 15 tenant education codes): every route declares its dotted gate
 * in the module's routes.js; this layer proves each dotted code
 * exists in the RBAC catalog at boot (a typo fails startup instead
 * of denying everyone as unknown_permission), then per request:
 *
 *  - tenantRole is re-read from tenant membership in the
 *    session-bound tenant and OVERWRITES anything in ctx — removal
 *    or demotion applies at once, and a tenant.* route without
 *    membership in the bound tenant denies not_tenant_member even
 *    if a stale custom-role grant somehow passed the gate.
 *  - permissions is the caller's RBAC effective tenant permissions
 *    in the bound tenant, likewise overwritten. Module routes
 *    derive staff capability (exam author view, fees accountant,
 *    attendance/admission admin) from these two host-bound inputs
 *    only; body actor/tenant/role/isAdmin fields are never read.
 *
 * Role mapping (same education semantics as content-wiring):
 * owner/admin = institution admin, manager = teacher/accountant/
 * reviewer staff, member = student/payer, viewer = guardian
 * read-only (own records). Admission applicants are the exception:
 * applying is authenticated + own-application, because an applicant
 * is not a tenant member yet; admission staff routes are tenant
 * gates and additionally prove the cycle belongs to the bound
 * tenant inside the module routes.
 *
 * Honest defaults: in-memory module stores (persistent: true in
 * wiring.js therefore also requires injected education services);
 * no fees paymentVerifier, so gateway fee collections answer
 * PROVIDER_NOT_CONFIGURED and create nothing until the host injects
 * feesDeps.paymentVerifier (the payments module port).
 */
import { HttpError } from "./errors.js";
import { PERMISSION_BY_CODE } from "../modules/rbac/catalog.js";
import {
  InstitutionService, createInstitutionRoutes,
} from "../modules/institution/index.js";
import { ExamService, createExamRoutes } from "../modules/exam/index.js";
import {
  AttendanceService, createAttendanceRoutes,
} from "../modules/attendance/index.js";
import { FeesService, createFeesRoutes } from "../modules/fees/index.js";
import {
  AdmissionService, createAdmissionRoutes,
} from "../modules/admission/index.js";

/** Dotted gates per education module, derived from the route tables. */
export const EDUCATION_ROUTE_PERMISSIONS = Object.freeze(Object.fromEntries(
  [
    ...createInstitutionRoutes({}),
    ...createExamRoutes({}),
    ...createAttendanceRoutes({}),
    ...createFeesRoutes({}),
    ...createAdmissionRoutes({}),
  ].map((r) => [`${r.method} ${r.path}`, r.permission]),
));

/**
 * Construct (or accept injected) education services and register
 * their routes on the wired app. Returns the services.
 */
export function registerEducationModules(app, {
  tenant, rbac, now = null,
  institutionDeps = {}, examDeps = {}, attendanceDeps = {},
  feesDeps = {}, admissionDeps = {},
  // Steps 251-255: guardian -> child account ids from real class
  // membership (wiring.js), never from the request. Fees routes
  // read ctx.childAccountIds as the host claim.
  childAccountIdsFor = null,
} = {}) {
  const isoNow = now ? { now: () => now().toISOString() } : {};
  const build = (deps, Service) => {
    const { service, ...opts } = deps;
    return service ?? new Service({ ...isoNow, ...opts });
  };
  const institution = build(institutionDeps, InstitutionService);
  const exam = build(examDeps, ExamService);
  const attendance = build(attendanceDeps, AttendanceService);
  const fees = build(feesDeps, FeesService);
  const admission = build(admissionDeps, AdmissionService);

  const mount = (name, routes) => {
    const mapped = routes.map((route) => {
      const { permission } = route;
      if (permission.includes(".") && !PERMISSION_BY_CODE.has(permission)) {
        // A gate outside the catalog would deny everyone as
        // unknown_permission; fail at boot, never mount it.
        throw new TypeError(
          `education-wiring: ${route.method} ${route.path} gate ${permission} ` +
          `is not in the RBAC catalog (${name})`);
      }
      return {
        ...route,
        handler: async (ctx) => {
          const tenantRole = ctx.tenantId && ctx.accountId
            ? await tenant.membershipRole(ctx.tenantId, ctx.accountId)
            : null;
          if (permission.startsWith("tenant.") && !tenantRole) {
            throw new HttpError(403, "PERMISSION_DENIED",
              "education modules require membership of the bound tenant",
              "এই প্রতিষ্ঠানের সদস্য না হলে এই অংশ ব্যবহার করা যাবে না",
              { permission, reason: "not_tenant_member" });
          }
          const permissions = ctx.tenantId && ctx.accountId
            ? rbac.effectivePermissions(ctx.accountId,
              { scope: "tenant", tenantId: ctx.tenantId })
            : [];
          const childAccountIds = typeof childAccountIdsFor === "function" &&
              ctx.tenantId && ctx.accountId
            ? childAccountIdsFor(ctx.tenantId, ctx.accountId) : [];
          // Host-bound identity inputs overwrite ctx wholesale:
          // nothing the client sent can set role or permissions.
          return route.handler({ ...ctx, tenantRole, permissions,
            childAccountIds });
        },
      };
    });
    app.registry.registerModule({ name, routes: mapped });
  };

  mount("institution", createInstitutionRoutes(institution));
  mount("exam", createExamRoutes(exam));
  mount("attendance", createAttendanceRoutes(attendance));
  mount("fees", createFeesRoutes(fees));
  mount("admission", createAdmissionRoutes(admission));
  return { institution, exam, attendance, fees, admission };
}
