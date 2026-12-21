/**
 * Steps 216-240 — section / subject / teacher invitation / website
 * draft / routine shared wiring (coordinator merge). Spec paths
 * translate to /api/v1: academic/sections (16), academic/subjects +
 * class-subjects + teacher/student-subjects (23), institution/
 * teacher-invitations + members (12), site/website-draft + site/
 * public (21), academic/routines (16) — 88 operations, each exactly
 * once, registered under the existing academic / institution /
 * site-builder module names (no phantom catalog entries; catalog
 * stays 46). No hard-delete route exists for any of the five
 * (routine slot DELETE removes a draft slot only, per design).
 *
 * Gates (existing catalog codes, gate necessary not sufficient; the
 * module re-checks its own role table per request):
 *  - sections/subjects/routine reads tenant.institution.read,
 *    writes tenant.institution.manage (owner/admin only), except
 *    subject optional-choice choose/drop which gate on
 *    tenant.institution.read so a student/guardian can act on their
 *    own choice (module restricts to self / proven guardian /
 *    manager).
 *  - teacher invitations: create/revoke/resend/verify/end manage,
 *    list/members/audit read; mine/accept/decline authenticated —
 *    an invitee is not a tenant member yet, so no tenant.* code can
 *    gate them. For accept/decline the tenant comes from the
 *    invitation record itself (never the body) and the actor role
 *    is forced to "invitee", so a manager of another tenant gains
 *    no manager power here; the module re-checks invitee identity
 *    (account match, or verified-email match when the host binds
 *    accountDirectory — unbound by default, so email invitations
 *    honestly cannot be accepted over HTTP yet, portsBound says
 *    so; account invitations work in-app). Mine aggregates every
 *    tenant holding an invitation for this account/email.
 *  - website draft: reads tenant.institution.read (module hides
 *    drafts from student/guardian as NOT_FOUND), manager writes
 *    tenant.institution.manage, page create/edit
 *    tenant.resource.update (manager->staff editor; member->student
 *    is refused inside the module), ops approve/reject
 *    platform.tenant.review with isOps from staff class (requester
 *    can never approve own request, module-enforced), public
 *    snapshot read "public" (unpublished/unknown is the same 404).
 *
 * Actor role derives from the session-bound tenant membership,
 * re-read per request (wiring.js resolveActor): owner/admin keep
 * their names, manager->staff, member->student, viewer->guardian
 * (the classes 211-215 mapping). The modules' narrow "teacher"
 * view is not bound over HTTP — manager/staff read-all is the
 * existing education-staff semantics; a teacher who is only a
 * tenant member reads as student until a teacher staff grant
 * exists (stated, not papered over). Guardian childIds and routine
 * classIds/sectionIds derive from real class/section membership
 * records in wiring.js, never from body/query. Platform ops
 * read-all inside the modules is not bound over tenant routes (no
 * tenant.* code admits a non-member); ops act only on website
 * publish review, where the design requires them.
 *
 * Ports bound by wiring.js to real same-store services: auditSink
 * (all five) to the per-tenant audit chain; sections classLookup
 * and subjects classDirectory/enrollmentDirectory/
 * guardianDirectory to the classes 211-215 store; routine
 * assignmentChecker to subjects teacher assignments; teacher
 * invitation subjectDirectory to the subjects store. Honestly
 * unbound by default: invitation notifier (no mail provider —
 * deliveryStatus stays not_sent_no_provider, never "sent"),
 * institutionDirectory (institutionId is opaque across onboarding/
 * institution records until provisioning joins them),
 * accountDirectory (identity exposes no email getter; host may
 * inject), website facts/media/consent sources (facts sync is a
 * manager-entered record with source, media bytes are not
 * uploaded here). Every answer carries portsBound.
 */
import { HttpError } from "./errors.js";
import {
  SectionService, createSectionRoutes, SECTION_ROUTES,
} from "../modules/academic/sections/index.js";
import {
  SubjectService, createSubjectRoutes, SUBJECT_ROUTES,
} from "../modules/academic/subjects/index.js";
import {
  RoutineService, createRoutineRoutes, ROUTINE_ROUTES,
} from "../modules/academic/routine/index.js";
import {
  TeacherInvitationService, createTeacherInvitationRoutes,
  TEACHER_INVITATION_ROUTES,
} from "../modules/institution/teacher-invitations/index.js";
import {
  WebsiteDraftService, createWebsiteDraftRoutes, WEBSITE_DRAFT_ROUTES,
} from "../modules/site-builder/website-draft/index.js";
import { migrationHttpError } from "./wiring-steps-0181-0185.js";

const READ = "tenant.institution.read";
const MANAGE = "tenant.institution.manage";

