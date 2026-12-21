/**
 * Steps 46-50 reserved-names wiring (coordinator layer).
 *
 * The reserved-names module (modules/tenant/reserved-names) passed
 * QA + Security at code level, but nothing mounted it: tenant
 * creation still ran the 36-name list in tenant/slug.ts, handle
 * registration the 36-name list in identity/validation.ts, and the
 * domains claim path its own 212-name list — one name blocked on one
 * path entered through another. This module is the host side only:
 * it constructs the one joint ReservedNamesService, wraps its route
 * table into the { method, path, permission, handler } shape with
 * handler(ctx) -> { status, body }, and exposes the two gates the
 * existing entry points bind to. Module internals are not edited.
 *
 * Fail-closed, end to end:
 *  - Catalog integrity (empty/truncated list) is checked inside the
 *    service; every verdict is then "unavailable", assertAllowed
 *    throws 503 RESERVED_LIST_UNAVAILABLE, and no name is approved.
 *  - Any unexpected failure while checking (store/hydrate error,
 *    broken injected service) is converted to the same 503 — this
 *    layer never falls open to "allowed" on an error path.
 *  - Ops permission comes from the session only. When the host
 *    passes deps.resolvePlatformPermissions, ctx.platformPermissions
 *    is overwritten with its answer for ctx.accountId (RBAC-derived,
 *    exactly like wiring.js does for tenant/identity routes) and a
 *    resolver failure denies. Body fields named by/permission/
 *    platformPermissions are unknown fields and rejected by the
 *    module routes; they are never read here either.
 *
 * Coordinator binding points (exact at time of writing; this file
 * deliberately edits none of them):
 *  1. apps/api/src/server/wiring.js:222 — import
 *     createReservedNamesWiring from "./wiring-steps-0046-0050.js"
 *     beside the steps-0021-0040 import; construct before
 *     buildTenantCreation (wiring.js:808) with
 *     { db: creationDb, resolvePlatformPermissions:
 *       (accountId) => rbac.effectivePermissions(accountId,
 *         { scope: "platform" }),
 *       listExistingNames } and await reservedNames.hydrate() at
 *     boot in database mode (migration reserved-names/0001 must be
 *     applied; without it hydrate/check fails closed with 503,
 *     never a fake success). Mount reservedNames.routes via
 *     app.registry.registerModule near wiring.js:1288, and expose
 *     the service in the services object near wiring.js:1544.
 *  2. Tenant creation: in the POST /api/v1/tenants branch before
 *     creationCreateRoute.handler(ctx) (wiring.js:1178), gate
 *     ctx.body.slug with assertAllowed("subdomain", ...) and
 *     ctx.body.displayName with assertAllowed("institution", ...)
 *     — or, preferably, inject the same gate into the creation
 *     service where slug/displayName are validated
 *     (modules/tenant/creation/validation.ts:80 and :90). The old
 *     36-name list in tenant/slug.ts then becomes shape-only.
 *     Institution rename: modules/tenant/service.ts:524
 *     (patch.displayName) gets assertAllowed("institution", ...).
 *  3. Handle registration: modules/identity/service.ts:854
 *     (normalizeHandle) — gate with assertAllowed("handle", ...)
 *     before/inside registration; identity/validation.ts's own
 *     list becomes shape-only. The availability probe at
 *     identity/service.ts:336 uses checker({ name, context:
 *     "handle" }) so a reserved handle reads as unavailable.
 *  4. Domains claim: modules/domains/service.js:91 and :696
 *     (checkReserved) swap to checker({ name, context:
 *     "subdomain" }); the domains dynamic list then merges into
 *     the ops dynamic list here (one list, not two).
 *  5. Subdomain layer (steps 41-45): pass checker as the
 *     reservedChecker port of SubdomainService
 *     (modules/domains/subdomain/service.js:47) instead of
 *     createReservedChecker from reserved-adapter.js. That service
 *     is not yet constructed anywhere in server/*.js, so this
 *     binding lands with its own wiring.
 *  6. listExistingNames port: bind real slugs/handles/institution
 *     names from the tenant/identity repositories so ops adds
 *     report conflicts in all three contexts; until bound, adds
 *     honestly report conflicts: "not_checked".
 */
import {
  ReservedNamesService,
  PostgresReservedNamesStore,
  ReservedNamesError,
  reservedNamesRoutes,
  RESERVED_NAMES_MANAGE,
  RESERVED_NAMES_READ,
} from "../modules/tenant/reserved-names/index.ts";

export { RESERVED_NAMES_MANAGE, RESERVED_NAMES_READ };

const NAME_CONTEXTS = new Set(["subdomain", "handle", "institution"]);

function unavailableError(context) {
  return new ReservedNamesError("RESERVED_LIST_UNAVAILABLE", {
    field: NAME_CONTEXTS.has(context) ? context : "context",
  });
}

