/**
 * Health routes. Liveness is not readiness:
 *  - GET /health          process is up. Nothing more is claimed.
 *  - GET /health/ready    200 only when auth is configured, every
 *                         discovered module loaded, and at least one
 *                         module is actually wired. Otherwise 503 with
 *                         the exact failing checks — today that means
 *                         503, because auth is a stub, identity/tenant
 *                         fail to load, and no module is wired yet.
 *  - GET /health/modules  paginated per-module state (architecture 04
 *                         rule 3: lists are always paginated).
 */
export function readiness({ registry, auth }) {
  const modules = registry.summary();
  const checks = {
    auth: { configured: auth.configured, ok: auth.configured },
    modulesLoaded: {
      discovered: modules.discovered,
      loaded: modules.loaded,
      loadFailed: modules.loadFailed,
      noEntry: modules.noEntry,
      ok: modules.discovered > 0 && modules.loadFailed.length === 0 && modules.noEntry.length === 0,
    },
    modulesWired: { wired: modules.wired, ok: modules.wired.length > 0 },
  };
  return { ready: Object.values(checks).every((c) => c.ok), checks };
}

function pageParams(query) {
  const limitRaw = Number.parseInt(query.limit ?? "50", 10);
  const offsetRaw = Number.parseInt(query.offset ?? "0", 10);
  const limit = Number.isFinite(limitRaw) ? Math.min(100, Math.max(1, limitRaw)) : 50;
  const offset = Number.isFinite(offsetRaw) ? Math.max(0, offsetRaw) : 0;
  return { limit, offset };
}

export function healthRoutes({ registry, auth, startedAt, service }) {
  return [
    {
      method: "GET",
      path: "/health",
      permission: "public",
      handler: async () => ({
        status: 200,
        body: {
          status: "ok",
          service,
          uptimeSeconds: Math.max(0, Math.floor((Date.now() - startedAt) / 1000)),
        },
      }),
    },
    {
      method: "GET",
      path: "/health/ready",
      permission: "public",
      handler: async () => {
        const { ready, checks } = readiness({ registry, auth });
        return { status: ready ? 200 : 503, body: { ready, checks } };
      },
    },
    {
      method: "GET",
      path: "/health/modules",
      permission: "public",
      handler: async (ctx) => {
        const { limit, offset } = pageParams(ctx.query);
        const all = registry.list();
        return {
          status: 200,
          body: {
            summary: registry.summary(),
            modules: all.slice(offset, offset + limit),
            pagination: { total: all.length, limit, offset },
          },
        };
      },
    },
  ];
}