// Spec "POST /api/academic/sections/{id}" -> live route + delegate path.
function translate(spec) {
  const [method, specPath] = spec.split(" ");
  const livePath = specPath.replace(/^\/api\//, "/api/v1/")
    .replace(/\{([A-Za-z]+)\}/g, ":$1");
  return { method, specPath, livePath };
}

function permissionsFor(specs, gateFor) {
  return Object.freeze(Object.fromEntries(specs.map((spec) => {
    const { method, livePath } = translate(spec);
    return [`${method} ${livePath}`, gateFor(method, livePath)];
  })));
}

export const SECTION_ROUTE_PERMISSIONS = permissionsFor(SECTION_ROUTES,
  (method) => method === "GET" ? READ : MANAGE);
export const SUBJECT_ROUTE_PERMISSIONS = permissionsFor(SUBJECT_ROUTES,
  (method, path) => method === "GET" ||
    path.endsWith("/choices") || path.endsWith("/drop") ? READ : MANAGE);
export const ROUTINE_ROUTE_PERMISSIONS = permissionsFor(ROUTINE_ROUTES,
  (method) => method === "GET" ? READ : MANAGE);
export const TEACHER_INVITATION_ROUTE_PERMISSIONS = permissionsFor(
  TEACHER_INVITATION_ROUTES, (method, path) => {
    if (path.endsWith("/mine") || path.endsWith("/accept") ||
        path.endsWith("/decline")) return "authenticated";
    return method === "GET" ? READ : MANAGE;
  });
export const WEBSITE_DRAFT_ROUTE_PERMISSIONS = permissionsFor(
  WEBSITE_DRAFT_ROUTES, (method, path) => {
    if (path.startsWith("/api/v1/site/public/")) return "public";
    if (path.endsWith("/approve") || path.endsWith("/reject"))
      return "platform.tenant.review";
    if (method === "GET") return READ;
    if (path.endsWith("/pages") || path.includes("/pages/"))
      return "tenant.resource.update";
    return MANAGE;
  });

/**
 * Generic mount: one live route per spec route, delegate to the
 * module's pure handler with the host-resolved actor. `special`
 * maps "METHOD livePath" to a custom handler for the invitee/ops/
 * public flows whose tenant does not come from the session binding.
 */
function buildWiring({ deps, Service, createRoutes, specs, permissions,
  portsBound, special = {} }) {
  let service = deps.service ?? null;
  if (!service) {
    const { service: _s, resolveActor, accountDirectory, ...opts } = deps;
    service = new Service(opts);
  }
  const handle = createRoutes(service);
  const actorFor = async (ctx, hint = {}) => {
    if (!ctx?.accountId)
      throw new HttpError(401, "UNAUTHENTICATED",
        "authentication required", "প্রথমে লগইন করতে হবে");
    const actor = typeof deps.resolveActor === "function"
      ? await deps.resolveActor(ctx, hint)
      : { accountId: ctx.accountId, tenantId: ctx.tenantId ?? null,
          role: "student" };
    if (!actor?.tenantId && !hint.allowNoTenant)
      throw new HttpError(403, "TENANT_REQUIRED",
        "bind a tenant context before using this section",
        "এই অংশ ব্যবহারের আগে প্রতিষ্ঠানের প্রসঙ্গ বেছে নিন",
        { reason: "tenant_required" });
    return actor;
  };
  const delegate = async (ctx, method, specPath, hint = {}) => {
    const actor = await actorFor(ctx, hint);
    const path = specPath.replace(/\{([A-Za-z]+)\}/g,
      (_m, name) => encodeURIComponent(ctx.params?.[name] ?? ""));
    const { role: _r, tenantId: _t, ...query } = ctx.query ?? {};
    const res = await handle({ method, path, actor,
      tenantId: actor.tenantId, body: ctx.body ?? {},
      query: { ...query,
        locale: ctx.query?.locale === "en" ? "en" : "bn" } });
    if (res.status >= 400) throw migrationHttpError(res);
    return { status: res.status, body: { ...res.body, portsBound } };
  };
  const routes = specs.map((spec) => {
    const { method, specPath, livePath } = translate(spec);
    const key = `${method} ${livePath}`;
    return { method, path: livePath, permission: permissions[key],
      handler: special[key]
        ? (ctx) => special[key](ctx, { delegate, actorFor, handle,
            service, portsBound })
        : (ctx) => delegate(ctx, method, specPath) };
  });
  return { routes, service, portsBound };
}

export function createSectionWiring(deps = {}) {
  return buildWiring({ deps, Service: SectionService,
    createRoutes: createSectionRoutes, specs: SECTION_ROUTES,
    permissions: SECTION_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      audit: typeof deps.auditSink === "function",
      classLookup: typeof deps.classLookup === "function",
    }) });
}