/**
 * Build the wired reserved-names service + routes + gates.
 *
 * deps (all optional):
 *   service                    caller-built ReservedNamesService (wins)
 *   db                         packages/db adapter ({ query, transaction });
 *                              database mode uses PostgresReservedNamesStore
 *                              (migration reserved-names/0001), otherwise
 *                              the in-process memory store
 *   store                      caller store port (wins over db)
 *   listExistingNames          conflict-lookup port (context) -> names
 *   resolvePlatformPermissions (accountId) -> string[] | Promise<string[]>;
 *                              session/RBAC-derived ops grants. When given,
 *                              it is the ONLY source of platformPermissions
 *                              for these routes; a throw denies.
 *   now, checkLimit, checkWindowMs   service config (server-side only)
 *   catalogOverride            fail-closed test seam (production omits)
 *   logger                     error sink for unexpected failures
 *
 * Returns { service, routes, assertAllowed, checker, hydrate }.
 * routes: [{ method, path, permission, handler }] with
 * handler(ctx) -> { status, body }; errors are answered, not thrown,
 * in the module's { error: { code, message: { en, bn }, details },
 * requestId } body shape.
 */
export function createReservedNamesWiring(deps = {}) {
  const {
    db = null,
    resolvePlatformPermissions = null,
    logger = null,
  } = deps ?? {};
  if (resolvePlatformPermissions !== null &&
      typeof resolvePlatformPermissions !== "function") {
    throw new TypeError(
      "createReservedNamesWiring: resolvePlatformPermissions must be a function");
  }
  const service = deps.service ?? new ReservedNamesService({
    ...(deps.store ? { store: deps.store }
      : db ? { store: new PostgresReservedNamesStore(db) } : {}),
    ...(deps.listExistingNames
      ? { listExistingNames: deps.listExistingNames } : {}),
    ...(deps.now ? { now: deps.now } : {}),
    ...(deps.checkLimit !== undefined
      ? { checkLimit: deps.checkLimit } : {}),
    ...(deps.checkWindowMs !== undefined
      ? { checkWindowMs: deps.checkWindowMs } : {}),
    ...(deps.catalogOverride !== undefined
      ? { catalogOverride: deps.catalogOverride } : {}),
  });
  for (const method of ["assertAllowed", "check", "hydrate", "snapshot"]) {
    if (typeof service[method] !== "function") {
      throw new TypeError(
        `createReservedNamesWiring: service.${method} is required`);
    }
  }

  /**
   * Precise gate for tenant/handle/institution entry points:
   * resolves to the normalized name, or throws ReservedNamesError
   * (422 NAME_RESERVED / 400 VALIDATION_ERROR / 503
   * RESERVED_LIST_UNAVAILABLE). Any non-module failure while
   * checking becomes the 503 — never an approval.
   */
  async function assertAllowed(context, name) {
    try {
      return await service.assertAllowed(context, name);
    } catch (err) {
      if (err instanceof ReservedNamesError) throw err;
      logger?.error?.("reserved-names check failed; failing closed", err);
      throw unavailableError(context);
    }
  }

  /**
   * Boolean adapter matching the subdomain layer's reservedChecker
   * contract (steps 41-45) and usable on tenant/handle probes:
   *   checker({ name, context }) ->
   *     { reserved: false, status: "allowed", normalized }
   *     { reserved: true, status: "reserved" | "invalid", reason }
   * "unavailable" (empty/broken catalog, store failure, bad
   * context) throws ReservedNamesError 503 instead of answering
   * reserved:false — the subdomain layer turns a throw into its
   * RESERVED_CHECK_UNAVAILABLE, so no path waves a name through.
   * The matched word/category never leave this adapter.
   */
  async function checker(input = {}) {
    const { name, context } = input ?? {};
    let verdict;
    try {
      verdict = await service.check(context, name);
    } catch (err) {
      if (err instanceof ReservedNamesError &&
          err.code !== "VALIDATION_ERROR") {
        throw err;
      }
      // Unknown context or unexpected failure: fail closed.
      if (!(err instanceof ReservedNamesError)) {
        logger?.error?.("reserved-names check failed; failing closed", err);
      }
      throw unavailableError(context);
    }
    if (!verdict || typeof verdict.status !== "string") {
      throw unavailableError(context);
    }
    if (verdict.status === "allowed") {
      return {
        reserved: false,
        status: "allowed",
        normalized: verdict.normalized,
      };
    }
    if (verdict.status === "reserved" || verdict.status === "invalid") {
      return { reserved: true, status: verdict.status, reason: verdict.status };
    }
    throw unavailableError(context); // "unavailable" or anything else
  }

  const routes = reservedNamesRoutes(service).map((route) => ({
    method: route.method,
    path: route.path,
    permission: route.permission,
    handler: async (ctx = {}) => {
      try {
        let platformPermissions = ctx.platformPermissions;
        if (resolvePlatformPermissions) {
          // Session-derived grants only: whatever ctx or the body
          // claimed is discarded; resolver failure denies.
          try {
            platformPermissions = ctx.accountId
              ? await resolvePlatformPermissions(ctx.accountId)
              : [];
          } catch (err) {
            logger?.error?.(
              "reserved-names permission resolution failed; denying", err);
            platformPermissions = [];
          }
          if (!Array.isArray(platformPermissions)) platformPermissions = [];
        }
        return await route.handler({ ...ctx, platformPermissions });
      } catch (err) {
        if (err instanceof ReservedNamesError) {
          return {
            status: err.status,
            body: err.toBody(ctx.requestId ?? "reserved-names"),
          };
        }
        logger?.error?.("reserved-names route failed", err);
        const fallback = unavailableError("context");
        return {
          status: fallback.status,
          body: fallback.toBody(ctx.requestId ?? "reserved-names"),
        };
      }
    },
  }));

  return {
    service,
    routes,
    assertAllowed,
    checker,
    /** Load the ops dynamic list at boot (database mode). */
    hydrate: () => service.hydrate(),
  };
}
