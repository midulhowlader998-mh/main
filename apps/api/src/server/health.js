/**
 * Health routes. Liveness is not readiness:
 *  - GET /health          process is up. Nothing more is claimed.
 *  - GET /health/ready    200 only when auth is configured, every
 *                         discovered module loaded, at least one module
 *                         is actually wired, and any dotted-permission
 *                         route has an RBAC checker behind it (Wave 9).
 *                         Otherwise 503 with the exact failing checks —
 *                         today that means 503, because auth is a stub
 *                         and no module is wired yet.
 *  - GET /health/modules  paginated per-module state (architecture 04
 *                         rule 3: lists are always paginated).
 *
 * SEC-19: the public answers are minimal — liveness status, readiness
 * boolean + per-check ok flags, module name/state/route-count and
 * summary COUNTS. The full detail (permission list, wired/load-failed
 * module names, load-error messages, persistence/database detail) is
 * returned only to a verified ops caller (platform.audit.read — the
 * platform_ops / platform_auditor / super-admin roles); app.js sets
 * ctx.opsDetail after verifying the session, everyone else — including
 * a presented-but-unverifiable credential — gets the minimal shape.
 *
 * Extra checks (caller-declared gates) may be a plain
 * { ok: boolean, ... } object or an async function returning one
 * (Wave 17: the live database SELECT 1 check). A function check is
 * resolved fresh on every readiness call — never cached — and a
 * throwing check is a failing check, not a 500.
 */
import { isDottedPermission } from "./permissions.js";

export function readiness({ registry, auth, router = null, permissionCheckerConfigured = false, rateLimitEnabled = true, extraChecks = {} }) {
  const modules = registry.summary();
  const dottedPermissions = router
    ? [...new Set(router.list().map((r) => r.permission).filter(isDottedPermission))].sort()
    : [];
  const checks = {
    auth: { configured: auth.configured, ok: auth.configured },
    // Dotted-permission routes deny everyone until a checker is wired
    // (fail-closed), so claiming readiness without one would be a lie.
    rbac: {
      checkerConfigured: permissionCheckerConfigured,
      dottedPermissions,
      ok: dottedPermissions.length === 0 || permissionCheckerConfigured,
    },
    csrf: { enforced: true, ok: true },
    rateLimit: { enabled: rateLimitEnabled, ok: true },
    modulesLoaded: {
      discovered: modules.discovered,
      loaded: modules.loaded,
      // SEC-20: unwired module code is not imported by default, so
      // notLoaded is expected; readiness fails only on modules that
      // were attempted and failed, or have no entry at all. Wired
      // modules count as loaded (registration proves the import).
      notLoaded: modules.notLoaded ?? 0,
      loadFailed: modules.loadFailed,
      noEntry: modules.noEntry,
      ok: modules.discovered > 0 && modules.loadFailed.length === 0 && modules.noEntry.length === 0,
    },
    modulesWired: { wired: modules.wired, ok: modules.wired.length > 0 },
    // Caller-declared gates (Wave 10: persistence — in-memory wiring is
    // not production-ready and must say so here). Extra checks can only
    // add gates; createApp refuses keys that would shadow a built-in.
    // Function checks are NOT resolved here (sync); readinessAsync
    // resolves them and the HTTP route uses that.
    ...Object.fromEntries(Object.entries(extraChecks)
      .filter(([, check]) => typeof check !== "function")),
  };
  return { ready: Object.values(checks).every((c) => c.ok), checks };
}

/** readiness() plus fresh resolution of async function checks. */
export async function readinessAsync(args) {
  const { checks } = readiness(args);
  for (const [name, check] of Object.entries(args.extraChecks ?? {})) {
    if (typeof check !== "function") continue;
    try {
      const result = await check();
      checks[name] = result && typeof result === "object" &&
        typeof result.ok === "boolean"
        ? result
        : { ok: false, error: "readiness check returned no boolean ok" };
    } catch (err) {
      checks[name] = {
        ok: false, code: err?.code ?? "READINESS_CHECK_FAILED",
        error: String(err?.message ?? err),
      };
    }
  }
  return { ready: Object.values(checks).every((c) => c.ok), checks };
}

function pageParams(query) {
  const limitRaw = Number.parseInt(query.limit ?? "50", 10);
  const offsetRaw = Number.parseInt(query.offset ?? "0", 10);
  const limit = Number.isFinite(limitRaw) ? Math.min(100, Math.max(1, limitRaw)) : 50;
  const offset = Number.isFinite(offsetRaw) ? Math.max(0, offsetRaw) : 0;
  return { limit, offset };
}

export function healthRoutes({ registry, auth, startedAt, service, router = null, permissionCheckerConfigured = false, rateLimitEnabled = true, extraChecks = {} }) {
  return [
    {
      method: "GET",
      path: "/health",
      permission: "public",
      opsDetail: true,
      handler: async (ctx) => ({
        status: 200,
        body: ctx.opsDetail
          ? {
              status: "ok",
              service,
              uptimeSeconds: Math.max(0, Math.floor((Date.now() - startedAt) / 1000)),
            }
          : { status: "ok" },
      }),
    },
    {
      method: "GET",
      path: "/health/ready",
      permission: "public",
      opsDetail: true,
      handler: async (ctx) => {
        const { ready, checks } = await readinessAsync({ registry, auth, router, permissionCheckerConfigured, rateLimitEnabled, extraChecks });
        if (ctx.opsDetail) return { status: ready ? 200 : 503, body: { ready, checks } };
        // Public: which gates pass/fail, nothing about how they are
        // configured (no permission list, module names or DB detail).
        const publicChecks = Object.fromEntries(
          Object.entries(checks).map(([name, check]) => [name, { ok: check.ok === true }]));
        return { status: ready ? 200 : 503, body: { ready, checks: publicChecks } };
      },
    },
    {
      method: "GET",
      path: "/health/modules",
      permission: "public",
      opsDetail: true,
      handler: async (ctx) => {
        const { limit, offset } = pageParams(ctx.query);
        const all = registry.list();
        const page = all.slice(offset, offset + limit);
        if (ctx.opsDetail) {
          return {
            status: 200,
            body: {
              summary: registry.summary(),
              modules: page,
              pagination: { total: all.length, limit, offset },
            },
          };
        }
        // Public (the web module navigation reads this): name, state,
        // wired flag, route count, load-error CODE only — no error
        // messages, no wired/failed name lists in the summary.
        const s = registry.summary();
        return {
          status: 200,
          body: {
            summary: {
              discovered: s.discovered,
              loaded: s.loaded,
              notLoaded: s.notLoaded ?? 0,
              loadFailed: s.loadFailed.length,
              noEntry: s.noEntry.length,
              wired: s.wired.length,
              wiredRoutes: s.wiredRoutes,
            },
            modules: page.map((m) => ({
              name: m.name,
              status: m.status,
              wired: m.wired,
              routes: m.routes,
              loadError: m.loadError ? { code: m.loadError.code ?? "LOAD_FAILED" } : null,
            })),
            pagination: { total: all.length, limit, offset },
          },
        };
      },
    },
  ];
}