export function createSubjectWiring(deps = {}) {
  return buildWiring({ deps, Service: SubjectService,
    createRoutes: createSubjectRoutes, specs: SUBJECT_ROUTES,
    permissions: SUBJECT_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      audit: typeof deps.auditSink === "function",
      classDirectory: typeof deps.classDirectory === "function",
      enrollmentDirectory:
        typeof deps.enrollmentDirectory === "function",
      guardianDirectory: typeof deps.guardianDirectory === "function",
    }) });
}

export function createRoutineWiring(deps = {}) {
  return buildWiring({ deps, Service: RoutineService,
    createRoutes: createRoutineRoutes, specs: ROUTINE_ROUTES,
    permissions: ROUTINE_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      audit: typeof deps.auditSink === "function",
      assignmentChecker: typeof deps.assignmentChecker === "function",
    }) });
}

export function createTeacherInvitationWiring(deps = {}) {
  // Invitee flows: tenant from the invitation record, role forced
  // to "invitee" by wiring.js resolveActor hint; mine aggregates
  // across tenants. The module re-checks invitee identity itself.
  const special = {
    "GET /api/v1/institution/teacher-invitations/mine":
      async (ctx, { actorFor, handle, service, portsBound }) => {
        const probe = await actorFor(ctx, { allowNoTenant: true,
          invitee: true });
        const email = typeof probe.email === "string"
          ? probe.email.trim().toLowerCase() : null;
        const tenantIds = [...new Set(
          [...(service.invitations?.values() ?? [])]
            .filter((i) => i.inviteeAccountId === ctx.accountId ||
              (email && i.inviteeEmail === email))
            .map((i) => i.tenantId))];
        if (ctx.tenantId && !tenantIds.includes(ctx.tenantId))
          tenantIds.push(ctx.tenantId);
        const data = [];
        let screen;
        for (const tenantId of tenantIds) {
          const actor = await actorFor(ctx, { invitee: true, tenantId });
          const res = await handle({ method: "GET",
            path: "/api/institution/teacher-invitations/mine",
            actor, tenantId, body: {},
            query: { locale: ctx.query?.locale === "en" ? "en" : "bn" } });
          if (res.status >= 400) throw migrationHttpError(res);
          data.push(...(res.body.data ?? []));
          screen ??= res.body.screen;
        }
        return { status: 200, body: { data, screen, portsBound } };
      },
  };
  for (const action of ["accept", "decline"]) {
    special[`POST /api/v1/institution/teacher-invitations/:id/${action}`] =
      async (ctx, { delegate, service }) => {
        const inv = service.invitations?.get(ctx.params?.id ?? "");
        // Unknown id: delegate with the bound tenant (or none) so
        // the module answers its own NOT_FOUND, existence unleaked.
        return delegate(ctx, "POST",
          `/api/institution/teacher-invitations/{id}/${action}`,
          { invitee: true, tenantId: inv?.tenantId ?? ctx.tenantId ?? null,
            allowNoTenant: !inv && !ctx.tenantId });
      };
  }
  return buildWiring({ deps, Service: TeacherInvitationService,
    createRoutes: createTeacherInvitationRoutes,
    specs: TEACHER_INVITATION_ROUTES,
    permissions: TEACHER_INVITATION_ROUTE_PERMISSIONS, special,
    portsBound: Object.freeze({
      audit: typeof deps.auditSink === "function",
      notifier: typeof deps.notifier === "function",
      institutionDirectory:
        typeof deps.institutionDirectory === "function",
      subjectDirectory: typeof deps.subjectDirectory === "function",
      accountDirectory: typeof deps.accountDirectory === "function",
    }) });
}

export function createWebsiteDraftWiring(deps = {}) {
  const special = {
    // Public snapshot: no actor, no tenant binding; the module
    // serves only an ops-approved snapshot, else the same 404.
    "GET /api/v1/site/public/:tenantId/:institutionId":
      async (ctx, { handle, portsBound }) => {
        const res = await handle({ method: "GET",
          path: "/api/site/public/" +
            `${encodeURIComponent(ctx.params?.tenantId ?? "")}/` +
            encodeURIComponent(ctx.params?.institutionId ?? ""),
          actor: null, tenantId: null, body: {}, query: {} });
        if (res.status >= 400) throw migrationHttpError(res);
        return { status: res.status, body: { ...res.body, portsBound } };
      },
  };
  for (const action of ["approve", "reject"]) {
    special[`POST /api/v1/site/website-draft/publish-request/:requestId/${action}`] =
      async (ctx, { delegate }) => delegate(ctx, "POST",
        `/api/site/website-draft/publish-request/{requestId}/${action}`,
        { ops: true, allowNoTenant: true });
  }
  return buildWiring({ deps, Service: WebsiteDraftService,
    createRoutes: createWebsiteDraftRoutes, specs: WEBSITE_DRAFT_ROUTES,
    permissions: WEBSITE_DRAFT_ROUTE_PERMISSIONS, special,
    portsBound: Object.freeze({
      audit: typeof deps.auditSink === "function",
    }) });
}
