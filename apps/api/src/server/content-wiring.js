/**
 * Wave 11 Dev5 — learning + courses + books HTTP wiring.
 *
 * Permission model (only codes that exist in the RBAC catalog today,
 * so every gate can actually pass or fail for a real reason — a
 * module code like learning.course.read would deny everyone as
 * unknown_permission, which is fail-closed but useless):
 *
 * Learning is tenant-scoped data. Every non-public route is gated by
 * a tenant.resource.* code, which the server checks against the
 * session-bound tenant (never body/query/header), and the actor's
 * learning roles are derived from the caller's tenant membership
 * role — re-read per request, so removal/demotion applies at once:
 *   owner/admin -> institution_admin + teacher + learner
 *   manager     -> teacher + learner
 *   member      -> learner
 *   viewer      -> guardian (course.read only in the module matrix)
 * Both layers must pass: e.g. a member holds tenant.resource.create
 * but the module's learner role cannot create courses; a viewer
 * holds tenant.resource.read but guardian cannot enrol/progress.
 * Custom RBAC roles can widen the dotted gate but never the learning
 * roles, which come from membership alone. No tenant context = the
 * tenant.* gate denies (tenant_required); platform roles grant no
 * learning access (scope separation, as everywhere in RBAC).
 * Public: GET health + POST certificates/verify (module-declared).
 *
 * Courses/books are platform-wide catalogs: public published-only
 * reads, authenticated personal/owner flows with service-level
 * ownership + paid gates, and platform.* dotted gates for the
 * money-adjacent system actions (books entitlement grant/revoke:
 * platform.billing.refund; revenue/stats: platform.billing.read).
 * Courses isAdmin (moderation override) = platform.content.moderate.
 * Actor identity always comes from the verified session; route
 * handlers allowlist body fields (see each module's routes.js).
 *
 * Persistence honesty: defaults are the modules' in-memory stores.
 * createWiredApp({ persistent: true }) therefore also requires
 * injected learning/courses/books services.
 */
import { HttpError } from "./errors.js";
import {
  LearningService, createLearningDispatcher, LEARNING_ROUTES,
} from "../modules/learning/index.ts";
import { CoursesService, createCoursesRoutes } from "../modules/courses/index.js";
import { BooksService, createBooksRoutes } from "../modules/books/index.js";

export const TENANT_ROLE_TO_LEARNING_ROLES = Object.freeze({
  owner: Object.freeze(["institution_admin", "teacher", "learner"]),
  admin: Object.freeze(["institution_admin", "teacher", "learner"]),
  manager: Object.freeze(["teacher", "learner"]),
  member: Object.freeze(["learner"]),
  viewer: Object.freeze(["guardian"]),
});

/**
 * Dotted gate per learning route, keyed "METHOD pattern". Reads and
 * learner actions need tenant.resource.read (every tenant role holds
 * it; the module role matrix then separates guardian from learner).
 * Authoring needs create/update; publishing transitions need
 * tenant.resource.publish (manager+); certificate revoke needs
 * tenant.resource.delete (owner/admin), matching institution_admin.
 */
export const LEARNING_ROUTE_PERMISSIONS = Object.freeze({
  "GET /api/v1/learning/health": "public",
  "POST /api/v1/learning/courses": "tenant.resource.create",
  "GET /api/v1/learning/courses": "tenant.resource.read",
  "GET /api/v1/learning/courses/:id": "tenant.resource.read",
  "PATCH /api/v1/learning/courses/:id": "tenant.resource.update",
  "POST /api/v1/learning/courses/:id/transition": "tenant.resource.publish",
  "POST /api/v1/learning/courses/:id/lessons": "tenant.resource.create",
  "GET /api/v1/learning/courses/:id/lessons": "tenant.resource.read",
  "POST /api/v1/learning/lessons/:id/archive": "tenant.resource.update",
  "POST /api/v1/learning/courses/:id/enroll": "tenant.resource.read",
  "GET /api/v1/learning/my-enrollments": "tenant.resource.read",
  "POST /api/v1/learning/enrollments/:id/drop": "tenant.resource.read",
  "GET /api/v1/learning/enrollments/:id/progress": "tenant.resource.read",
  "POST /api/v1/learning/enrollments/:id/lessons/:lessonId/complete": "tenant.resource.read",
  "POST /api/v1/learning/courses/:id/quizzes": "tenant.resource.create",
  "GET /api/v1/learning/quizzes/:id": "tenant.resource.read",
  "POST /api/v1/learning/quizzes/:id/transition": "tenant.resource.publish",
  "POST /api/v1/learning/quizzes/:id/attempts": "tenant.resource.read",
  "POST /api/v1/learning/enrollments/:id/certificate": "tenant.resource.read",
  "POST /api/v1/learning/certificates/verify": "public",
  "POST /api/v1/learning/certificates/:id/revoke": "tenant.resource.delete",
  "POST /api/v1/learning/paths": "tenant.resource.create",
  "GET /api/v1/learning/paths": "tenant.resource.read",
  "POST /api/v1/learning/paths/:id/transition": "tenant.resource.publish",
  "GET /api/v1/learning/paths/:id/progress": "tenant.resource.read",
  "POST /api/v1/learning/courses/:id/reviews": "tenant.resource.read",
  "GET /api/v1/learning/courses/:id/reviews": "tenant.resource.read",
  "GET /api/v1/learning/courses/:id/leaderboard": "tenant.resource.read",
  "POST /api/v1/learning/srs-cards": "tenant.resource.read",
  "GET /api/v1/learning/srs-cards/due": "tenant.resource.read",
  "POST /api/v1/learning/srs-cards/:id/grade": "tenant.resource.read",
});

function learningRoutesForServer(service, tenant) {
  const dispatch = createLearningDispatcher(service);
  return LEARNING_ROUTES.map((route) => {
    const key = `${route.method} ${route.pattern}`;
    const permission = LEARNING_ROUTE_PERMISSIONS[key];
    if (!permission) {
      // A new module route without a gate mapping must fail at boot,
      // never mount with a guessed permission.
      throw new Error(`learning route has no permission mapping: ${key}`);
    }
    return {
      method: route.method,
      path: route.pattern,
      permission,
      handler: async (ctx) => {
        let actor = { accountId: "", tenantId: "", roles: [] };
        if (permission !== "public") {
          // tenant.* gate already proved a session-bound tenant and an
          // RBAC grant in it; membership is still re-read so learning
          // roles track the live tenant role (and a stale custom-role
          // grant alone, without membership, gets nothing).
          const role = ctx.tenantId
            ? await tenant.membershipRole(ctx.tenantId, ctx.accountId)
            : null;
          if (!role || !TENANT_ROLE_TO_LEARNING_ROLES[role]) {
            throw new HttpError(403, "PERMISSION_DENIED",
              "learning requires membership of the bound tenant",
              "এই প্রতিষ্ঠানের সদস্য না হলে শেখার অংশ ব্যবহার করা যাবে না",
              { permission, reason: "not_tenant_member" });
          }
          actor = {
            accountId: ctx.accountId,
            tenantId: ctx.tenantId,
            roles: [...TENANT_ROLE_TO_LEARNING_ROLES[role]],
          };
        }
        const result = await dispatch({
          method: ctx.method,
          path: ctx.path,
          query: ctx.query ?? {},
          body: ctx.body ?? {},
          actor,
          headers: {
            "x-request-id": ctx.requestId,
            ...(ctx.headers?.["idempotency-key"]
              ? { "idempotency-key": ctx.headers["idempotency-key"] }
              : {}),
          },
        });
        if (result.status >= 400) {
          const e = result.body?.error ?? {};
          throw new HttpError(
            result.status,
            typeof e.code === "string" ? e.code : "INTERNAL",
            String(e.messageEn ?? e.code ?? "learning request failed"),
            String(e.messageBn ?? "অনুরোধটি সম্পন্ন করা যায়নি"),
            e.field ? { field: e.field } : undefined,
          );
        }
        return { status: result.status, body: result.body.data };
      },
    };
  });
}

/**
 * Construct (or accept injected) learning/courses/books services and
 * register their routes on the wired app. Returns the services.
 */
export function registerContentModules(app, {
  tenant, rbac, now = null,
  learningDeps = {}, coursesDeps = {}, booksDeps = {},
} = {}) {
  const learning = learningDeps.service ?? new LearningService(
    learningDeps.repo, // undefined -> module in-memory repository
    { ...(now ? { now } : {}), ...(learningDeps.options ?? {}) },
  );
  const { service: _coursesSvc, ...coursesOpts } = coursesDeps;
  const courses = coursesDeps.service ?? new CoursesService({
    ...(now ? { now: () => now().toISOString() } : {}),
    ...coursesOpts,
  });
  const { service: _booksSvc, ...booksOpts } = booksDeps;
  const books = booksDeps.service ?? new BooksService({
    ...(now ? { now: () => now().getTime() } : {}),
    ...booksOpts,
  });

  app.registry.registerModule({
    name: "learning",
    routes: learningRoutesForServer(learning, tenant),
  });
  app.registry.registerModule({
    name: "courses",
    routes: createCoursesRoutes(courses, {
      // Moderation override only; ownership is the normal path.
      isAdmin: (accountId) => Boolean(accountId) &&
        rbac.can(accountId, "platform.content.moderate", { tenantId: null }),
    }),
  });
  app.registry.registerModule({
    name: "books",
    routes: createBooksRoutes(books),
  });
  return { learning, courses, books };
}
